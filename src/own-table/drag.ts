import type { EditorView } from '@codemirror/view';
import type { Text } from '@codemirror/state';
import type { Grid } from '../editor/decide';
import { selectAt } from '../editor/freeze-commands';
import type { Cell, Span } from '../editor/table-text';
import { swallowClick } from './dom';
import { columnLine, DRAG_START, edgeScroll, type Extent, landing, type LineArea, onPinned, pinnedScroll, rowHandle, rowLine, targetEdge } from './drag-sums';
import { profile, timed } from './profile';
import { gripMenu, moveTo, selectWhole } from './table-commands';

/**
 * Dragging a row or a column by its handle, on the plugin's own table, as Obsidian's table drags them (read from
 * 1.15.1's `createDragHandle`): a frame loop that scrolls the note near the pane's top or bottom, or the table near its
 * sides, moves the handle with the pointer, and draws Obsidian's blue line where the row or column will land; let go,
 * and it moves there, in one change that Undo takes back alone.
 *
 * The table may be drawn as blocks of 100 rows with only the rows near the pane in the page, so the row being dragged
 * can leave the page as the note scrolls: the handle that moves is a copy, put in the first cell of the row under its
 * bottom edge where that's drawn on top, the frozen column's copy of it in a table with a frozen column (BMT-188), and
 * the landing is worked out from the table's heights, not from rows in the page.
 *
 * In a table where rows or columns pin, the line goes in a layer of its own over the table (BMT-180), since what pins is
 * drawn over the table and covered the line where it crossed: the frozen columns' strip, a table of one block's pinned
 * header, and a long table's one header (header.ts), outside its blocks. Elsewhere it goes in the blocks, as Obsidian's.
 *
 * Frozen rows and columns take a drop only at the table's top or start, as in Obsidian's table (BMT-183): on the pinned
 * rows deep in the table, or on the frozen columns with the table moved sideways, a handle lands nowhere, with no line, and
 * the note scrolls up, or the table slides back, until they're in their own place.
 *
 * With a mouse or a pen, the press selects the row or column as a range of cells, which stays selected through the drag,
 * and the moved one is selected after, as in Obsidian; a press that doesn't move leaves it selected, and only a
 * right-click shows the handle's menu. A finger makes no range yet (STA-111): its press selects the row's first cell or
 * the column's header cell, and a tap shows the menu, as a phone has no right-click.
 *
 * The pressed handle looks held for the whole press by a class of the plugin's (BMT-181), not by the browser's `:active`:
 * selecting the row can have the editor take the box around a long table's blocks out of the page and put it back
 * during the press, and the browser then drops `:active`, so the hand stayed open. The release of a drag ignores the
 * browser's click, which in a frozen table went to the block and selected the table whole. And while a mouse or a pen
 * presses a handle, the note's text can't be selected: the browser's own selection by dragging moved the page's selection
 * into the space above the drawn lines as the pointer moved, and the editor took that as a caret at the note's start, so
 * a long table's row lost its selection as the drag began.
 */

/** What a drag needs from the table: the model, in model.ts. */
export interface DragTable extends Span {
	readonly view: EditorView | null;
	readonly grid: Grid;
	readonly rtl: boolean;
	/** The cell a handle is in, a pinned copy's being its real cell. */
	cellAt(target: Element): Cell | null;
	/** A cell's element, if its row is drawn. */
	cellElement(cell: Cell): HTMLTableCellElement | null;
	/** A cell's element where it's drawn on top, if its row is drawn: a pinned copy where it pins, else its own. */
	drawnCell(cell: Cell): HTMLTableCellElement | null;
	/** The table's top on the screen, as laid out, measured from the block nearest `y`, and its height. */
	rowLayout(y: number): { top: number; height: number } | null;
	/** The row at a height from the table's top, 0 being the header, and where it starts and ends. */
	rowAtHeight(y: number): Extent;
	/** The table's left on the screen, its width, and its columns from its left. */
	columnLayout(): { left: number; width: number; columns: Extent[] } | null;
	/** The box of a block in the page holding a place on the screen, else the nearest one's. */
	wrapperAt(y: number): HTMLElement | null;
	/** The boxes of the blocks in the page, each around its block's table. */
	wrappers(): HTMLElement[];
	/** The box the table scrolls sideways in, on the screen. */
	sidewaysBox(): DOMRect | null;
	scrollSideways(dx: number): void;
	setDragging(on: boolean): void;
	/** Where the line goes over what pins, on the screen, measured from the block nearest `y`: null where nothing pins. */
	lineArea(y: number): LineArea | null;
	/** What the table's blocks follow sideways: its scrollbar's timeline, and how far they move. Null while it has none. */
	sliding(): { timeline: string; slide: string } | null;
}

/** On the copy of the handle that follows the pointer (styles.css). */
const DRAGGED_CLASS = 'selectable-tables-dragged';
/** On the pressed handle, for as long as it's pressed: Obsidian's held look (styles.css). */
const PRESSED_CLASS = 'selectable-tables-pressed-grip';
/** On the note's scroller while a mouse or a pen presses a handle: the note's text can't be selected (styles.css). */
const PRESSING_CLASS = 'selectable-tables-pressing';
/** On the layer over a table where rows or columns pin, in the note's scroller, and on its part that moves sideways with the table. */
export const LAYER_CLASS = 'selectable-tables-drag-layer';
const SLIDER_CLASS = 'selectable-tables-drag-slider';
const SLIDES_CLASS = 'selectable-tables-drag-slides';

/** Where the note's scrolling content starts, on the screen: what the layer is placed from. */
interface Origin {
	top: number;
	left: number;
}

function originOf(scroller: HTMLElement): Origin {
	const rect = scroller.getBoundingClientRect();
	return { top: rect.top + scroller.clientTop - scroller.scrollTop, left: rect.left + scroller.clientLeft - scroller.scrollLeft };
}

/** Sets a style only when it changes: the layer is placed every frame of a drag. */
function setStyle(el: HTMLElement, name: string, value: string | null): void {
	if (value === null) {
		if (el.style.getPropertyValue(name)) el.style.removeProperty(name);
	} else if (el.style.getPropertyValue(name) !== value) el.style.setProperty(name, value);
}

/**
 * The layer that holds the line over a table where rows or columns pin: in the note's scroller, above the one header, as
 * wide as the box the table moves sideways in, which clips the line as the box clips the table. Its top is the scrolling
 * content's, so the line moves with the note as the note scrolls, as a line in a block did. A row's line lies in it
 * across the table, the table not moving sideways while a row is dragged; a column's lies in a part placed where the
 * table starts as laid out, which follows the table's scrollbar as the blocks do (styles.css), so the line keeps up with
 * the table as it moves, on the compositor: placed from where the table is drawn, it trailed by a frame, since a
 * scroll-driven animation's new place is read only on the next one.
 */
class Layer {
	readonly dom: HTMLDivElement;
	private readonly slider: HTMLDivElement;
	readonly line: HTMLDivElement;

	constructor(
		scroller: HTMLElement,
		private readonly kind: 'row' | 'column',
	) {
		this.dom = scroller.createDiv(LAYER_CLASS);
		this.dom.setAttribute('aria-hidden', 'true');
		this.slider = this.dom.createDiv(SLIDER_CLASS);
		this.line = createDiv(`table-drag-target mod-${kind === 'row' ? 'row' : 'col'}`);
	}

	/**
	 * Puts the layer over the table's box, from `area`, and the line where `place` says, in the layer for a row's and in
	 * its sliding part for a column's, or takes it out with null.
	 */
	place(area: LineArea, origin: Origin, sliding: { timeline: string; slide: string } | null, place: { left: number; top: number; width?: number; height?: number } | null): void {
		setStyle(this.dom, 'left', `${area.inner.left - origin.left}px`);
		setStyle(this.dom, 'width', `${area.inner.right - area.inner.left}px`);
		setStyle(this.slider, 'left', `${area.rest - area.inner.left}px`);
		this.slider.toggleClass(SLIDES_CLASS, !!sliding);
		setStyle(this.slider, '--selectable-tables-x', sliding?.timeline ?? null);
		setStyle(this.slider, '--selectable-tables-slide', sliding?.slide ?? null);
		const line = this.line;
		if (!place) {
			line.remove();
			return;
		}
		const host = this.kind === 'row' ? this.dom : this.slider;
		if (line.parentElement !== host) host.appendChild(line);
		setStyle(line, 'left', `${place.left}px`);
		setStyle(line, 'top', `${place.top}px`);
		if (place.width !== undefined) setStyle(line, 'width', `${place.width}px`);
		if (place.height !== undefined) setStyle(line, 'height', `${place.height}px`);
	}

	remove(): void {
		this.dom.remove();
	}
}

/** The drag going on, at most one at a time. */
let current: Drag | null = null;

/** A press on a handle: starts following the pointer, until it's let go, cancelled, or the note changes. */
export function startDrag(table: DragTable, event: PointerEvent, grip: HTMLElement, kind: 'row' | 'column'): void {
	const view = table.view;
	const cell = table.cellAt(grip);
	if (!view || !cell || !event.isPrimary || event.button !== 0) return;
	// No caret, no selection of text, and the keys stay in the note.
	event.preventDefault();
	current?.cancel();
	current = new Drag(table, view, event, grip, kind, cell);
}

class Drag {
	private readonly win: Window;
	private readonly origin: number;
	private readonly doc: Text;
	/** The pointer's offset from the handle's middle as it was pressed, along the drag. */
	private readonly offset: number;
	/** The handle's size along the drag, and across it for a row's: the copy takes the same. */
	private readonly length: number;
	private readonly width: number;
	private x: number;
	private y: number;
	private readonly startX: number;
	private readonly startY: number;
	private started = false;
	private frame = 0;
	private last = 0;
	private land: Extent | null = null;
	private copy: HTMLElement | null = null;
	private readonly lines: HTMLElement[] = [];
	/** The line's layer, in a table where rows or columns pin. */
	private layer: Layer | null = null;
	private done = false;

	constructor(
		private readonly table: DragTable,
		private readonly view: EditorView,
		event: PointerEvent,
		private readonly grip: HTMLElement,
		private readonly kind: 'row' | 'column',
		private readonly cell: Cell,
	) {
		this.win = grip.ownerDocument.defaultView ?? window;
		this.origin = kind === 'row' ? cell.row : cell.column;
		this.doc = view.state.doc;
		// Held first, then measured: a held row handle reaches over its row's lines in some themes (styles.css), and the
		// copy that moves is as long as the held handle (BMT-188).
		grip.addClass(PRESSED_CLASS);
		const rect = grip.getBoundingClientRect();
		this.x = this.startX = event.clientX;
		this.y = this.startY = event.clientY;
		this.offset = kind === 'row' ? event.clientY - (rect.top + rect.bottom) / 2 : event.clientX - (rect.left + rect.right) / 2;
		this.length = kind === 'row' ? rect.height : rect.width;
		this.width = kind === 'row' ? rect.width : rect.height;
		this.pointerId = event.pointerId;
		this.win.addEventListener('pointermove', this.onMove, true);
		this.win.addEventListener('pointerup', this.onUp, true);
		this.win.addEventListener('pointercancel', this.onCancel, true);
		this.win.addEventListener('keydown', this.onKey, true);
		this.win.addEventListener('contextmenu', this.onMenu, true);
		// A touch keeps going to the element it started on, and on an iPhone or iPad its events go nowhere once that's
		// out of the page, as the pressed row is when it's drawn again or scrolls far away: the note's scroller, which
		// stays, takes them. A mouse's are found under the pointer, so it needs none.
		if (event.pointerType !== 'mouse') {
			try {
				view.scrollDOM.setPointerCapture(event.pointerId);
				this.captured = view.scrollDOM;
				this.captured.addEventListener('lostpointercapture', this.onLost);
			} catch {
				// The pointer is gone already: its pointerup or pointercancel ends the drag.
			}
		}
		// The row or column is selected as a range of cells, as Obsidian selects it, and a finger's as its first cell: an
		// open cell closes first.
		this.whole = event.pointerType !== 'touch';
		if (this.whole) view.scrollDOM.addClass(PRESSING_CLASS);
		if (this.whole) selectWhole(view, table, kind, this.origin);
		else selectAt(view, { table: () => table, cell: kind === 'row' ? { row: cell.row, column: 0 } : { row: 0, column: cell.column } });
		this.frame = this.win.requestAnimationFrame(this.tick);
	}

	private readonly pointerId: number;
	private captured: HTMLElement | null = null;
	/** Whether the press selected its row or column as a range: a mouse's or a pen's. */
	private readonly whole: boolean;

	private readonly onLost = (event: PointerEvent) => {
		if (event.pointerId === this.pointerId) this.cancel();
	};

	private readonly onMove = (event: PointerEvent) => {
		if (event.pointerId !== this.pointerId) return;
		this.x = event.clientX;
		this.y = event.clientY;
		if (!this.started && Math.hypot(this.x - this.startX, this.y - this.startY) >= DRAG_START) this.begin();
	};

	private readonly onUp = (event: PointerEvent) => {
		if (event.pointerId !== this.pointerId) return;
		const { started, land, origin, kind, table, view } = this;
		const changed = view.state.doc !== this.doc;
		this.end();
		// A drag's release can land on another element than the press, and the browser's click then goes to the block,
		// which would select the table whole: the dragged row or column stays selected instead.
		if (started) swallowClick(this.win);
		if (changed) return;
		if (!started) {
			// A click leaves the row or column selected; a finger's tap shows the handle's menu.
			if (!this.whole) gripMenu(view, { table: () => table, cell: this.cell }, kind, event);
			return;
		}
		if (land && land.index !== origin) moveTo(view, table, kind, origin, land.index, this.whole);
	};

	private readonly onCancel = (event: PointerEvent) => {
		if (event.pointerId === this.pointerId) this.cancel();
	};

	private readonly onKey = (event: KeyboardEvent) => {
		if (event.key !== 'Escape') return;
		event.preventDefault();
		event.stopPropagation();
		this.cancel();
	};

	/**
	 * A menu during the press ends it, as in Obsidian's drags: a long press on a phone, which Obsidian turns into a
	 * right-click, shows the handle's menu, and letting go then shows no second one.
	 */
	private readonly onMenu = () => {
		this.end();
	};

	/** The pointer moved far enough: from now on it's a drag. Obsidian's class hides the other handles. */
	private begin(): void {
		this.started = true;
		this.table.setDragging(true);
		this.copy = this.grip.cloneNode(true) as HTMLElement;
		this.copy.removeClass(PRESSED_CLASS);
		this.copy.addClass(DRAGGED_CLASS);
		this.copy.style.setProperty(this.kind === 'row' ? 'height' : 'width', `${this.length}px`);
	}

	private readonly tick = (time: number) => {
		this.frame = this.win.requestAnimationFrame(this.tick);
		// A change to the note from anywhere else, Sync or a second pane say, cancels the drag: its rows aren't the ones
		// the pointer is over any more.
		if (this.view.state.doc !== this.doc || !this.view.dom.isConnected) {
			this.cancel();
			return;
		}
		const dt = this.last ? time - this.last : 16;
		this.last = time;
		if (!this.started) return;
		if (profile.on) profile.frames++;
		timed('drag', () => {
			if (this.kind === 'row') this.placeRow(dt);
			else this.placeColumn(dt);
		});
	};

	/**
	 * Near the pane's top or bottom the note scrolls; the landing row, the line on its edge, and the handle's copy at
	 * the pointer, kept within the table. Everything is read before anything is written, so the frame forces no layout of
	 * its own: the places are read before the note scrolls, and what's placed in the note moves with it.
	 */
	private placeRow(dt: number): void {
		const scroller = this.view.scrollDOM;
		const layout = this.table.rowLayout(this.y);
		if (!layout) return;
		const area = this.table.lineArea(this.y);
		const origin = area && originOf(scroller);
		const middle = this.y - this.offset;
		// On the pinned rows deep in the table, the handle lands nowhere, and the note scrolls up until they're in their own
		// place at the table's top (BMT-183).
		const pinned = !!area && onPinned(area, 'row', middle);
		const { dy: edgeDy } = edgeScroll(scroller.getBoundingClientRect(), this.x, this.y, dt, this.win.devicePixelRatio || 1);
		const dy = pinned ? Math.min(edgeDy, pinnedScroll(area, 'row', middle, dt)) : edgeDy;
		const from = scroller.scrollTop;
		const scroll = dy ? Math.max(0, Math.min(scroller.scrollHeight - scroller.clientHeight, from + dy)) - from : 0;
		// Where the table's top will be once the note has scrolled.
		const top = layout.top - scroll;
		const land = pinned ? null : this.table.rowAtHeight(Math.max(0, Math.min(layout.height, middle - top)));
		this.land = land;
		const edge = land ? targetEdge(land, this.origin) : null;
		// Over what pins, the line's place in the layer, kept to the pinned rows' bottom: on the screen, the edge is where it
		// will be once the note has scrolled; in the note's content, that less the scroll still to come.
		const span = area && edge !== null ? rowLine(area, layout.top + edge - scroll) : null;
		const over = span && origin && { left: span.left - area.inner.left, top: span.y + scroll - origin.top, width: span.right - span.left };
		const wrapper = area || edge === null ? null : this.table.wrapperAt(layout.top + edge);
		const line = wrapper && { left: 0, top: layout.top + edge! - wrapper.getBoundingClientRect().top, width: wrapper.querySelector('table')?.offsetWidth ?? 0 };
		// The copy goes in the first cell of the row under its bottom edge, which is in the page, being on the screen, where
		// that cell is drawn on top: in a table with a frozen column, the strip's copy of it, which lies over the real row and
		// hid a copy there (BMT-188). On the pinned rows, the first cell of the pinned row under its top edge, which the note's
		// scroll doesn't move, since a pinned row is drawn over those pinned below it, the header over the rest (BMT-183): in
		// one under its bottom edge, the header covered the copy's top as the table's top came back.
		const handle = rowHandle(layout.height, middle - top, this.length);
		const copyTop = top + handle.top;
		const onRows = area?.rows && copyTop < area.rows.bottom ? this.pinnedRow(area.frozen.rows, copyTop + 0.5) : null;
		const host = onRows?.cell ?? this.table.drawnCell({ row: this.table.rowAtHeight(handle.hostAt).index, column: 0 });
		const hostTop = onRows ? onRows.top : host ? host.getBoundingClientRect().top + host.clientTop - scroll : 0;
		if (scroll) scroller.scrollTop = from + scroll;
		this.placeLines(wrapper && line ? [wrapper] : [], () => line!);
		this.placeLayer(area, origin, over);
		this.placeCopy(host, () => ({ top: copyTop - hostTop }));
	}

	/**
	 * Near the table's sides the table moves sideways; the landing column, the line on its edge in each block in the
	 * page, and the handle's copy at the pointer.
	 */
	private placeColumn(dt: number): void {
		const box = this.table.sidewaysBox();
		// Read before the table moves, so the table's place and its move agree.
		const area = this.table.lineArea(this.y);
		const origin = area && originOf(this.view.scrollDOM);
		const middle = this.x - this.offset;
		// On the frozen columns with the table moved sideways, the handle lands nowhere, and the table slides back until
		// they're in their own place at its start (BMT-183).
		const pinned = !!area && onPinned(area, 'column', middle);
		const { dx: edgeDx } = box ? edgeScroll(box, this.x, this.y, dt, this.win.devicePixelRatio || 1) : { dx: 0 };
		const back = pinned ? pinnedScroll(area, 'column', middle, dt) : 0;
		const dx = back < 0 ? Math.min(edgeDx, back) : back > 0 ? Math.max(edgeDx, back) : edgeDx;
		if (dx) this.table.scrollSideways(dx);
		const layout = this.table.columnLayout();
		if (!layout) return;
		const land = pinned ? null : landing(layout.columns, middle - layout.left, layout.width);
		this.land = land;
		// Toward the table's first column, the line is on the landing column's start edge, its left or, in a table that
		// runs right to left, its right; else on its end edge.
		const rtl = this.table.rtl;
		const x = !land || land.index === this.origin ? null : land.index < this.origin === !rtl ? land.start : land.end;
		// Over what pins, from the table's start as laid out, in the part of the layer that moves with the table, kept to
		// the strip's edge.
		const span = area && x !== null ? columnLine(area, layout.left + x) : null;
		const over = span && origin && { left: span.x - layout.left, top: span.top - origin.top, height: span.bottom - span.top };
		const left = Math.max(layout.left, Math.min(layout.left + layout.width - this.length, middle - this.length / 2));
		// The copy goes in the pressed handle's header cell, or on the frozen columns, which lie over the other columns at
		// the table's start too, in the frozen header cell nearest it, as drawn on top (BMT-183).
		const strip = area?.strip ?? null;
		const onStrip = strip !== null && (rtl ? left + this.length > strip : left < strip) ? this.frozenHeader(area!.frozen.columns, left + this.length / 2) : null;
		const pressed = this.grip.isConnected ? this.grip.parentElement : null;
		const host = onStrip?.cell ?? pressed ?? this.table.cellElement({ row: 0, column: this.origin });
		const hostLeft = onStrip ? onStrip.left : host ? host.getBoundingClientRect().left + host.clientLeft : 0;
		this.placeLayer(area, origin, over);
		this.placeLines(x === null || area ? [] : this.table.wrappers(), (wrapper) => {
			const table = wrapper.querySelector('table');
			return { left: (table?.offsetLeft ?? 0) + x!, top: table?.offsetTop ?? 0, height: table?.offsetHeight ?? 0 };
		});
		this.placeCopy(host, () => ({ left: left - hostLeft }));
	}

	/** The first cell, as drawn on top, of the pinned row at `y` on the screen, kept within the pinned rows, and its top. */
	private pinnedRow(rows: number, y: number): { cell: HTMLTableCellElement; top: number } | null {
		let found: { cell: HTMLTableCellElement; top: number } | null = null;
		for (let row = 0; row < rows; row++) {
			const cell = this.table.drawnCell({ row, column: 0 });
			if (!cell) continue;
			const top = cell.getBoundingClientRect().top;
			if (!found || top <= y) found = { cell, top: top + cell.clientTop };
		}
		return found;
	}

	/** The header cell, as drawn on top, of the frozen column nearest `x` on the screen, and its left. */
	private frozenHeader(columns: number, x: number): { cell: HTMLTableCellElement; left: number } | null {
		let found: { cell: HTMLTableCellElement; left: number } | null = null;
		let away = Infinity;
		for (let column = 0; column < columns; column++) {
			const cell = this.table.drawnCell({ row: 0, column });
			if (!cell) continue;
			const rect = cell.getBoundingClientRect();
			const gap = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
			if (gap < away) {
				found = { cell, left: rect.left + cell.clientLeft };
				away = gap;
			}
		}
		return found;
	}

	/** Obsidian's blue line, in each block's box that shows it: `place` gives where, in that box. */
	private placeLines(wrappers: (HTMLElement | null)[], place: (wrapper: HTMLElement) => { left: number; top: number; width?: number; height?: number }): void {
		const hosts = wrappers.filter((wrapper): wrapper is HTMLElement => !!wrapper);
		while (this.lines.length > hosts.length) this.lines.pop()!.remove();
		hosts.forEach((wrapper, i) => {
			let line = this.lines[i];
			if (!line) {
				line = createDiv(`table-drag-target mod-${this.kind === 'row' ? 'row' : 'col'}`);
				this.lines.push(line);
			}
			if (line.parentElement !== wrapper) wrapper.appendChild(line);
			const { left, top, width, height } = place(wrapper);
			line.style.left = `${left}px`;
			line.style.top = `${top}px`;
			if (width !== undefined) line.style.width = `${width}px`;
			if (height !== undefined) line.style.height = `${height}px`;
		});
	}

	/** The line over what pins, where `place` says in its layer, or none; and no layer where nothing pins. */
	private placeLayer(area: LineArea | null, origin: Origin | null, place: { left: number; top: number; width?: number; height?: number } | null): void {
		if (!area || !origin) {
			this.layer?.remove();
			this.layer = null;
			return;
		}
		this.layer ??= new Layer(this.view.scrollDOM, this.kind);
		this.layer.place(area, origin, this.table.sliding(), place);
	}

	private placeCopy(host: HTMLElement | null, place: (host: HTMLElement) => { top?: number; left?: number }): void {
		const copy = this.copy;
		if (!copy) return;
		if (!host?.isConnected) {
			copy.remove();
			return;
		}
		if (copy.parentElement !== host) host.appendChild(copy);
		const { top, left } = place(host);
		if (top !== undefined) copy.style.top = `${top}px`;
		if (left !== undefined) copy.style.left = `${left}px`;
	}

	cancel(): void {
		this.end();
	}

	private end(): void {
		if (this.done) return;
		this.done = true;
		if (current === this) current = null;
		this.grip.removeClass(PRESSED_CLASS);
		this.view.scrollDOM.removeClass(PRESSING_CLASS);
		this.win.cancelAnimationFrame(this.frame);
		this.win.removeEventListener('pointermove', this.onMove, true);
		this.win.removeEventListener('pointerup', this.onUp, true);
		this.win.removeEventListener('pointercancel', this.onCancel, true);
		this.win.removeEventListener('keydown', this.onKey, true);
		this.win.removeEventListener('contextmenu', this.onMenu, true);
		const captured = this.captured;
		this.captured = null;
		if (captured) {
			captured.removeEventListener('lostpointercapture', this.onLost);
			if (captured.hasPointerCapture(this.pointerId)) captured.releasePointerCapture(this.pointerId);
		}
		this.copy?.remove();
		this.copy = null;
		for (const line of this.lines) line.remove();
		this.lines.length = 0;
		this.layer?.remove();
		this.layer = null;
		if (this.started) this.table.setDragging(false);
	}
}

/** Whether a handle is being dragged, for the check script. */
export function dragging(): boolean {
	return !!current;
}
