import { redo, undo } from '@codemirror/commands';
import { type EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { type App, Platform, Scope, setIcon } from 'obsidian';
import { cellSelection } from '../editor/cells';
import { composes, sameCell, tab } from '../editor/decide';
import { selectAt } from '../editor/freeze-commands';
import { type OpenList, openLists, ownTables, viewLayout } from '../editor/layout';
import { afterPick, type Choice, type Choices, choicesOf, pillsOf, type SelectList, splitValues, withValues } from '../editor/select-mark';
import type { Cell } from '../editor/table-text';
import { cellPlace } from './cell-write';
import { domOf } from './dom';
import { BUTTONS, GRIPS } from './grips';
import type { Click, Model } from './model';
import { makePill } from './pills';
import { writePick } from './table-commands';

/**
 * The list of a select column's values under one of its cells (BMT-208), which opens where an ordinary cell would open
 * for editing: Enter, a click on the selected cell, a double-click, or typing, whose key goes in the list's filter. A
 * pick writes the cell; in a multi-select column the list stays open, with the cell's values at its top. Typed text that
 * isn't on the list can be added to it, the cell and the header cell written in one step of Undo.
 *
 * The cell stays selected, and isn't open: the list is a box of its own in the window's body, with Obsidian's classes for
 * its suggestion lists, so its look and a theme's land on it, and its filter has the keyboard. It reads the cell and its
 * column's list from the note whenever the note changes. It closes as soon as its cell isn't the selected cell any more,
 * the column isn't a list, its row moved under it, the cell scrolls out of view, or the keyboard or a press goes
 * elsewhere, and with the note's editor.
 */

const CLASS = 'selectable-tables-list';
const SELECTED = 'is-selected';
/** Until it has its place by its cell, unseen, though its filter can have the keyboard already (styles.css). */
const WAITING = 'is-waiting';
/** Space between the cell and its list, and between the list and the window's edge, in px. */
const GAP = 4;
const MARGIN = 8;
/** The list's tallest, as Obsidian's suggestion lists, and its narrowest, in px. */
const TALLEST = 300;
const NARROWEST = 200;
/** How many measures the list waits for its cell to be drawn and in view, before it gives up. */
const WAITS = 60;

/** For each list's elements to point at each other, for a screen reader. */
let made = 0;

/** What the list shows, read from the note. */
interface Now {
	list: SelectList;
	/** The header cell's Markdown, holding the list, and the cell's. */
	header: string;
	source: string;
	values: string[];
}

/** Where the list goes: its cell on the screen, and the window's size; or why it has no place: its cell's row isn't drawn, or is out of view. */
type Place = Spot | 'undrawn' | 'unseen';
interface Spot {
	cell: DOMRect;
	rtl: boolean;
	width: number;
	height: number;
}

class ValueList implements OpenList {
	private readonly dom: HTMLDivElement;
	private readonly values: HTMLDivElement;
	private readonly input: HTMLInputElement;
	private readonly box: HTMLDivElement;
	private readonly scope: Scope;
	private readonly page: Document;
	private readonly id = `selectable-tables-list-${++made}`;
	/** Takes off what the list listens to outside its own box. */
	private readonly unhook: (() => void)[] = [];
	private now: Now;
	private choices: Choices = { items: [], at: -1 };
	/** The value an arrow key, the pointer or a pick chose, until something is typed. */
	private chosen: string | null = null;
	/** Where the cell's line starts, moved along with the note's changes: another place means another row is there now. */
	private line: number;
	private closed = false;
	private placed = false;
	private above = false;
	private waits = 0;

	constructor(
		private readonly app: App,
		private readonly view: EditorView,
		private readonly model: Model,
		private readonly cell: Cell,
		now: Now & { line: number },
		focus: boolean,
	) {
		this.now = now;
		this.line = now.line;
		this.page = view.dom.ownerDocument;
		this.dom = this.page.body.createDiv({ cls: ['suggestion-container', CLASS, WAITING] });
		const top = this.dom.createDiv(`${CLASS}-top`);
		this.values = top.createDiv(`${CLASS}-values`);
		this.input = top.createEl('input', {
			type: 'text',
			cls: `${CLASS}-filter`,
			placeholder: 'Find or add a value',
			attr: { role: 'combobox', 'aria-label': 'Find or add a value', 'aria-expanded': 'true', 'aria-autocomplete': 'list', 'aria-controls': this.id, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' },
		});
		this.box = this.dom.createDiv({ cls: 'suggestion', attr: { id: this.id, role: 'listbox', 'aria-multiselectable': String(now.list.kind === 'multiselect') } });
		// The current key scope while the list is open, as a suggestion list's is: the app's hotkeys run, the note's don't.
		this.scope = new Scope(app.scope);
		openLists.set(view, this);
		this.listen();
		this.render();
		this.put(this.spot());
		if (focus) this.focus();
		app.keymap.pushScope(this.scope);
	}

	/** Whether this is the list of a cell. */
	isOf(model: Model, cell: Cell): boolean {
		return this.model === model && sameCell(this.cell, cell);
	}

	get hasFocus(): boolean {
		return this.page.activeElement === this.input;
	}

	focus(): void {
		this.input.focus({ preventScroll: true });
	}

	type(text: string): void {
		this.input.value += text;
		this.typed();
	}

	private typed(): void {
		this.chosen = null;
		this.render();
	}

	private listen(): void {
		const { input, dom, page } = this;
		input.addEventListener('input', () => this.typed());
		input.addEventListener('keydown', (event) => this.onKey(event));
		// A press in the list keeps the keyboard where it is: in its filter, or, after a tap, nowhere.
		dom.addEventListener('mousedown', (event) => {
			if (event.target !== input) event.preventDefault();
		});
		dom.addEventListener('focusout', (event) => {
			const to = event.relatedTarget as Node | null;
			if (to && !dom.contains(to)) this.close();
		});
		const win = page.defaultView ?? window;
		// A press anywhere else closes it. One on its own cell is the cell's click to answer (`openValueList`).
		const press = (event: PointerEvent) => {
			const target = event.target as Element;
			if (dom.contains(target)) return;
			const at = event.button === 0 && !target.closest(`${GRIPS}, ${BUTTONS}`) ? this.view.state.facet(ownTables)?.cellAt(this.view, target) : null;
			if (!at || at.table()?.from !== this.model.from || !sameCell(at.cell, this.cell)) this.close(true);
		};
		const move = (event: Event) => {
			if (!dom.contains(event.target as Node)) this.place();
		};
		win.addEventListener('pointerdown', press, true);
		win.addEventListener('scroll', move, true);
		win.addEventListener('resize', move);
		win.visualViewport?.addEventListener('resize', move);
		this.unhook.push(() => {
			win.removeEventListener('pointerdown', press, true);
			win.removeEventListener('scroll', move, true);
			win.removeEventListener('resize', move);
			win.visualViewport?.removeEventListener('resize', move);
		});
	}

	/** Closes the list. The keyboard goes to the note with `back`, if the list had it, so the keys act on the cell again. */
	close(back = false): void {
		if (this.closed) return;
		this.closed = true;
		this.unhook.forEach((each) => each());
		this.app.keymap.popScope(this.scope);
		if (openLists.get(this.view) === this) openLists.delete(this.view);
		if (back && this.dom.contains(this.page.activeElement)) this.view.focus();
		this.dom.detach();
	}

	// The note -----------------------------------------------------------------------------------------------------------

	/** The selected cell changed, or was drawn again: the list closes, once the change is over, unless its cell is still it. */
	check(): void {
		queueMicrotask(() => {
			if (this.closed) return;
			const cells = this.view.plugin(cellSelection);
			if (cells?.selected && !cells.anchor && sameCell(cells.selected, this.cell)) this.place();
			else this.close(true);
		});
	}

	/** The note's editor updated: the list is read again after a change to the text, and follows its cell. */
	updated(update: ViewUpdate): void {
		if (update.docChanged) {
			this.line = update.changes.mapPos(this.line, 1);
			queueMicrotask(() => {
				if (this.closed) return;
				const now = readNow(this.view, this.model, this.cell);
				if (!now || now.line !== this.line) {
					this.close(true);
					return;
				}
				this.now = now;
				this.render();
			});
		}
		if (update.docChanged || update.geometryChanged) this.place();
	}

	// What it shows -----------------------------------------------------------------------------------------------------

	/** Draws the cell's values at the top of a multi-select list, and the values the typed text leaves. */
	private render(): void {
		const { list, header, source, values } = this.now;
		const dom = domOf(this.page);
		this.values.empty();
		if (list.kind === 'multiselect') {
			for (const { text, color } of pillsOf(list, source)) {
				const pill = makePill(dom, { text, color });
				this.values.append(pill);
				const remove = pill.createSpan({ cls: 'multi-select-pill-remove-button', attr: { 'aria-label': `Remove ${text}` } });
				setIcon(remove, 'lucide-x');
				remove.addEventListener('click', () => this.write(values.filter((each) => each !== text)));
			}
		}
		this.choices = choicesOf(header, values, this.input.value);
		this.box.empty();
		this.choices.items.forEach((choice, index) => {
			const item = this.box.createDiv({ cls: ['suggestion-item', 'mod-complex'], attr: { id: `${this.id}-${index}`, role: 'option', 'aria-selected': String(choice.on) } });
			const content = item.createDiv('suggestion-content');
			if (choice.header === null) content.append(makePill(dom, { text: choice.value, color: choice.color }));
			else content.setText(`Add "${choice.value}"`);
			if (choice.on) setIcon(item.createDiv('suggestion-aux').createSpan('suggestion-flair'), 'lucide-check');
			// Only a pointer that moves picks out a value: one the list opened under doesn't take the keys' place.
			item.addEventListener('mousemove', () => this.moveTo(index));
			item.addEventListener('click', () => this.pick(choice));
		});
		if (!this.choices.items.length) this.box.createDiv({ cls: 'suggestion-empty', text: this.input.value.trim() ? 'No matches' : 'Type a value to add it' });
		const again = this.chosen === null ? -1 : this.choices.items.findIndex(({ value }) => value === this.chosen);
		this.mark(again < 0 ? this.choices.at : again);
		// Fewer values make it shorter, and one over its cell stays against it.
		this.place();
	}

	/** An arrow key, the pointer or a pick chose a value: it stays the one Enter picks until something is typed. */
	private moveTo(index: number): void {
		this.chosen = this.choices.items[index]?.value ?? null;
		this.mark(index);
	}

	/** Marks the value Enter picks, or none with -1, and brings it into the list's view. */
	private mark(index: number): void {
		const was = this.box.children[this.choices.at];
		const item = this.box.children[index];
		if (was !== item) was?.removeClass(SELECTED);
		this.choices.at = index;
		if (index < 0 || !item) {
			this.input.removeAttribute('aria-activedescendant');
			return;
		}
		item.addClass(SELECTED);
		this.input.setAttribute('aria-activedescendant', item.id);
		const { top, bottom } = item.getBoundingClientRect();
		const box = this.box.getBoundingClientRect();
		if (top < box.top) this.box.scrollTop -= box.top - top;
		else if (bottom > box.bottom) this.box.scrollTop += bottom - box.bottom;
	}

	// Its keys ----------------------------------------------------------------------------------------------------------

	private onKey(event: KeyboardEvent): void {
		if (event.isComposing || composes(event)) return;
		const { items, at } = this.choices;
		const typed = this.input.value;
		const done = () => {
			event.preventDefault();
			event.stopPropagation();
		};
		if (event.metaKey || event.ctrlKey || event.altKey) {
			// Undo and Redo are the note's, as in an open cell, unless there's typed text to take back.
			const mod = Platform.isMacOS ? event.metaKey : event.ctrlKey;
			const key = event.key.toLowerCase();
			if (!mod || event.altKey || typed || (key !== 'z' && key !== 'y')) return;
			done();
			if (key === 'y' || event.shiftKey) redo(this.view);
			else undo(this.view);
			return;
		}
		switch (event.key) {
			case 'ArrowDown':
			case 'ArrowUp': {
				done();
				if (!items.length) return;
				const step = event.key === 'ArrowDown' ? at + 1 : at < 0 ? items.length - 1 : at - 1;
				this.moveTo((step + items.length) % items.length);
				return;
			}
			case 'Enter':
				done();
				// The repeats of the Enter that opened the list, held down, pick nothing.
				if (event.repeat) return;
				if (items[at]) this.pick(items[at]);
				else if (!typed.trim()) this.close(true);
				return;
			case 'Tab':
				done();
				this.leave(!event.shiftKey);
				return;
			case 'Backspace':
				if (typed || event.repeat || this.now.list.kind !== 'multiselect' || !this.now.values.length) return;
				done();
				this.write(this.now.values.slice(0, -1));
				return;
			case 'Escape':
				done();
				this.close(true);
				return;
		}
	}

	/** Tab: the value the typed text came to is picked, if there's typed text, and the next cell is selected, or the one before. */
	private leave(forward: boolean): void {
		const { view } = this;
		const cells = view.plugin(cellSelection);
		const choice = this.input.value.trim() ? this.choices.items[this.choices.at] : undefined;
		const next = cells && tab({ state: view.state, layout: viewLayout(view), cells }, forward);
		this.close(true);
		if (next?.type !== 'cell') return;
		if (choice && !choice.on) this.pick(choice, next.cell);
		else cells?.select(next.cell, next.toward);
	}

	// Writing -----------------------------------------------------------------------------------------------------------

	/** Picks a value: a single-select list closes, and a multi-select one stays, with nothing typed. `to` is selected after. */
	private pick(choice: Choice, to?: Cell): void {
		const { list, values } = this.now;
		if (list.kind === 'select') this.close(true);
		this.write(afterPick(list.kind, values, choice), choice.header, to);
		if (this.closed) return;
		this.input.value = '';
		// The keys go on from the value picked.
		this.chosen = choice.value;
		this.render();
	}

	/** Writes the cell's values, and the header cell's new text when one was added to the list. */
	private write(values: readonly string[], header: string | null = null, to = this.cell): void {
		const { now, view, model, cell } = this;
		if (model.view !== view) return;
		writePick(view, model, model, cell, { text: withValues(now.source, values), header, to });
	}

	// Its place ---------------------------------------------------------------------------------------------------------

	/** Places the list by its cell at the next measure. */
	private place(): void {
		if (this.closed) return;
		this.view.requestMeasure({ key: this, read: () => this.spot(), write: (spot) => this.put(spot) });
	}

	/** Where the list's cell is on the screen now. */
	private spot(): Place {
		const cell = this.model.drawnCell(this.cell)?.getBoundingClientRect();
		if (!cell?.width) return 'undrawn';
		const pane = this.view.scrollDOM.getBoundingClientRect();
		if (cell.bottom <= pane.top || cell.top >= pane.bottom || cell.right <= pane.left || cell.left >= pane.right) return 'unseen';
		const win = this.page.defaultView ?? window;
		return { cell, rtl: this.model.rtl, width: win.innerWidth, height: win.visualViewport?.height ?? win.innerHeight };
	}

	/** Puts the list under its cell, or over it where there's more room. A list whose cell has gone out of view closes. */
	private put(spot: Place): void {
		if (this.closed) return;
		if (spot === 'undrawn' || spot === 'unseen') {
			// Until it's first placed, its cell may still be coming into view; after an edit, its row is drawn at the next measure.
			if (this.waits++ >= WAITS || (this.placed && spot === 'unseen')) this.close(true);
			else this.place();
			return;
		}
		this.waits = 0;
		const { cell, rtl, width, height } = spot;
		const below = height - cell.bottom - GAP - MARGIN;
		const above = cell.top - GAP - MARGIN;
		this.dom.setCssStyles({ minWidth: `${Math.min(Math.max(cell.width, NARROWEST), width - 2 * MARGIN)}px`, maxHeight: `${TALLEST}px` });
		const tall = this.dom.offsetHeight;
		// It stays on its side while it fits there.
		if (tall > (this.above ? above : below) && (this.above ? below > above : above > below)) this.above = !this.above;
		const room = this.above ? above : below;
		const wide = this.dom.offsetWidth;
		const left = Math.max(MARGIN, Math.min(width - wide - MARGIN, rtl ? cell.right - wide : cell.left));
		this.dom.setCssStyles({
			left: `${left}px`,
			top: this.above ? `${cell.top - GAP - Math.min(tall, room)}px` : `${cell.bottom + GAP}px`,
			maxHeight: `${Math.max(0, Math.min(TALLEST, room))}px`,
		});
		this.placed = true;
		this.dom.removeClass(WAITING);
	}
}

/** What the list of a cell shows, and where the cell's line starts, or null when its column isn't a list, or it's gone. */
function readNow(view: EditorView, model: Model, cell: Cell): (Now & { line: number }) | null {
	const list = model.view === view ? model.listAt(cell) : null;
	if (!list) return null;
	const { doc } = view.state;
	const head = cellPlace(doc, model, { row: 0, column: cell.column });
	const place = cellPlace(doc, model, cell);
	if (!head || !place) return null;
	return { list, header: head.source, source: place.source, values: splitValues(place.source), line: place.line.from };
}

/**
 * Opens the list of a select column's cell, in place of opening the cell, which is selected first if it isn't, with any
 * open cell closed. A click on the cell of the list that's open closes it, and the rest of a double-click leaves it. Says
 * whether the cell has a list: an ordinary cell, and any header cell, opens for editing.
 *
 * After a tap on a phone or a tablet the filter waits for a tap of its own, so the keyboard doesn't cover the list.
 */
export function openValueList(app: App, model: Model, cell: Cell, at: Click | 'replace' | null, focus: boolean): boolean {
	const { view } = model;
	if (!view || !model.listAt(cell)) return false;
	const click = at !== null && at !== 'replace' ? at : null;
	const open = openLists.get(view);
	if (open instanceof ValueList && open.isOf(model, cell)) {
		if (click && click.count < 2) open.close(true);
		else if (focus && !click) open.focus();
		return true;
	}
	open?.close();
	const cells = view.plugin(cellSelection);
	if (cells?.selected && !cells.anchor && sameCell(cells.selected, cell)) cells.select(cell);
	else if (!selectAt(view, { table: () => ({ from: model.from, to: model.to }), cell })) return false;
	const now = readNow(view, model, cell);
	if (now) new ValueList(app, view, model, cell, now, focus && !(click && Platform.isMobile));
	return true;
}

/** For each note's editor: its open list hears of the note's changes, and closes with the editor. */
export const valueLists = ViewPlugin.define((view) => ({
	update: (update) => openLists.get(view)?.updated(update),
	destroy: () => openLists.get(view)?.close(),
}));
