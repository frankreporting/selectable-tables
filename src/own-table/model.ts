import type { ChangeSet, Text } from '@codemirror/state';
import type { EditorView, Rect } from '@codemirror/view';
import { type App, Component, editorInfoField, getLinkpath, MarkdownRenderer, Platform } from 'obsidian';
import { CELL_CLASS, HOLDS_CELL_CLASS } from '../editor/cells';
import { type Bounds, boundsOf, type Grid, sameCell, writesCell } from '../editor/decide';
import { OWN_BORDERS_CLASS } from '../editor/freeze';
import { markedCells } from '../editor/freeze-mark';
import { hasSelects, pillsOf, selectsOf, type SelectList, splitValues } from '../editor/select-mark';
import { barClasses, barPlaceOf, barsRow, fillBars, INSET_VARIABLES, readsRtl, showsBars } from './bars';
import { fillPills, recolorPills, SELECT_CELL_CLASS } from './pills';
import { readRowLook, type RowRead } from '../editor/theme-paint';
import { type DrawnTable, openCells } from '../editor/layout';
import { type Cell, cellSource, rowCells, type Span } from '../editor/table-text';
import { announce, cellMessage, letGo, spokenText } from './announce';
import { fitColumns, linesAt, measureCell, measurePills, type Metrics, rowHeight, sideOf, textLines, type Words } from './estimate';
import { Bar, SLIDE_VARIABLE, SLIDES_CLASS, TIMELINE_VARIABLE, usesBars } from './bar';
import type { HeadPlace } from './header';
import { blockCount, blockHeight, blockOf, blockRows, blockSpans, bodyLayout, topInBlock } from './blocks';
import { EMPTY_BASE, EMPTY_EVEN, EMPTY_ODD, emptyRows } from './empty-rows';
import { domOf, looseDiv } from './dom';
import { BOX_CLASS, BOX_ID, turned } from './boxes';
import { covers, Heights, keptDrawn, type Reach, type RowRange, FAST, FAST_TEXT, FAST_TEXT_SPAN, Speed, type Visible, wanted, Way } from './heights';
import { measure, measureContent } from './metrics';
import { timed } from './profile';
import { type LineMatch, type Match, MATCH_SELECTOR, matchSpans, paintMatches } from './matches';
import { barPlace, type BarPlace, clampSlide, maxSlide, revealDelta } from './sideways';
import { type PinHost, Pins, ROW_ATTRIBUTE } from './pins';
import { showDown } from './pin-sums';
import { cellPlace } from './cell-write';
import { clickLinksAsContent, hoverLinksAsEditor } from './hover-links';
import { ACTIVE_COLUMN_CLASS, ACTIVE_ROW_CLASS, addButtons, addGrips, BUTTONS, gripOf, GRIPS, MovingGrip, tableControls } from './grips';
import type { DragTable } from './drag';
import { columnExtents, type DragArea, type Extent, type LineArea } from './drag-sums';
import { type Align, alignOf, cellsOf, columnAt, headColumns, type LineChange, linesOf, markdownOf, narrowedRows, rowSplices, type TableLines } from './shape';
import { copyRange, paintRange, rangeKey } from './range';

/** Starts the HTML Copy puts on the clipboard, as Obsidian's does: Obsidian's own paste then takes the Markdown instead. */
const HTML_MARK = '<!-- obsidian -->';

/**
 * Rows are drawn to AHEAD px past the pane the way the note last scrolled and BEHIND px the other way, and drawn again
 * once those drawn reach less than AHEAD_MARGIN or BEHIND_MARGIN past it (BMT-176). Every row in the page adds to each
 * layout, while a cell opens and at each frame of a fast scroll: drawn 1,500 px both ways, about 100 rows deep in a
 * long table against 55 to 60 near its ends, a cell in the middle opened slower than near the ends, and a fast scroll
 * blanked more. At this reach a cell opened 50 to 80 ms faster everywhere, frames came about twice as often at a
 * free-spinning wheel's speed, and a flick from rest or straight back ran past the rows no more than at 1,500 px
 * (BMT-151's spike). Drawing less than this blanked more: frames got shorter, but the note moved past the pane between
 * them. Before, 1,000 px both ways left one blank band in 2,935 captures at 3,000 and 6,000 px a second (STA-86's
 * timing runs), and what blanked the pane for seconds was each batch of rows taking longer than the last, from the
 * renderer's node iterators piling up in the page (see `renderBatch`).
 */
const AHEAD = 750;
const AHEAD_MARGIN = 600;
const BEHIND = 300;
const BEHIND_MARGIN = 200;
/**
 * How far past the pane rows are drawn, and drawn again, for now: as above, unless the debug switch holds rows back
 * (`drawAhead`), both ways alike, so empty rows can be looked at with the table still. Less than 0 leaves part of the
 * pane to them.
 */
let held: number | null = null;
/** For checks: draws rows only to `px` past the pane, both ways, or as usual with null. Each model draws again on its next draw. */
export function drawAhead(px: number | null): void {
	held = px;
}
/**
 * While a cell is open, rows already drawn are taken out only once they're KEEP_OPEN px past the pane, as before
 * BMT-176. Taken out closer, a fast mouse wheel down a long table with a cell open far above left a picture of that
 * cell's block's last rows on the screen, over the text after the table, until something drew over it. Only a real
 * wheel, on a visible window, showed it; no scripted scroll did.
 */
const KEEP_OPEN = 1500;
/** Before BMT-176: rows drawn to 1,500 px past the pane both ways, and drawn again once they reach less than 1,300 past it. */
const BEFORE = { reach: { above: 1500, below: 1500 }, margin: { above: 1300, below: 1300 } };
let before = false;

/**
 * How long a row held through a new layout waits for its scroll once the scroll is sent, in ms: CodeMirror makes it on
 * the measure after the layout's transaction, a frame later.
 */
const HOLD_MS = 400;
/** For comparing by hand and timing runs: rows drawn as before BMT-176, or as now. Each model draws again on its next draw. */
export function drawAsBefore(on: boolean): void {
	before = on;
}
/** How far rows are drawn past the pane, and how far those drawn reach before they're drawn again, for the way it scrolls. */
function reaches(way: 1 | -1): { reach: Reach; margin: Reach } {
	if (held !== null) return { reach: { above: held, below: held }, margin: { above: held, below: held } };
	if (before) return BEFORE;
	return way > 0
		? { reach: { above: BEHIND, below: AHEAD }, margin: { above: BEHIND_MARGIN, below: AHEAD_MARGIN } }
		: { reach: { above: AHEAD, below: BEHIND }, margin: { above: AHEAD_MARGIN, below: BEHIND_MARGIN } };
}
/** A table of no more rows than this is drawn whole, as Obsidian draws it: no rows come in as it scrolls. */
const WHOLE = 100;
/** Rows that leave the page are kept, to put back without rendering again; past this many, the oldest go. */
const SPARE = 400;
/** How long after a fast scroll stops its rows get their contents, in ms, if nothing slower comes first (BMT-215). */
const SETTLE = 120;
/**
 * A scroll that starts this soon after a wheel, trackpad or touch input, in ms, is the person's (BMT-215): only theirs
 * draws bars, so a jump made by a key, a link or CodeMirror's own scroll into view always draws the rows' contents.
 */
const INPUT_LEAD = 200;
/**
 * While a press is held, as on the scrollbar, the scroll pauses only once the note has stood still this long, in ms. In a
 * long table the scrollbar moves the note 150 to 200 px for each of its own, so a steady drag stands still for a frame
 * or two between steps, up to 57 ms, and a pause at each had the bars come and go, or never come (BMT-217).
 */
const HELD_PAUSE = 100;

/** On each of the plugin's table's blocks, beside Obsidian's own classes for its table. */
export const OWN_CLASS = 'selectable-tables-own';
/** On a table's first block and its last; a table of one block has both. */
const FIRST_CLASS = 'selectable-tables-first';
const LAST_CLASS = 'selectable-tables-last';
/** On the block holding the selected cell, or a range's last row, which draws above the others (`raiseBlock`). */
const RAISED_CLASS = 'selectable-tables-raised';
/** On rows that stand in for rows not drawn, above and below those that are. */
const SPACER_CLASS = 'selectable-tables-spacer';
/** On a hidden row that only keeps the drawn rows odd or even, for themes that stripe rows. */
const PARITY_CLASS = 'selectable-tables-parity';
/** On a block's hidden first and last rows, which only count for a theme's rules for a table's first and last rows. */
const EDGE_CLASS = 'selectable-tables-edge';
/** On rows painted over the theme's colors where they pin, or carry or lift an open cell: pins.ts's. */
const PAINTED_ROWS = ['selectable-tables-pinned-row', 'selectable-tables-carried', 'selectable-tables-lifted-row'];

/** What draws with a size the text can't tell: pictures and players. */
const MEDIA = 'img, video, audio, iframe';
/** Whether a picture or player has its size yet: a picture once it has loaded, a video once it knows its size. */
function sized(el: Element): boolean {
	if (el.instanceOf(HTMLImageElement)) return el.complete && el.naturalWidth > 0;
	if (el.instanceOf(HTMLVideoElement)) return el.readyState >= 1;
	return true;
}
/** The cells in some rows that hold a picture or a player. */
function mediaCells(rows: Iterable<HTMLTableRowElement>): HTMLTableCellElement[] {
	const cells = new Set<HTMLTableCellElement>();
	for (const tr of rows) {
		for (const el of Array.from(tr.querySelectorAll(MEDIA))) {
			const cell = el.closest('td, th');
			if (cell?.instanceOf(HTMLTableCellElement)) cells.add(cell);
		}
	}
	return [...cells];
}

/** A press on a cell: where it landed, and how many of the cell's drawn characters come before that place. */
export interface Click {
	x: number;
	y: number;
	visible: number | null;
	/** How many quick clicks it is: 2 for a double-click's second. */
	count: number;
}

type Caret = { offsetNode: Node; offset: number } | null;

/**
 * How many characters of a cell's drawn text, a `<br>` counting as one, come before the place a press landed, so the
 * open cell's caret can go to the same place in its own drawn text, where Live Preview hides the Markdown the same way.
 */
function visibleAt(td: HTMLTableCellElement, x: number, y: number): number | null {
	const doc = td.ownerDocument;
	const root = td.querySelector(':scope > .table-cell-wrapper') ?? td;
	let at: Caret = (doc as unknown as { caretPositionFromPoint?: (x: number, y: number) => Caret }).caretPositionFromPoint?.(x, y) ?? null;
	if (!at) {
		const range = (doc as { caretRangeFromPoint?: (x: number, y: number) => Range | null }).caretRangeFromPoint?.(x, y);
		at = range ? { offsetNode: range.startContainer, offset: range.startOffset } : null;
	}
	if (!at || !root.contains(at.offsetNode)) return null;
	const range = doc.createRange();
	range.setStart(root, 0);
	range.setEnd(at.offsetNode, at.offset);
	return range.toString().length + range.cloneContents().querySelectorAll('br').length;
}

/** A table line without its padding: no spaces beside its pipes, and runs of spaces as one. */
const unpadded = (line: string) => line.replace(/ *\| */g, '|').replace(/ {2,}/g, ' ').trim();

/** A height kept for a row with these cells, taken so that rows with the same cells each get one, in order. */
function takeHeight(heights: Map<string, number[]>, key: string): number | undefined {
	return heights.get(key)?.shift();
}

/** Whether two lines of a table have the same cells, padding aside, but for one column, -1 for none. */
function sameCells(a: string, b: string, columns: number, except: number): boolean {
	const before = cellsOf(a, columns);
	const after = cellsOf(b, columns);
	return before.every((cell, column) => column === except || cell === after[column]);
}

/** How narrow and wide a cell's content can be, measured. */
interface Size {
	min: number;
	max: number;
}

/** On a header cell holding settings, the table's or its column's: styles.css has it drop the space beside them. */
const MARK_CELL_CLASS = 'selectable-tables-mark-cell';

let ids = 0;

/** For the check script only: puts each row's estimated height off by up to this fraction, to test the corrections. */
let skew = 0;
export function skewEstimates(fraction: number): void {
	skew = fraction;
}
const skewed = (height: number, row: number) => (skew ? height * (1 + skew * Math.sin(row * 12.9898)) : height);

/** An empty element like `from`, with its attributes, made in `owner` and added to `parent` if given. */
function copyOf<T extends Element>(from: T, owner: Document, parent?: Element): T {
	const copy = domOf(owner).createEl(from.localName as keyof HTMLElementTagNameMap) as unknown as T;
	for (const { name, value } of Array.from(from.attributes)) copy.setAttribute(name, value);
	parent?.append(copy);
	return copy;
}

/** A cell's box, as Obsidian's own table puts one in each cell. An empty one holds a line break, as Obsidian's does. */
function cellBox(owner: Document, content: Node[] = []): HTMLDivElement {
	const box = domOf(owner).createDiv({ cls: 'table-cell-wrapper' });
	if (content.length) box.append(...content);
	else box.createEl('br');
	return box;
}

/** A spacer row: one cell across the table, or one per column for one that stands in for rows (`standIn`). */
function spacer(...classes: string[]): HTMLTableRowElement {
	// Only room for rows not drawn, so screen readers skip it: the rows' own numbers say where each one is.
	const tr = createEl('tr', { cls: [SPACER_CLASS, ...classes], attr: { 'aria-hidden': 'true' } });
	tr.createEl('td');
	return tr;
}

/**
 * A spacer that stands in for rows has a cell per column, so the theme draws the lines between columns on it as on
 * the rows drawn, and its empty rows line up with theirs (BMT-149). Its first cell, which holds its height, stays.
 */
function standIn(tr: HTMLTableRowElement, columns: number): void {
	const count = Math.max(1, columns);
	while (tr.cells.length > count) tr.lastElementChild?.remove();
	while (tr.cells.length < count) tr.createEl('td');
}

/** Sets a custom property on an element, or takes it off with null, only if it changed. */
function setVariable(el: HTMLElement, name: string, value: string | null): void {
	if (value === null) {
		if (el.style.getPropertyValue(name)) el.style.removeProperty(name);
	} else if (el.style.getPropertyValue(name) !== value) el.style.setProperty(name, value);
}

/** The renderer's children for a batch of rendered rows, such as embeds, and how many of its rows are still kept. */
interface Batch {
	component: Component;
	rows: number;
}

/** The heights a draw reads back from the page, and how the theme paints rows, the first time there are rows to read. */
interface Measured {
	rows: [number, number][];
	head: number;
	look: RowRead | null;
}

/** What part of the table is on screen, and the block CodeMirror keeps still as heights change, or -1. */
interface Window extends Visible {
	anchorBlock: number;
}

/**
 * One block of a table, as CodeMirror holds it: a table of its own, with the same columns as the others. Block 0
 * holds the header. Its body holds the block's rows near the pane, with spacers for the rest, and hidden rows for
 * a theme's rules on a table's first and last rows and on odd and even rows.
 */
interface Block {
	readonly index: number;
	readonly dom: HTMLElement;
	readonly table: HTMLTableElement;
	readonly colgroup: HTMLTableColElement;
	readonly thead: HTMLTableSectionElement | null;
	readonly tbody: HTMLTableSectionElement;
	readonly lead: HTMLTableRowElement;
	readonly above: HTMLTableRowElement;
	readonly parity: HTMLTableRowElement;
	readonly below: HTMLTableRowElement;
	/** Between the open cell's row and the rows drawn, while it's kept far from them. */
	readonly gap: HTMLTableRowElement;
	readonly tail: HTMLTableRowElement;
	/** The widths and columns on the page, to tell when the shape's differ. */
	applied: string;
	/** How the block follows its table's scrollbar, as last written: to tell when that changes. */
	dressed: string;
}

/** What placing a table's scrollbar reads from the page. */
interface BarRead {
	/** Whether the editor's wide tables move by a scrollbar, not in a box that scrolls. */
	bars: boolean;
	/** How far the table can move sideways: 0 for one no wider than its box. */
	slide: number;
	place?: BarPlace;
	left: number;
	width: number;
	height: number;
}

/** A scrollbar's least height, where a theme pads a table's box less: room for a Mac's bar when it's always shown. */
const BAR_HEIGHT = 12;

/**
 * How much of the pane's bottom the status bar hides, where it floats over the pane, beside the table's box: none in
 * a pane above another, or in a window with no status bar.
 */
function statusInset(scroller: HTMLElement, pane: DOMRect, box: DOMRect): number {
	const bottom = pane.top + scroller.clientTop + scroller.clientHeight;
	const status = scroller.ownerDocument.querySelector('.status-bar');
	if (!status) return 0;
	const rect = status.getBoundingClientRect();
	if (!rect.height || rect.top >= bottom || rect.bottom < bottom - 1 || rect.right <= box.left || rect.left >= box.right) return 0;
	return bottom - rect.top;
}

/**
 * One table in one editor, drawn by the plugin: the note's text decides what it shows, and only the rows near the
 * pane are in the page, with spacers standing in for the rest. It lives as long as the table does, across changes
 * to the note, and its DOM is kept while it lives, so CodeMirror can put it back when the table scrolls into view.
 */
/** What showing a cell reads from the page: the cell, the pane, and how much of the pane's bottom the status bar hides. */
/** What an open cell's caret has to stay clear of: the pinned rows' bottom on the screen, and the strip's room. */
export interface CaretRoom {
	under: number | null;
	sideways: boolean;
	clear: number;
}

interface ShowRead {
	cell: DOMRect;
	/** The cell's scroll margin above and below it, as `scrollIntoView` keeps it. */
	margin: number;
	/** Its scroll margins at its left and right, so a cell at a row's end takes the table back to its edge. */
	side: { left: number; right: number };
	top: number;
	bottom: number;
	/** How far down from the pane's top the frozen rows cover, the band above them included, for a cell that passes under them. */
	under: number;
	/** How far below the pane's top rows pin: the band left for the pinned header's column grips. */
	band: number;
	/** How far in from the box's start the frozen columns cover, for a cell that passes under them. */
	clear: number;
	/** Whether the cell is pinned down the note, or sideways: then it's always in view that way. */
	pinned: { rows: boolean; columns: boolean };
	/** For a key that went up into a frozen row: where the table's top is, to take it back there. */
	tableTop: number | null;
	/** The cell's real row pins itself at the pane's top from the next frame: it's in view down the note. */
	stuck: boolean;
}

/**
 * How wide a table's wrapper is with the table in it: the wrapper's own width, or, if the table runs past it, from the
 * wrapper's start to the table's far edge, with the wrapper's padding and border there. A theme can cap the wrapper at
 * the box, as Minimal's 100% table width and its setting that fits tables to the page do, or start the table in line
 * with the note's text, as that setting's automatic choice does, so a table too wide to fit ran past its wrapper, which
 * said there was little or nothing to move to, and its end was cut off (BMT-205). The wrapper's sideways move moves the
 * table with it, so the two edges are read in the same frame.
 */
function wrappedWidth(wrapper: HTMLElement, table: HTMLElement): number {
	const style = getComputedStyle(wrapper);
	const outer = wrapper.getBoundingClientRect();
	const inner = table.getBoundingClientRect();
	const reach =
		style.direction === 'rtl'
			? outer.right - inner.left + (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.borderLeftWidth) || 0)
			: inner.right - outer.left + (parseFloat(style.paddingRight) || 0) + (parseFloat(style.borderRightWidth) || 0);
	return Math.max(outer.width, reach);
}

/** What of CodeMirror's own picks its scroll anchor, which its types leave out. */
interface AnchorState {
	getScrollOffset?(): number;
	scrollAnchorAt?(offset: number): { from: number };
}

/**
 * Where the block CodeMirror keeps still starts, as CodeMirror itself picks it. How it does has changed: 1.16.2's reads
 * the scroll from the content's top, which the note's title and properties push down, and 1.15.1's from the scroller's.
 * Worked out here the older way, the last 80 px or so of each block counted as the next one's, so rows above the pane's
 * top there moved the note (BMT-233). Without CodeMirror's own, it's worked out the older way.
 */
function scrollAnchor(view: EditorView): { from: number } {
	const own = (view as unknown as { viewState?: AnchorState }).viewState;
	const scrollTop = view.scrollDOM.scrollTop * view.scaleY;
	if (own?.scrollAnchorAt) return own.scrollAnchorAt(own.getScrollOffset?.() ?? scrollTop);
	const line = view.lineBlockAtHeight(scrollTop + 8);
	const first = view.viewportLineBlocks[0];
	return first && line.from < view.viewport.from && first.top - scrollTop <= 200 ? first : line;
}

export class Model implements Span, DrawnTable, DragTable {
	readonly id = ++ids;
	view: EditorView | null = null;
	private readonly component = new Component();

	// The shape, from the text.
	private columns = 0;
	private aligns: Align[] = [];
	/** Each column's select list from the header, null for an ordinary column (BMT-207), and them as compared. */
	private selects: (SelectList | null)[] = [];
	private selectsKey = '';
	private widths: number[] = [];
	private headWords: Words[] = [];
	private rowWords: Words[][] = [];
	readonly heights = new Heights();
	private headHeight = 0;
	/** Whether `headHeight` was measured from the page, since the look last changed, rather than estimated. */
	private headMeasured = false;
	/** The part of the last move of the note, a fraction of a pixel, that its scroll couldn't take. */
	private scrollRest = 0;
	/**
	 * The body row at the pane's top when rows were last drawn, and how far into it, as a share of its height: null when
	 * the pane's top wasn't on the table's rows, or CodeMirror kept the note's bottom still, and once the table left the
	 * page (`leftPage`).
	 */
	private atTop: { row: number; share: number } | null = null;
	/**
	 * The row at the pane's top when the table was laid out again, held there until CodeMirror scrolls it back (BMT-213),
	 * or until `until`: a scroll of Obsidian's own, such as a return to a saved place, can take the place of the held row's,
	 * and a hold kept past it would keep the rows drawn around the row, not the pane.
	 */
	private hold: { row: number; share: number; until: number } | null = null;
	/**
	 * The row at the pane's top when the room first changed, for a new layout that waits for the room to hold still;
	 * `now` once the note scrolled some other way meanwhile, for the row at the pane's top when the layout comes.
	 */
	private later: { row: number; share: number } | null | 'now' | undefined = undefined;
	private metrics: Metrics | null = null;
	/** The shape is to be worked out again from the whole text. */
	private stale = true;
	/** How the theme paints body rows, read once rows are drawn, for the empty rows; read again for a new look. */
	private rowRead: RowRead | null = null;
	/** The note's text the shape holds for. A change from any other text works the shape out again. */
	private text: Text | null = null;
	/** Counts the shapes worked out from the whole text, so the blocks' decorations can tell their heights are old. */
	private generation = 0;
	/** The shape the blocks' decorations were made with, which gave CodeMirror their estimated heights. */
	decoratedShape = -1;
	/** The direction the box around the blocks was decorated with, which CodeMirror keeps on it. */
	decoratedDir = '';
	/** A box's new direction waits for the tables to be decorated again. */
	private turning = false;

	// The page.
	/** The blocks built, by index, kept while the table lives, as CodeMirror puts them in the page and takes them out. */
	private readonly blocks: (Block | undefined)[] = [];
	private selected = false;
	/** How far the table is scrolled sideways, which the box around its blocks takes back when CodeMirror makes it anew. */
	private scrollX = 0;
	private sideBox: HTMLElement | null = null;
	/**
	 * On a computer, the table's scrollbar, while it's wider than its box: its scroll is how far the table is moved
	 * sideways, and outlives the table leaving the pane, since the bar sits in the note's scroller.
	 */
	private bar: Bar | null = null;
	/** How far the table moves sideways at its bar's end. */
	private slide = 0;
	private readonly barKey = {};
	private readonly rendered = new Map<number, HTMLTableRowElement>();
	private readonly spare = new Map<number, HTMLTableRowElement>();
	/** The text each drawn row was drawn from. */
	private readonly drawnFrom = new WeakMap<HTMLTableRowElement, string>();
	/** The batch each rendered row came from, unloaded once none of its rows is kept. */
	private readonly batchOf = new WeakMap<HTMLTableRowElement, Batch>();
	private headText: string | null = null;
	/** The header is to be drawn again though its text is the same, as after Align, around its open cell. */
	private headStale = false;
	/** Select columns whose list changed: their drawn pills take their new colors on the next refresh (BMT-222). */
	private readonly relisted = new Set<number>();
	/**
	 * The table's direction, from its header's first cell, as Obsidian sets it on its table's box: a table whose first
	 * cell reads right to left runs right to left, its first column at the right.
	 */
	private dir = '';
	private drawn: RowRange = { first: 0, end: 0 };
	/** Which way the table last scrolled, so rows are drawn farther that way. */
	private readonly way = new Way();
	/** The note's scroll asked for the next draw (`scrolled`), so its speed is read there. */
	private byScroll = false;
	/** When the note last scrolled. */
	private scrolledAt = 0;
	/** When the person last used the wheel, the trackpad or a touch over the note (`input`). */
	private inputAt = 0;
	/** The scroll going on now began with the person's input, or took it on, since the note was last at rest. */
	private byInput = false;
	/** The scroll going on now is by a held press, a drag of the scrollbar (`HELD_PAUSE`). */
	private byPress = false;
	/** The note scrolled since the last frame (`watchPause`). */
	private scrolledInFrame = false;
	/** The frame callback that watches for a frame without a scroll, while a scroll goes on. */
	private pauseWatch = 0;
	/** How fast the note's scroll goes, read at each draw it asks for. */
	private readonly speed = new Speed();
	/** The table scrolls fast: rows that come in show gray bars, until it slows or stops (BMT-217). */
	private fast = false;
	/** Rows drawn may show bars, waiting for their contents. */
	private barsDrawn = false;
	/** Ends a fast scroll that stops: its rows get their contents. */
	private settleTimer: number | null = null;
	private readonly dirty = new Set<number>();
	private checkRows = false;
	/** Something changed that the page doesn't show yet. */
	private todo = true;
	/** The rows' heights are estimates again, and the drawn rows are to be measured. */
	private remeasure = false;
	private pending = false;
	private force = false;
	/**
	 * Cells holding a picture or a player, measured once it had its size, by their Markdown, a header cell's apart:
	 * the text alone can't say how wide they draw. Forgotten when the sizes change, and measured again.
	 */
	private readonly media = new Map<string, Size>();
	/** Cells to measure for their pictures and players, on the next measure. */
	private readonly mediaCells = new Set<HTMLTableCellElement>();
	/** The drawn rows' pictures and players are to be measured again, after the sizes changed. */
	private rescanMedia = false;
	private readonly mediaKey = {};
	private readonly drawKey = {};
	private readonly heightKey = {};
	private readonly showKey = {};
	private readonly matchKey = {};

	// The navigation layer's marks.
	/** The selected cell, row 0 being the header, drawn whenever its row is drawn: with a range, the end that moves. */
	private cell: Cell | null = null;
	private cellEl: HTMLTableCellElement | null = null;
	/** A range of cells, drawn on the rows in the page as they're drawn; none while one cell is selected. */
	private range: Bounds | null = null;
	/** The range each drawn row shows (`rangeKey`), so only rows whose part of the range changed are touched. */
	private readonly rangeShown = new WeakMap<HTMLTableRowElement, string>();
	/** Whether a row may still show a range, so a row put back in the page loses it. */
	private rangeDrawn = false;
	/** The block drawn above the others for the selection's outline (`raiseBlock`), or -1 for none. */
	private raised = -1;
	/** A cell to bring into view once its row is drawn. */
	private showing: Cell | null = null;
	/** The way the key that's showing a cell went, toward the table's start, if it did. */
	private toward: 'up' | 'left' | null = null;
	/** The cell being shown is brought into view sideways only (`showStill`). */
	private showSide = false;
	/** Find's matches and the Search pane's in the table, by body row, the header being -1, in their lines. */
	private matches = new Map<number, LineMatch[]>();
	/** The first match, to bring into view sideways once its row is drawn. */
	private revealMatch = false;
	/** Whether rows may hold matches drawn before, which a row kept out of the page brings back. */
	private painted = false;

	// The open cell.
	/** The row of the open cell, kept in the page however far the note scrolls from it, and its column. */
	private openRow: HTMLTableRowElement | null = null;
	private openColumn = -1;
	/** Columns that hold their pills already while the cell is open: a list made there again doesn't widen them twice (BMT-233). */
	private readonly pillsFit = new Set<number>();
	/** A cell to open once its row is drawn: `carried` for a pinned one deep in a table of more blocks (`whenDrawn`). */
	private toOpen: { cell: Cell; run: () => void; near?: boolean; carried?: boolean } | null = null;
	/** That pinned cell, whose row is kept in the page, as the open cell's is, until it opens. */
	private coming: Cell | null = null;

	// Frozen rows and columns, on a computer.
	private readonly pins = new Pins(this.pinHost());

	constructor(
		private readonly app: App,
		public from: number,
		public to: number,
		/** Selects the table whole. */
		private readonly select: (model: Model) => void,
		/** Opens a cell for editing, at a click in it, at its text's end, or emptied for typing over; says whether it opened now. */
		private readonly open: (model: Model, cell: Cell, at: Click | 'replace' | null, focus?: boolean) => boolean,
	) {
		this.component.load();
	}

	get count(): number {
		return this.heights.count;
	}

	/** How many blocks the table is drawn as. */
	get blockCount(): number {
		return blockCount(this.count);
	}

	/** Whether any of the table's blocks is in the page now. */
	get shown(): boolean {
		return this.blocks.some((block) => block?.dom.isConnected);
	}

	/** The blocks' elements built so far, by block, for the check script. */
	get boxes(): HTMLElement[] {
		return this.blocks.flatMap((block) => (block ? [block.dom] : []));
	}

	/** Tints the table as selected whole, or takes the tint off. */
	setSelected(on: boolean): void {
		this.selected = on;
		for (const block of this.blocks) block?.dom.toggleClass('is-selected', on);
		this.pins.dressHead();
	}

	// The selected cell and Find ---------------------------------------------------------------------------------

	/** The block a row is drawn in, the header being row 0, in the first. */
	blockOf(row: number): number {
		return row <= 0 ? 0 : blockOf(this.count, row - 1);
	}

	/** The table's rows and cells for the keys, the header being row 0: every row has every column, as drawn. */
	get grid(): Grid {
		const columns = this.columns;
		return { rows: this.count + 1, columns: () => columns };
	}

	markCell(cell: Cell | null, anchor: Cell | null = null): void {
		const kept = this.keptRow();
		this.cell = cell;
		// The selected cell's row is kept in the page while its block is, so typing on it opens it at once (`keptRow`).
		const keep = this.keptRow();
		if (keep !== kept && keep >= 0) {
			const tr = this.rendered.get(keep);
			if (!tr) this.schedule();
			else if (showsBars(tr)) this.fillNow();
		}
		this.range = cell && anchor && !sameCell(cell, anchor) ? boundsOf(anchor, cell) : null;
		if (this.range) this.rangeDrawn = true;
		if (!cell) this.showing = null;
		for (const block of this.blocks) block?.table.toggleClass(HOLDS_CELL_CLASS, !!cell);
		this.pins.holdCell(!!cell);
		// A range shows no outline on the cell moved to last, as Obsidian's range doesn't.
		this.pins.markRange(this.range);
		this.pins.markCell(this.range ? null : cell);
		this.paintCell();
		this.announceCell();
	}

	/**
	 * Says the selected cell to a screen reader as it moves, from the note's text, so it says the same pinned or not and
	 * whether its row is drawn yet (`announce.ts`, BMT-178). It speaks again when the table's rows change around it, as a
	 * row is added or deleted. A range says nothing yet.
	 */
	private announceCell(): void {
		const view = this.view;
		if (!view) return;
		const cell = this.range ? null : this.cell;
		if (!cell) {
			letGo(view, this);
			return;
		}
		const rows = this.count + 1;
		announce(view, this, `${cell.row}:${cell.column}:${rows}`, () => {
			const doc = view.state.doc;
			const table = { from: this.from, to: this.to };
			const header = cell.row === 0 ? '' : spokenText(cellSource(doc, table, { row: 0, column: cell.column }));
			return cellMessage(cell, rows, header, spokenText(cellSource(doc, table, cell)));
		});
	}

	/**
	 * What Copy puts on the clipboard for a range of cells, as Obsidian copies its own range: the Markdown table, the table
	 * as HTML, and Obsidian's table data (`copyRange`). The HTML is the Markdown rendered as Reading view renders it, in a
	 * document of its own, after Obsidian's marker.
	 */
	copy(anchor: Cell, head: Cell): [string, string][] {
		const view = this.view;
		if (!view) return [];
		const { markdown, rows, alignment } = copyRange(view.state.doc.sliceString(this.from, this.to).split('\n'), anchor, head);
		const scratch = activeDocument.implementation.createHTMLDocument('');
		const holder = looseDiv(scratch);
		const component = new Component();
		component.load();
		void MarkdownRenderer.render(this.app, markdown, holder, view.state.field(editorInfoField, false)?.file?.path ?? '', component);
		const html = holder.querySelector('table')?.outerHTML ?? '';
		component.unload();
		return [
			['text/plain', markdown],
			['text/markdown', markdown],
			['text/html', HTML_MARK + html],
			['obsidian/table', JSON.stringify({ rows, alignment })],
		];
	}

	/**
	 * After a freeze command's write, or Undo or Redo, the selected cell is shown once the new freeze is drawn: an
	 * unfrozen cell goes back to its place in the table, which can be above the pane or off to its left.
	 */
	showCellAfterFreeze(): void {
		const cell = this.cell;
		if (!cell) return;
		this.pins.afterPlacing(() => this.cell === cell && this.showCell(cell));
		// Undo and Redo scroll the note to the whole table after that, once CodeMirror measures it, a few frames on: the
		// cell is shown again right after that scroll (`afterScroll`).
		this.againAfterScroll = { cell, until: performance.now() + 500 };
	}

	private againAfterScroll: { cell: Cell; until: number } | null = null;

	/** CodeMirror is scrolling a range into view: a cell waiting for Undo's or Redo's scroll is shown after it. */
	afterScroll(): void {
		const again = this.againAfterScroll;
		const view = this.view;
		this.againAfterScroll = null;
		if (!again || !view || again.until < performance.now() || this.cell !== again.cell) return;
		// The handler runs before the scroll: the cell is shown on the measure's next pass, once the scroll has run.
		view.requestMeasure({ key: this.afterScrollKey, read: () => null, write: () => this.cell === again.cell && this.showCell(again.cell) });
	}

	private readonly afterScrollKey = {};

	/**
	 * Where the row held through a new layout starts in the note's text, for the scroll that brings it back to the pane's
	 * top, or null with none held.
	 */
	heldPlace(doc: Text): number | null {
		const hold = this.held();
		if (!hold || this.stale || hold.row >= this.count) return null;
		const { header } = linesOf(doc, this);
		return doc.line(header + 2 + hold.row).from;
	}

	/**
	 * The room changed, and the table will be laid out again once it holds still: the row at the pane's top now is the
	 * one held then. A later change before that keeps the first.
	 */
	holdLater(): void {
		if (this.later === undefined) this.later = this.atTop && this.shown ? { ...this.atTop } : null;
	}

	/**
	 * The note scrolled some other way while the table waited to be laid out again: the row at the pane's top when it's
	 * laid out is held, not the one noted, and the room changing again, as a sidebar still sliding does, notes none.
	 */
	forgetLater(): void {
		if (this.later !== undefined) this.later = 'now';
	}

	/** The room changed while another table's row is held: this one holds none through the layout to come. */
	holdNoneLater(): void {
		if (this.later === undefined) this.later = null;
	}

	/** The table won't be laid out for the room's change after all, its note being out of the page: nothing is noted. */
	dropLater(): void {
		this.later = undefined;
	}

	/**
	 * The table's blocks are all out of the page, so the pane's top isn't on its rows. A jump, such as Find's or a link's,
	 * takes the blocks out with no draw to say so, and the row they last had at the pane's top would stay: a new layout,
	 * in which CodeMirror briefly puts such a table back in the page, held it and scrolled the note back to it, from
	 * whichever table was on screen (BMT-213). What it draws in the note's scroller, outside its blocks, is put away too,
	 * its scrollbar (`Bar.park`) and its one header (`Header.hide`), since their places, read only while a block is in the
	 * page, would go stale as the note changes around them; a draw places them again.
	 */
	leftPage(): void {
		this.atTop = null;
		this.bar?.park(this.slide);
		this.pins.hideHead();
	}

	/** Whether a row of the table is held through a new layout. */
	get holding(): boolean {
		return this.held() !== null;
	}

	/** The row held through a new layout, if it's still held. */
	private held(): { row: number; share: number; until: number } | null {
		if (this.hold && performance.now() > this.hold.until) this.hold = null;
		return this.hold;
	}

	/**
	 * The scroll that brings the held row back is on its way, in the table's new decoration: the row is held until it
	 * comes, or for `HOLD_MS`. A hold waits for its scroll as long as it takes the table to be shaped and decorated, as in
	 * a tab behind another after a theme change.
	 */
	sendingHold(): void {
		if (this.hold) this.hold.until = performance.now() + HOLD_MS;
	}

	/** The row held through a new layout is let go: another table's row is held, or the note isn't in the page. */
	dropHold(): void {
		this.hold = null;
	}

	/**
	 * CodeMirror is scrolling `at` into view: the held row's own scroll, which puts it back at the pane's top, as far into
	 * it as it was, from where it's drawn now. It runs when CodeMirror has drawn and measured everything else. Any other
	 * scroll wins, and the row is no longer held.
	 *
	 * CodeMirror can still move the note in the same pass: a widget of Obsidian's that asks it for a place while it draws
	 * (`coordsAtPos`) measures again inside the pass, and that measure moved the note by a correction worked out before
	 * the new layout, about 12,000 px, the first time a long table was laid out again after it opened. So the row is put
	 * back once more when all that has run, before the frame is painted.
	 */
	placeHeld(at: number): boolean {
		const view = this.view;
		const hold = this.held();
		const place = view ? this.heldPlace(view.state.doc) : null;
		this.hold = null;
		if (!view || !hold || place === null || at !== place) {
			// Another scroll, Find's, Undo's or a key's, wins over a row noted to be held later too.
			this.forgetLater();
			return false;
		}
		if (!this.scrollToHeld(view, hold, at)) return false;
		queueMicrotask(() => {
			if (this.view === view && !this.stale && view.dom.isConnected) this.scrollToHeld(view, hold, at);
		});
		return true;
	}

	/** Scrolls the note so the held row is at the pane's top, as far into it as it was: false if it can't be placed. */
	private scrollToHeld(view: EditorView, hold: { row: number; share: number }, at: number): boolean {
		if (hold.row >= this.count) return false;
		const tr = this.rendered.get(hold.row);
		const index = blockOf(this.count, hold.row);
		const span = blockSpans(view.state.doc, this)[index];
		// A frozen row is drawn where it pins, or carried with the note: its place in the table is read from its block's
		// rows instead.
		const pinned = hold.row < this.pins.room.rows;
		const block = this.blocks[index];
		let rect: { top: number; bottom: number } | null = null;
		if (!pinned && tr?.isConnected) rect = tr.getBoundingClientRect();
		else if (block?.tbody.isConnected) {
			const top = block.tbody.getBoundingClientRect().top + this.heights.top(hold.row) - this.heights.top(blockRows(this.count, index).first);
			rect = { top, bottom: top + this.heights.get(hold.row) };
		}
		const scroller = view.scrollDOM;
		this.scrollRest = 0;
		if (!rect) {
			// Its block isn't in the page: placed by CodeMirror's heights and the table's, as a row not drawn yet is. The rows
			// around it are drawn on the measure after, and keep it still as they take their real heights.
			if (!span) return false;
			const docTop = view.documentTop - scroller.getBoundingClientRect().top - scroller.clientTop + scroller.scrollTop;
			const top = docTop + view.lineBlockAt(span.from).top + (index === 0 ? (this.metrics?.padTop ?? 0) : 0) + topInBlock(this.heights, hold.row, this.headHeight);
			const want = top + hold.share * this.heights.get(hold.row);
			if (Math.abs(want - scroller.scrollTop) > 0.5) scroller.scrollTop = want;
			return true;
		}
		const pane = scroller.getBoundingClientRect().top;
		const delta = rect.top + hold.share * (rect.bottom - rect.top) - pane;
		if (Math.abs(delta) > 0.5) scroller.scrollTop += delta;
		return true;
	}

	listAt({ row, column }: Cell): SelectList | null {
		return row > 0 && row <= this.count ? (this.selects[column] ?? null) : null;
	}

	/** Opens a cell for editing, with the caret at the end of its text, or a select cell's list: Enter on the selected cell. */
	openCell(cell: Cell): void {
		this.open(this, cell, null);
	}

	typeOver(cell: Cell, focus = true): boolean {
		return this.open(this, cell, 'replace', focus);
	}

	/**
	 * Runs `run` once a cell's row is drawn again, after an edit that changed the table's rows: the element drawn there now
	 * can be a row from before, and after an edit that changed the header, no row is drawn until the next measure. The
	 * cell is near where the pane is, so nothing scrolls first, which would move the note to the row's estimated place;
	 * a row the next draw doesn't reach is brought into view then.
	 */
	afterDraw(cell: Cell, run: () => void): void {
		this.toOpen = { cell, run, near: true };
		this.schedule(true);
	}

	get rtl(): boolean {
		return this.dir === 'rtl';
	}

	/** The table's direction, `rtl` or `ltr`, or empty for none: the box around its blocks takes it from its spec. */
	get direction(): string {
		return this.dir;
	}

	/** A cell's element where it's drawn on top, if its row is drawn: a pinned copy where it pins, else its own. */
	drawnCell(cell: Cell): HTMLTableCellElement | null {
		const scroller = this.view?.scrollDOM;
		if (!scroller) return null;
		const pinned = this.pins.pinnedCell(cell, scroller.getBoundingClientRect().top + scroller.clientTop)?.el;
		if (pinned?.isConnected) return pinned;
		const real = this.cellElement(cell);
		return real?.isConnected ? real : null;
	}

	/** A cell's element, if its row is drawn: row 0 is the header. */
	cellElement({ row, column }: Cell): HTMLTableCellElement | null {
		const tr = row === 0 ? this.blocks[0]?.thead?.firstElementChild : this.rendered.get(row - 1);
		return tr?.instanceOf(HTMLTableRowElement) ? (tr.cells[column] ?? null) : null;
	}

	/**
	 * Puts the selected cell's mark on its element, and a range's on the cells in it, as their rows come and go, and the
	 * handles' marks for a phone.
	 */
	private paintCell(): void {
		this.raiseBlock();
		this.paintHandles();
		this.paintRange();
		const el = this.cell && !this.range ? this.cellElement(this.cell) : null;
		if (el === this.cellEl) return;
		this.cellEl?.removeClass(CELL_CLASS);
		el?.addClass(CELL_CLASS);
		this.cellEl = el;
	}

	/**
	 * Draws the block holding the selected cell, or a range's last row, above the others. The outline reaches past its
	 * cells, and a wide table's blocks, each a layer of its own as it slides, draw each over the one before: so on a
	 * block's last row the next block's rows, which a theme such as Baseline fills, covered its bottom edge (BMT-194).
	 * Only a change of block touches the page, so a key within a block costs nothing more.
	 */
	private raiseBlock(): void {
		const row = this.range ? this.range.bottom : this.cell?.row;
		const index = row === undefined || this.blockCount < 2 ? -1 : this.blockOf(row);
		if (index === this.raised) return;
		this.blocks[this.raised]?.dom.removeClass(RAISED_CLASS);
		this.blocks[index]?.dom.addClass(RAISED_CLASS);
		this.raised = index;
	}

	/**
	 * Draws the range on the rows in the page, and takes it off rows it left: only rows whose part of it changed, so a key
	 * costs the same on any table, and a row coming into view costs a lookup.
	 */
	private paintRange(): void {
		if (!this.rangeDrawn) return;
		const range = this.range;
		const paint = (tr: Element | null | undefined, row: number) => {
			if (!tr?.instanceOf(HTMLTableRowElement)) return;
			const key = rangeKey(row, range);
			if ((this.rangeShown.get(tr) ?? '') === key) return;
			this.rangeShown.set(tr, key);
			paintRange(tr, row, range);
		};
		paint(this.blocks[0]?.thead?.firstElementChild, 0);
		for (const [row, tr] of this.rendered) paint(tr, row + 1);
	}

	/** The cells whose handles show on a phone or tablet, as marked. */
	private handleEls: [HTMLTableCellElement | null, HTMLTableCellElement | null] = [null, null];
	private focusShown = false;
	/** A row's handle: in the row the pointer is over, on a computer, and in the selected or open cell's row on a phone or tablet. */
	private readonly hoverGrip = new MovingGrip();
	private readonly activeGrip = new MovingGrip();
	/** The cell the pointer was last over, if any: a move inside it leaves the handle where it is. */
	private hoverCell: Element | null = null;

	/**
	 * On a phone or tablet, Obsidian shows the handles only for the open cell's row and column, and the + buttons only
	 * while a cell is open (its `setActiveDragHandles` and `has-focus`). On the plugin's table they show for the selected
	 * cell too, which a tap selects. Obsidian's classes do nothing on a computer, where `has-focus` marks an open cell's
	 * table, as on Obsidian's own.
	 */
	private paintHandles(): void {
		const open = this.openRow ? this.rowOfOpen() : null;
		const cell = this.cell ?? (open === null ? null : { row: open, column: this.openColumn });
		const row = cell ? this.cellElement({ row: cell.row, column: 0 }) : null;
		const column = cell ? this.cellElement({ row: 0, column: cell.column }) : null;
		const [wasRow, wasColumn] = this.handleEls;
		if (wasRow !== row) {
			wasRow?.removeClass(ACTIVE_ROW_CLASS);
			row?.addClass(ACTIVE_ROW_CLASS);
		}
		if (wasColumn !== column) {
			wasColumn?.removeClass(ACTIVE_COLUMN_CLASS);
			column?.addClass(ACTIVE_COLUMN_CLASS);
		}
		this.handleEls = [row, column];
		const mobile = !!this.view?.dom.ownerDocument.body.hasClass('is-mobile');
		// Its row's handle, which only a phone or tablet shows there: nothing pins on one, so the real row is on top.
		this.activeGrip.place(mobile ? row : null);
		const focus = open !== null || (mobile && !!this.cell);
		if (focus === this.focusShown && !focus) return;
		this.focusShown = focus;
		for (const block of this.blocks) block?.dom.toggleClass('has-focus', focus);
		this.pins.dressHead();
	}

	/**
	 * The pointer moved over a block, or over the one header: a row's handle goes in the row drawn on top at the pointer's
	 * height, at the table's first column, so it's there before the pointer reaches its place beside the row, from the
	 * margin too, where the pointer crosses no cell; and with a frozen column or a pinned row, in that copy of the row. A
	 * move inside the cell it was last over leaves it, and so does a scroll under a still pointer, since a change in the
	 * page is what each frame of a fast scroll would pay for (BMT-152). A phone or tablet shows only the selected or open
	 * cell's row's handle (`paintHandles`).
	 */
	private hoverRow(event: PointerEvent, dom: HTMLElement): void {
		if (event.pointerType === 'touch' || event.buttons || this.dragging) return;
		const target = event.target as Element;
		if (target.closest(GRIPS)) return;
		const cell = target.closest('td, th');
		if (cell && cell === this.hoverCell && this.hoverGrip.shown()) return;
		this.hoverCell = cell;
		if (dom.ownerDocument.body.hasClass('is-mobile')) return;
		timed('grip', () => this.hoverGrip.place(this.firstCellAt(dom, event.clientY)));
	}

	/** The pointer left a block, the box around the blocks, or the one header: the row's handle goes, if it's in there. */
	private leaveRows(dom: HTMLElement | null): void {
		this.hoverCell = null;
		if (dom && !this.dragging && this.hoverGrip.shown(dom)) this.hoverGrip.place(null);
	}

	private readonly onBoxMove = (event: PointerEvent) => {
		if (this.sideBox) this.hoverRow(event, this.sideBox);
	};

	private readonly onBoxLeave = () => {
		this.leaveRows(this.sideBox);
	};

	/** Puts the box around the blocks in `sideBox`, hearing its scroll and the pointer over it, or none with null. */
	private bindBox(box: HTMLElement | null): void {
		const was = this.sideBox;
		if (was === box) return;
		if (was) {
			was.removeEventListener('scroll', this.onSideways);
			was.removeEventListener('pointermove', this.onBoxMove);
			was.removeEventListener('pointerleave', this.onBoxLeave);
		}
		this.sideBox = box;
		if (box) {
			box.addEventListener('scroll', this.onSideways, { passive: true });
			box.addEventListener('pointermove', this.onBoxMove);
			box.addEventListener('pointerleave', this.onBoxLeave);
		}
	}

	/**
	 * The first cell of the row drawn on top at a height on the screen, found at the table's first column, or where the
	 * block shows the table from, where it has moved sideways; null where no row of the table is, as below it.
	 */
	private firstCellAt(dom: HTMLElement, y: number): HTMLTableCellElement | null {
		const table = this.blocks.find((block) => block?.dom === dom)?.table ?? dom.querySelector('table');
		if (!table) return null;
		const box = dom.getBoundingClientRect();
		const edges = table.getBoundingClientRect();
		const style = getComputedStyle(dom);
		const x = this.rtl
			? Math.min(edges.right, box.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight)) - 2
			: Math.max(edges.left, box.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft)) + 2;
		const hit = dom.ownerDocument.elementFromPoint(x, y)?.closest('td, th');
		if (!hit?.instanceOf(HTMLTableCellElement) || !this.owns(hit) || !this.cellOf(hit)) return null;
		const tr = hit.parentElement;
		// A row of bars has no handle: its cells are empty until the scroll settles.
		return tr?.instanceOf(HTMLTableRowElement) && !showsBars(tr) ? (tr.cells[0] ?? null) : null;
	}

	/** The cell an element of the table's blocks is in, a pinned copy's being its real cell; null outside its cells. */
	cellAt(target: Element): Cell | null {
		const el = target.closest('td, th');
		return el?.instanceOf(HTMLTableCellElement) && this.owns(el) ? this.cellOf(el) : null;
	}

	/**
	 * The cell a press on an element of the table's blocks is for, at a point on the screen: a pinned copy's real cell, and
	 * in a gap a pinned cell's rounded corner leaves, the pinned row's own cell beneath (`pressBeneath`).
	 */
	private cellPressed(target: Element, x: number, y: number): Cell | null {
		const pressed = target.closest('td, th');
		if (!pressed?.instanceOf(HTMLTableCellElement) || !this.owns(pressed)) return null;
		return this.cellAt(this.pins.pressBeneath(pressed, x, y) ?? pressed);
	}

	/** The cell drawn at a point on the screen, a pinned copy's being its real cell, or null where none of this table's is. */
	cellAtPoint(x: number, y: number): Cell | null {
		const hit = this.view?.dom.ownerDocument.elementFromPoint(x, y);
		return hit ? this.cellPressed(hit, x, y) : null;
	}

	/**
	 * Where the table and what pins it lie on the screen, for a drag across its cells (cell-drag.ts), measured from the
	 * block nearest `y`: the pane, above the status bar where that floats over it; the table as laid out; the box that clips
	 * it sideways; the pinned rows, from where they pin, while the table's top has passed there; and the strip's inner edge.
	 */
	dragArea(y: number): DragArea | null {
		const view = this.view;
		const layout = this.rowLayout(y);
		const columns = this.columnLayout();
		const boxEl = this.boxNow();
		if (!view || !layout || !columns || !boxEl) return null;
		const scroller = view.scrollDOM;
		const rect = scroller.getBoundingClientRect();
		const box = boxEl.getBoundingClientRect();
		const top = rect.top + scroller.clientTop;
		const bottom = top + scroller.clientHeight - statusInset(scroller, rect, box);
		const room = this.pins.room;
		const tableBottom = layout.top + layout.height;
		const rows = room.rows && layout.top < top + room.band ? { top: top + room.band, bottom: Math.min(top + room.height, tableBottom) } : null;
		return {
			pane: { top, bottom, left: rect.left + scroller.clientLeft, right: rect.left + scroller.clientLeft + scroller.clientWidth },
			table: { top: layout.top, bottom: tableBottom, left: columns.left, right: columns.left + columns.width },
			box: { left: box.left, right: box.right },
			rows,
			strip: this.pins.stripEdge(this.rtl),
			rtl: this.rtl,
		};
	}

	/**
	 * Where a dragged handle's line goes in a table where rows or columns pin, so it's drawn over them (drag.ts, BMT-180),
	 * measured from the block nearest `y`: `dragArea`, with the box the table moves sideways in, inside its borders; the
	 * table's left as laid out, its place on the screen less the sideways move its animation gives it now, read together so
	 * they agree; the top of its scrollbar; and how many rows and columns pin. Null where nothing pins.
	 */
	lineArea(y: number): LineArea | null {
		const pinned = this.pins.pinned;
		if (!pinned.rows && !pinned.columns) return null;
		const area = this.dragArea(y);
		const box = this.boxNow();
		const wrapper = this.blocks.find((each) => each?.dom.isConnected)?.table.parentElement;
		if (!area || !box || !wrapper) return null;
		const left = box.getBoundingClientRect().left + box.clientLeft;
		const transform = getComputedStyle(wrapper).transform;
		const moved = transform && transform !== 'none' ? new DOMMatrixReadOnly(transform).m41 : 0;
		const bar = this.bar?.dom.getBoundingClientRect().top ?? null;
		const room = this.pins.room;
		return { ...area, inner: { left, right: left + box.clientWidth }, rest: area.table.left - moved, bar, frozen: { rows: room.rows, columns: room.columns } };
	}

	/** The cell a drawn cell element is, or null for a filler row's. */
	private cellOf(el: HTMLTableCellElement): Cell | null {
		const tr = el.parentElement;
		if (!tr?.instanceOf(HTMLTableRowElement)) return null;
		// A copy of the frozen rows, or of a row's frozen cells in the strip beside the table: its real cell.
		const copied = tr.getAttribute(ROW_ATTRIBUTE);
		if (copied !== null) return { row: Number(copied), column: el.cellIndex };
		const real = this.pins.realRow(tr)?.cells[el.cellIndex];
		if (real) return this.cellOf(real);
		if (tr === this.blocks[0]?.thead?.firstElementChild) return { row: 0, column: el.cellIndex };
		for (const [row, drawn] of this.rendered) if (drawn === tr) return { row: row + 1, column: el.cellIndex };
		return null;
	}

	/**
	 * Runs `run` once a cell's row is drawn, bringing the real row into view: a cell to open that isn't drawn yet.
	 *
	 * A cell of the pinned rows, as pressed deep in a table of more blocks, opens where it's pinned instead, with the note
	 * where it is (STA-93): its real row, in the first block at the table's top, is carried down to where the rows pin
	 * (pins.ts, `carried`), and the cell opens once it's there. The note's selection goes in the cell's text first,
	 * without scrolling, so CodeMirror draws the first block, as it does while a cell is open.
	 */
	whenDrawn(cell: Cell, run: () => void): void {
		const view = this.view;
		if (view && cell.row < this.pins.room.rows && this.blockCount > 1) {
			this.toOpen = { cell, run, carried: true };
			this.coming = cell;
			this.pins.willOpen(cell);
			// After the press's or key's own handling, outside any update of the note.
			queueMicrotask(() => {
				if (this.coming !== cell || this.view !== view) return;
				const place = cellPlace(view.state.doc, this, cell);
				if (place) view.dispatch({ selection: { anchor: place.from }, annotations: writesCell.of(true) });
			});
			this.todo = true;
			this.schedule(true);
			return;
		}
		this.endComing();
		this.toOpen = { cell, run };
		this.showing = cell;
		this.toward = null;
		this.showReal = true;
		this.showSide = false;
		if (!this.cellElement(cell)?.isConnected) this.scrollToEstimate(cell.row - 1);
		this.requestShow();
	}

	/** Whether the cell showing is shown as its real cell, not where it's pinned: a cell about to open. */
	private showReal = false;

	/** Opens the pinned cell waiting deep in the table, now its row is carried to where it pins. */
	private openComing(waiting: { cell: Cell; run: () => void }): void {
		waiting.run();
		// It didn't open, as when another cell opened first: its row goes back.
		if (this.coming === waiting.cell) this.endComing();
	}

	/** No pinned cell waits to open any more: its row isn't kept in the page or carried. */
	private endComing(): void {
		if (!this.coming) return;
		this.coming = null;
		this.pins.willOpen(null);
		this.todo = true;
		this.schedule(true);
	}

	/** The body row kept in the page away from the rows drawn: the open cell's, a pinned cell's about to open, or the selected cell's. */
	private heldRow(): { index: number; tr: HTMLTableRowElement } | null {
		const open = this.rowOfOpen();
		if (open !== null) return open > 0 && this.openRow ? { index: open - 1, tr: this.openRow } : null;
		const index = this.keptRow();
		const tr = index >= 0 ? this.rendered.get(index) : undefined;
		return tr ? { index, tr } : null;
	}

	/**
	 * The body row drawn wherever the pane is, besides the open cell's, or -1: a pinned cell's about to open, or else the
	 * selected cell's. Typing on a selected cell opens its editor inside the key's own event, so the key types there, which
	 * needs the cell drawn: a pinned row's real row sits at the table's top, far from where it shows deep in a long table,
	 * and CodeMirror keeps that block in the page while the cell is selected, since the note's selection, the plugin's caret
	 * for the selected cell, sits in the cell's row (BMT-159).
	 */
	private keptRow(): number {
		const cell = this.coming ?? this.cell;
		return cell && cell.row > 0 && cell.row <= this.count ? cell.row - 1 : -1;
	}

	/**
	 * Keeps the open cell's row in the page while it's open, however far the note scrolls, so typing still reaches its
	 * editor: CodeMirror keeps the block holding the note's selection in the page, and the selection follows the cell's
	 * caret. Its other cells are drawn again in place as they change. Closed, the row is drawn again whole.
	 */
	holdOpen(tr: HTMLTableRowElement | null, column: number): void {
		const was = this.rowOfOpen();
		const wasRow = this.openRow;
		this.openRow = tr;
		this.openColumn = column;
		this.pillsFit.clear();
		if (tr) this.coming = null;
		const row = tr ? this.rowOfOpen() : null;
		this.pins.openCell(tr, row === null ? null : { row, column });
		this.paintHandles();
		if (tr) return;
		// The columns kept their widths while the cell was open: they fit their text again now, once (BMT-162).
		const fitted = !!wasRow && !!this.metrics && !this.stale && this.refit();
		// Tab and Enter open the next cell right after.
		if (fitted) this.showOpenAfterFit();
		if (was === null) {
			if (!fitted) return;
			this.todo = true;
			this.refresh();
			return;
		}
		// The cell that closed still shows its text from before it opened, so the row is drawn again, in place if another
		// of its cells opens before then.
		if (wasRow) this.drawnFrom.delete(wasRow);
		if (was === 0) this.headText = null;
		else this.dirty.add(was - 1);
		this.todo = true;
		this.refresh();
		this.schedule(true);
	}

	/**
	 * The columns were fitted: the open cell is shown again once the frozen columns have their new widths, or it would sit
	 * where they were, partly under them. A cell that stays open (`still`) is shown sideways only, and only where it's on
	 * screen: the note may have scrolled away from it since the last key, before the pause wrote it (BMT-233).
	 */
	private showOpenAfterFit(still = false): void {
		this.pins.afterPlacing(() =>
			// After this measure's writes: the cell's own showing, read before the frozen columns were placed, ends in them.
			queueMicrotask(() => {
				const open = this.rowOfOpen();
				if (open === null) return;
				if (still) this.showStill({ row: open, column: this.openColumn });
				else this.showCell({ row: open, column: this.openColumn });
			}),
		);
	}

	/** Whether the open cell's element is still in its row, and that row still one of the table's. */
	holdsOpen(el: HTMLTableCellElement): boolean {
		return !!this.openRow && this.openRow.cells[this.openColumn] === el && this.rowOfOpen() !== null;
	}

	/** The open cell's row, 0 being the header, or null. */
	rowOfOpen(): number | null {
		const tr = this.openRow;
		if (!tr) return null;
		if (tr === this.blocks[0]?.thead?.firstElementChild) return 0;
		for (const [row, drawn] of this.rendered) if (drawn === tr) return row + 1;
		return null;
	}

	/** Something in the note changed height: a row carried down with the note is placed again (STA-93). */
	keepCarried(): void {
		this.pins.keepCarried();
		// And the one header's track, which holds the table's place in the note.
		if (this.pins.headed) this.placeBar();
	}

	/** The open cell's editor changed its height: the rows are measured again, and what pins is placed again. */
	cellResized(): void {
		this.schedule(true);
		this.pins.measure();
	}

	/**
	 * Brings a cell into view, just far enough, as `nearest` does: down the note, and sideways through the table's
	 * scrollbar or box. A row that isn't drawn, such as row 2,000 after Cmd+↓, is scrolled to from its estimated place,
	 * which the scroll's own measure draws, and the cell is then shown from where it's really drawn, before the frame is
	 * painted. The note's scroll, not the cell's own `scrollIntoView`, which would scroll the box that clips the table.
	 */
	showCell(cell: Cell, toward?: 'up' | 'left'): void {
		const view = this.view;
		if (!view) return;
		this.forgetLater();
		this.showing = cell;
		this.toward = toward ?? null;
		this.showReal = false;
		this.showSide = false;
		// A cell of the pinned rows is shown where they're pinned, so it needn't be drawn, unless a key goes up into
		// them, which takes the table back to its top.
		const pinnedRow = cell.row < this.pins.room.rows;
		if (toward === 'up' && pinnedRow && !this.cellElement(cell)?.isConnected) this.scrollToEstimate(-1);
		else if ((!pinnedRow || !this.shown) && !this.cellElement(cell)?.isConnected) this.scrollToEstimate(cell.row - 1);
		this.requestShow();
	}

	/** Brings a cell that's on screen into view sideways, the note staying where it is. A cell already waiting to be shown goes first. */
	private showStill(cell: Cell): void {
		if (this.showing || !this.cellElement(cell)?.isConnected) return;
		this.showing = cell;
		this.showSide = true;
		this.requestShow();
	}

	/** Forgets a cell it was about to bring into view: a drag across cells scrolls the note itself. */
	holdStill(): void {
		this.showing = null;
		this.toward = null;
		this.showSide = false;
	}

	/** Moves the table sideways back to its start, for a key that went left into a frozen column. */
	slideToStart(): void {
		if (this.bar) this.bar.scroll = 0;
		else {
			const box = this.boxNow();
			if (box) box.scrollLeft = 0;
		}
	}

	/**
	 * Keeps an open cell's caret in view, sideways and clear of what's pinned: its editor scrolls the note to the caret
	 * itself, and takes a caret under the pinned rows for one in view. Runs in a measure's write, with the caret's place.
	 */
	showCaret(cell: Cell, caret: Rect, room: CaretRoom): void {
		const view = this.view;
		if (!view) return;
		if (room.under !== null && caret.top < room.under) view.scrollDOM.scrollTop -= room.under - caret.top;
		// A frozen column's cell stays where the strip is, so its caret is always in view sideways.
		if (room.sideways) this.showSideways(caret.left - 4, caret.right + 4, room.clear);
	}

	/**
	 * Whether the open cell's own editor should leave the note's scroll alone as it shows its caret: its row is carried
	 * where rows pin, so it's in view wherever the note is. Its place on the screen follows the note's scroll a frame
	 * late, since the move runs on the note's scroll timeline, so the editor, reading it in the frame after CodeMirror
	 * moved the note for the cell growing, took the caret for one above the pane and scrolled the note back up most of
	 * that way (BMT-182). Sideways the plugin keeps the caret in view itself (`showCaret`).
	 */
	carriesOpen(): boolean {
		return this.pins.carriesOpen();
	}

	/** What an open cell's caret has to stay clear of, read in a measure's read: the pinned rows' bottom, and the strip. */
	caretRoom(cell: Cell): CaretRoom {
		const view = this.view;
		const room = this.pins.room;
		const scroller = view?.scrollDOM;
		const under = scroller && room.rows && cell.row >= room.rows ? scroller.getBoundingClientRect().top + scroller.clientTop + room.height + 4 : null;
		const sideways = cell.column >= room.columns;
		return { under, sideways, clear: sideways && room.columns ? this.stripClear() : 0 };
	}

	/** How far in from the table's box the strip of frozen columns covers, read from the page. */
	private stripClear(): number {
		const box = this.boxNow();
		const rtl = this.dir === 'rtl';
		const edge = box ? this.pins.stripEdge(rtl) : null;
		if (!box || edge === null) return 0;
		const rect = box.getBoundingClientRect();
		const start = rect.left + box.clientLeft;
		return Math.max(0, rtl ? start + box.clientWidth - edge : edge - start);
	}

	/** Scrolls the note so a row, -1 for the header, is in the pane by its estimated place, before it's drawn. */
	private scrollToEstimate(row: number): void {
		const view = this.view;
		if (!view || this.stale) return;
		const index = row < 0 ? 0 : blockOf(this.count, row);
		const span = blockSpans(view.state.doc, this)[index];
		if (!span) return;
		const scroller = view.scrollDOM;
		const docTop = view.documentTop - scroller.getBoundingClientRect().top - scroller.clientTop + scroller.scrollTop;
		const top = docTop + view.lineBlockAt(span.from).top + (index === 0 ? (this.metrics?.padTop ?? 0) : 0) + (row < 0 ? 0 : topInBlock(this.heights, row, this.headHeight));
		const bottom = top + (row < 0 ? this.headHeight : this.heights.get(row));
		const margin = 16;
		if (top - margin < scroller.scrollTop) scroller.scrollTop = top - margin;
		else if (bottom + margin > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = bottom + margin - scroller.clientHeight;
	}

	/** Shows the cell waiting to be shown, on the next measure, once its row is drawn and measured. */
	private requestShow(): void {
		const view = this.view;
		if (!view || !this.showing) return;
		view.requestMeasure({ key: this.showKey, read: () => timed('measure', () => this.readShow()), write: (read) => timed('draw', () => this.writeShow(read)) });
	}

	/**
	 * Where the cell to show is, and what covers the cells that pass under what's pinned. A pinned cell is measured where
	 * it's drawn on top: a copy in the strip, or in a long table's one header.
	 */
	private readShow(): ShowRead | null {
		const view = this.view;
		const cell = this.showing;
		if (!view || !cell) return null;
		const scroller = view.scrollDOM;
		const pane = scroller.getBoundingClientRect();
		const top = pane.top + scroller.clientTop;
		const room = this.pins.room;
		const pinned = this.showReal ? null : this.pins.pinnedCell(cell, top);
		const real = this.cellElement(cell);
		const el = (this.toward !== 'up' && pinned?.el?.isConnected ? pinned.el : null) ?? (real?.isConnected ? real : null);
		if (!el) return null;
		const rect = el.getBoundingClientRect();
		const bottom = top + scroller.clientHeight - statusInset(scroller, pane, rect);
		const style = getComputedStyle(el);
		const side = { left: parseFloat(style.scrollMarginLeft) || 0, right: parseFloat(style.scrollMarginRight) || 0 };
		const first = this.blocks[0]?.table;
		const tableTop = this.toward === 'up' && pinned?.rows && first?.isConnected ? first.getBoundingClientRect().top : null;
		return {
			cell: rect,
			margin: parseFloat(style.scrollMarginTop) || 0,
			side,
			top,
			bottom,
			under: room.rows && cell.row >= room.rows ? room.height : 0,
			band: room.band,
			clear: room.columns && cell.column >= room.columns ? this.stripClear() : 0,
			// A cell about to open in a frozen column opens where the strip is: the table stays where it is sideways.
			pinned: { rows: !!pinned?.rows, columns: !!pinned?.columns || (this.showReal && cell.column < room.columns) },
			stuck: !!pinned?.stuck,
			tableTop,
		};
	}

	private writeShow(read: ShowRead | null): void {
		const view = this.view;
		if (!view || !read) return;
		const toward = this.toward;
		this.showing = null;
		this.toward = null;
		this.showReal = false;
		const sideways = this.showSide;
		this.showSide = false;
		const { cell, side, pinned } = read;
		if (sideways) {
			if (!pinned.columns && cell.bottom > read.top && cell.top < read.bottom) this.showSideways(cell.left - side.left, cell.right + side.right, read.clear);
			return;
		}
		const down = read.stuck && read.tableTop === null ? 0 : showDown({ ...read, cellTop: cell.top, cellBottom: cell.bottom, pinned: pinned.rows });
		if (down) view.scrollDOM.scrollTop += down;
		// Sideways the same: a cell in a frozen column is always in view, and a key that went left into one takes the table
		// back to its start.
		if (pinned.columns) {
			if (toward === 'left') this.slideToStart();
		} else this.showSideways(cell.left - side.left, cell.right + side.right, read.clear);
	}

	/**
	 * Find's matches in the table, and the Search pane's, from the decorations Obsidian lays over the note's text, which
	 * the table's blocks hide: they're drawn in their cells instead, as the rows holding them are drawn.
	 */
	setMatches(matches: readonly Match[], doc: Text): void {
		const byRow = matchSpans(matches, doc, this);
		const same = byRow.size === this.matches.size && [...byRow].every(([row, list]) => JSON.stringify(list) === JSON.stringify(this.matches.get(row)));
		if (same) return;
		const touched = new Set([...this.matches.keys(), ...byRow.keys()]);
		this.matches = byRow;
		this.revealMatch = byRow.size > 0;
		if (byRow.size) this.painted = true;
		for (const row of touched) this.paintRowMatches(row);
		this.requestMatch();
	}

	/** Whether the table holds any of Find's matches, or the Search pane's. */
	get hasMatches(): boolean {
		return this.matches.size > 0;
	}

	/** Draws a drawn row's matches, -1 being the header, and takes off those it had. */
	private paintRowMatches(row: number): void {
		const tr = row < 0 ? this.blocks[0]?.thead?.firstElementChild : this.rendered.get(row);
		const view = this.view;
		if (!view || row >= this.count) return;
		// The pinned rows' copies show them even where the real row isn't drawn, deep in a long table.
		this.pins.paintMatches(row);
		if (!tr?.instanceOf(HTMLTableRowElement) || showsBars(tr)) return;
		const { header } = linesOf(view.state.doc, this);
		paintMatches(tr, view.state.doc.line(row < 0 ? header : header + 2 + row).text, this.matches.get(row) ?? []);
	}

	/**
	 * Brings the first match into view sideways, once its row is drawn: Obsidian's own scroll takes it into view down the
	 * note. Only a drawn row asks for a measure, since each pass of drawing rows calls this, and a measure asked for in
	 * every pass of a far jump restarts CodeMirror's measure loop until it gives up.
	 */
	private requestMatch(): void {
		const view = this.view;
		if (!view || !this.revealMatch) return;
		const first = Math.min(...this.matches.keys());
		const tr = first < 0 ? this.blocks[0]?.thead?.firstElementChild : this.rendered.get(first);
		if (!tr?.isConnected) return;
		view.requestMeasure({
			key: this.matchKey,
			read: () => {
				const el = tr.isConnected ? tr.querySelector(MATCH_SELECTOR) : null;
				const cell = el?.closest('td, th');
				// A match in a frozen column shows where the strip is: the table stays where it is sideways.
				const pinned = cell?.instanceOf(HTMLTableCellElement) && cell.cellIndex < this.pins.room.columns;
				return el ? { rect: el.getBoundingClientRect(), pinned, clear: pinned ? 0 : this.stripClear() } : null;
			},
			write: (found) => {
				if (!found) return;
				this.revealMatch = false;
				if (!found.pinned) this.showSideways(found.rect.left, found.rect.right, found.clear);
			},
		});
	}

	destroy(): void {
		this.endPace();
		this.pins.destroy();
		this.toOpen = null;
		this.component.unload();
		this.bar?.destroy();
		this.bar = null;
		this.bindBox(null);
		this.view = null;
	}

	// The shape --------------------------------------------------------------------------------------------------

	/** Works out the whole shape from the text, if it's stale or the sizes it was worked out with changed. */
	ensureShape(doc: Text, metrics: Metrics | null): void {
		if (!metrics) return;
		if (this.stale || this.metrics !== metrics) this.shape(doc, metrics);
	}

	/** Whether the shape is known, so the table's height can be given before it's drawn. */
	get shaped(): boolean {
		return !this.stale && !!this.metrics;
	}

	/** Which shape the table has, or 0 for none yet. */
	get shapeId(): number {
		return this.shaped ? this.generation : 0;
	}

	/** For the check script: a row's height as estimated from its text at the columns' widths, -1 for the header. */
	estimatedHeight(row: number): number | null {
		const words = row < 0 ? this.headWords : this.rowWords[row];
		return words && this.metrics ? rowHeight(words, this.widths, this.metrics, row < 0) : null;
	}

	/** For the check script: how many lines a cell is estimated to take at its column's width, -1 for the header's row. */
	estimatedLines(row: number, column: number): number | null {
		const words = (row < 0 ? this.headWords : this.rowWords[row])?.[column];
		return words && this.metrics ? linesAt(words, (this.widths[column] ?? 0) - sideOf(column, this.widths.length, this.metrics)) : null;
	}

	/**
	 * A block's height, with the box's padding above the first and below the last, as estimated: below a table that
	 * slides, with room for its bar.
	 */
	blockHeight(block: number): number {
		const padTop = this.metrics?.padTop ?? 0;
		return blockHeight(this.heights, block, this.headHeight, padTop, this.padBottom() + (this.slides ? BAR_HEIGHT : 0));
	}

	/** The padding below the table, as the theme gives a table's box. */
	private padBottom(): number {
		return (this.metrics?.pad ?? 0) - (this.metrics?.padTop ?? 0);
	}

	private shape(doc: Text, metrics: Metrics): void {
		// Rows showing bars get their contents on the next draw.
		this.endPace();
		const { header, count } = linesOf(doc, this);
		const lines = Array.from({ length: count }, (_, r) => doc.line(header + 2 + r).text);
		const headLine = doc.line(header).text;
		const delimiter = rowCells(header < doc.lines ? doc.line(header + 1).text : '');
		let columns = Math.max(delimiter.length, rowCells(headLine).length);
		for (const line of lines) columns = Math.max(columns, rowCells(line).length);
		const changedColumns = columns !== this.columns;
		const sameLook = this.metrics === metrics;
		this.columns = columns;
		const aligns = Array.from({ length: columns }, (_, c) => alignOf(delimiter[c] ?? ''));
		const realigned = aligns.some((align, c) => align !== this.aligns[c]);
		this.aligns = aligns;
		this.metrics = metrics;
		// A select list made, changed or taken away changes how its column's cells draw and measure.
		const selects = selectsOf(headLine, columns);
		const selectsKey = JSON.stringify(selects);
		const reselected = selectsKey !== this.selectsKey;
		this.selects = selects;
		this.selectsKey = selectsKey;
		this.headWords = cellsOf(headLine, columns).map((text) => this.withMedia(text, true, measureCell(text, metrics, true, measure)));
		this.rowWords = lines.map((line) => this.measureRow(line));
		this.widths = this.fit();
		// Fitted to the text there is now: a list made after this widens its column once more.
		this.pillsFit.clear();
		if (!sameLook) this.headMeasured = false;
		this.estimateHead();
		const estimates = this.rowWords.map((cells, r) => skewed(rowHeight(cells, this.widths, metrics, false), r));
		// A look that changed measures everything anew; otherwise rows the change left keep the height they were drawn at.
		if (!sameLook) this.before = null;
		this.heights.splice(0, this.heights.count, this.startHeights(lines, estimates));
		this.stale = false;
		this.generation++;
		this.text = doc;
		// Lists taken since the last draw count too: a change worked out and then replaced leaves them here.
		const recolors = this.relisted.size > 0;
		this.relisted.clear();
		if (changedColumns) this.redrawAll();
		else if (realigned || reselected || recolors) {
			// A row's text can be the same, as when Align changes only the delimiter row: the header is drawn again too, in
			// place.
			this.redrawRows();
			this.headStale = true;
		}
		this.checkRows = true;
		this.todo = true;
		this.remeasure = true;
	}

	private measureRow(line: string): Words[] {
		return cellsOf(line, this.columns).map((text, column) => this.measureBody(text, column));
	}

	/** A body cell's words: its pills', in a select column. */
	private measureBody(text: string, column: number): Words {
		return this.selects[column] ? measurePills(splitValues(text), this.metrics!, measure) : this.withMedia(text, false, measureCell(text, this.metrics!, false, measure));
	}

	/** A cell's words, as wide as its picture or player measured, once it has been. */
	private withMedia(text: string, header: boolean, words: Words): Words {
		const size = this.media.size ? this.media.get(`${header ? 'h' : 'd'}\u0001${text}`) : undefined;
		return size ? { ...words, min: size.min, max: size.max } : words;
	}

	/** Column widths from every cell's size. */
	private fit(): number[] {
		const mins = this.headWords.map((w) => w.min);
		const maxs = this.headWords.map((w) => w.max);
		for (const cells of this.rowWords) {
			cells.forEach((w, c) => {
				if (w.min > mins[c]!) mins[c] = w.min;
				if (w.max > maxs[c]!) maxs[c] = w.max;
			});
		}
		return fitColumns(mins, maxs, this.metrics!);
	}

	/**
	 * The note changed, from `oldDoc` to `doc`: the table, already placed at its new span, follows it. Untouched,
	 * it keeps its shape. A change in it measures the rows the change touched again. A change from a text other
	 * than the one the shape holds for, such as a transaction worked out and then replaced, starts again from the
	 * whole text.
	 */
	track(oldDoc: Text, doc: Text, before: TableLines, change: LineChange | null, changes: ChangeSet | null = null): void {
		if (this.text !== oldDoc) {
			this.stale = true;
			this.checkRows = true;
			this.todo = true;
		} else if (change || linesOf(doc, this).count !== before.count) this.edit(oldDoc, doc, before, change, changes);
		this.text = doc;
	}

	/**
	 * The table's text changed: rows a change touched are measured again, and the rest keep their sizes. A change
	 * to the header, the delimiter or the number of columns works the whole shape out again.
	 */
	private edit(oldDoc: Text, doc: Text, before: TableLines, change: LineChange | null, changes: ChangeSet | null): void {
		this.checkRows = true;
		this.todo = true;
		if (this.stale || !this.metrics) return;
		const now = linesOf(doc, this);
		if (change && now.count === before.count && this.repadded(oldDoc, doc, before, now, change, changes)) return;
		const splices = change ? rowSplices(before, now, change) : before.count === now.count ? [] : null;
		const added = splices?.map((splice) => Array.from({ length: splice.added }, (_, i) => doc.line(now.header + 2 + splice.at + i).text)) ?? [];
		const widths = added.map((lines) => lines.map((line) => rowCells(line).length));
		// A row wider than the table adds a column. A row as wide as it made narrower or taken out, with the header and the
		// delimiter row narrower, may take one away: the columns are counted again from every row (BMT-201).
		const wider = widths.some((each) => each.some((width) => width > this.columns));
		if (!splices || wider || (narrowedRows(this.columns, splices, widths, (row) => oldDoc.line(before.header + 2 + row).text) && headColumns(doc, now.header) < this.columns)) {
			this.remember(oldDoc, before);
			this.stale = true;
			return;
		}
		for (const [index, { at, removed, added: count }] of splices.entries()) {
			const lines = added[index]!;
			const words = lines.map((line) => this.measureRow(line));
			// A row the change rewrote but left with the same cells, padding aside, keeps the height it was drawn at, as rows a
			// sort or a move carries elsewhere do: estimated again, the rows on screen would move.
			const drawn = this.drawnHeights(oldDoc, before, at, removed);
			this.rowWords.splice(at, removed, ...words);
			this.heights.splice(at, removed, words.map((cells, i) => (drawn && takeHeight(drawn, unpadded(lines[i]!))) ?? rowHeight(cells, this.widths, this.metrics!, false)));
			this.shiftRows(at, removed, count);
		}
		this.refit();
	}

	/** The measured heights of the rows a splice takes out, by their cells, padding aside, or null when none was measured. */
	private drawnHeights(oldDoc: Text, lines: TableLines, at: number, removed: number): Map<string, number[]> | null {
		let found: Map<string, number[]> | null = null;
		for (let row = at; row < at + removed; row++) {
			if (!this.heights.measured(row)) continue;
			found ??= new Map();
			const key = unpadded(oldDoc.line(lines.header + 2 + row).text);
			const list = found.get(key);
			if (list) list.push(this.heights.get(row));
			else found.set(key, [this.heights.get(row)]);
		}
		return found;
	}

	/**
	 * Each row's height as last measured, and its cells, before a change that works the shape out again: a table rewritten
	 * whole, as an edit to its header or columns does, or as its first edit tidies a table spaced by hand. Rows the change
	 * leaves are then given the height they were drawn at, not one estimated from their text, so the rows on screen stay
	 * where they were. Only rows that have been drawn were measured.
	 */
	private before: { keys: string[]; heights: Float64Array } | null = null;

	private remember(oldDoc: Text, lines: TableLines): void {
		if (!this.heights.count || lines.count !== this.heights.count) return;
		const keys: string[] = [];
		const heights = new Float64Array(lines.count).fill(Number.NaN);
		for (let row = 0; row < lines.count; row++) {
			if (!this.heights.measured(row)) {
				keys.push('');
				continue;
			}
			keys.push(unpadded(oldDoc.line(lines.header + 2 + row).text));
			heights[row] = this.heights.get(row);
		}
		this.before = { keys, heights };
	}

	/**
	 * The heights a new shape starts from: each row's estimate, or the height it was measured at before the change, for a
	 * row the change left as it was. With as many rows as before, rows are taken to be where they were, as after an edit to
	 * the header or the columns; otherwise by their cells, padding aside, as after a row added or taken out in a table that
	 * the same edit tidied.
	 */
	private startHeights(lines: readonly string[], estimates: number[]): number[] {
		const before = this.before;
		this.before = null;
		if (!before) return estimates;
		if (before.keys.length === lines.length) return estimates.map((height, row) => (Number.isNaN(before.heights[row]!) ? height : before.heights[row]!));
		const byKey = new Map<string, number[]>();
		before.keys.forEach((key, row) => {
			if (!key) return;
			const list = byKey.get(key);
			if (list) list.push(before.heights[row]!);
			else byKey.set(key, [before.heights[row]!]);
		});
		return lines.map((line, row) => takeHeight(byKey, unpadded(line)) ?? estimates[row]!);
	}

	/**
	 * A change that pads a column again, as an open cell's text outgrowing it does in a table Obsidian wrote, rewrites
	 * every line of the table, the header and the delimiter row included, and leaves every cell's text as it was but the
	 * one being typed in. Read as an edit of the header, it would work the whole shape out again, every cell of every
	 * row measured on each key. So rows are compared, padding aside, and only those whose cells changed are measured.
	 * Says whether it took the change: not when the columns or their alignment changed.
	 */
	private repadded(oldDoc: Text, doc: Text, before: TableLines, now: TableLines, change: LineChange, changes: ChangeSet | null): boolean {
		if (change.first > now.header + 1 && change.oldFirst > before.header + 1) return false;
		const delimiter = (text: Text, lines: TableLines) => (lines.header < text.lines ? rowCells(text.line(lines.header + 1).text) : []);
		const was = delimiter(oldDoc, before);
		const is = delimiter(doc, now);
		if (was.length !== is.length || was.some((cell, column) => alignOf(cell) !== alignOf(is[column] ?? ''))) return false;
		const oldHead = oldDoc.line(before.header).text;
		const head = doc.line(now.header).text;
		const headWidth = rowCells(head).length;
		if (headWidth > this.columns) return false;
		// Whether a row or the header as wide as the table was made narrower, which may take a column away (BMT-201).
		let narrower = false;
		const first = Math.max(0, change.first - now.header - 2);
		const last = Math.min(now.count - 1, change.last - now.header - 2);
		// With the change itself, the rows it touched other than by padding: spaces put in or taken out beside a pipe, and
		// dashes in the delimiter row, change no cell, so only the other changes' rows are compared.
		const rows = changes ? new Set<number>() : null;
		changes?.iterChanges((fromA, toA, fromB, toB, inserted) => {
			const padding = /^[ -]*$/;
			const byPipe = doc.sliceString(toB, toB + 1) === '|' || (fromB > 0 && doc.sliceString(fromB - 1, fromB) === '|');
			if (padding.test(inserted.toString()) && padding.test(oldDoc.sliceString(fromA, toA)) && (byPipe || doc.lineAt(fromB).number === now.header + 1)) return;
			for (let n = doc.lineAt(fromB).number; n <= doc.lineAt(toB).number; n++) rows?.add(n - now.header - 2);
		});
		const changed: number[] = [];
		for (let row = first; row <= last; row++) {
			if (rows && !rows.has(row)) continue;
			const from = oldDoc.line(before.header + 2 + row).text;
			const after = doc.line(now.header + 2 + row).text;
			// Padding is spaces beside the pipes: lines equal without them have the same cells, but for runs of spaces
			// inside a cell, which draw as one. Cheaper than reading each row's cells, on every key in a long table.
			if (from === after || unpadded(from) === unpadded(after)) continue;
			const width = rowCells(after).length;
			if (width > this.columns) return false;
			if (width < this.columns && !narrower && rowCells(from).length >= this.columns) narrower = true;
			changed.push(row);
		}
		// The table may have a column fewer: its columns are counted again from every row, as `shape` does.
		if (headWidth < this.columns && is.length < this.columns && (narrower || rowCells(oldHead).length >= this.columns)) return false;
		const headChanged = !sameCells(oldHead, head, this.columns, -1);
		// With no cell open, a list made or taken away fits the columns again too: the shape is worked out again, which keeps the
		// rows' measured heights through both, and the rows are drawn again in place.
		if (headChanged && !this.openRow && selectsOf(head, this.columns).some((list, column) => !list !== !this.selects[column])) return false;
		const listed = headChanged ? this.relist(doc, now, head) : { changed: false, made: false };
		let taller = listed.changed;
		if (headChanged) {
			this.headWords = cellsOf(head, this.columns).map((text) => this.withMedia(text, true, measureCell(text, this.metrics!, true, measure)));
			const was = this.headHeight;
			this.estimateHead();
			taller ||= was !== this.headHeight;
		}
		for (const row of changed) {
			const words = this.measureRow(doc.line(now.header + 2 + row).text);
			this.rowWords[row] = words;
			if (this.heights.set(row, rowHeight(words, this.widths, this.metrics!, false), false)) taller = true;
		}
		// A row whose height the estimate already has isn't changed when it's measured, so what pins is placed again now,
		// for a row that grows or shrinks in the strip and the frozen rows' copies.
		const fitted = this.refit(listed.made);
		// The open cell can now reach past the pane, or under the frozen columns. Only for the pane typed in: another with
		// the same cell open keeps its place.
		if (fitted && this.openRow?.contains(this.openRow.ownerDocument.activeElement)) this.showOpenAfterFit(true);
		if (fitted || taller) this.pins.measure();
		return true;
	}

	/**
	 * Takes the header's select lists, if they changed, around an open cell, which stays in the page (BMT-222): a list
	 * changed in its own header cell redrew the whole table, header included, which took the open cell off it. A list whose
	 * colors or values changed only recolors its column's pills, which measure the same. A column that became a select
	 * column, or no longer is one, has its cells measured and its rows drawn again. A row that has been drawn keeps the
	 * height it was drawn at until then, so the draw knows how far the rows on screen would move, and keeps them still. Says
	 * whether any row's height changed, and whether a list was made whose pills the columns aren't fitted to yet (`refit`).
	 */
	private relist(doc: Text, now: TableLines, head: string): { changed: boolean; made: boolean } {
		const selects = selectsOf(head, this.columns);
		const key = JSON.stringify(selects);
		if (key === this.selectsKey) return { changed: false, made: false };
		const turned: number[] = [];
		selects.forEach((list, column) => {
			const was = this.selects[column] ?? null;
			if (!list !== !was) turned.push(column);
			else if (list && JSON.stringify(list) !== JSON.stringify(was)) this.relisted.add(column);
		});
		this.selects = selects;
		this.selectsKey = key;
		this.releaseSpare();
		if (!turned.length) return { changed: false, made: false };
		// Once per column while a cell is open: a list broken and mended there finds its column as wide as its pills (BMT-233).
		const made = turned.some((column) => !!selects[column] && !this.pillsFit.has(column));
		for (const column of turned) this.pillsFit.add(column);
		let changed = false;
		const keeps = this.keepsHeight();
		this.rowWords.forEach((cells, row) => {
			const texts = cellsOf(doc.line(now.header + 2 + row).text, this.columns);
			for (const column of turned) cells[column] = this.measureBody(texts[column] ?? '', column);
			if (!keeps(row) && this.heights.set(row, rowHeight(cells, this.widths, this.metrics!, false), false)) changed = true;
		});
		// The blocks are decorated again for CodeMirror to take their heights, as for new widths (`refit`).
		if (changed) this.generation++;
		this.redrawRows();
		this.remeasure = true;
		return { changed, made };
	}

	/**
	 * Which rows keep their height until they're drawn again, when a list is made or taken away around an open cell: those
	 * drawn before, and those above the pane's top in its block, drawn or not, since a block grows downward.
	 */
	private keepsHeight(): (row: number) => boolean {
		const top = this.atTop?.row ?? 0;
		const { first } = blockRows(this.count, blockOf(this.count, top));
		return (row) => this.heights.measured(row) || (row >= first && row < top);
	}

	/**
	 * Every drawn row is drawn again, in place: the open cell's row keeps its open cell. Each forgets the text it was drawn
	 * from, so it's drawn again even if rows put in or taken out before then clear `dirty`, as in a pane whose table is off
	 * the page.
	 */
	private redrawRows(): void {
		this.releaseSpare();
		for (const [row, tr] of this.rendered) {
			this.dirty.add(row);
			this.drawnFrom.delete(tr);
		}
	}

	/** Rows kept from before, matched by their text alone, are let go: they'd come back drawn as they were. */
	private releaseSpare(): void {
		for (const tr of this.spare.values()) this.release(tr);
		this.spare.clear();
	}

	/** The pills drawn in columns whose list changed take their new colors, and the frozen columns' copies of them. */
	private recolor(): void {
		const columns = Array.from(this.relisted);
		this.relisted.clear();
		const doc = this.view!.state.doc;
		const { header } = linesOf(doc, this);
		for (const [row, tr] of this.rendered) {
			// A row about to be drawn again takes them then, as one that shows bars does.
			if (row >= this.count || this.dirty.has(row) || showsBars(tr)) continue;
			const texts = cellsOf(doc.line(header + 2 + row).text, this.columns);
			const copy = this.pins.frozenCopy(tr);
			for (const column of columns) {
				const list = this.selects[column];
				if (!list || (tr === this.openRow && column === this.openColumn)) continue;
				const pills = pillsOf(list, texts[column] ?? '');
				for (const drawn of [tr, copy]) {
					const cell = drawn?.cells[column];
					if (cell) recolorPills(cell, pills);
				}
			}
		}
	}

	/**
	 * The header's height from its words, for a new shape or widths, or a change to its text. A header drawn and measured
	 * keeps the height it was measured at instead, and is measured again on the next draw, which moves the note by its
	 * real change: the row at the pane's top is kept still from the heights the rows were drawn at, and an estimate
	 * knows nothing of an open cell's editor, which shows the freeze mark. Estimated as a key in the open corner was
	 * written, or the columns fitted again as it closed, the header lost about 100 px it still had on the page, and the
	 * note moved by that much (BMT-197).
	 */
	private estimateHead(): void {
		if (this.headMeasured && this.blocks[0]?.thead?.isConnected) {
			this.remeasure = true;
			return;
		}
		this.headHeight = rowHeight(this.headWords, this.widths, this.metrics!, true);
	}

	/**
	 * Fits the columns again to their cells' sizes, and says whether any width changed. Not while a cell is open
	 * (BMT-162): the columns keep their widths, so text that outgrows its column wraps in the cell and its row grows, and
	 * they're fitted once as the cell closes (`holdOpen`), as in a spreadsheet. A column that widened on nearly every key
	 * had the page lay the whole table out again each time, 30 to 50 ms a key in a 2,000-row table.
	 *
	 * But for once, when a column becomes a select column while a cell is open, as a list is typed in its header cell
	 * (`listed`), since pills take more room than the words they replace and ran past the end of their cells (BMT-233,
	 * Brian, 12/26). The rows are drawn again then, and keep their heights until they are, as `relist` says, so the rows
	 * on screen stay where they are.
	 */
	private refit(listed = false): boolean {
		if (this.openRow && !listed) return false;
		const widths = this.fit();
		if (widths.join(',') === this.widths.join(',')) return false;
		// Every row's estimate changes, so the blocks are decorated again for CodeMirror to take their heights.
		this.generation++;
		this.widths = widths;
		this.estimateHead();
		const keeps = listed ? this.keepsHeight() : () => false;
		this.rowWords.forEach((cells, r) => {
			if (!keeps(r)) this.heights.set(r, rowHeight(cells, widths, this.metrics!, false), false);
		});
		this.remeasure = true;
		return true;
	}

	/**
	 * Drawn rows past a splice move with their rows; those it took out leave the page, and the rows it added are
	 * drawn on the next measure.
	 */
	private shiftRows(at: number, removed: number, added: number): void {
		this.releaseSpare();
		if (added) this.remeasure = true;
		if (removed === added) return;
		const moved: [number, HTMLTableRowElement][] = [];
		for (const [row, tr] of this.rendered) {
			if (row < at) continue;
			this.rendered.delete(row);
			if (row < at + removed) {
				tr.remove();
				this.release(tr);
			} else moved.push([row + added - removed, tr]);
		}
		for (const [row, tr] of moved) this.rendered.set(row, tr);
		const shift = (row: number) => (row < at ? row : Math.max(at, row + added - removed));
		this.drawn = { first: shift(this.drawn.first), end: shift(this.drawn.end) };
		this.dirty.clear();
	}

	/**
	 * The sizes changed, the theme's (`look`) or the pane's: the shape is worked out again. Every row's height changes at
	 * once, and CodeMirror keeps only the top of the block at the pane's top still, so the row at the pane's top is held,
	 * to be scrolled back there once the table is decorated anew (`heldPlace`, `placeHeld`).
	 */
	resize(look = false): void {
		const top = this.later === undefined || this.later === 'now' ? this.atTop : this.later;
		this.later = undefined;
		this.hold = top && this.shown && top.row < this.count ? { ...top, until: Infinity } : null;
		this.pins.forget(look);
		if (look) this.rowRead = null;
		this.stale = true;
		this.metrics = null;
		this.todo = true;
		this.media.clear();
		this.rescanMedia = true;
	}

	/** Whether the page has something to catch up on. */
	get behind(): boolean {
		return this.todo;
	}

	// The page ---------------------------------------------------------------------------------------------------

	/** A block's element for CodeMirror, built the first time and kept. Without sizes yet, its rows come later. */
	mount(view: EditorView, metrics: Metrics | null, block: number): HTMLElement {
		return timed('mount', () => this.mountNow(view, metrics, block));
	}

	private mountNow(view: EditorView, metrics: Metrics | null, index: number): HTMLElement {
		this.view = view;
		this.ensureShape(view.state.doc, metrics);
		const block = this.blocks[index] ?? this.build(index);
		// CodeMirror puts a block it draws again back in the page, which takes the keyboard from an open cell in it.
		const open = openCells.get(view);
		if (open && open.view.hasFocus && block.dom.contains(open.view.dom)) {
			queueMicrotask(() => {
				if (openCells.get(view) === open && !open.view.hasFocus && open.view.dom.isConnected) open.view.focus();
			});
		}
		this.refresh();
		// A block coming into the page may hold rows near the pane that weren't drawn while it was out, and what it pins
		// is placed for where it is now.
		if (this.blockCount > 1) this.schedule(true);
		this.pins.measure();
		this.placeBar();
		return block.dom;
	}

	/** Whether an element is one of this table's blocks, the one at `index`. */
	isBlock(dom: HTMLElement, index: number): boolean {
		return this.blocks[index]?.dom === dom;
	}

	/**
	 * Has a block hear the presses on its cells, and the one header's stand-in for a block (`header`, header.ts), which
	 * sits outside the note's text: a press on its copy of a frozen row acts on the real cell, as one on a strip's copy does.
	 */
	wire(dom: HTMLElement, header = false): void {
		// A click on a cell selects it, and a double-click opens it with the caret where it landed (cell-drag.ts,
		// `clickCell`); a press beside the cells selects the whole table. The browser moves
		// no caret and starts no selection: the press's default is prevented, apart from a link's, the table's own
		// scrollbar's, and the open cell's editor's.
		const onScrollbar = (event: MouseEvent) => event.target === dom && (event.offsetX >= dom.clientWidth || event.offsetY >= dom.clientHeight);
		const inEditor = (target: Element) => {
			const editor = target.closest('.cm-editor');
			return !!editor && dom.contains(editor);
		};
		const leftAlone = (event: MouseEvent) => {
			const target = event.target as Element;
			return event.button !== 0 || onScrollbar(event) || !!target.closest('a') || inEditor(target);
		};
		// The one header is outside the note's text, where any press not prevented takes the keyboard from the note: every
		// button's is, a link's too, whose click still comes.
		// A right-press on a link, or a Mac's Ctrl+click, would give the link the keyboard, and the cell or the range selected
		// would go before the menu for it opens (BMT-211). Its menu still comes.
		const menuOnLink = (event: MouseEvent) => {
			const target = event.target as Element;
			return (event.button === 2 || (event.button === 0 && event.ctrlKey && Platform.isMacOS)) && !!target.closest('a') && !inEditor(target);
		};
		const hold = (event: MouseEvent) => {
			if (header || !leftAlone(event) || menuOnLink(event)) event.preventDefault();
		};
		// Whether the last press was a finger's, for its click: a tap doesn't focus the note, which would show a keyboard.
		let touched = false;
		// The open cell's element an element is in, if it is: its cell holds the cell's editor.
		const inOpenCell = (target: Element) => !!target.closest('td, th')?.querySelector('.cm-editor');
		// Whether the last press began in the open cell. Let go over another cell, its click goes to what the two share, a
		// row or the table, and it's the end of a selection in the cell's text, not a click beside the cells.
		let pressedOpen = false;
		dom.addEventListener('pointerdown', (event) => {
			touched = event.pointerType === 'touch';
			// A press on a cell lands on its contents, not on bars. The scrollbar's press isn't on a cell, and keeps them.
			if ((event.target as Element).closest('td, th')) this.fillNow();
			pressedOpen = inOpenCell(event.target as Element);
			// A drag handle drags its row or column, or shows its menu at a click.
			const grip = gripOf(event.target as Element);
			if (grip && dom.contains(grip.grip)) {
				tableControls()?.press(this, event, grip.grip, grip.kind);
				return;
			}
			if (event.pointerType === 'mouse' && !header) hold(event);
			// A press on a cell, but not on the open one, becomes a drag across cells once the pointer reaches another cell.
			const target = event.target as Element;
			if (event.button !== 0 || event.pointerType === 'touch' || onScrollbar(event) || target.closest(`a, ${BUTTONS}`)) return;
			const cell = this.cellPressed(target, event.clientX, event.clientY);
			if (cell) tableControls()?.pressCell(this, event, cell);
		});
		dom.addEventListener('mousedown', hold);
		// Four quick clicks on a cell select every cell, as in Obsidian's table: the open cell's text included, where the
		// third selects a line.
		dom.addEventListener(
			'click',
			(event) => {
				const target = event.target as Element;
				if (event.detail !== 4 || event.button !== 0 || onScrollbar(event) || target.closest('a') || !this.cellPressed(target, event.clientX, event.clientY)) return;
				event.preventDefault();
				event.stopPropagation();
				tableControls()?.selectEvery(this);
			},
			true,
		);
		dom.addEventListener('click', (event) => {
			const fromOpen = pressedOpen;
			pressedOpen = false;
			if (leftAlone(event) || (event.target as Element).closest(`${GRIPS}, ${BUTTONS}`)) return;
			if (fromOpen && !inOpenCell(event.target as Element)) return;
			const pressed = (event.target as Element).closest('td, th');
			const el = pressed?.instanceOf(HTMLTableCellElement) ? (this.pins.pressBeneath(pressed, event.clientX, event.clientY) ?? pressed) : pressed;
			const cell = el?.instanceOf(HTMLTableCellElement) && this.owns(el) ? this.cellOf(el) : null;
			if (!cell || !el) {
				this.select(this);
				return;
			}
			event.preventDefault();
			if (tableControls()?.clickCell(this, event, cell, touched)) return;
			this.open(this, cell, { x: event.clientX, y: event.clientY, visible: visibleAt(el as HTMLTableCellElement, event.clientX, event.clientY), count: event.detail });
		});
		// A row's handle comes into the row the pointer is over, and leaves with the pointer (BMT-152). In a table of more
		// blocks the box around them hears these instead, since the space beside the rows is its padding (`placeBox`).
		const boxed = () => !header && !!this.sideBox?.contains(dom);
		dom.addEventListener('pointermove', (event) => {
			if (!boxed()) this.hoverRow(event, dom);
		});
		dom.addEventListener('pointerleave', () => {
			if (!boxed()) this.leaveRows(dom);
		});
		// A picture that loads changes its row's height, and can widen its column, as in Obsidian's table, where the
		// browser lays the table out again. A video does once it knows its size.
		const loaded = (event: Event) => {
			const cell = (event.target as Element).closest('td, th');
			if (cell?.instanceOf(HTMLTableCellElement)) this.sizeMedia([cell]);
			this.schedule(true);
		};
		dom.addEventListener('load', loaded, true);
		dom.addEventListener('loadedmetadata', loaded, true);
		// A link's preview needs Cmd, as in the note's text.
		hoverLinksAsEditor(dom, this.app, () => this.view);
		// Which table a swipe or a right-click over it is for.
		dom.setAttribute(BOX_ID, String(this.id));
		// A link's click is heard on the note's text, which the one header is outside.
		if (header) clickLinksAsContent(dom, this.app, () => this.view);
	}

	/** Whether an element is in one of the table's blocks, or in its one header. */
	private owns(el: Element): boolean {
		return this.blocks.some((block) => block?.dom.contains(el)) || !!this.pins.headDom?.contains(el);
	}

	private build(index: number): Block {
		const dom = createDiv({ cls: ['cm-embed-block', 'cm-table-widget', 'markdown-rendered', OWN_CLASS] });
		const wrapper = dom.createDiv('table-wrapper');
		const table = wrapper.createEl('table', { cls: 'table-editor' });
		const colgroup = table.createEl('colgroup');
		const thead = index === 0 ? table.createEl('thead') : null;
		const tbody = table.createEl('tbody');
		this.wire(dom);
		// The + buttons, below the table and at its side, as Obsidian's table has them.
		addButtons(wrapper, (what) => tableControls()?.add(this, what));
		dom.toggleClass('is-selected', this.selected);
		dom.toggleClass('is-dragging', this.dragging);
		dom.toggleClass('has-focus', this.focusShown);
		table.toggleClass(HOLDS_CELL_CLASS, !!this.cell);
		dom.toggleClass(RAISED_CLASS, index === this.raised);
		if (this.dir) dom.dir = this.dir;
		const block: Block = { index, dom, table, colgroup, thead, tbody, lead: spacer(PARITY_CLASS, EDGE_CLASS), above: spacer(), parity: spacer(PARITY_CLASS), below: spacer(), gap: spacer(), tail: spacer(PARITY_CLASS, EDGE_CLASS), applied: '', dressed: '' };
		this.blocks[index] = block;
		if (this.rowRead) setVariable(dom, EMPTY_BASE, this.rowRead.base);
		// A block that comes into the page is drawn where the table is sideways, in its first frame.
		this.dress(block);
		return block;
	}

	/** Puts what changed on the page: new widths, the header, rows whose text changed, then the rows near the pane. */
	refresh(): void {
		const view = this.view;
		if (!view || !this.blocks.some(Boolean) || !this.metrics || this.stale) return;
		this.todo = false;
		this.apply();
		const doc = view.state.doc;
		if (this.checkRows) {
			this.checkRows = false;
			const { header } = linesOf(doc, this);
			for (const [row, tr] of this.rendered) {
				if (row >= this.count) this.dirty.add(row);
				else if (tr === this.openRow) {
					// Only the open cell's text changed, as typing in it does: its editor already shows it, and nothing is drawn.
					const text = doc.line(header + 2 + row).text;
					const was = this.drawnFrom.get(tr);
					if (was !== undefined && sameCells(was, text, this.columns, this.openColumn)) this.drawnFrom.set(tr, text);
					else this.dirty.add(row);
				} else if (!this.drawnAs(tr, doc.line(header + 2 + row).text)) this.dirty.add(row);
			}
		}
		if (this.relisted.size) this.recolor();
		if (this.headStale || doc.lineAt(this.from).text !== this.headText) this.renderHead();
		this.arrange();
		this.schedule(this.dirty.size > 0 || this.remeasure);
		this.remeasure = false;
		this.placeBar();
		// A change from elsewhere that adds or takes out rows above the open cell's moves it: what pins follows its row.
		const open = this.openRow ? this.rowOfOpen() : null;
		if (this.openRow && open !== null) this.pins.openCell(this.openRow, { row: open, column: this.openColumn });
		this.pins.refresh();
	}

	/**
	 * Whether a drawn row shows a line's text: it was drawn from that text, or from one with the same cells, which only
	 * pads them otherwise, as a column padded again for an open cell's text does to every row. That one is taken as
	 * drawn from the new text.
	 */
	private drawnAs(tr: HTMLTableRowElement, text: string): boolean {
		const was = this.drawnFrom.get(tr);
		if (was === text) return true;
		if (was === undefined || !sameCells(was, text, this.columns, -1)) return false;
		this.drawnFrom.set(tr, text);
		return true;
	}

	/** Every row drawn again, after the columns changed. */
	private redrawAll(): void {
		for (const tr of this.rendered.values()) {
			tr.remove();
			this.release(tr);
		}
		this.releaseSpare();
		this.rendered.clear();
		this.drawn = { first: 0, end: 0 };
		this.headText = null;
		this.todo = true;
	}

	/** The columns' widths on each block. Fixed widths keep columns still as rows come and go, and blocks lined up. */
	private apply(): void {
		// Collapsed borders belong to the whole table, so every row added would repaint all of it on screen, and a
		// hard flick would outrun that: the cells draw their own instead, as a frozen table's do.
		const own = !!this.metrics?.collapsed;
		const widths = this.appliedWidths();
		const key = `${this.columns}:${widths.join(',')}`;
		const count = this.blockCount;
		let changed = false;
		for (const [index, block] of this.blocks.entries()) {
			if (!block) continue;
			// A block past the table's end, after rows were taken out: CodeMirror drops it.
			if (index >= count && !block.dom.isConnected) {
				this.blocks[index] = undefined;
				continue;
			}
			block.dom.toggleClass(OWN_BORDERS_CLASS, own);
			block.dom.toggleClass(FIRST_CLASS, index === 0);
			block.dom.toggleClass(LAST_CLASS, index === count - 1);
			for (const [edge, name] of Object.entries(INSET_VARIABLES)) setVariable(block.dom, name, `${this.metrics?.inset[edge as keyof typeof INSET_VARIABLES] ?? 0}px`);
			if (key === block.applied) continue;
			block.colgroup.empty();
			for (const width of widths) block.colgroup.createEl('col').style.width = `${width}px`;
			block.table.style.width = this.tableWidth(widths);
			for (const row of [block.lead, block.parity, block.tail]) (row.firstChild as HTMLTableCellElement).colSpan = Math.max(1, this.columns);
			for (const row of [block.above, block.below, block.gap]) standIn(row, this.columns);
			if (block.applied) changed = true;
			block.applied = key;
		}
		while (this.blocks.length && !this.blocks[this.blocks.length - 1]) this.blocks.pop();
		if (changed) this.schedule(true);
	}

	/**
	 * Each block's body rows in order: a hidden first row after the first block, a spacer for the block's rows above
	 * those drawn, a hidden row when needed to keep each drawn row odd or even as in the whole table, the drawn rows,
	 * a spacer for the rows below, and a hidden last row before the last block. Only what changed moves.
	 */
	private arrange(): void {
		const rows = String(this.count + 1);
		const held = this.heldRow();
		const open = held?.index ?? -1;
		const top = (row: number) => this.heights.top(row);
		const look = this.rowRead?.look ?? null;
		for (const block of this.blocks) {
			if (!block || block.index >= this.blockCount) continue;
			const body = bodyLayout(this.heights, block.index, this.drawn, (row) => this.rendered.has(row));
			const { first, end } = blockRows(this.count, block.index);
			const run = body.rows;
			// The open cell's row, kept in the page away from the rows drawn, sits among spacers of its own. Its stripe may
			// be off while it's out of view; the drawn rows' are right.
			const apart = held && open >= first && open < end && (open < run.first || open >= run.end) ? held.tr : null;
			// The rows each spacer stands for, [first, end), or null for none.
			let above: RowRange | null = run.first > first ? { first, end: run.first } : null;
			let below: RowRange | null = run.end < end ? { first: run.end, end } : null;
			let gap: RowRange | null = null;
			let parity = body.parity;
			let openFirst = false;
			if (apart && run.end <= run.first) {
				above = open > first ? { first, end: open } : null;
				below = open + 1 < end ? { first: open + 1, end } : null;
				parity = false;
				openFirst = true;
			} else if (apart && open < run.first) {
				above = open > first ? { first, end: open } : null;
				gap = run.first > open + 1 ? { first: open + 1, end: run.first } : null;
				const before = (body.lead ? 1 : 0) + (above !== null ? 1 : 0) + 1 + (gap !== null ? 1 : 0);
				parity = (((run.first - before) % 2) + 2) % 2 === 1;
				openFirst = true;
			} else if (apart) {
				gap = open > run.end ? { first: run.end, end: open } : null;
				below = open + 1 < end ? { first: open + 1, end } : null;
			}
			const want: HTMLTableRowElement[] = [];
			if (body.lead) want.push(block.lead);
			if (above !== null) want.push(block.above);
			if (apart && openFirst) {
				want.push(apart);
				if (gap !== null) want.push(block.gap);
			}
			if (parity) want.push(block.parity);
			// A row an edit added isn't drawn until the next measure: until then, the rows around it close up.
			for (let row = run.first; row < run.end; row++) {
				const tr = this.rendered.get(row);
				if (!tr) continue;
				// Only rows near the pane are in the page, so each says which row of the table it is, the header being 1.
				const index = String(row + 2);
				if (tr.getAttribute('aria-rowindex') !== index) tr.setAttribute('aria-rowindex', index);
				want.push(tr);
			}
			if (apart && !openFirst) {
				if (gap !== null) want.push(block.gap);
				want.push(apart);
			}
			if (below !== null) want.push(block.below);
			if (body.tail) want.push(block.tail);
			if (block.table.getAttribute('aria-rowcount') !== rows) block.table.setAttribute('aria-rowcount', rows);
			// Each spacer is as tall as the rows it stands for, and drawn as them, empty, once the theme's rows are read.
			// Its pattern starts where it meets the rows drawn: the spacer above them, and a gap below the open cell's row, at
			// their bottom.
			const stand = (tr: HTMLTableRowElement, range: RowRange | null, from: 'top' | 'bottom') => {
				const cell = tr.firstChild as HTMLTableCellElement;
				const px = range ? top(range.end) - top(range.first) : 0;
				const value = `${Math.max(0, px)}px`;
				if (cell.style.height !== value) cell.style.height = value;
				setVariable(tr, EMPTY_ODD, range && look ? emptyRows(look, 0, { ...range, height: px }, from) : null);
				setVariable(tr, EMPTY_EVEN, range && look ? emptyRows(look, 1, { ...range, height: px }, from) : null);
			};
			stand(block.above, above, 'bottom');
			stand(block.below, below, 'top');
			stand(block.gap, gap, openFirst ? 'bottom' : 'top');
			const keep = new Set<Node>(want);
			for (let node = block.tbody.firstChild; node; ) {
				const next = node.nextSibling;
				if (!keep.has(node)) node.remove();
				node = next;
			}
			// The open cell's row is never moved, which would take the keyboard from its editor: what's out of place
			// around it moves instead.
			let at = block.tbody.firstChild;
			for (const row of want) {
				if (row === at) at = at.nextSibling;
				else if (row === this.openRow && row.parentNode === block.tbody) {
					const between: Node[] = [];
					for (let node = at; node && node !== row; node = node.nextSibling) between.push(node);
					row.after(...between);
					at = row.nextSibling;
				} else block.tbody.insertBefore(row, at);
			}
			this.pins.arranged(block);
		}
		this.paintCell();
	}

	/**
	 * The columns' widths on the page. Joined, a column holds half of each line beside it. Drawn by its cells, the first
	 * column holds both its lines whole, half of each more, so it gets that room back and its text has the same room as
	 * in Obsidian's.
	 */
	private appliedWidths(): number[] {
		return this.metrics?.collapsed ? this.widths.map((width, column) => (column === 0 ? width + this.metrics!.firstExtra : width)) : this.widths;
	}

	/** A table's width holds its own borders, which a theme may set beside its cells', and the space between cells. */
	private tableWidth(widths: number[]): string {
		const { tableBorder = 0, spacing = 0 } = this.metrics ?? {};
		return `${widths.reduce((sum, width) => sum + width, tableBorder + spacing * (this.columns + 1))}px`;
	}

	/** What the frozen rows and columns need from the table. */
	private pinHost(): PinHost {
		// eslint-disable-next-line @typescript-eslint/no-this-alias -- the host's getters read the model live
		const model = this;
		return {
			get view() {
				return model.view;
			},
			get pinBlocks() {
				return model.blocks;
			},
			get blockCount() {
				return model.blockCount;
			},
			get count() {
				return model.count;
			},
			get columns() {
				return model.columns;
			},
			get appliedWidths() {
				return model.appliedWidths();
			},
			get tableWidth() {
				return model.tableWidth(model.appliedWidths());
			},
			get spacing() {
				return model.metrics?.spacing ?? 0;
			},
			get startBorder() {
				return (model.metrics?.tableBorder ?? 0) / 2;
			},
			get slides() {
				return model.slides;
			},
			get alignment() {
				return model.aligns.join(',');
			},
			lines(rows: number): string[] {
				const doc = model.view?.state.doc;
				if (!doc) return [];
				const { header } = linesOf(doc, model);
				const out = [doc.line(header).text];
				for (let row = 0; row < Math.min(rows, model.count); row++) out.push(doc.line(header + 2 + row).text);
				return out;
			},
			render(rows: string[]): HTMLTableRowElement[] {
				const out = model.render(rows);
				const head = out[0];
				if (head) for (const column of markedCells(model.view!.state.doc.lineAt(model.from).text)) head.cells[column]?.addClass(MARK_CELL_CLASS);
				return out;
			},
			release: (tr) => this.release(tr),
			textOf: (tr) => this.drawnFrom.get(tr),
			matchesOf: (row) => {
				const list = this.matches.get(row);
				const doc = this.view?.state.doc;
				if (!list?.length || !doc || row >= this.count) return null;
				const { header } = linesOf(doc, this);
				return { line: doc.line(row < 0 ? header : header + 2 + row).text, matches: list };
			},
			matchedRow: (tr) => {
				if (showsBars(tr)) return null;
				for (const row of this.matches.keys()) if ((row < 0 ? this.blocks[0]?.thead?.firstElementChild : this.rendered.get(row)) === tr) return row;
				return null;
			},
			rowHeight: (row) => (row < 0 ? this.headHeight : this.heights.get(row)),
			rowElement(row: number): HTMLTableRowElement | null {
				const tr = row < 0 ? model.blocks[0]?.thead?.firstElementChild : model.rendered.get(row);
				return tr?.instanceOf(HTMLTableRowElement) ? tr : null;
			},
			tableBottom: () => this.tableBottom(),
			place: () => this.placeBar(),
			wire: (dom, header) => this.wire(dom, header),
		};
	}

	/** Where the table's last row ends on the screen: from the page where the last block is in it, else from CodeMirror's heights. */
	private tableBottom(): number | null {
		const view = this.view;
		const metrics = this.metrics;
		if (!view || this.stale || !metrics) return null;
		const last = this.blocks[this.blockCount - 1];
		if (last?.table.isConnected) return last.table.getBoundingClientRect().bottom;
		return view.documentTop + view.lineBlockAt(this.to).bottom - (metrics.pad - metrics.padTop) - (this.slides ? BAR_HEIGHT : 0);
	}

	/**
	 * Renders a header and some rows with Obsidian's Markdown renderer, as one table, and gives back its rows,
	 * header first, each cell's content in a wrapper as Obsidian's own table has it. Should the renderer give back
	 * another number of rows, each row is rendered on its own, so no row shows another's text.
	 */
	private render(rows: string[]): HTMLTableRowElement[] {
		const out = this.renderBatch(rows);
		if (out.length === rows.length + 1 || !rows.length) return out;
		for (const tr of out) this.release(tr);
		const [head = createEl('tr')] = this.renderBatch([]);
		return [
			head,
			...rows.map((row) => {
				const [copy, tr = createEl('tr')] = this.renderBatch([row]);
				if (copy) this.release(copy);
				return tr;
			}),
		];
	}

	private renderBatch(rows: string[]): HTMLTableRowElement[] {
		const view = this.view!;
		const header = view.state.doc.lineAt(this.from).text;
		const path = view.state.field(editorInfoField, false)?.file?.path ?? '';
		// Obsidian's renderer reads each cell's text direction with a node iterator rooted at the cell, and a document
		// keeps every iterator until a garbage collection, checking each one whenever a node in it is moved or taken
		// out. An iterator also follows its cell into another document. So rows rendered in the page, or moved into it
		// whole, piled thousands of iterators onto the page during a fast scroll, and every change there got slower,
		// the plugin's and Obsidian's alike: a batch of rows took 50 ms to put in place, then 300 (STA-86). Each batch
		// renders in a document of its own, and only the cells' contents move into cells made here, in the page's
		// document, with the rendered cells' attributes. The rendered cells and their iterators stay behind.
		const scratch = activeDocument.implementation.createHTMLDocument('');
		const holder = looseDiv(scratch);
		// The rows' embeds and post-processors' children, kept until the last of these rows leaves.
		const batch: Batch = { component: new Component(), rows: 0 };
		this.component.addChild(batch.component);
		// A select column's body cells are left empty for the renderer, and filled with their pills below (BMT-207).
		const selects = selectsOf(header, this.columns);
		const blank = hasSelects(selects) ? selects.map((list) => list !== null) : undefined;
		void MarkdownRenderer.render(this.app, markdownOf(header, rows, this.columns, this.aligns, blank), holder, path, batch.component);
		const page = view.dom.ownerDocument;
		const out: HTMLTableRowElement[] = [];
		for (const rendered of Array.from(holder.querySelector('table')?.rows ?? [])) {
			const tr = copyOf(rendered, page);
			for (const cell of Array.from(rendered.cells)) {
				const td = copyOf(cell, page, tr);
				const box = td.appendChild(cellBox(page, Array.from(cell.childNodes)));
				// A cell's text direction goes on its box: where cells draw their own borders (styles.css), they do it by the
				// table's direction, which a cell reading the other way would turn round, leaving the table's end bare.
				const dir = td.getAttribute('dir');
				if (dir) {
					td.removeAttribute('dir');
					box.dir = dir;
				}
			}
			while (tr.cells.length < this.columns) tr.insertCell().append(cellBox(page));
			const source = blank && out.length ? rows[out.length - 1] : undefined;
			if (source !== undefined) {
				const cells = cellsOf(source, this.columns);
				selects.forEach((list, column) => {
					const td = tr.cells[column];
					const box = td?.firstElementChild;
					if (!list || !td || !box?.instanceOf(HTMLElement)) return;
					td.addClass(SELECT_CELL_CLASS);
					fillPills(box, list, cells[column] ?? '');
				});
			}
			// The handles for dragging a row or a column, as Obsidian's table puts them: the header comes first.
			addGrips(tr, !out.length);
			this.batchOf.set(tr, batch);
			batch.rows++;
			out.push(tr);
		}
		if (!batch.rows) this.component.removeChild(batch.component);
		// A link to a note that doesn't exist looks as Obsidian draws it.
		for (const tr of out) {
			for (const link of Array.from(tr.querySelectorAll<HTMLElement>('a.internal-link'))) {
				const href = link.getAttribute('data-href') ?? link.getAttribute('href');
				if (href) link.toggleClass('is-unresolved', !this.app.metadataCache.getFirstLinkpathDest(getLinkpath(href), path));
			}
		}
		return out;
	}

	/**
	 * The open cell's row has new text: its other cells are drawn again in it, in place, and the open cell is left as
	 * it is. Moving the row, or the cell, would take the keyboard from the cell's editor. Nothing is drawn when only
	 * the open cell's text or the padding changed.
	 */
	private patchOpen(row: number, tr: HTMLTableRowElement): void {
		const doc = this.view!.state.doc;
		const text = doc.line(linesOf(doc, this).header + 2 + row).text;
		const was = this.drawnFrom.get(tr);
		if (was === undefined || !sameCells(was, text, this.columns, this.openColumn)) {
			const [head, fresh] = this.render([text]);
			if (head) this.release(head);
			if (fresh) this.patchRow(tr, fresh);
			if (this.matches.size || this.painted) paintMatches(tr, text, this.matches.get(row) ?? []);
		}
		this.drawnFrom.set(tr, text);
	}

	/** Moves a freshly drawn row's cells into the open cell's row, all but the open cell, which keeps its own. */
	private patchRow(tr: HTMLTableRowElement, fresh: HTMLTableRowElement): void {
		const now = Array.from(fresh.cells);
		const was = Array.from(tr.cells);
		if (now.length !== was.length) {
			this.release(fresh);
			return;
		}
		now.forEach((cell, column) => {
			if (column !== this.openColumn) tr.replaceChild(cell, was[column]!);
		});
		// Its cells are new: a range is drawn on them again.
		this.rangeShown.delete(tr);
		// The row's rendered pieces are the new batch's now: the old one goes once none of its rows is left.
		const batch = this.batchOf.get(fresh);
		this.batchOf.delete(fresh);
		this.release(tr);
		if (batch) this.batchOf.set(tr, batch);
	}

	/** A rendered row that's gone for good: its batch is unloaded once none of its rows is left. */
	private release(tr: HTMLTableRowElement): void {
		const batch = this.batchOf.get(tr);
		if (!batch) return;
		this.batchOf.delete(tr);
		if (--batch.rows <= 0) this.component.removeChild(batch.component);
	}

	private renderHead(): void {
		const thead = this.blocks[0]?.thead;
		const view = this.view;
		if (!thead || !view) return;
		const text = view.state.doc.lineAt(this.from).text;
		const old = thead.firstElementChild;
		// Padding alone changes nothing drawn, and an open header cell keeps its row: the others are drawn again in it.
		const kept = old?.instanceOf(HTMLTableRowElement) && this.headText !== null ? old : null;
		const stale = this.headStale;
		this.headStale = false;
		if (kept && !stale && sameCells(this.headText!, text, this.columns, kept === this.openRow ? this.openColumn : -1)) {
			this.headText = text;
			return;
		}
		const [row] = this.render([]);
		for (const column of markedCells(text)) row?.cells[column]?.addClass(MARK_CELL_CLASS);
		row?.setAttribute('aria-rowindex', '1');
		if (kept && row && kept === this.openRow) {
			this.patchRow(kept, row);
			this.headText = text;
			if (this.matches.has(-1)) this.paintRowMatches(-1);
			return;
		}
		if (old?.instanceOf(HTMLTableRowElement)) this.release(old);
		thead.empty();
		if (row) thead.append(row);
		this.headText = text;
		if (this.matches.has(-1)) this.paintRowMatches(-1);
		this.paintCell();
		if (row) this.sizeMedia(mediaCells([row]));
		const dir = row?.cells[0]?.firstElementChild?.getAttribute('dir') ?? '';
		if (dir !== this.dir) {
			this.dir = dir;
			for (const block of this.blocks) block?.dom.setAttr('dir', dir || null);
			this.turnBox();
			this.placeBar();
		}
	}

	/** Rows ready for the page: kept ones whose text is the same, and the rest rendered together. */
	private renderRows(rows: number[]): HTMLTableRowElement[] {
		const doc = this.view!.state.doc;
		const { header } = linesOf(doc, this);
		const out: HTMLTableRowElement[] = [];
		const todo: [number, string][] = [];
		rows.forEach((row, i) => {
			const text = doc.line(header + 2 + row).text;
			const kept = this.spare.get(row);
			this.spare.delete(row);
			if (kept && this.drawnFrom.get(kept) === text) {
				out[i] = kept;
			} else {
				if (kept) this.release(kept);
				todo.push([i, text]);
			}
		});
		if (todo.length) {
			// The header Markdown needs to render as a table comes back first, and isn't kept.
			const [head, ...fresh] = this.render(todo.map(([, text]) => text));
			if (head) this.release(head);
			todo.forEach(([i, text], k) => {
				const tr = fresh[k]!;
				this.drawnFrom.set(tr, text);
				out[i] = tr;
			});
		}
		// Kept rows may hold matches from before, and fresh ones none.
		if (this.matches.size || this.painted) rows.forEach((row, i) => paintMatches(out[i]!, doc.line(header + 2 + row).text, this.matches.get(row) ?? []));
		return out;
	}

	/** For the check script: the rows in the page, by row, the text each was drawn from, and whether it shows bars. */
	drawnRows(): { row: number; tr: HTMLTableRowElement; text: string | undefined; bars: boolean }[] {
		return Array.from(this.rendered, ([row, tr]) => ({ row, tr, text: this.drawnFrom.get(tr), bars: showsBars(tr) }));
	}

	/**
	 * Draws rows that come into the page, and gives those showing bars their contents (BMT-217). While the table scrolls
	 * fast, rows show bars instead, but for one that has to be drawn whole wherever the note is: the selected cell's, one
	 * about to open, and one in `whole`, which showed its contents and changed. Gives back the rows drawn with contents.
	 */
	private drawRows(need: readonly number[], fast: boolean, whole: ReadonlySet<number> = new Set()): HTMLTableRowElement[] {
		const kept = this.keptRow();
		const opening = this.toOpen ? this.toOpen.cell.row - 1 : -1;
		const full = (row: number) => !fast || row === kept || row === opening || whole.has(row);
		const fresh = need.filter(full);
		const fill = this.barsDrawn ? Array.from(this.rendered).flatMap(([row, tr]) => (showsBars(tr) && full(row) ? [row] : [])) : [];
		const rows = this.renderRows([...fresh, ...fill]);
		fresh.forEach((row, i) => this.rendered.set(row, rows[i]!));
		fill.forEach((row, i) => {
			const tr = this.rendered.get(row)!;
			this.fillRow(tr, rows[fresh.length + i]!);
			rows[fresh.length + i] = tr;
		});
		const bars = need.filter((row) => !full(row));
		for (const row of bars) this.rendered.set(row, this.barsFor(row));
		this.barsDrawn = fast && (this.barsDrawn || bars.length > 0);
		return rows;
	}

	/** A row of bars for a body row, as tall as it's counted, a bar for each line of its cells' text. */
	private barsFor(row: number): HTMLTableRowElement {
		const doc = this.view!.state.doc;
		const metrics = this.metrics!;
		const texts = cellsOf(doc.line(linesOf(doc, this).header + 2 + row).text, this.columns);
		const words = this.rowWords[row] ?? [];
		const cells = this.widths.map((width, column) => {
			const room = width - sideOf(column, this.widths.length, metrics);
			const cell = words[column];
			const lines = cell ? textLines(cell, room) : null;
			const place = barPlaceOf(this.aligns[column] ?? null, readsRtl(texts[column] ?? '', this.rtl));
			return { classes: barClasses(lines, room, place, !!this.selects[column]), lines: lines?.count ?? 0 };
		});
		return barsRow(cells, this.heights.get(row));
	}

	/** Moves a drawn row's contents into the row of bars in the page that stood in for it. */
	private fillRow(tr: HTMLTableRowElement, from: HTMLTableRowElement): void {
		fillBars(tr, from);
		tr.style.removeProperty('height');
		const batch = this.batchOf.get(from);
		this.batchOf.delete(from);
		if (batch) this.batchOf.set(tr, batch);
		this.drawnFrom.set(tr, this.drawnFrom.get(from)!);
		// A row put back brings the range it last showed.
		const shown = this.rangeShown.get(from);
		if (shown === undefined) this.rangeShown.delete(tr);
		else this.rangeShown.set(tr, shown);
	}

	/**
	 * Gives every row showing bars its contents at once, in the same task: for a press on a cell, whose click then finds
	 * the cell drawn, and a cell selected or opened while the table scrolls fast.
	 */
	fillNow(): void {
		if (!this.barsDrawn || !this.view || this.stale) return;
		this.endPace();
		this.sizeMedia(mediaCells(this.drawRows([], false)));
		this.arrange();
		this.schedule(true);
	}

	/** Keeps a row that leaves the page, to put back later. */
	private keep(row: number, tr: HTMLTableRowElement): void {
		const was = this.spare.get(row);
		if (was && was !== tr) this.release(was);
		this.spare.delete(row);
		this.spare.set(row, tr);
		if (this.spare.size > SPARE) {
			const [oldest, gone] = this.spare.entries().next().value!;
			this.spare.delete(oldest);
			this.release(gone);
		}
	}

	/** The note scrolled: the rows near the pane are drawn, and the scroll's speed read, on CodeMirror's next measure. */
	scrolled(): void {
		const now = performance.now();
		this.byScroll = true;
		this.scrolledAt = now;
		this.scrolledInFrame = true;
		// A scroll from rest is the person's if their input came just before it; it stays theirs, momentum included, until
		// the note stops (`watchPause`).
		if (!this.pauseWatch) {
			this.byInput = now - this.inputAt < INPUT_LEAD;
			this.watchPause();
		}
		this.schedule();
	}

	/**
	 * The person used the wheel, the trackpad or a touch over the note, or holds a press on it (`held`): the scroll it
	 * starts, or joins, is theirs.
	 */
	input(held = false): void {
		this.inputAt = performance.now();
		this.byPress = held;
		if (this.pauseWatch) this.byInput = true;
	}

	/**
	 * Watches each frame for one in which the note didn't scroll: the scroll paused, and its speed is read anew. A frame's
	 * scroll comes before its frame callbacks, so the first callback, in the scroll's own frame, finds it.
	 */
	private watchPause(): void {
		const win = this.view?.dom.ownerDocument.defaultView;
		if (!win) return;
		this.pauseWatch = win.requestAnimationFrame(() => {
			this.pauseWatch = 0;
			if (!this.scrolledInFrame) {
				if (this.byPress && performance.now() - this.scrolledAt < HELD_PAUSE) {
					this.watchPause();
					return;
				}
				this.speed.pause();
				return;
			}
			this.scrolledInFrame = false;
			this.watchPause();
		});
	}

	/**
	 * Whether rows drawn now show bars (BMT-217): while a table of more than `WHOLE` rows scrolls fast (`Speed`). A draw
	 * something else asks for keeps the pace as it is, so a fast scroll stays fast until a slower draw, or until it stops
	 * for `SETTLE`, when its rows get their contents.
	 */
	private pace(top: number): boolean {
		const scrolled = this.byScroll;
		this.byScroll = false;
		if (!scrolled) return this.fast;
		// Pills fall behind sooner than text, so a table with none shows its text until a faster scroll.
		const text = !this.fast && !hasSelects(this.selects);
		const read = this.speed.read(performance.now(), top, text ? FAST_TEXT : FAST, text ? FAST_TEXT_SPAN : 0);
		if (read === null) return this.fast;
		const fast = read && this.byInput && this.count > WHOLE;
		this.fast = fast;
		this.settle(fast ? SETTLE : -1);
		return fast;
	}

	/**
	 * Ends a fast scroll `ms` after its last draw, or now with a negative `ms`. A frame of a fast scroll can take longer
	 * than that: the scroll is over only once the note hasn't scrolled for `SETTLE`.
	 */
	private settle(ms: number): void {
		const win = this.view?.dom.ownerDocument.defaultView ?? window;
		if (this.settleTimer !== null) win.clearTimeout(this.settleTimer);
		this.settleTimer = null;
		if (ms < 0) return;
		this.settleTimer = win.setTimeout(() => {
			this.settleTimer = null;
			const still = performance.now() - this.scrolledAt;
			if (still < SETTLE) return this.settle(SETTLE - still);
			this.fast = false;
			this.schedule(true);
		}, ms);
	}

	/** No scroll is going on: the next draw gives rows showing bars their contents. */
	private endPace(): void {
		this.settle(-1);
		if (this.pauseWatch) this.view?.dom.ownerDocument.defaultView?.cancelAnimationFrame(this.pauseWatch);
		this.pauseWatch = 0;
		this.fast = false;
		this.byInput = false;
		this.speed.pause();
	}

	/** Draws the rows near the pane on CodeMirror's next measure: always, with `force`, else only if they fall short. */
	schedule(force = false): void {
		const view = this.view;
		if (!view) return;
		if (force) this.force = true;
		if (this.pending) return;
		this.pending = true;
		view.requestMeasure({
			key: this.drawKey,
			read: () => timed('measure', () => this.visible()),
			write: (visible) => {
				this.pending = false;
				const forced = this.force;
				this.force = false;
				timed('draw', () => this.draw(visible, forced));
			},
		});
	}

	/**
	 * What part of the body is on screen, from any block in the page, and which block CodeMirror keeps still when
	 * heights change: the block its scroll anchor is on, picked as CodeMirror picks it, from its own heights.
	 */
	private visible(): Window | null {
		const view = this.view;
		if (!view) return null;
		const scroller = view.scrollDOM;
		const pane = scroller.getBoundingClientRect().top;
		// From the block in the page nearest the pane's top: CodeMirror keeps the blocks holding the selection in the
		// page too, and its heights for the blocks between can differ from the table's.
		let block: Block | undefined;
		let nearest = Infinity;
		for (const each of this.blocks) {
			if (!each?.dom.isConnected) continue;
			const box = each.dom.getBoundingClientRect();
			const distance = box.top > pane ? box.top - pane : box.bottom < pane ? pane - box.bottom : 0;
			if (distance < nearest) {
				nearest = distance;
				block = each;
			}
		}
		if (!block) return null;
		// A row held through a new layout: the pane is where it will be once CodeMirror scrolls the row back to its top, so
		// the rows around it are drawn and measured first, and the rows around where the pane is now aren't (BMT-213).
		const hold = this.held();
		if (hold && hold.row < this.count) {
			const top = this.heights.top(hold.row) + hold.share * this.heights.get(hold.row);
			return { top, bottom: top + scroller.clientHeight, anchorBlock: blockOf(this.count, hold.row) };
		}
		// Where body row 0 starts on the page: a block's body starts at its first row. The first block's starts below the
		// header, which an open cell may have grown or shrunk since its height was taken. It's counted at that height, as
		// the rows are at theirs, so the row at the pane's top is the one there before the change, and `fixHeights` moves
		// the note by the change: opening the freeze mark's cell grew the header about 80 px, which put the first rows
		// below the pane's top, so no row was there and the note didn't move (BMT-197). The header sticks, so only its
		// height is read, not its place.
		const head = block.index === 0 && block.thead ? (block.thead.firstElementChild?.getBoundingClientRect().height ?? 0) : 0;
		const grown = head > 0 && this.headHeight > 0 ? head - this.headHeight : 0;
		const body = block.tbody.getBoundingClientRect().top - grown - this.heights.top(blockRows(this.count, block.index).first);
		const line = scrollAnchor(view);
		// Scrolled to the bottom, CodeMirror keeps the bottom still instead.
		const bottom = scroller.scrollTop > Math.max(1, scroller.scrollHeight - scroller.clientHeight - 4);
		const anchorBlock = !bottom && line.from >= this.from && line.from <= this.to ? blockSpans(view.state.doc, this).findIndex((span) => span.from === line.from) : -1;
		return { top: pane - body, bottom: pane + scroller.clientHeight - body, anchorBlock };
	}

	/**
	 * Draws the rows within reach of the pane, unless those drawn already reach its margin past it, in their blocks, built
	 * here if CodeMirror hasn't asked for them yet. CodeMirror puts the next block in the page only once the screen is
	 * about 250 px from its edge, so a block that came in empty and had its rows drawn then made that frame long, and a
	 * hard flick ran past it into blank space. Drawn ahead, a block comes in with its rows.
	 */
	private draw(visible: Window | null, forced: boolean): void {
		const view = this.view;
		if (!visible || !view || this.stale) return;
		this.placeBox(null);
		const whole = this.count <= WHOLE;
		// Rows that come in during a fast scroll show bars; once it slows or stops, they get their contents, and are
		// measured (BMT-217).
		const fast = this.pace(visible.top);
		const force = forced || (!fast && this.barsDrawn);
		const coming = this.keptRow();
		const atTop = visible.anchorBlock >= 0 && visible.top >= 0 && visible.top < this.heights.total() ? this.heights.rowAt(visible.top) : -1;
		this.atTop = atTop < 0 ? null : { row: atTop, share: Math.min(1, (visible.top - this.heights.top(atTop)) / Math.max(1, this.heights.get(atTop))) };
		const { reach, margin } = reaches(this.way.at(this.heights, visible.top));
		if (!force && !this.dirty.size && (coming < 0 || this.rendered.has(coming)) && (whole ? this.drawn.first === 0 && this.drawn.end === this.count : covers(this.heights, this.drawn, visible, margin))) return;
		let { first, end } = whole ? { first: 0, end: this.count } : wanted(this.heights, visible, reach);
		if (!whole && this.openRow && !before && held === null) ({ first, end } = keptDrawn(this.heights, this.drawn, { first, end }, visible, KEEP_OPEN));
		// The row at the pane's top stays still while rows above it take their real heights. CodeMirror keeps the top
		// of the block it anchors on still, and moves the note for any change in the blocks above it, so the anchor is
		// kept in that block: by the estimates alone, near a seam, it could fall in the block above, and both would move
		// the note for the same rows (STA-74). With CodeMirror's anchor outside the table, CodeMirror moves the note.
		let anchor = visible.anchorBlock >= 0 && visible.top > 0 && visible.top < this.heights.total() ? this.heights.rowAt(visible.top) : -1;
		// Pinned over the table's first rows, before any has passed the pane's top, the header still pushes the rows under
		// it down as it grows: the first row is kept still then, so the note moves by the header's change (BMT-197). A
		// header that isn't pinned pushes the rows down as it grows, as any row does.
		const pinned = this.pins.room;
		if (anchor < 0 && visible.anchorBlock === 0 && pinned.rows > 0 && this.count > 0 && visible.top <= 0 && visible.top > -(this.headHeight + pinned.band)) anchor = 0;
		if (anchor >= 0) {
			const range = blockRows(this.count, visible.anchorBlock);
			anchor = range.end > range.first ? Math.max(range.first, Math.min(range.end - 1, anchor)) : -1;
		}
		const anchorTop = anchor >= 0 ? topInBlock(this.heights, anchor, this.headHeight) : 0;
		const changedRows = new Set<number>();
		for (const [row, tr] of this.rendered) {
			const changed = this.dirty.has(row);
			// The open cell's row stays, wherever the pane is, and its other cells are drawn again in it.
			if (tr === this.openRow) {
				if (changed && row < this.count) this.patchOpen(row, tr);
				continue;
			}
			// So does the row of a pinned cell about to open, or else of the selected cell.
			if (row === coming && !changed) continue;
			if (row >= first && row < end && !changed) continue;
			tr.remove();
			this.rendered.delete(row);
			if (changed && !showsBars(tr)) changedRows.add(row);
			if (changed || showsBars(tr)) this.release(tr);
			else this.keep(row, tr);
		}
		for (const row of this.dirty) {
			const kept = this.spare.get(row);
			if (kept) this.release(kept);
			this.spare.delete(row);
		}
		this.dirty.clear();
		const need: number[] = [];
		for (let row = first; row < end; row++) if (!this.rendered.has(row)) need.push(row);
		if (coming >= 0 && !this.rendered.has(coming) && !need.includes(coming)) need.push(coming);
		let built = false;
		for (const row of need) {
			const index = blockOf(this.count, row);
			if (this.blocks[index]) continue;
			this.build(index);
			built = true;
		}
		if (built) {
			this.apply();
			if (this.headStale || view.state.doc.lineAt(this.from).text !== this.headText) this.renderHead();
		}
		const fresh = this.drawRows(need, fast, changedRows);
		this.drawn = { first, end };
		this.arrange();
		this.placeBar();
		// Players have their size at once, and pictures kept from before have loaded; the rest measure as they load.
		this.sizeMedia(mediaCells(this.rescanMedia ? [...this.rendered.values(), ...Array.from(this.blocks[0]?.thead?.rows ?? [])] : fresh));
		this.rescanMedia = false;
		if (need.length || force) view.requestMeasure({ key: this.heightKey, read: () => timed('measure', () => this.readHeights()), write: (measured) => timed('draw', () => this.fixHeights(measured, anchor, anchorTop)) });
		else this.drawnAll();
	}

	/** The rows are drawn and measured: a cell or a match waiting for its row is shown now, before the frame is painted. */
	private drawnAll(): void {
		this.requestShow();
		this.requestMatch();
		// A cell waiting to open, once its row is drawn: after this measure, since opening it writes to the note.
		const waiting = this.toOpen;
		if (waiting && this.cellElement(waiting.cell)?.isConnected) {
			this.toOpen = null;
			// A pinned cell deep in the table opens once its row is carried to where it pins, so its editor's scroll to the
			// caret finds it in view.
			if (waiting.carried) this.pins.afterPlacing(() => queueMicrotask(() => this.openComing(waiting)));
			else queueMicrotask(waiting.run);
		} else if (waiting?.near) this.whenDrawn(waiting.cell, waiting.run);
	}

	/** Measures cells' pictures and players on the next measure, and widens their columns to fit, as Obsidian's table does. */
	private sizeMedia(cells: Iterable<HTMLTableCellElement>): void {
		const view = this.view;
		if (!view) return;
		for (const cell of cells) this.mediaCells.add(cell);
		if (!this.mediaCells.size) return;
		view.requestMeasure({
			key: this.mediaKey,
			read: () => timed('measure', () => this.readMedia()),
			write: (sizes) => timed('draw', () => this.fitMedia(sizes)),
		});
	}

	private readMedia(): { key: string; header: boolean; row: number; column: number; size: Size }[] {
		const view = this.view;
		const cells = [...this.mediaCells];
		this.mediaCells.clear();
		if (!view || !this.metrics || this.stale) return [];
		const rowOf = new Map<HTMLTableRowElement, number>();
		for (const [row, tr] of this.rendered) rowOf.set(tr, row);
		const doc = view.state.doc;
		const { header } = linesOf(doc, this);
		const out: { key: string; header: boolean; row: number; column: number; size: Size }[] = [];
		for (const cell of cells) {
			const tr = cell.parentElement;
			if (!cell.isConnected || !tr?.instanceOf(HTMLTableRowElement) || !Array.from(cell.querySelectorAll(MEDIA)).every(sized)) continue;
			const head = cell.localName === 'th';
			const row = head ? -1 : (rowOf.get(tr) ?? -2);
			if (row < -1 || row >= this.count) continue;
			const column = cell.cellIndex;
			const text = cellsOf(doc.line(head ? header : header + 2 + row).text, this.columns)[column];
			if (text === undefined) continue;
			out.push({ key: `${head ? 'h' : 'd'}\u0001${text}`, header: head, row, column, size: measureContent(view, cell, this.metrics) });
		}
		return out;
	}

	/** Takes measured cells' sizes, and fits the columns again if any of them needs more or less room. */
	private fitMedia(sizes: { key: string; header: boolean; row: number; column: number; size: Size }[]): void {
		let changed = false;
		for (const { key, header, row, column, size } of sizes) {
			const was = this.media.get(key);
			if (was && Math.abs(was.min - size.min) < 0.01 && Math.abs(was.max - size.max) < 0.01) continue;
			this.media.set(key, size);
			const words = header ? this.headWords : this.rowWords[row];
			const cell = words?.[column];
			if (!words || !cell) continue;
			words[column] = { ...cell, min: size.min, max: size.max };
			changed = true;
		}
		if (changed && this.refit()) {
			this.todo = true;
			this.refresh();
		}
	}

	private readHeights(): Measured {
		const rows: [number, number][] = [];
		for (const [row, tr] of this.rendered) if (tr.isConnected && !showsBars(tr)) rows.push([row, tr.getBoundingClientRect().height]);
		const thead = this.blocks[0]?.thead;
		const head = thead?.isConnected ? (thead.firstElementChild?.getBoundingClientRect().height ?? 0) : 0;
		// Only a table drawn in part has rows standing in for others.
		return { rows, head, look: this.count <= WHOLE || this.rowRead?.quiet ? null : this.readLook() };
	}

	/**
	 * How the theme paints the body's rows, from a block in the page with rows drawn: rows that only stand in for others,
	 * and what pins, which is painted over the theme's colors, don't count.
	 */
	private readLook(): RowRead | null {
		const drawn = (tr: HTMLTableRowElement) => !tr.hasClass(SPACER_CLASS) && !PAINTED_ROWS.some((cls) => tr.hasClass(cls));
		for (const block of this.blocks) {
			if (!block?.dom.isConnected) continue;
			const read = readRowLook(block.table, drawn);
			if (read) return read;
		}
		return null;
	}

	/** Takes the drawn rows' real heights, and moves the note by however much they moved the row at the pane's top. */
	private fixHeights(measured: Measured, anchor: number, anchorTop: number): void {
		const view = this.view;
		if (!view) return;
		let changed = false;
		for (const [row, height] of measured.rows) if (height > 0 && this.heights.set(row, height, true)) changed = true;
		if (measured.head > 0) this.headMeasured = true;
		if (measured.head > 0 && Math.abs(measured.head - this.headHeight) > 0.01) {
			this.headHeight = measured.head;
			changed = true;
		}
		const painted = !!measured.look && measured.look.base !== this.rowRead?.base;
		if (measured.look) this.rowRead = measured.look;
		if (painted) for (const block of this.blocks) if (block) setVariable(block.dom, EMPTY_BASE, this.rowRead!.base);
		this.drawnAll();
		if (!changed) {
			if (measured.look) this.arrange();
			return;
		}
		this.arrange();
		this.placeBar();
		this.pins.measure();
		if (anchor >= 0 && anchor < this.count) {
			const delta = topInBlock(this.heights, anchor, this.headHeight) - anchorTop + this.scrollRest;
			if (Math.abs(delta) > 0.01) {
				const want = view.scrollDOM.scrollTop + delta;
				view.scrollDOM.scrollTop = want;
				// The scroll takes whole device pixels, so what it couldn't take goes into the next move: a pinned header typed
				// taller line by line moved the rows a fifth of a pixel a line (BMT-197). Not more than that: a note at its end
				// can't take a move at all.
				const rest = want - view.scrollDOM.scrollTop;
				this.scrollRest = Math.abs(rest) < 1 ? rest : 0;
			}
		}
	}

	/**
	 * The box CodeMirror puts around a table's blocks scrolls them sideways together, as Obsidian's table box does. It
	 * makes the box anew whenever the first block it draws changes, and a new box, or one it moved, starts at the
	 * table's left edge: that one is put back where the table was. The box already there keeps its own place, which a
	 * swipe or a cell brought into view gave it. `added` is a box CodeMirror has just put in the page; with null, the
	 * box the blocks are in now.
	 */
	placeBox(added: HTMLElement | null): void {
		if (this.blockCount < 2) {
			// A table back to one block has no box, and starts again at its left edge if it grows past 100 rows.
			this.bindBox(null);
			this.scrollX = 0;
			return;
		}
		const box = added ?? this.blocks.find((block) => block?.dom.isConnected)?.dom.parentElement ?? null;
		if (!box?.hasClass(BOX_CLASS)) return;
		if (!added && box === this.sideBox) return;
		this.bindBox(box);
		if (Math.abs(box.scrollLeft - this.scrollX) > 0.5) box.scrollLeft = this.scrollX;
	}

	/**
	 * The box runs the table's way, so a wide table that runs right to left starts scrolled to its first column. The box
	 * is CodeMirror's, which takes off any attribute its spec doesn't give it, and each change of its direction restyles
	 * the whole table, so a direction set here was taken off and put back on every key deep in a long table (BMT-108).
	 * The direction goes in the box's spec instead: the tables are decorated again, after this update, and CodeMirror
	 * puts in a new box, which `placeBox` puts back where the table was.
	 */
	private turnBox(): void {
		const view = this.view;
		if (!view || this.turning) return;
		this.turning = true;
		queueMicrotask(() => {
			this.turning = false;
			if (this.view === view && view.dom.isConnected && this.blockCount > 1 && this.dir !== this.decoratedDir) view.dispatch({ effects: turned.of(null) });
		});
	}

	private readonly onSideways = () => {
		if (this.sideBox) this.scrollX = this.sideBox.scrollLeft;
	};

	// Sideways, on a computer ----------------------------------------------------------------------------------------

	/** The box the table shows in: its one block, or the box around its blocks. Null while none is in the page. */
	/**
	 * The room the table's box gives it now, as the hidden table in `metrics.ts` measures it, or null while no block is
	 * in the page: for the editor's room check, which compares it with the room the columns were fitted to (BMT-205).
	 */
	boxRoom(): number | null {
		const box = this.boxNow();
		if (!box) return null;
		const style = getComputedStyle(box);
		return box.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
	}

	/** The room the table's columns were fitted to, or null before they were. */
	fitRoom(): number | null {
		return this.metrics?.available ?? null;
	}

	private boxNow(): HTMLElement | null {
		const block = this.blocks.find((each) => each?.dom.isConnected);
		if (!block) return null;
		if (this.blockCount < 2) return block.dom;
		const box = block.dom.parentElement;
		return box?.hasClass(BOX_CLASS) ? box : null;
	}

	/** Places the table's scrollbar on CodeMirror's next measure, after the table's size or place may have changed. */
	placeBar(): void {
		const view = this.view;
		if (!view || (!this.bar && !this.blocks.some((block) => block?.dom.isConnected))) return;
		view.requestMeasure({
			key: this.barKey,
			read: () => timed('measure', () => ({ bar: this.readBar(), head: this.pins.headed ? this.readHead() : null })),
			write: (read) =>
				timed('draw', () => {
					this.writeBar(read.bar);
					this.pins.placeHead(read.head);
				}),
		});
	}

	/**
	 * Where the one header's track goes (header.ts): over the table, first row to last, in the note's content, taken from
	 * the page where those rows are in it, else from CodeMirror's heights, and as wide as the table's box. Null when no
	 * block is in the page, which leaves the track as it is.
	 */
	private readHead(): HeadPlace | null {
		const view = this.view;
		const metrics = this.metrics;
		if (!view || this.stale || !metrics) return null;
		const box = this.boxNow();
		const block = this.blocks.find((each) => each?.dom.isConnected);
		const bottom = this.tableBottom();
		if (!box || !block || bottom === null) return null;
		const scroller = view.scrollDOM;
		const pane = scroller.getBoundingClientRect();
		const top = pane.top + scroller.clientTop - scroller.scrollTop;
		const left = pane.left + scroller.clientLeft - scroller.scrollLeft;
		const first = this.blocks[0];
		const start = first?.table.isConnected ? first.table.getBoundingClientRect().top : view.documentTop + view.lineBlockAt(this.from).top + metrics.padTop;
		const boxLeft = box.getBoundingClientRect().left + box.clientLeft;
		const dom = block.dom;
		return {
			top: start - top,
			height: bottom - start,
			left: boxLeft - left,
			width: box.clientWidth,
			blockLeft: dom.getBoundingClientRect().left + dom.clientLeft - boxLeft,
			blockWidth: dom.clientWidth,
		};
	}

	/**
	 * How far the table can move sideways, and where its bar goes: from under the header to under the last row, in the
	 * note's content, taken from the page where those rows are in it, else from CodeMirror's heights. Null when no
	 * block is in the page, which leaves the bar as it is.
	 */
	private readBar(): BarRead | null {
		const view = this.view;
		const metrics = this.metrics;
		if (!view || this.stale || !metrics) return null;
		const bars = usesBars(view);
		const none: BarRead = { bars, slide: 0, left: 0, width: 0, height: 0 };
		if (!bars) return none;
		const box = this.boxNow();
		const table = this.blocks.find((block) => block?.dom.isConnected)?.table;
		const wrapper = table?.parentElement;
		if (!box || !table || !wrapper) return null;
		// Fractional widths, as the browser lays them out: a box's clientWidth is rounded, and its scroll range isn't.
		const style = getComputedStyle(box);
		const rect = box.getBoundingClientRect();
		const width = rect.width - (parseFloat(style.borderLeftWidth) || 0) - (parseFloat(style.borderRightWidth) || 0);
		const slide = maxSlide(wrappedWidth(wrapper, table), parseFloat(style.paddingLeft) || 0, parseFloat(style.paddingRight) || 0, width);
		if (slide <= 0) return none;
		const scroller = view.scrollDOM;
		const pane = scroller.getBoundingClientRect();
		const top = pane.top + scroller.clientTop - scroller.scrollTop;
		const left = pane.left + scroller.clientLeft - scroller.scrollLeft;
		const toContent = view.documentTop - top;
		const padBottom = metrics.pad - metrics.padTop;
		const first = this.blocks[0];
		const last = this.blocks[this.blockCount - 1];
		const start = first?.thead?.isConnected ? first.thead.getBoundingClientRect().bottom - top : view.lineBlockAt(this.from).top + toContent + metrics.padTop + this.headHeight;
		// The bar sits below the + that adds a row, which takes the box's padding under the table: while the table slides,
		// the last block's padding there is the bar's height taller (`dress`), as a box's own scrollbar adds its height.
		const room = this.slides ? BAR_HEIGHT : 0;
		const tableEnd = last?.table.isConnected ? last.table.getBoundingClientRect().bottom - top : view.lineBlockAt(this.to).bottom + toContent - padBottom - room;
		const end = tableEnd + padBottom;
		const height = BAR_HEIGHT;
		const place = barPlace(start, end, height, scroller.clientHeight, statusInset(scroller, pane, rect));
		// The bar's scroll range is the slide exactly: it's a whole number of pixels wide, and its content that much wider.
		// It never reaches past the pane's edge, which would let the whole note scroll sideways (`Bar.park`).
		const barLeft = rect.left + (parseFloat(style.borderLeftWidth) || 0) - left;
		const barWidth = Math.max(0, Math.min(box.clientWidth, Math.floor(scroller.clientWidth - barLeft)));
		return { bars, slide, place, left: barLeft, width: barWidth, height };
	}

	private writeBar(read: BarRead | null): void {
		const view = this.view;
		if (!read || !view) return;
		const was = this.slides ? this.slide : 0;
		if (read.slide > 0 && read.place) {
			this.bar ??= new Bar(view, `--selectable-tables-x-${this.id}`, this.onBar);
			this.slide = read.slide;
			this.bar.place(read.place, read.left, read.width, read.height, read.slide, this.dir);
		} else if (this.bar) {
			this.bar.destroy();
			this.bar = null;
			this.slide = 0;
		}
		for (const block of this.blocks) if (block) this.dress(block);
		this.pins.dressHead();
		// Frozen columns pin only in a table that moves sideways: placed again when that changes, not on every scroll.
		if ((this.slides ? this.slide : 0) !== was) this.pins.measure();
	}

	private readonly onBar = () => {
		if (this.bar) this.scrollX = this.bar.scroll;
	};

	/**
	 * Has a block follow the table's scrollbar, or not, as the table is wide and the editor uses bars. The last block
	 * makes room for the bar below the + that adds a row.
	 */
	private dress(block: Block): void {
		const bar = this.bar;
		const slide = this.sliding()?.slide ?? '';
		const room = bar && block.index === this.blockCount - 1 ? this.padBottom() + BAR_HEIGHT : null;
		const key = bar ? `${bar.name} ${slide} ${room}` : '';
		if (key === block.dressed) return;
		block.dressed = key;
		block.dom.style.paddingBottom = room === null ? '' : `${room}px`;
		block.dom.toggleClass(SLIDES_CLASS, !!bar);
		if (bar) {
			block.dom.style.setProperty(TIMELINE_VARIABLE, bar.name);
			block.dom.style.setProperty(SLIDE_VARIABLE, slide);
		} else {
			block.dom.style.removeProperty(TIMELINE_VARIABLE);
			block.dom.style.removeProperty(SLIDE_VARIABLE);
		}
	}

	/**
	 * What the table's blocks follow sideways, for whatever has to move with them: the name of its scrollbar's timeline,
	 * and how far they move at the bar's end, toward the table's start. Null while it has no bar.
	 */
	sliding(): { timeline: string; slide: string } | null {
		return this.bar ? { timeline: this.bar.name, slide: `${this.dir === 'rtl' ? '' : '-'}${this.slide}px` } : null;
	}

	/** Whether a sideways swipe over the table moves it: it's wider than its box, on a computer. */
	get slides(): boolean {
		return !!this.bar && this.slide > 0;
	}

	/** Moves the table sideways by a swipe's step, as a box's own scroll would, at the swipe's own speed. */
	slideBy(dx: number): void {
		if (this.bar) this.bar.scroll = clampSlide(this.bar.scroll + dx, this.slide, this.dir === 'rtl');
	}

	/**
	 * Moves the table sideways just enough to show `left` to `right`, on the screen, as `scrollIntoView` with `nearest`
	 * would in its box, keeping `clear` px at the box's start free, for a frozen column. Moves its bar on a computer,
	 * and its box on a phone or tablet, so a caller needn't know which.
	 */
	showSideways(left: number, right: number, clear = 0): void {
		const box = this.boxNow();
		if (!box) return;
		const rect = box.getBoundingClientRect();
		const start = rect.left + box.clientLeft;
		const rtl = this.dir === 'rtl';
		const delta = revealDelta({ left: start, right: start + box.clientWidth }, { left, right }, clear, rtl);
		if (!delta) return;
		if (this.bar) {
			this.bar.scroll = clampSlide(this.bar.scroll + delta, this.slide, rtl);
			return;
		}
		box.scrollLeft += delta;
		if (box === this.sideBox) this.scrollX = box.scrollLeft;
	}

	// Dragging a row or a column ---------------------------------------------------------------------------------

	private dragging = false;

	/**
	 * A handle is being dragged: Obsidian's class on the table's box hides the other handles, on every block and on the
	 * one header, where a column's copy moves while the header rows pin (BMT-188).
	 */
	setDragging(on: boolean): void {
		this.dragging = on;
		for (const block of this.blocks) block?.dom.toggleClass('is-dragging', on);
		this.pins.dressHead();
	}

	/** The blocks in the page, and the one whose box is nearest a place on the screen, or holds it. */
	private nearestBlock(y: number): Block | null {
		let best: Block | null = null;
		let distance = Infinity;
		for (const block of this.blocks) {
			if (!block?.dom.isConnected) continue;
			const rect = block.table.getBoundingClientRect();
			const away = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
			if (away < distance) {
				best = block;
				distance = away;
			}
		}
		return best;
	}

	/**
	 * Where the table's top is on the screen, as laid out, and its height, from its heights: measured from the block in
	 * the page nearest `y`, since CodeMirror can leave a gap between blocks it draws, whose height is its own guess.
	 * Pinned rows count at their own places in the table.
	 */
	rowLayout(y: number): { top: number; height: number } | null {
		const block = this.nearestBlock(y);
		if (!block) return null;
		const bodyTop = block.tbody.getBoundingClientRect().top - this.heights.top(blockRows(this.count, block.index).first);
		return { top: bodyTop - this.headHeight, height: this.headHeight + this.heights.total() };
	}

	/** The row at a height below the table's top, 0 being the header, and where it starts and ends. */
	rowAtHeight(y: number): Extent {
		const head = this.headHeight;
		if (y < head || !this.count) return { index: 0, start: 0, end: head };
		const row = this.heights.rowAt(y - head);
		const start = head + this.heights.top(row);
		return { index: row + 1, start, end: start + this.heights.get(row) };
	}

	/** The table's left on the screen, where its slide puts it, its width, and its columns from its left, by their widths. */
	columnLayout(): { left: number; width: number; columns: Extent[] } | null {
		const block = this.blocks.find((each) => each?.dom.isConnected);
		if (!block || !this.metrics) return null;
		const rect = block.table.getBoundingClientRect();
		const { tableBorder = 0, spacing = 0 } = this.metrics;
		return { left: rect.left, width: rect.width, columns: columnExtents(this.appliedWidths(), tableBorder, spacing, rect.width, this.rtl) };
	}

	/** The box around the table of the block in the page holding a place on the screen, else the nearest one. */
	wrapperAt(y: number): HTMLElement | null {
		return this.nearestBlock(y)?.table.parentElement ?? null;
	}

	/** The boxes around the tables of the blocks in the page. */
	wrappers(): HTMLElement[] {
		return this.blocks.flatMap((block) => (block?.dom.isConnected && block.table.parentElement ? [block.table.parentElement] : []));
	}

	/** Where the box the table moves sideways in is, on the screen. */
	sidewaysBox(): DOMRect | null {
		return this.boxNow()?.getBoundingClientRect() ?? null;
	}

	/** Moves the table sideways, by its bar on a computer, or its box on a phone or tablet. */
	scrollSideways(dx: number): void {
		if (this.bar) {
			this.slideBy(dx);
			return;
		}
		const box = this.boxNow();
		if (!box) return;
		box.scrollLeft += dx;
		if (box === this.sideBox) this.scrollX = box.scrollLeft;
	}

	/** For the check script: the table's scrollbar, how far the table is moved sideways, and how far it can go. */
	sideways(): { bar: HTMLElement | null; scroll: number; slide: number } {
		return { bar: this.bar?.dom ?? null, scroll: this.bar ? this.bar.scroll : this.scrollX, slide: this.slide };
	}

	/**
	 * Where a place in a block's text is drawn, `offset` from the block's start. Without this CodeMirror scrolls the
	 * whole block into view for a place in it, which for a block taller than the pane is its end. A row not drawn yet
	 * takes its place from its estimated height.
	 */
	coordsAt(index: number, offset: number): Rect | null {
		const view = this.view;
		const block = this.blocks[index];
		if (!view || !block?.table.isConnected) return null;
		const doc = view.state.doc;
		const start = index === 0 ? this.from : (blockSpans(doc, this)[index]?.from ?? this.from);
		const line = doc.lineAt(Math.min(doc.length, start + offset));
		const lineIndex = line.number - doc.lineAt(this.from).number;
		const table = block.table.getBoundingClientRect();
		let tr: HTMLTableRowElement | null | undefined;
		let top: number;
		let bottom: number;
		if (lineIndex <= 1) {
			tr = block.thead?.firstElementChild as HTMLTableRowElement | null;
			const rect = tr?.getBoundingClientRect();
			top = rect?.top ?? table.top;
			bottom = rect?.bottom ?? table.top + this.headHeight;
		} else {
			const row = Math.min(this.count - 1, lineIndex - 2);
			tr = this.rendered.get(row);
			if (tr?.isConnected) {
				const rect = tr.getBoundingClientRect();
				top = rect.top;
				bottom = rect.bottom;
			} else {
				top = block.tbody.getBoundingClientRect().top + this.heights.top(row) - this.heights.top(blockRows(this.count, index).first);
				bottom = top + this.heights.get(row);
			}
		}
		let { left, right } = table;
		if (tr?.isConnected && lineIndex !== 1) {
			const cell = tr.cells[Math.min(columnAt(line.text, start + offset - line.from), tr.cells.length - 1)];
			if (cell) ({ left, right } = cell.getBoundingClientRect());
		}
		return { left, right, top, bottom };
	}
}
