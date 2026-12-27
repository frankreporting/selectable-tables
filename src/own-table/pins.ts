import type { EditorView } from '@codemirror/view';
import { CELL_CLASS, HOLDS_CELL_CLASS } from '../editor/cells';
import type { Bounds } from '../editor/decide';
import { canFreeze } from '../editor/freeze';
import { type Freeze, freezeOf } from '../editor/freeze-mark';
import type { Cell } from '../editor/table-text';
import { type Paint, readPaint } from '../editor/theme-paint';
import { EMPTY_EVEN, EMPTY_ODD } from './empty-rows';
import { fillBars, showsBars } from './bars';
import { SLIDE_VARIABLE, SLIDES_CLASS, TIMELINE_VARIABLE, usesBars } from './bar';
import { MOVING_GRIP_CLASS } from './grips';
import { Header, type HeadPlace } from './header';
import { type LineMatch, paintMatches } from './matches';
import { carryRange, frozenIn, pinsFit, railOf, stickyTops, stripWidth } from './pin-sums';
import { timed } from './profile';
import { cellsOf } from './shape';
import { paintRange, RANGE_CLASSES } from './range';

/**
 * Frozen rows and columns in the plugin's table, on a computer (STA-91). On a computer no box scrolls the table
 * sideways: its blocks follow a scrollbar of the plugin's own by a transform (bar.ts), so rows stick to the note
 * with plain `position: sticky`, where the scroll runs, and nothing here runs as the note moves.
 *
 * - A table of one block pins its real rows: the header and the frozen rows under it stick.
 * - A table of more blocks draws a copy of the frozen rows once, as one header outside its blocks (header.ts), which
 *   sticks while the table crosses the pane's top: a scroll that outruns a block can't take it along (BMT-168).
 * - Frozen columns are a strip beside the table, one per block, which doesn't take the table's sideways move: a copy
 *   of the frozen columns' cells for the rows drawn, each row as tall as the real row. Where frozen rows and columns
 *   meet, a corner stays put both ways.
 *
 * What's copied is drawn again whenever the real rows change. Phones and tablets keep a box that scrolls the table
 * sideways, so nothing pins there, and nor on a device without scroll-driven animations (`canFreeze`).
 *
 * An open cell of the frozen rows has its editor in the real row, in the first block. In a table of more blocks that
 * row is carried down with the note while its cell is open, by an animation on the note's scroll, so it lies where the
 * header pins, over every block, and the header's copy of it hides (STA-93).
 *
 * A soft shadow, with a line, lies under the pinned rows and beside the frozen columns while cells pass under them
 * (STA-41). Each fades by an opacity animation on a timeline the scroll drives, so nothing runs as the note or the
 * table moves: the rows' on a view timeline as tall as the table, the columns' on the table's scrollbar. The rows'
 * rides the one header's rail under its copy, and a table of one block gets a rail for it alone.
 */

/** On a block while its table pins anything: styles.css paints what pins, with the theme's colors. */
export const PINS_CLASS = 'selectable-tables-pins';
/** On a block while its table's rows pin. */
const PIN_ROWS_CLASS = 'selectable-tables-pin-rows';
/** On a block of a table drawn as one block. */
const SINGLE_CLASS = 'selectable-tables-single';
/** On a real frozen row of a table of one block, and on its copy in the strip: it sticks. */
const PINNED_ROW_CLASS = 'selectable-tables-pinned-row';
const STRIP_CLASS = 'selectable-tables-strip';
/**
 * On the strip of a block after a long table's first: its cover beside it starts at its own top (styles.css), not above,
 * where it lay over the last row of the block before and cut that row's handle short (BMT-188).
 */
const STRIP_FOLLOWS_CLASS = 'selectable-tables-strip-follows';
const RAIL_CLASS = 'selectable-tables-rail';
const COPY_CLASS = 'selectable-tables-copy';
const SLIDER_CLASS = 'selectable-tables-copy-slides';
const CORNER_CLASS = 'selectable-tables-corner';
/** A hidden cell at the end of each copied row, so a theme's rules for a row's last cell don't land on a frozen one. */
const FILLER_CLASS = 'selectable-tables-filler';
/** On a copied row: the table's row it copies, 0 being the header, so a press on it reaches the real cell. */
export const ROW_ATTRIBUTE = 'data-selectable-tables-row';
/**
 * On the editor: how far above the scroller's content box rows pin, so they pin a grip's height below the pane's top,
 * leaving a band above the pinned header for its column grips (STA-116).
 */
const PIN_VARIABLE = '--selectable-tables-own-pin';
/** On the editor: how tall that band is, Obsidian's `--table-drag-handle-size` in device pixels, for styles.css. */
const BAND_VARIABLE = '--selectable-tables-band';
/** As model.ts names them: rows that stand in for others, and hidden rows that only count for a theme's rules. */
const SPACER_CLASS = 'selectable-tables-spacer';
const PARITY_CLASS = 'selectable-tables-parity';
/** An open cell's drawn text, hidden while its editor shows (open-cell.ts). */
const OPEN_TEXT_CLASS = 'selectable-tables-open-text';
/** Find's marks on a cell (matches.ts). */
const MATCH_CLASSES = ['selectable-tables-match-cell', 'selectable-tables-flash-cell'];
/**
 * On the frozen cells of the open cell's row, and on that row, while the open cell is in a frozen column: they take
 * the opposite of the table's sideways move, so they stay where the strip is, and the row's copy in the strip hides.
 */
const LIFTED_CLASS = 'selectable-tables-lifted';
const LIFTED_ROW_CLASS = 'selectable-tables-lifted-row';
/** On a copy hidden so the real cells under it show: the open cell's row in the strip, or in the one header. */
const HIDDEN_CLASS = 'selectable-tables-hidden-copy';
/**
 * A block's classes its stand-in in the header takes as they are: the selected table's, an open cell's, how borders are
 * drawn, and a drag's, which shows a dragged handle's copy and hides the others, the header's own included (BMT-188).
 */
const LOOK_CLASSES = ['is-selected', 'has-focus', 'is-dragging', 'selectable-tables-own-borders', SLIDES_CLASS];
/**
 * On the first block's table wrapper while its strip sits inside it, under the pinned rows, for an open cell in a frozen
 * row and a frozen column (`holdsCorner`).
 */
const HOLDS_STRIP_CLASS = 'selectable-tables-holds-strip';
/**
 * On the open cell's row while it's carried down with the note, in a table of more blocks (`carried`), and the scroll
 * offsets its animation runs between: it moves as far as the note scrolls between them.
 */
const CARRIED_CLASS = 'selectable-tables-carried';
const CARRY_FROM = '--selectable-tables-carry-from';
const CARRY_TO = '--selectable-tables-carry-to';
const CARRY_TRAVEL = '--selectable-tables-carry-travel';
/** On the first block while it carries a row: it draws above the later blocks, and lets the row out of its box. */
const CARRIES_CLASS = 'selectable-tables-carries';
/**
 * The shadow under the pinned rows (STA-41), in a rail's copy: a box that clips it, from the table's start where frozen
 * columns pin, since the box's padding beside them is outside the table, else from the block's edge, where the table
 * moved sideways passes; the shadow, which moves sideways with the table; and in it a box that fades in as the table's
 * top passes where rows pin, and out before the rows leave with the table's end. Between them it shows whole. A table
 * of one block has a rail for the shadow alone.
 */
const SHADE_CLIP_CLASS = 'selectable-tables-shade-clip';
const SHADE_CLASS = 'selectable-tables-shade';
const FADE_CLASS = 'selectable-tables-shade-fade';
const FADES_IN_CLASS = 'selectable-tables-fades-in';
const FADES_OUT_CLASS = 'selectable-tables-fades-out';
const SHADE_RAIL_CLASS = 'selectable-tables-shade-rail';
/** On a block while its rows pin: how tall they are together, for the shadow's place and its fade. */
const PINNED_VARIABLE = '--selectable-tables-pinned';

const NONE: Freeze = { rows: 0, columns: 0 };
/** Whether the browser can pin rows, read once. */
let freezes: boolean | undefined;
const px = (value: number) => `${Math.round(value * 64) / 64}px`;

/** A block of the table, as model.ts holds it. */
export interface PinBlock {
	readonly index: number;
	readonly dom: HTMLElement;
	readonly table: HTMLTableElement;
	readonly thead: HTMLTableSectionElement | null;
	readonly tbody: HTMLTableSectionElement;
}

/** What the pins need from the table. */
export interface PinHost {
	readonly view: EditorView | null;
	readonly pinBlocks: readonly (PinBlock | undefined)[];
	readonly blockCount: number;
	/** Body rows. */
	readonly count: number;
	readonly columns: number;
	/** The columns' widths as the blocks have them, and the table's width. */
	readonly appliedWidths: readonly number[];
	readonly tableWidth: string;
	readonly spacing: number;
	readonly startBorder: number;
	/** Whether the table moves sideways, by its scrollbar. */
	readonly slides: boolean;
	/** Each column's alignment, which the rows are drawn with, as one string. */
	readonly alignment: string;
	/** The header's line, then the first body rows' lines, `rows` of them. */
	lines(rows: number): string[];
	/** The header and some body rows, rendered as the table draws them, header first. */
	render(rows: string[]): HTMLTableRowElement[];
	release(tr: HTMLTableRowElement): void;
	/** The text a drawn row was drawn from. */
	textOf(tr: HTMLTableRowElement): string | undefined;
	/** A body row's Find matches and its line, -1 being the header, or null for none. */
	matchesOf(row: number): { line: string; matches: readonly LineMatch[] } | null;
	/** The body row a drawn row is, if any of the table's rows hold Find's matches; null otherwise. */
	matchedRow(tr: HTMLTableRowElement): number | null;
	/** A drawn body row's element, -1 being the header. */
	rowElement(row: number): HTMLTableRowElement | null;
	/** Where the table's last row ends on the screen, from the page, else from CodeMirror's heights; null unknown. */
	tableBottom(): number | null;
	/** A body row's height as the table holds it, measured or estimated, -1 being the header. */
	rowHeight(row: number): number;
	/** Has the table's place read again, on the measure its scrollbar takes, for the one header's track (header.ts). */
	place(): void;
	/** Has the one header's stand-in for a block hear presses as a block does (BMT-170). */
	wire(dom: HTMLElement, header: boolean): void;
}

/** A copied row in the strip, for a row of the block, and what it was copied from: its line, and its frozen cells. */
interface Mirror {
	tr: HTMLTableRowElement;
	text: string | undefined;
	cells: string | undefined;
	height: string;
}

/** A small table of copied cells: the strip, or a corner. */
interface Part {
	box: HTMLDivElement;
	table: HTMLTableElement;
	colgroup: HTMLTableColElement;
	thead: HTMLTableSectionElement;
	tbody: HTMLTableSectionElement;
	/** The columns' widths it's shaped for (`shape`). */
	applied: string;
	/** A corner's: the frozen rows' rendering its rows were copied from. One key for both had every measure draw the corner anew. */
	drawn: number;
}

/** Where a strip sits, in its block, and in the table's wrapper, from the last read; null inside where there's no wrapper. */
interface StripAt {
	start: number;
	top: number;
	inner: { start: number; top: number } | null;
}

/** A block's strip of frozen columns. */
interface Strip extends Part {
	mirrors: WeakMap<HTMLTableRowElement, Mirror>;
	real: WeakMap<HTMLTableRowElement, HTMLTableRowElement>;
	/** The frozen rows' rendering its copy of the header was made from, and how many columns its rows' copies have. */
	source: number;
	columns: number;
	at: StripAt | null;
}

/** The shadow under the pinned rows, the box that clips it, and its box that fades (`SHADE_CLASS`). */
interface Shade {
	clip: HTMLDivElement;
	shade: HTMLDivElement;
	fade: HTMLDivElement;
}

/** The one header's copy of the frozen rows, on its rail. */
type Rail = { box: HTMLDivElement; copy: HTMLDivElement; slider: HTMLDivElement; table: Part; corner: Part | null; source: number } & Shade;

/** What one block pins. */
interface Parts {
	strip: Strip | null;
	/** A table of one block's rail for the shadow alone: its real rows pin, so it has no copy. */
	shadeRail: ({ box: HTMLDivElement } & Shade) | null;
}

/** What placing the pins reads from the page. */
interface PinRead {
	pin: number;
	/** How far below the pane's top rows pin: the band left for the pinned header's column grips. */
	band: number;
	fit: { rows: boolean; columns: boolean };
	heights: number[];
	paint: Paint | null;
	blocks: {
		block: PinBlock;
		start: number;
		top: number;
		/** Where the table sits in its wrapper, for a strip inside it. */
		inner: StripAt['inner'];
		bottom: number;
		height: number;
		/** The real rows' heights, for the strip's copies. */
		rows: [HTMLTableRowElement, number][];
	}[];
	/** The scroll offsets each frozen row in the page would be carried between, by row, 0 being the header. */
	carry: Map<number, { from: number; to: number }>;
}

/**
 * A small table of copied cells in a box of its own. The table sits in a `.table-wrapper`, as the real table does, so a
 * theme's rules that tell a note's table from other tables by the box holding it land on the copy as on the real one:
 * Baseline's Row lines and Column lines draw a line under and beside each cell of a table outside one, which doubled
 * the copies' lines and made each short row a pixel taller, so the frozen columns drifted from their rows.
 */
function part(parent: HTMLElement, cls: string, holding: boolean): Part {
	const box = parent.createDiv(cls);
	box.setAttribute('aria-hidden', 'true');
	const table = box.createDiv('table-wrapper').createEl('table', { cls: 'table-editor' });
	table.toggleClass(HOLDS_CELL_CLASS, holding);
	const colgroup = table.createEl('colgroup');
	const thead = table.createEl('thead');
	const tbody = table.createEl('tbody');
	return { box, table, colgroup, thead, tbody, applied: '', drawn: -1 };
}

/** The shadow under the pinned rows, in a rail's copy: it fades in at the table's top and out at its end. */
function shadeIn(copy: HTMLDivElement): Shade {
	const clip = copy.createDiv(SHADE_CLIP_CLASS);
	const shade = clip.createDiv(SHADE_CLASS);
	const fade = shade.createDiv({ cls: [FADE_CLASS, FADES_IN_CLASS, FADES_OUT_CLASS] });
	return { clip, shade, fade };
}

/** Places a shadow under the table's rows, as wide as the table, clipped from the table's start while frozen columns pin. */
function placeShade(at: Shade, start: number, width: string, columns: boolean): void {
	const from = columns ? start : 0;
	setStyle(at.clip, 'inset-inline-start', px(from));
	setStyle(at.shade, 'inset-inline-start', px(start - from));
	setStyle(at.shade, 'width', width);
}

function filler(): HTMLTableCellElement {
	return createEl('td', { cls: FILLER_CLASS });
}

/**
 * A cell as drawn, for a copy: no open editor in it, none of the marks the table draws on a cell, and not the row's
 * handle that follows the pointer, which goes in the copy itself when the pointer is over it.
 */
function cellCopy(cell: HTMLTableCellElement): HTMLTableCellElement {
	const copy = cell.cloneNode(true) as HTMLTableCellElement;
	copy.classList.remove(CELL_CLASS, LIFTED_CLASS, ...MATCH_CLASSES, ...RANGE_CLASSES);
	for (const grip of Array.from(copy.getElementsByClassName(MOVING_GRIP_CLASS))) grip.remove();
	for (const box of Array.from(copy.querySelectorAll('.table-cell-wrapper'))) {
		if (box.querySelector('.cm-editor')) box.remove();
		else box.classList.remove(OPEN_TEXT_CLASS);
	}
	return copy;
}

/** A row's first `columns` cells, copied, and a hidden filler. */
function rowCopy(tr: HTMLTableRowElement, columns: number, row: number | null): HTMLTableRowElement {
	const copy = tr.cloneNode(false) as HTMLTableRowElement;
	copy.removeAttribute('aria-rowindex');
	copy.classList.remove(PINNED_ROW_CLASS, LIFTED_ROW_CLASS);
	copy.style.removeProperty('top');
	copy.style.removeProperty('height');
	if (row !== null) copy.setAttribute(ROW_ATTRIBUTE, String(row));
	for (let column = 0; column < columns; column++) {
		const cell = tr.cells[column];
		copy.append(cell ? cellCopy(cell) : createEl('td'));
	}
	if (columns < tr.cells.length) copy.append(filler());
	return copy;
}

/**
 * A spacer row's copy, as tall, across `columns`: a cell for each, as the spacer has, where it stands for rows drawn
 * empty, and a hidden filler when the table has more columns, as a drawn row's copy has.
 */
function spacerCopy(tr: HTMLTableRowElement, columns: number): HTMLTableRowElement {
	const copy = createEl('tr', { cls: Array.from(tr.classList) });
	const cells = Math.max(1, columns);
	if (tr.cells.length > 1) {
		for (let column = 0; column < cells; column++) copy.createEl('td');
		if (cells < tr.cells.length) copy.append(filler());
	} else copy.createEl('td').colSpan = cells;
	return copy;
}

/** The empty rows a spacer is drawn as, for its copy to draw the same. */
const EMPTY_VARIABLES = [EMPTY_ODD, EMPTY_EVEN];

/**
 * Where a row is laid out on the screen, down the page, leaving out its own move: a carried row's, as its animation has
 * it at the scroll offset read with it. `offsetTop` would leave it out too, but in whole pixels.
 */
function laidTop(el: HTMLElement): number {
	const top = el.getBoundingClientRect().top;
	const transform = getComputedStyle(el).transform;
	return !transform || transform === 'none' ? top : top - new DOMMatrixReadOnly(transform).m42;
}

/** Puts a class on or takes it off, touching the element only for a change: the one header is written to on each measure. */
function setClass(el: HTMLElement, cls: string, on: boolean) {
	if (el.classList.contains(cls) !== on) el.classList.toggle(cls, on);
}

function setStyle(el: HTMLElement, name: string, value: string | null) {
	if (value === null) {
		if (el.style.getPropertyValue(name)) el.style.removeProperty(name);
	} else if (el.style.getPropertyValue(name) !== value) el.style.setProperty(name, value);
}

/**
 * What pins now, for showing a cell clear of it: how many rows and columns, how far below the pane's top rows pin (the
 * band left for the pinned header's grips), and how far down from the pane's top they cover, the band included.
 */
export interface Room {
	rows: number;
	columns: number;
	band: number;
	height: number;
}

/** Where a pinned cell is drawn on top: a copy, or null where the real cell pins itself; and which way it's pinned. */
export interface PinnedCell {
	el: HTMLTableCellElement | null;
	rows: boolean;
	columns: boolean;
	/** The open cell's real row pins itself at the pane's top, in the first block, from the next frame. */
	stuck?: boolean;
}

/** One table's frozen rows and columns. */
export class Pins {
	private freeze: Freeze = NONE;
	/**
	 * The frozen rows as rendered for the copies, header first, the lines they were rendered from, and those lines' cells:
	 * a column padded again, as typing in a table Obsidian wrote does to every row, changes the lines and not the cells.
	 */
	private source: { lines: string[]; cells: string; rows: HTMLTableRowElement[]; alignment: string; generation: number } | null = null;
	private generation = 0;
	private paint: Paint | null = null;
	private fit = { rows: false, columns: false };
	private heights: number[] = [];
	/** How far below the pane's top rows pin, from the last read. */
	private band = 0;
	private readonly parts = new WeakMap<PinBlock, Parts>();
	/** The one header of a table of more blocks, and the copy of the frozen rows in it, while its rows pin (header.ts). */
	private head: { header: Header; rail: Rail } | null = null;
	private readonly key = {};
	private pending = false;
	/** Measures asked for in a row while the colors can't be read. */
	private tries = 0;
	/** Whether anything may be on the blocks, to take off once nothing's frozen. */
	private marked = false;

	constructor(private readonly host: PinHost) {}

	/** Whether this editor can pin: on a computer, with scroll-driven animations, which `usesBars` checks too. */
	private able(view: EditorView): boolean {
		return usesBars(view) && (freezes ??= canFreeze());
	}

	/** What's frozen now, within the table's size, for the check script. */
	get frozen(): Freeze {
		return this.freeze;
	}

	/** What pins now, for the check script. */
	get pinned(): { rows: boolean; columns: boolean } {
		return { ...this.fit };
	}

	/**
	 * Reads the mark from the header line, or the default for a table with none (`freezeOf`), and renders the frozen rows
	 * again for the copies if their text changed.
	 * Runs on each refresh of the table, which follows any change to its text: a few lines compared.
	 */
	refresh(): void {
		const host = this.host;
		const view = host.view;
		if (!view) return;
		const [header = ''] = host.lines(0);
		const freeze = this.able(view) ? frozenIn(freezeOf(header), host.count + 1, host.columns) : NONE;
		if (freeze.rows !== this.freeze.rows || freeze.columns !== this.freeze.columns) {
			this.freeze = freeze;
			this.fit = { rows: false, columns: false };
		}
		if (!freeze.rows && !freeze.columns) {
			this.drop();
			if (this.marked) this.clearAll();
			this.shapeKey = '';
			return;
		}
		this.marked = true;
		const lines = host.lines(Math.max(0, freeze.rows - 1));
		const source = this.source;
		let changed = false;
		if (!source || source.alignment !== host.alignment || source.lines.length !== lines.length || source.lines.some((line, index) => line !== lines[index])) {
			// The columns' alignment too: Align changes only the delimiter row, which no copied row holds.
			const cells = `${host.alignment}\n${lines.map((line) => cellsOf(line, host.columns).join('\u0000')).join('\n')}`;
			if (source && source.cells === cells) source.lines = lines;
			else {
				this.drop();
				const rows = host.render(lines.slice(1));
				rows.forEach((tr, index) => tr.setAttribute(ROW_ATTRIBUTE, String(index)));
				this.source = { lines, cells, rows, alignment: host.alignment, generation: ++this.generation };
				changed = true;
			}
		}
		// Placed again only when what places them changed: typing in a cell changes none of it, and a row that grows, a
		// strip copy drawn anew or a block coming into the page measures through its own way.
		const shape = `${freeze.rows} ${freeze.columns} ${host.count} ${host.blockCount} ${host.slides} ${host.tableWidth} ${host.appliedWidths.join(',')}`;
		if (changed || shape !== this.shapeKey) {
			this.shapeKey = shape;
			this.measure();
		}
	}

	/** What placed the pins last, as `refresh` compares it. */
	private shapeKey = '';

	/** The theme or the pane changed: the theme's colors are read again, before what pins is painted again. */
	forget(look: boolean): void {
		if (look) {
			this.paint = null;
			for (const block of this.host.pinBlocks) block?.dom.removeClass(PINS_CLASS);
			this.head?.header.dom.removeClass(PINS_CLASS);
		}
		this.measure();
	}

	/** Whether the table draws its frozen rows as one header: its rows pin, in more blocks than one. */
	get headed(): boolean {
		return this.fit.rows && this.host.blockCount > 1;
	}

	/** The one header's copy of the frozen rows and its corner, as tables, while there is one. */
	private headTables(): HTMLTableElement[] {
		const rail = this.head?.rail;
		if (!rail) return [];
		return rail.corner ? [rail.table.table, rail.corner.table] : [rail.table.table];
	}

	/** The one header's stand-in for a block, which holds its copy of the frozen rows, while there is one. */
	get headDom(): HTMLElement | null {
		return this.head?.header.dom ?? null;
	}

	/** Puts the one header's track where the table is, as the measure its scrollbar takes read it. */
	placeHead(place: HeadPlace | null): void {
		if (place) this.head?.header.place(place);
	}

	/** The table left the page: the one header's track is taken out until the table is drawn and it's placed again. */
	hideHead(): void {
		this.head?.header.hide();
	}

	/**
	 * The one header takes what a block shows of its table: selected whole, an open cell's focus, how its borders are
	 * drawn, its direction, and the scrollbar it follows sideways. A few classes compared, after any of them changed.
	 */
	dressHead(): void {
		const head = this.head;
		const block = this.host.pinBlocks.find((each) => !!each);
		if (!head || !block) return;
		const dom = head.header.dom;
		head.header.dress();
		for (const cls of LOOK_CLASSES) setClass(dom, cls, block.dom.hasClass(cls));
		for (const name of [TIMELINE_VARIABLE, SLIDE_VARIABLE]) setStyle(dom, name, block.dom.style.getPropertyValue(name) || null);
		const dir = block.dom.getAttribute('dir');
		if (dom.getAttribute('dir') !== dir) dom.setAttr('dir', dir);
	}

	private dropHead(): void {
		this.head?.header.destroy();
		this.head = null;
	}

	/** A cell is selected, or none: the copies' tint goes with the table's, as Obsidian draws a selected cell. */
	holdCell(on: boolean): void {
		this.holding = on;
		for (const block of this.host.pinBlocks) {
			const parts = block ? this.parts.get(block) : null;
			parts?.strip?.table.toggleClass(HOLDS_CELL_CLASS, on);
		}
		for (const table of this.headTables()) table.toggleClass(HOLDS_CELL_CLASS, on);
	}

	private holding = false;
	/** The selected cell, whose copies show its outline too, and the copies that show it now. */
	private chosen: Cell | null = null;
	private chosenCopies: HTMLTableCellElement[] = [];
	/** The open cell, and its real row, while it's open. */
	private opened: { tr: HTMLTableRowElement; cell: Cell } | null = null;
	/**
	 * Whether the frozen rows pinned when a cell in them opened, and how many were frozen then. They keep that until it
	 * closes, however tall typing makes them: rows past half the pane stop pinning, and the open cell's real row, back at
	 * a long table's top, took the note there at the next write (BMT-196). The rule applies again once it has closed, or
	 * if the freeze changes. `closing` holds it through the first measure after the cell closes, which still reads the
	 * pinned copy of its row as tall as the open cell was, and measures again.
	 */
	private openFit: { rows: boolean; frozen: number; closing: boolean } | null = null;
	private liftedCells: HTMLElement[] = [];
	private hiddenCopies: HTMLElement[] = [];
	/** A cell of the frozen rows about to open, deep in a table of more blocks, whose row is carried once it's drawn. */
	private coming: Cell | null = null;
	/** The scroll offsets each frozen row in the page would be carried between, from the last read, and the row carried. */
	private carryAt = new Map<number, { from: number; to: number }>();
	private carrying: HTMLTableRowElement | null = null;

	/** What pins now: rows and columns only while they pin. */
	get room(): Room {
		const rows = this.fit.rows ? this.freeze.rows : 0;
		const band = rows ? this.band : 0;
		return { rows, columns: this.fit.columns ? this.freeze.columns : 0, band, height: rows ? band + this.heights.reduce((sum, height) => sum + height, 0) : 0 };
	}

	/** The selected cell, or none: its copies show its outline, wherever they're drawn. */
	markCell(cell: Cell | null): void {
		this.chosen = cell;
		this.marks();
	}

	/** A range of cells, or none: the copies of its cells show it too, wherever they're drawn. Set before `markCell`. */
	markRange(range: Bounds | null): void {
		this.range = range;
	}

	private range: Bounds | null = null;
	/** The copied rows a range is drawn on now, to take it off again. */
	private rangeCopies: HTMLTableRowElement[] = [];

	/**
	 * Draws the range on the copies of its cells: the one header's copy of the frozen rows and its corner, and each block's
	 * strip's copies of the frozen columns. Only copies holding the range's cells are touched, a few rows a block.
	 */
	private markRangeCopies(): void {
		for (const tr of this.rangeCopies) paintRange(tr, 0, null);
		this.rangeCopies = [];
		const range = this.range;
		if (!range) return;
		const { rows, columns } = this.freeze;
		const paint = (tr: HTMLTableRowElement | null | undefined, row: number, limit: number) => {
			if (!tr || row < range.top || row > range.bottom) return;
			paintRange(tr, row, range, limit);
			this.rangeCopies.push(tr);
		};
		const pinnedRows = this.fit.rows && range.top < rows;
		const pinnedColumns = this.fit.columns && range.left < columns;
		const rail = this.head?.rail;
		if (pinnedRows && rail) {
			for (let row = range.top; row < rows && row <= range.bottom; row++) {
				paint(rail.table.table.rows[row], row, this.host.columns);
				if (pinnedColumns) paint(rail.corner?.table.rows[row], row, columns);
			}
		}
		for (const block of this.host.pinBlocks) {
			const parts = block ? this.parts.get(block) : null;
			if (!parts) continue;
			const strip = parts.strip;
			if (!pinnedColumns || !strip) continue;
			paint(strip.thead.rows[0], 0, columns);
			for (const tr of Array.from(strip.tbody.rows)) {
				// A copy of a drawn row: the row it copies says where it sits in the table, the header being 1.
				const index = strip.real.get(tr)?.getAttribute('aria-rowindex');
				if (index) paint(tr, Number(index) - 1, columns);
			}
		}
	}

	/**
	 * The open cell, or none. In a frozen column, while the table moves sideways, its row's frozen cells take the
	 * opposite move, so the cell stays where the strip is, with the editor in the real cell, and its row's copy in the
	 * strip hides. In a frozen row of a table of more blocks, its row is carried down with the note (`carried`). In a
	 * frozen row and a frozen column, the first block's strip goes under the pinned rows (`holdsCorner`). While a cell
	 * of the frozen rows is open, they pin or don't as they did when it opened (`openFit`).
	 */
	openCell(tr: HTMLTableRowElement | null, cell: Cell | null): void {
		const was = this.opened;
		this.opened = tr && cell ? { tr, cell } : null;
		if (this.opened) this.coming = null;
		if (!this.opened || this.opened.cell.row >= this.freeze.rows) {
			if (this.openFit) this.openFit.closing = true;
		} else if (!this.openFit || this.openFit.closing) this.openFit = { rows: this.fit.rows, frozen: this.freeze.rows, closing: false };
		if (was?.tr === this.opened?.tr && was?.cell.column === this.opened?.cell.column && was?.cell.row === this.opened?.cell.row) return;
		this.marks();
		if (this.carried() || (was && was.cell.row < this.freeze.rows)) this.measure();
	}

	/**
	 * A cell of the frozen rows about to open deep in a table of more blocks, or none: its row is carried down to where
	 * it pins as soon as it's drawn and placed, before its cell opens, so the cell opens where it was pressed.
	 */
	willOpen(cell: Cell | null): void {
		this.coming = cell;
		this.marks();
		if (cell) this.measure();
	}

	/**
	 * The row carried down with the note, and its cell: the open cell's, or the one about to open, while it's in a frozen
	 * row of a table of more blocks whose rows pin, and drawn. The editor stays in the real row, in the first block, which
	 * CodeMirror keeps in the page since the note's selection is in it, so nothing moves the editor between blocks.
	 */
	private carried(): { tr: HTMLTableRowElement; cell: Cell } | null {
		if (!this.fit.rows || this.host.blockCount < 2) return null;
		const open = this.opened;
		if (open) return open.cell.row < this.freeze.rows && open.tr.isConnected ? open : null;
		const coming = this.coming;
		const tr = coming && coming.row < this.freeze.rows ? this.host.rowElement(coming.row - 1) : null;
		return coming && tr?.isConnected ? { tr, cell: coming } : null;
	}

	/**
	 * Places the carried row again after a change of height anywhere in the note: its scroll offsets hold its place in
	 * the note, which a line added above the table, or a picture above it loading, moves. A few reads, and only while a
	 * row is carried.
	 */
	keepCarried(): void {
		if (this.carried()) this.measure();
	}

	/** The row carried, once a read has said where it rides; until then its copies still show. */
	private carriedNow(): { tr: HTMLTableRowElement; cell: Cell } | null {
		const carried = this.carried();
		return carried && this.carryAt.has(carried.cell.row) ? carried : null;
	}

	/**
	 * Whether the open cell's row is carried and rides where rows pin, the note's scroll inside its range: there it's in
	 * the pane however far the note scrolls (BMT-182).
	 */
	carriesOpen(): boolean {
		const carried = this.carriedNow();
		const range = carried && carried === this.opened ? this.carryAt.get(carried.cell.row) : undefined;
		const scroll = this.host.view?.scrollDOM.scrollTop;
		return !!range && scroll !== undefined && scroll >= range.from && scroll <= range.to;
	}

	/**
	 * Whether the open cell is in a frozen row and a frozen column, while both pin, or in any column of a carried row. The
	 * strip's rows pass behind a pinned row, so no copy hidden in the strip could show such a cell. Instead the first
	 * block's strip goes inside the table's wrapper, under the real pinned rows, as Obsidian's own table layers them, and
	 * takes the opposite of the table's sideways move, as do the pinned rows' frozen cells: the real cells show in place,
	 * the open one among them, and the table still moves sideways (STA-105). A carried row's frozen cells stay where the
	 * strip is the same way, deep down too, where the first block's strip is far above.
	 */
	private get holdsCorner(): boolean {
		const carried = this.carriedNow();
		const open = carried ?? this.opened;
		if (!open || !this.fit.rows || !this.fit.columns || open.cell.row >= this.freeze.rows) return false;
		return open.cell.column < this.freeze.columns || !!carried;
	}

	/**
	 * The copies of a cell, wherever they're drawn: in the one header's copy of the frozen rows and its corner, and in the
	 * strip, as a copy of a drawn row. Row 0 is the header.
	 */
	private copiesOf({ row, column }: Cell): HTMLTableCellElement[] {
		const out: HTMLTableCellElement[] = [];
		const add = (tr: HTMLTableRowElement | null | undefined) => {
			const cell = tr?.cells[column];
			if (cell) out.push(cell);
		};
		const rows = row < this.freeze.rows;
		const columns = column < this.freeze.columns;
		if (!rows && !columns) return out;
		const real = this.host.rowElement(row - 1);
		const rail = this.head?.rail;
		if (rows && rail) {
			add(rail.table.table.rows[row]);
			if (columns && rail.corner) add(rail.corner.table.rows[row]);
		}
		for (const block of this.host.pinBlocks) {
			const parts = block ? this.parts.get(block) : null;
			if (!block || !parts) continue;
			if (columns && parts.strip) {
				if (row === 0) add(parts.strip.thead.rows[0]);
				else if (real && real.parentElement === block.tbody) add(parts.strip.mirrors.get(real)?.tr);
			}
		}
		return out;
	}

	/** The open row's copy in a block's strip. */
	private stripCopy(block: PinBlock, tr: HTMLTableRowElement): HTMLTableRowElement | null {
		const strip = this.parts.get(block)?.strip;
		if (!strip) return null;
		if (tr.parentElement === block.thead) return strip.thead.rows[0] ?? null;
		return tr.parentElement === block.tbody ? (strip.mirrors.get(tr)?.tr ?? null) : null;
	}

	/**
	 * Puts a block's strip in the block, over the table, or inside the table's wrapper, under its pinned rows
	 * (`holdsCorner`), at the place the last read found for it there. Moved in the same task as the rows are lifted, so
	 * no frame shows one without the other.
	 */
	private placeStrip(block: PinBlock, strip: Strip, under: boolean): void {
		const at = strip.at;
		const wrapper = block.table.parentElement;
		const inside = under && !!at?.inner && !!wrapper && wrapper !== block.dom;
		const parent = inside ? wrapper : block.dom;
		if (strip.box.parentElement !== parent) parent.append(strip.box);
		if (wrapper && wrapper !== block.dom) wrapper.toggleClass(HOLDS_STRIP_CLASS, inside);
		const place = inside ? at?.inner : at;
		if (!place) return;
		setStyle(strip.box, 'top', px(place.top));
		setStyle(strip.box, 'inset-inline-start', px(place.start));
	}

	/** Puts the selected cell's outline on its copies, and a range, and lifts the open cell out from under them. A few lookups. */
	private marks(): void {
		for (const el of this.chosenCopies) el.removeClass(CELL_CLASS);
		this.chosenCopies = this.chosen ? this.copiesOf(this.chosen) : [];
		for (const el of this.chosenCopies) el.addClass(CELL_CLASS);
		this.markRangeCopies();
		for (const el of this.liftedCells) el.removeClass(LIFTED_CLASS, LIFTED_ROW_CLASS);
		for (const el of this.hiddenCopies) el.removeClass(HIDDEN_CLASS);
		this.liftedCells = [];
		this.hiddenCopies = [];
		const carried = this.carriedNow();
		this.carry(carried);
		const open = carried ?? (this.opened?.tr.isConnected ? this.opened : null);
		const corner = !!open && this.holdsCorner;
		for (const block of this.host.pinBlocks) {
			const strip = block ? this.parts.get(block)?.strip : null;
			if (block && strip) this.placeStrip(block, strip, corner && block.index === 0);
		}
		if (!open) return;
		if (this.fit.columns && (open.cell.column < this.freeze.columns || corner)) {
			const lift = (tr: HTMLTableRowElement | null) => {
				if (!tr) return;
				tr.addClass(LIFTED_ROW_CLASS);
				this.liftedCells.push(tr);
				for (let column = 0; column < this.freeze.columns; column++) {
					const cell = tr.cells[column];
					if (!cell) continue;
					cell.addClass(LIFTED_CLASS);
					this.liftedCells.push(cell);
				}
			};
			lift(open.tr);
			// With the strip under them, every pinned row's frozen cells stay where the strip is, over the cells passing
			// under them sideways; and the open row's copy needn't hide.
			if (corner) {
				const first = this.host.pinBlocks[0];
				for (let row = -1; row < this.freeze.rows - 1; row++) {
					const tr = this.host.rowElement(row);
					if (tr && tr !== open.tr && first && (tr.parentElement === first.thead || tr.parentElement === first.tbody)) lift(tr);
				}
			} else {
				for (const block of this.host.pinBlocks) {
					const copy = block ? this.stripCopy(block, open.tr) : null;
					if (copy) this.hiddenCopies.push(copy);
				}
			}
		}
		if (carried) {
			// The header's copy of the carried row hides, so the real row shows through, and the other frozen rows' copies stay.
			const row = carried.cell.row;
			for (const table of this.headTables()) {
				const tr = table.rows[row];
				if (tr) this.hiddenCopies.push(tr);
			}
		}
		for (const el of this.hiddenCopies) el.addClass(HIDDEN_CLASS);
	}

	/**
	 * Carries a row down with the note, between the scroll offsets the last read found for it, or takes the move off. The
	 * first block then draws above the later ones and lets the row out of its box. Set in the same task as its copy hides.
	 */
	private carry(carried: { tr: HTMLTableRowElement; cell: Cell } | null): void {
		const tr = carried?.tr ?? null;
		const was = this.carrying;
		if (was && was !== tr) {
			was.removeClass(CARRIED_CLASS);
			for (const name of [CARRY_FROM, CARRY_TO, CARRY_TRAVEL, 'transform']) was.style.removeProperty(name);
		}
		this.carrying = tr;
		const range = carried ? this.carryAt.get(carried.cell.row) : undefined;
		if (tr && range) {
			setStyle(tr, CARRY_FROM, px(range.from));
			setStyle(tr, CARRY_TO, px(range.to));
			setStyle(tr, CARRY_TRAVEL, px(range.to - range.from));
			// The animation that starts now moves the row only from the next frame on: until then it's pending, and the row
			// rests at the table's top. A key typed on a selected cell opens it in its own keydown, and the browser's own scroll
			// to the caret it types, in that same task, took the note up there. The same move, set inline, holds until the
			// animation runs over it.
			const scroll = tr.hasClass(CARRIED_CLASS) ? undefined : this.host.view?.scrollDOM.scrollTop;
			if (scroll !== undefined) setStyle(tr, 'transform', `translateY(${px(Math.max(0, Math.min(range.to - range.from, scroll - range.from)))})`);
			tr.addClass(CARRIED_CLASS);
		}
		this.host.pinBlocks[0]?.dom.toggleClass(CARRIES_CLASS, !!tr);
	}

	/** Draws a row's Find matches on its copies, -1 being the header, after taking off those they had. */
	paintMatches(row: number): void {
		const found = this.host.matchesOf(row);
		const line = found?.line ?? '';
		const matches = found?.matches ?? [];
		if (!found && !this.matchedCopies.has(row)) return;
		if (found) this.matchedCopies.add(row);
		else this.matchedCopies.delete(row);
		const body = row + 1;
		const real = this.host.rowElement(row);
		const rail = this.head?.rail;
		if (body < this.freeze.rows && rail) {
			const tr = rail.table.table.rows[body];
			if (tr) paintMatches(tr, line, matches);
			const corner = rail.corner?.table.rows[body];
			if (corner) paintMatches(corner, line, matches, this.freeze.columns);
		}
		for (const block of this.host.pinBlocks) {
			const parts = block ? this.parts.get(block) : null;
			if (!block || !parts) continue;
			const copy = parts.strip && real ? this.stripCopy(block, real) : null;
			if (copy && !showsBars(copy)) paintMatches(copy, line, matches, this.freeze.columns);
		}
	}

	/** Rows whose copies show Find's matches. */
	private readonly matchedCopies = new Set<number>();

	/** The frozen rows' copies were drawn anew: their matches go back on. */
	private paintFrozenMatches(): void {
		for (let row = -1; row < this.freeze.rows - 1; row++) if (this.matchedCopies.has(row) || this.host.matchesOf(row)) this.paintMatches(row);
	}

	/**
	 * Where a pinned cell is drawn on top, for showing it: a copy in the strip, the one header's copy of the frozen rows
	 * once the table's top has passed where rows pin, a band below the pane's top (`paneTop`, on the screen), or null where
	 * the real cell is what shows. Null for a cell that doesn't pin.
	 */
	pinnedCell({ row, column }: Cell, paneTop: number): PinnedCell | null {
		const rows = this.fit.rows && row < this.freeze.rows;
		const columns = this.fit.columns && column < this.freeze.columns;
		if (!rows && !columns) return null;
		const host = this.host;
		// The carried row is drawn where it pins itself, over every block.
		const carried = this.carriedNow();
		if (carried && carried.cell.row === row) return { el: carried.tr.cells[column] ?? null, rows, columns, stuck: true };
		const lifted = this.opened && this.opened.cell.row === row && this.opened.cell.column < this.freeze.columns ? this.opened.tr : null;
		const real = host.rowElement(row - 1);
		// In a table of more blocks the header's copy shows a frozen row once the table's top has passed where rows pin: there
		// while the table crosses it, and at the table's end once it's wholly above the pane, as Obsidian's table draws them
		// there, so a key to one of them from far past the table shows it there, a little way back up the note. Before that
		// the real row is what shows, under a selected table's frame too.
		if (rows && host.blockCount > 1) {
			const head = this.head?.header.placed ? this.head : null;
			const rail = head && head.header.track.getBoundingClientRect().top <= paneTop + this.band ? head.rail : null;
			const tr = columns && rail?.corner ? rail.corner.table.rows[row] : rail?.table.table.rows[row];
			return { el: tr?.cells[column] ?? null, rows, columns };
		}
		for (const block of host.pinBlocks) {
			const parts = block?.dom.isConnected ? this.parts.get(block) : null;
			if (!block || !parts) continue;
			if (columns && !lifted && real && (real.parentElement === block.tbody || real.parentElement === block.thead)) {
				// With the strip under the pinned rows, a pinned row's real cells are what shows.
				if (rows && block.index === 0 && this.holdsCorner) return { el: null, rows, columns };
				return { el: this.stripCopy(block, real)?.cells[column] ?? null, rows, columns };
			}
		}
		return { el: null, rows, columns };
	}

	/**
	 * The cell a press on a strip's copy of a row passing under the pinned rows is for, at a point inside a pinned row's
	 * box: there the copy shows only through a gap a pinned cell's rounded corner leaves, as under Baseline. In Obsidian's
	 * table the pinned rows lie above every row passing under them, so a press there reaches the pinned row's own cell
	 * beneath, one sliding under its frozen cells: the first cell under the point that isn't such a copy. Null for any
	 * other press.
	 */
	pressBeneath(el: HTMLTableCellElement, x: number, y: number): HTMLTableCellElement | null {
		const tr = el.parentElement;
		const strip = el.closest(`.${STRIP_CLASS}`);
		if (!this.fit.rows || !strip || !tr?.parentElement?.instanceOf(HTMLTableSectionElement) || tr.parentElement.tagName !== 'TBODY' || tr.hasClass(PINNED_ROW_CLASS)) return null;
		const passing = `.${STRIP_CLASS} tbody > tr:not(.${PINNED_ROW_CLASS})`;
		const pinned = Array.from(strip.querySelectorAll(`thead.${PINNED_ROW_CLASS} > tr, tbody > tr.${PINNED_ROW_CLASS}`));
		const inside = pinned.some((row) => {
			const box = row.getBoundingClientRect();
			return x >= box.left && x < box.right && y >= box.top && y < box.bottom;
		});
		if (!inside) return null;
		for (const hit of el.ownerDocument.elementsFromPoint(x, y)) {
			const cell = hit.closest('td, th');
			if (!cell || cell === el || cell.closest(passing)) continue;
			return cell.instanceOf(HTMLTableCellElement) ? cell : null;
		}
		return null;
	}

	/** The strip's inner edge on the screen, its right in a table that runs left to right, or null with no strip shown. */
	stripEdge(rtl: boolean): number | null {
		if (!this.fit.columns) return null;
		for (const block of this.host.pinBlocks) {
			const strip = block?.dom.isConnected ? this.parts.get(block)?.strip : null;
			if (!strip) continue;
			const rect = strip.box.getBoundingClientRect();
			if (rect.width) return rtl ? rect.left : rect.right;
		}
		return null;
	}

	/** The block's rows were put in order: the strip's copies follow, in the same order. */
	arranged(block: PinBlock): void {
		const strip = this.parts.get(block)?.strip;
		// New copies take their real rows' heights on the next measure, in the same frame, and the marks.
		if (strip && this.mirror(block, strip)) {
			this.marks();
			this.measure();
		}
		// So does a frozen row of a table of one block drawn anew, which has to stick.
		else if (this.fit.rows && this.host.blockCount === 1) {
			for (let row = 0; row < this.freeze.rows - 1; row++) {
				if (this.host.rowElement(row)?.hasClass(PINNED_ROW_CLASS) === false) {
					this.measure();
					break;
				}
			}
		}
		// A frozen row drawn in the first block of a table of more blocks, as the selected cell's row is kept there however far
		// the note scrolls (`keptRow` in model.ts), has where it's carried read on the next measure, so its cell opens where
		// it pins in the same task, as a key typed on the cell opens it: opened uncarried, its editor's scroll to the caret
		// took the note to the table's top.
		if (block.index === 0 && this.fit.rows && this.host.blockCount > 1) {
			for (let row = 1; row < this.freeze.rows; row++) {
				const tr = this.host.rowElement(row - 1);
				if (tr?.isConnected && block.dom.contains(tr) && !this.carryAt.has(row)) {
					this.measure();
					break;
				}
			}
		}
	}

	/** Runs once what pins is placed next, as after a freeze is written; at once when nothing's frozen. */
	afterPlacing(run: () => void): void {
		if (!this.freeze.rows && !this.freeze.columns) {
			run();
			return;
		}
		this.placed.push(run);
		this.measure();
	}

	private placed: (() => void)[] = [];

	/** Places what pins on CodeMirror's next measure. */
	measure(): void {
		const view = this.host.view;
		if (!view || this.pending) return;
		if (!this.freeze.rows && !this.freeze.columns) return;
		this.pending = true;
		view.requestMeasure({
			key: this.key,
			read: () => {
				this.pending = false;
				return timed('measure', () => this.read());
			},
			write: (read) => {
				timed('draw', () => this.write(read));
				const placed = this.placed;
				this.placed = [];
				for (const run of placed) run();
			},
		});
	}

	destroy(): void {
		this.drop();
		this.dropHead();
	}

	private drop(): void {
		if (!this.source) return;
		for (const tr of this.source.rows) this.host.release(tr);
		this.source = null;
	}

	/** A drawn body row's copy among the frozen columns, or null with none, or one that shows bars. */
	frozenCopy(tr: HTMLTableRowElement): HTMLTableRowElement | null {
		const block = this.host.pinBlocks.find((each) => each?.tbody === tr.parentElement);
		const copy = block ? this.stripCopy(block, tr) : null;
		return copy && !showsBars(copy) ? copy : null;
	}

	/** A copied row's real row, for a press on it: a strip's copy of a drawn row. */
	realRow(tr: HTMLTableRowElement): HTMLTableRowElement | null {
		for (const block of this.host.pinBlocks) {
			const strip = block ? this.parts.get(block)?.strip : null;
			const real = strip?.real.get(tr);
			if (real) return real;
		}
		return null;
	}

	// Reading -------------------------------------------------------------------------------------------------------

	private read(): PinRead | null {
		const host = this.host;
		const view = host.view;
		if (!view || (!this.freeze.rows && !this.freeze.columns) || !this.source) return null;
		const shown = host.pinBlocks.filter((block): block is PinBlock => !!block?.dom.isConnected);
		if (!shown.length) return null;
		const scroller = view.scrollDOM;
		// Rows pin at the pane's top, moved up to the start of the device pixel it falls in: where the pane starts part way
		// into one, as under Minimal, that row of pixels showed the rows passing under.
		const paneTop = scroller.getBoundingClientRect().top;
		const ratio = window.devicePixelRatio || 1;
		// And a grip's height lower than that, so the pinned header's column grips, which sit above it, stay in the pane.
		const handle = parseFloat(getComputedStyle(shown[0]!.dom).getPropertyValue('--table-drag-handle-size')) || 0;
		const band = Math.round(handle * ratio) / ratio;
		const pin = band - (parseFloat(getComputedStyle(scroller).paddingTop) || 0) - (paneTop - Math.floor(paneTop * ratio + 0.001) / ratio);
		// The theme's colors, read from the table as drawn before anything pins: styles.css paints what pins over them.
		// The header comes from the first block, or from a copy of it, and the body's rows from a block with rows drawn.
		let paint = this.paint;
		if (!paint) {
			const drawn = (row: HTMLTableRowElement) => !row.hasClass(SPACER_CLASS);
			const block = shown.find((each) => !each.dom.hasClass(PINS_CLASS) && Array.from(each.tbody.rows).some(drawn));
			const head = block?.thead?.rows[0] ?? this.head?.rail.table.thead.rows[0];
			if (block && head) paint = readPaint(block.dom, block.table, drawn, head);
		}
		const heights = this.readHeights();
		const box = this.boxOf(shown[0]!);
		const boxStyle = box ? getComputedStyle(box) : null;
		const room = box && boxStyle ? box.clientWidth - (parseFloat(boxStyle.paddingLeft) || 0) - (parseFloat(boxStyle.paddingRight) || 0) : 0;
		const columns = this.freeze.columns ? stripWidth(host.appliedWidths, this.freeze.columns, host.spacing, host.startBorder) : 0;
		const rows = heights.reduce((sum, height) => sum + height, 0);
		const table = host.blockCount > 1 ? Infinity : shown[0]!.table.offsetHeight;
		const fit = pinsFit(this.freeze, { rows, table, pane: scroller.clientHeight, columns, room, slides: host.slides });
		if (this.openFit && this.openFit.frozen === this.freeze.rows) fit.rows = this.openFit.rows;
		const blocks = shown.map((block) => {
			const dom = block.dom;
			const table = block.table;
			const rtl = getComputedStyle(dom).direction === 'rtl';
			// Where the table sits in the block, as laid out: `offsetLeft` leaves out the table's sideways move.
			const wrapper = table.offsetParent === dom ? table : (table.parentElement ?? table);
			const left = table.offsetLeft + (wrapper === table ? 0 : wrapper.offsetLeft);
			const top = table.offsetTop + (wrapper === table ? 0 : wrapper.offsetTop);
			const start = rtl ? dom.clientWidth - left - table.offsetWidth : left;
			// And in its wrapper, for a strip that goes inside it: the wrapper is positioned, in Obsidian's app.css.
			const holder = table.parentElement;
			let inner: StripAt['inner'] = null;
			if (holder && holder !== dom) {
				const own = table.offsetParent === holder;
				const x = own ? table.offsetLeft : table.offsetLeft - holder.offsetLeft - holder.clientLeft;
				const y = own ? table.offsetTop : table.offsetTop - holder.offsetTop - holder.clientTop;
				inner = { start: rtl ? holder.clientWidth - x - table.offsetWidth : x, top: y };
			}
			const strip = this.parts.get(block)?.strip;
			const real: [HTMLTableRowElement, number][] = [];
			if (strip && fit.columns) {
				for (const tr of Array.from(block.tbody.rows)) if (!tr.hasClass(SPACER_CLASS)) real.push([tr, tr.getBoundingClientRect().height]);
				const head = block.thead?.firstElementChild;
				if (head?.instanceOf(HTMLTableRowElement)) real.push([head, head.getBoundingClientRect().height]);
			}
			return { block, start, top, inner, bottom: top + table.offsetHeight, height: dom.offsetHeight, rows: real };
		});
		return { pin, band, fit, heights, paint, blocks, carry: this.readCarry(heights, Math.floor(paneTop * ratio + 0.001) / ratio + scroller.clientTop + band) };
	}

	/**
	 * Where each frozen row in the first block would be carried, for an open cell of a table of more blocks: the scroll
	 * offsets between which it moves with the note, read as the table is laid out now. A carried row's height is its
	 * real row's, which an open cell's editor can grow past its copies'. Read on every measure, so a row whose cell opens
	 * next, as an arrow key or Tab moves to it, is carried in the same task as it opens.
	 */
	private readCarry(heights: number[], pinAt: number): PinRead['carry'] {
		const host = this.host;
		const view = host.view;
		const first = host.pinBlocks[0];
		const at: PinRead['carry'] = new Map();
		if (!view || host.blockCount < 2 || !this.freeze.rows || !first?.dom.isConnected) return at;
		const carried = this.carried();
		const real = carried?.tr.getBoundingClientRect().height;
		if (carried && real) heights[carried.cell.row] = real;
		const bottom = host.tableBottom();
		if (bottom === null) return at;
		const tops = stickyTops(heights);
		const pinned = heights.reduce((sum, height) => sum + height, 0);
		const scroll = view.scrollDOM.scrollTop;
		for (let row = 0; row < this.freeze.rows; row++) {
			const tr = host.rowElement(row - 1);
			if (!tr?.isConnected || !first.dom.contains(tr)) continue;
			at.set(row, carryRange({ scroll, rowTop: laidTop(tr), pinAt, above: tops[row] ?? 0, tableBottom: bottom, pinned }));
		}
		return at;
	}

	/**
	 * The frozen rows' heights, header first: the real rows of a table of one block, else the one header's copy's, which is
	 * in the page whichever blocks are. Before the header is placed, the real rows', where the first block is in the page;
	 * then the heights read before, or the table's own, measured or estimated.
	 */
	private readHeights(): number[] {
		const host = this.host;
		const count = this.freeze.rows;
		if (!count) return [];
		const whole = (list: number[]) => list.length === count && list.every((height) => height > 0);
		const real = () => Array.from({ length: count }, (_, index) => host.rowElement(index - 1)?.getBoundingClientRect().height ?? 0);
		if (host.blockCount === 1) {
			const heights = real();
			if (whole(heights)) return heights;
		} else {
			const rail = this.head?.header.placed ? this.head.rail : null;
			const copied = rail ? Array.from(rail.table.table.rows).filter((tr) => !tr.hasClass(SPACER_CLASS)).map((tr) => tr.getBoundingClientRect().height) : [];
			if (whole(copied)) return copied;
			const heights = real();
			if (whole(heights)) return heights;
		}
		if (whole(this.heights)) return this.heights;
		return Array.from({ length: count }, (_, index) => host.rowHeight(index - 1));
	}

	/** The box the table shows in: its one block, or the box around its blocks. */
	private boxOf(block: PinBlock): HTMLElement | null {
		return this.host.blockCount > 1 ? block.dom.parentElement : block.dom;
	}

	// Writing -------------------------------------------------------------------------------------------------------

	private write(read: PinRead | null): void {
		const host = this.host;
		const view = host.view;
		if (!read || !view || !this.source) return;
		const fitChanged = read.fit.rows !== this.fit.rows || read.fit.columns !== this.fit.columns;
		this.fit = read.fit;
		this.paint = read.paint;
		this.heights = read.heights;
		this.carryAt = read.carry;
		this.band = read.band;
		setStyle(view.dom, PIN_VARIABLE, px(read.pin));
		setStyle(view.dom, BAND_VARIABLE, px(read.band));
		const single = host.blockCount === 1;
		const tops = stickyTops(read.heights);
		const pinned = read.heights.reduce((sum, height) => sum + height, 0);
		let again = false;
		let rebuilt = false;
		const carriedRow = this.carriedNow()?.cell.row ?? -1;
		const headed = this.headed;
		// Until the theme's colors are read, what pins is built but not painted, and read on the next measure.
		if (!read.paint) again = true;
		for (const { block, start, top, inner, bottom, height, rows } of read.blocks) {
			const dom = block.dom;
			const any = (this.fit.rows || this.fit.columns) && !!read.paint;
			dom.toggleClass(PINS_CLASS, any);
			dom.toggleClass(PIN_ROWS_CLASS, this.fit.rows);
			dom.toggleClass(SINGLE_CLASS, single);
			setStyle(dom, PINNED_VARIABLE, this.fit.rows ? px(pinned) : null);
			for (const [name, value] of read.paint?.variables ?? []) setStyle(dom, name, any ? value : null);
			const parts = this.partsOf(block);
			// The first block's own rows pin in a table of one block. In a table of more blocks the one header pins, and an
			// open cell's row is carried (`carry`).
			const own = this.fit.rows && single;
			if (block.index === 0) this.realRows(block, own ? tops : null);
			// The strip of frozen columns.
			if (this.fit.columns) {
				parts.strip ??= { ...part(dom, STRIP_CLASS, this.holding), mirrors: new WeakMap(), real: new WeakMap(), source: -1, columns: -1, at: null };
				const strip = parts.strip;
				strip.box.toggleClass(STRIP_FOLLOWS_CLASS, block.index > 0);
				this.shape(strip, this.freeze.columns);
				// Placed by `marks`, below: in the block, or in the table's wrapper.
				strip.at = { start, top, inner };
				if (strip.source !== this.source.generation || fitChanged) {
					strip.source = this.source.generation;
					strip.thead.empty();
					const head = this.source.rows[0];
					if (block.index === 0 && head) strip.thead.append(rowCopy(head, this.freeze.columns, 0));
					// The body's copies come from the block's own rows, not the frozen rows' rendering, so a key typed in the
					// header keeps them: only a change of how many columns they hold makes them anew.
					if (strip.columns !== this.freeze.columns || fitChanged) {
						strip.columns = this.freeze.columns;
						strip.tbody.empty();
						strip.mirrors = new WeakMap();
						strip.real = new WeakMap();
					}
					rebuilt = true;
				}
				if (this.mirror(block, strip)) again = true;
				for (const [tr, height] of rows) {
					const mirror = tr.parentElement === block.thead ? (strip.thead.firstElementChild as HTMLTableRowElement | null) : strip.mirrors.get(tr)?.tr;
					if (mirror) setStyle(mirror, 'height', px(height));
				}
				// In a table of one block the strip's frozen rows stick with the real ones.
				this.stickStrip(strip, own ? tops : null, block);
			} else if (parts.strip) {
				parts.strip.box.parentElement?.removeClass(HOLDS_STRIP_CLASS);
				parts.strip.box.remove();
				parts.strip = null;
			}
			// A table of one block's shadow under its pinned rows, on a rail of its own, which starts at the table's top and
			// ends the rows' height above its end, as the copy's would.
			if (single && this.fit.rows) {
				const rail = (parts.shadeRail ??= this.makeShadeRail(dom));
				const { top: railTop, bottom: railBottom } = railOf({ tableTop: top, tableBottom: bottom, height }, pinned);
				setStyle(rail.box, 'top', px(railTop));
				setStyle(rail.box, 'bottom', px(railBottom));
				placeShade(rail, start, host.tableWidth, this.fit.columns);
			} else if (parts.shadeRail) {
				parts.shadeRail.box.remove();
				parts.shadeRail = null;
			}
		}
		// The one header of a table of more blocks: a copy of the frozen rows on a rail as tall as the table less the rows'
		// height, so they leave with the table's end. It's there whichever blocks are drawn.
		const at = read.blocks[0];
		if (headed && at) {
			let head = this.head;
			if (!head) {
				const header = new Header(view);
				head = this.head = { header, rail: this.makeRail(header.dom) };
				host.wire(header.dom, true);
			}
			const dom = head.header.dom;
			setClass(dom, PINS_CLASS, !!read.paint);
			setClass(dom, PIN_ROWS_CLASS, true);
			setStyle(dom, PINNED_VARIABLE, px(pinned));
			for (const [name, value] of read.paint?.variables ?? []) setStyle(dom, name, value);
			this.dressHead();
			if (this.fillRail(head.rail, at.start, pinned, read.heights, carriedRow)) rebuilt = true;
			if (!head.header.placed) host.place();
		} else if (this.head) this.dropHead();
		if (rebuilt) this.paintFrozenMatches();
		this.marks();
		// What was just made is measured in the same frame: CodeMirror runs a measure asked for while it writes. Colors
		// that can't be read yet, with no rows drawn, wait for the rows: drawing them measures again.
		// The first measure after a frozen row's cell closed held the rows as they were; the next reads them as now drawn.
		const closed = !!this.openFit?.closing;
		if (closed) this.openFit = null;
		if (closed || (again && (read.paint || this.tries++ < 2)) || (fitChanged && this.fit.rows && !single)) this.measure();
		if (read.paint) this.tries = 0;
	}

	/**
	 * Draws the header's copy of the frozen rows on its rail, from their rendering, and its corner where columns pin, and
	 * places them: the rail from the track's top to `bottom` above its end, the copy `start` from its edge. Says whether
	 * anything was drawn anew.
	 */
	private fillRail(rail: Rail, start: number, bottom: number, heights: number[], carriedRow: number): boolean {
		const host = this.host;
		const source = this.source;
		if (!source) return false;
		let rebuilt = false;
		setStyle(rail.box, 'top', '0px');
		setStyle(rail.box, 'bottom', px(bottom));
		setStyle(rail.slider, 'inset-inline-start', px(start));
		placeShade(rail, start, host.tableWidth, this.fit.columns);
		this.shape(rail.table, host.columns);
		setStyle(rail.table.table, 'width', host.tableWidth);
		if (rail.source !== source.generation) {
			rail.source = source.generation;
			const [head, ...body] = source.rows;
			rail.table.thead.empty();
			rail.table.tbody.empty();
			if (head) rail.table.thead.append(head.cloneNode(true));
			for (const tr of body) rail.table.tbody.append(tr.cloneNode(true));
			// Hidden, so the last frozen row isn't the table's last for a theme's rules.
			rail.table.tbody.append(createEl('tr', { cls: [SPACER_CLASS, PARITY_CLASS] }));
			if (rail.corner) rail.corner.drawn = -1;
			rebuilt = true;
		}
		// A carried row's copy, hidden, takes its real row's height, so the copies of the rows under it stay under it as
		// its open cell grows.
		Array.from(rail.table.table.rows)
			.filter((tr) => !tr.hasClass(SPACER_CLASS))
			.forEach((tr, index) => setStyle(tr, 'height', index === carriedRow ? px(heights[index] ?? 0) : null));
		if (this.fit.columns) {
			rail.corner ??= part(rail.copy, CORNER_CLASS, this.holding);
			const corner = rail.corner;
			this.shape(corner, this.freeze.columns);
			setStyle(corner.box, 'inset-inline-start', px(start));
			if (corner.drawn !== rail.source) {
				corner.drawn = rail.source;
				corner.thead.empty();
				corner.tbody.empty();
				const [head, ...body] = source.rows;
				if (head) corner.thead.append(rowCopy(head, this.freeze.columns, 0));
				body.forEach((tr, index) => corner.tbody.append(rowCopy(tr, this.freeze.columns, index + 1)));
				corner.tbody.append(createEl('tr', { cls: [SPACER_CLASS, PARITY_CLASS] }));
				rebuilt = true;
			}
			Array.from(corner.table.rows)
				.filter((tr) => !tr.hasClass(SPACER_CLASS))
				.forEach((tr, index) => setStyle(tr, 'height', px(heights[index] ?? 0)));
		} else if (rail.corner) {
			rail.corner.box.remove();
			rail.corner = null;
		}
		return rebuilt;
	}

	private partsOf(block: PinBlock): Parts {
		let parts = this.parts.get(block);
		if (!parts) this.parts.set(block, (parts = { strip: null, shadeRail: null }));
		return parts;
	}

	private makeRail(dom: HTMLElement): Rail {
		const box = dom.createDiv(RAIL_CLASS);
		box.setAttribute('aria-hidden', 'true');
		const copy = box.createDiv(COPY_CLASS);
		const slider = copy.createDiv(SLIDER_CLASS);
		const table = part(slider, 'selectable-tables-copy-table', this.holding);
		return { box, copy, slider, table, corner: null, source: -1, ...shadeIn(copy) };
	}

	/** A rail holding only the shadow, for a table of one block, after its table so it lies over the pinned rows' edge. */
	private makeShadeRail(dom: HTMLElement): NonNullable<Parts['shadeRail']> {
		const box = dom.createDiv({ cls: [RAIL_CLASS, SHADE_RAIL_CLASS] });
		box.setAttribute('aria-hidden', 'true');
		return { box, ...shadeIn(box.createDiv(COPY_CLASS)) };
	}

	/** Columns and width for a small table of the first `columns` columns. */
	private shape(target: Part, columns: number): void {
		const widths = this.host.appliedWidths.slice(0, columns);
		const key = widths.join(',');
		if (key === target.applied) return;
		target.applied = key;
		target.colgroup.empty();
		for (const width of widths) target.colgroup.createEl('col').style.width = `${width}px`;
		if (columns < this.host.columns) target.table.style.width = `${stripWidth(this.host.appliedWidths, columns, this.host.spacing, this.host.startBorder)}px`;
	}

	/** Sticks a table of one block's real frozen rows at their places, or takes them off. */
	private realRows(block: PinBlock, tops: number[] | null): void {
		const head = block.thead;
		if (head) setStyle(head, 'top', tops ? `calc(var(${PIN_VARIABLE}) + ${px(tops[0] ?? 0)})` : null);
		head?.toggleClass(PINNED_ROW_CLASS, !!tops);
		const count = this.freeze.rows;
		// The rows a table of one block has are all drawn, its first rows first.
		for (let row = 0; row < Math.max(count - 1, this.stuck); row++) {
			const tr = this.host.rowElement(row);
			if (!tr) continue;
			const on = !!tops && row < count - 1;
			tr.toggleClass(PINNED_ROW_CLASS, on);
			setStyle(tr, 'top', on ? `calc(var(${PIN_VARIABLE}) + ${px(tops[row + 1] ?? 0)})` : null);
		}
		this.stuck = tops ? count - 1 : 0;
	}

	/** How many body rows were stuck, to unstick when that changes. */
	private stuck = 0;

	private stickStrip(strip: Strip, tops: number[] | null, block: PinBlock): void {
		const head = strip.thead;
		setStyle(head, 'top', tops ? `calc(var(${PIN_VARIABLE}) + ${px(tops[0] ?? 0)})` : null);
		head.toggleClass(PINNED_ROW_CLASS, !!tops);
		for (let row = 0; row < this.freeze.rows - 1; row++) {
			const real = this.host.rowElement(row);
			const mirror = real && block.tbody.contains(real) ? strip.mirrors.get(real)?.tr : null;
			if (!mirror) continue;
			mirror.toggleClass(PINNED_ROW_CLASS, !!tops);
			setStyle(mirror, 'top', tops ? `calc(var(${PIN_VARIABLE}) + ${px(tops[row + 1] ?? 0)})` : null);
		}
	}

	/**
	 * The strip's rows in the block's order: a copy of each drawn row's frozen cells, and of each spacer and hidden
	 * row, so the strip's rows line up with the table's and stripe alike. Only rows new to the block, or drawn again,
	 * are copied; the rest are kept, and only what's out of place moves.
	 */
	private mirror(block: PinBlock, strip: Strip): boolean {
		const columns = this.freeze.columns;
		let made = false;
		const want: HTMLTableRowElement[] = [];
		const lifted = this.opened && this.opened.cell.column < columns ? this.opened.tr : null;
		for (const tr of Array.from(block.tbody.rows)) {
			const spacer = tr.hasClass(SPACER_CLASS);
			const text = spacer ? undefined : this.host.textOf(tr);
			let mirror = strip.mirrors.get(tr);
			// A row whose frozen cells read the same keeps its copy, as when a cell past them is typed in, or the column
			// padded again; and so does the open cell's row while its copy hides, until the cell closes and it's drawn anew.
			if (mirror && !spacer && showsBars(mirror.tr) && !showsBars(tr)) {
				// The row's contents came in where its bars were (BMT-217): the copy takes them in place too, as a press may be on it.
				fillBars(mirror.tr, rowCopy(tr, columns, null));
				mirror.text = text;
				mirror.cells = text === undefined ? undefined : cellsOf(text, this.host.columns).slice(0, columns).join('\u0000');
				made = true;
				this.copyMatches(tr, mirror.tr, columns);
			} else if (mirror && !spacer && mirror.text !== text && tr !== lifted) {
				const cells = text === undefined ? undefined : cellsOf(text, this.host.columns).slice(0, columns).join('\u0000');
				if (cells === mirror.cells) mirror.text = text;
				else mirror = undefined;
			}
			if (!mirror) {
				const cells = text === undefined ? undefined : cellsOf(text, this.host.columns).slice(0, columns).join('\u0000');
				mirror = { tr: spacer ? spacerCopy(tr, columns) : rowCopy(tr, columns, null), text, cells, height: '' };
				strip.mirrors.set(tr, mirror);
				strip.real.set(mirror.tr, tr);
				if (!spacer) {
					made = true;
					this.copyMatches(tr, mirror.tr, columns);
				}
			}
			if (spacer) {
				const height = (tr.firstElementChild as HTMLElement | null)?.style.height ?? '';
				if (height !== mirror.height) {
					mirror.height = height;
					(mirror.tr.firstElementChild as HTMLElement).style.height = height;
				}
				for (const name of EMPTY_VARIABLES) setStyle(mirror.tr, name, tr.style.getPropertyValue(name) || null);
			}
			want.push(mirror.tr);
		}
		const keep = new Set<Node>(want);
		for (let node = strip.tbody.firstChild; node; ) {
			const next = node.nextSibling;
			if (!keep.has(node)) node.remove();
			node = next;
		}
		let at = strip.tbody.firstChild;
		for (const tr of want) {
			if (tr === at) at = at.nextSibling;
			else strip.tbody.insertBefore(tr, at);
		}
		return made;
	}

	/** Draws a row's matches of Find's on its copy in the strip. */
	private copyMatches(tr: HTMLTableRowElement, copy: HTMLTableRowElement, columns: number): void {
		const row = this.host.matchedRow(tr);
		const found = row === null ? null : this.host.matchesOf(row);
		if (!found || row === null) return;
		paintMatches(copy, found.line, found.matches, columns);
		this.matchedCopies.add(row);
	}

	/** Takes everything off every block. */
	private clearAll(): void {
		const view = this.host.view;
		for (const block of this.host.pinBlocks) {
			if (!block) continue;
			block.dom.removeClass(PINS_CLASS, PIN_ROWS_CLASS, SINGLE_CLASS);
			for (const [name] of this.paint?.variables ?? []) block.dom.style.removeProperty(name);
			block.dom.style.removeProperty(PINNED_VARIABLE);
			this.realRows(block, null);
			const parts = this.parts.get(block);
			parts?.strip?.box.parentElement?.removeClass(HOLDS_STRIP_CLASS);
			parts?.strip?.box.remove();
			parts?.shadeRail?.box.remove();
			this.parts.delete(block);
		}
		this.dropHead();
		this.fit = { rows: false, columns: false };
		this.marked = false;
		this.marks();
		void view;
	}
}
