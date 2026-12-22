import { isolateHistory } from '@codemirror/commands';
import { ChangeSet, EditorSelection } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { type Command, editorInfoField, htmlToMarkdown, type IconName, Menu, type MenuItem, Notice, Platform } from 'obsidian';
import { cellSelection } from '../editor/cells';
import { selectedTable } from '../editor/decide';
import { type Bounds, boundsOf, type Grid, sameCell, wholeEnd, writesTable } from '../editor/decide';
import { escapeCell, noteView } from '../editor/extension';
import { type Place, selectAt, targetIn } from '../editor/freeze-commands';
import { withKeptMarks, withoutMark } from '../editor/freeze-mark';
import { type DrawnTable, openCells, type OwnCell, ownTables, viewLayout } from '../editor/layout';
import { startEdit, withEdit } from './select-edit';
import { readSelect } from '../editor/select-mark';
import { byCell, cellsBack, type Picked, selectedRecord, sideOf, wholeTable } from '../editor/selected';
import { alignmentOf, type Cell, caretAt, rowCells, type Span, toCellSource } from '../editor/table-text';
import { cellPlace, difference, paddingFor, writeCell } from './cell-write';
import { SelectWindow } from './select-window';
import { ADDS, editCells, type Edited, editTable, type LineChange, lineChanges, readTableData, shownText, type TableEdit } from './table-edits';

/**
 * Obsidian's table controls on the plugin's own table: the Row, Column and Sort items of its
 * right-click menu, its 15 table commands, the row Tab and Enter add at a table's end, and Backspace, Delete, Cut and
 * Paste on a selected cell or a range of cells, as Obsidian has them (read from 1.15.1's `onContextMenu`, `makeRowMenu`,
 * `makeColMenu`, `makeSortMenu`, its `editor:table-*` commands, `deleteSelection` and `pasteSelection`). Each edit
 * writes the table's text as Obsidian would (table-edits.ts), in one step that Undo takes back alone.
 */

interface Item {
	edit: TableEdit;
	name: string;
	icon: IconName;
	section: string;
	/** Whether it applies at a cell of a table this size: a move that would leave the table doesn't. */
	offered?: (cell: Cell, size: { rows: number; columns: number }) => boolean;
	/** As a command, offered only on a column with an alignment, as Obsidian 1.16's is; as a menu item, always shown. */
	aligned?: true;
}

const ROW_ITEMS: Item[] = [
	{ edit: 'row-before', name: 'Add row above', icon: 'lucide-panel-top-close', section: 'table-add' },
	{ edit: 'row-after', name: 'Add row below', icon: 'lucide-panel-bottom-close', section: 'table-add' },
	{ edit: 'row-up', name: 'Move row up', icon: 'lucide-arrow-up', section: 'table-move', offered: ({ row }) => row > 0 },
	{ edit: 'row-down', name: 'Move row down', icon: 'lucide-arrow-down', section: 'table-move', offered: ({ row }, { rows }) => row < rows - 1 },
	{ edit: 'row-copy', name: 'Duplicate row', icon: 'lucide-copy', section: 'table-modify' },
	{ edit: 'row-delete', name: 'Delete row', icon: 'lucide-trash-2', section: 'table-modify' },
];

export const ALIGN_ITEMS: Item[] = [
	{ edit: 'col-align-left', name: 'Align left', icon: 'lucide-align-left', section: 'table-align' },
	{ edit: 'col-align-center', name: 'Align center', icon: 'lucide-align-center', section: 'table-align' },
	{ edit: 'col-align-right', name: 'Align right', icon: 'lucide-align-right', section: 'table-align' },
	// Obsidian 1.16's, on every version (Brian, 12/6, BMT-200): Obsidian 1.15's own table has no such item.
	{ edit: 'col-align-default', name: 'Reset column alignment', icon: 'lucide-align-justify', section: 'table-align', aligned: true },
];

const COLUMN_ITEMS: Item[] = [
	{ edit: 'col-before', name: 'Add column to the left', icon: 'lucide-panel-left-close', section: 'table-add' },
	{ edit: 'col-after', name: 'Add column to the right', icon: 'lucide-panel-right-close', section: 'table-add' },
	{ edit: 'col-left', name: 'Move column left', icon: 'lucide-arrow-left', section: 'table-move', offered: ({ column }) => column > 0 },
	{ edit: 'col-right', name: 'Move column right', icon: 'lucide-arrow-right', section: 'table-move', offered: ({ column }, { columns }) => column < columns - 1 },
	...ALIGN_ITEMS,
	{ edit: 'col-copy', name: 'Duplicate column', icon: 'lucide-copy', section: 'table-modify' },
	{ edit: 'col-delete', name: 'Delete column', icon: 'lucide-trash-2', section: 'table-modify' },
];

const SORT_ITEMS: Item[] = [
	{ edit: 'sort-az', name: 'Sort by column (A to Z)', icon: 'lucide-arrow-down-az', section: 'table-sort' },
	{ edit: 'sort-za', name: 'Sort by column (Z to A)', icon: 'lucide-arrow-up-za', section: 'table-sort' },
];

/**
 * Obsidian's table commands, in its order: the rows', the columns', then the alignments, Reset column alignment from
 * 1.16 last. Sort has none. 1.16's *Delete table* isn't one of them yet.
 */
const COMMANDS: Item[] = [...ROW_ITEMS, ...COLUMN_ITEMS.filter((item) => !ALIGN_ITEMS.includes(item)), ...ALIGN_ITEMS];

/** The plugin's own table a span is, in a note's editor. */
function ownTable(view: EditorView, table: Span): DrawnTable | null {
	return view.state.facet(ownTables)?.table(view, table.from) ?? null;
}

const sizeOf = (own: DrawnTable) => ({ rows: own.grid.rows, columns: own.grid.columns(0) });

/** How an edit ends: its cell open, as an open cell or a new row's, or selected; a row Tab adds opens at its first cell. */
interface EditEnd {
	open?: boolean;
	column?: number;
	/** Where a drag puts its row or column. */
	to?: number;
	/** The edit's row or column selected afterwards as a range of cells, as a handle's drag leaves it. */
	whole?: 'row' | 'column';
}

/**
 * Runs an edit at the note's selected or open cell of the plugin's table. An open cell closes first, as Escape closes
 * it, so the edit is the only change, and opens again in its new place afterwards. A new row's or column's cell opens,
 * ready to type in, as in Obsidian; after any other edit a selected cell stays selected, in its new place. The table
 * stays selected whole underneath, from the side it was selected from.
 */
export function runEdit(view: EditorView, edit: TableEdit, end: EditEnd = {}): boolean {
	const found = targetIn(view);
	if (!found) return false;
	const open = end.open ?? !!found.open;
	if (found.open && !escapeCell(found.open)) return false;
	const target = found.open ? targetIn(view) : found;
	return !!target && editAt(view, target.table, target.cell, edit, { ...end, open });
}

/**
 * Runs an edit at a cell of one of the note's own tables, with no cell selected first: the drag handles' moves and the +
 * buttons' adds, which Obsidian runs from its table, not from a cell. An open cell closes first, as Escape closes it.
 * `table` is the plugin's table itself, which keeps where it is in the note.
 */
export function runEditAt(view: EditorView, table: Span, cell: Cell, edit: TableEdit, end: EditEnd = {}): boolean {
	const open = openCells.get(view);
	if (open && open.note === view && !escapeCell(open.view)) return false;
	return editAt(view, table, cell, edit, end);
}

function editAt(view: EditorView, table: Span, cell: Cell, edit: TableEdit, end: EditEnd): boolean {
	const own = ownTable(view, table);
	if (!own) return false;
	const open = !!end.open;
	const edited = editTable(linesOf(view, table), edit, cell, { rtl: own.rtl, shown: shownText, ...(end.to === undefined ? {} : { to: end.to }) });
	if (!edited) {
		// Nothing to do there: an open cell opens again.
		if (open) own.openCell(cell);
		return true;
	}
	return commit(view, table, own, edited, { opens: open || ADDS.has(edit), kind: 'rows', ...(end.column === undefined ? {} : { column: end.column }), ...(end.whole ? { whole: end.whole } : {}) });
}

/** A table's lines in the note. */
export function linesOf(view: EditorView, table: Span): string[] {
	const { doc } = view.state;
	const lines: string[] = [];
	for (let n = doc.lineAt(table.from).number; n <= doc.lineAt(table.to).number; n++) lines.push(doc.line(n).text);
	return lines;
}

/** How an edit's write ends: whether its cell opens, a column it goes to instead, and which kind of write it is. */
interface Commit {
	opens: boolean;
	column?: number;
	kind: 'rows' | 'cells';
	/** Where a range of cells that stays selected starts, its cell moved to last being the edit's cell. */
	anchor?: Cell | null;
	/** The keyboard stays where it is, in the list of values that made the edit, or nowhere after a tap. */
	keepsKeys?: true;
	/** The edit's cell's row or column selected whole afterwards, the cell being its first, as a handle selects it. */
	whole?: 'row' | 'column';
}

/** Writes an edit's lines to the note, only where they differ, or takes the table away when it leaves none. */
function commit(view: EditorView, table: Span, own: DrawnTable, edited: Edited, end: Commit): boolean {
	if (!edited.lines) {
		// The table's last row or column: the table goes, as in Obsidian, and the caret goes where it was. Undo brings it back
		// with what was selected of it.
		const back = cellsBack.of({ from: table.from, was: pickedIn(view, table), now: null });
		view.dispatch({ changes: { from: table.from, to: table.to, insert: '' }, selection: EditorSelection.cursor(table.from), effects: back, annotations: [writesTable.of(end.kind), isolateHistory.of('full')], scrollIntoView: false });
		view.focus();
		return true;
	}
	const { changes, to } = lineChanges(view.state.doc, table, edited.lines, edited.from);
	return write(view, table, own, changes, to, { row: edited.cell.row, column: end.column ?? edited.cell.column }, end);
}

/**
 * What's selected of a table as an edit to it starts, which Undo selects again (`cellsBack`): its selected cell or range of
 * cells, the table whole, or nothing of it.
 */
function pickedIn(view: EditorView, table: Span): Picked {
	if (selectedTable(view.state, viewLayout(view))?.from !== table.from) return null;
	const cells = view.plugin(cellSelection);
	return cells?.selected ? { cell: cells.selected, anchor: cells.anchor } : 'table';
}

/**
 * Writes changes to a table, in one step that Undo takes back alone, with the table still selected from the side it was
 * selected from, and the keys in the note. The cell `at` is selected, and opened, once its row is drawn from the new
 * text: right after the edit, the row drawn there can be one from before. With a cell of the table selected, as for
 * Backspace, Delete, Cut and Paste, the note's selection is the plugin's caret in `at`'s row (BMT-159), so the cell stays
 * selected through the step; otherwise it covers the table, until `at` is selected. Undo selects again what was selected
 * of the table before the edit, and Redo what the edit left (`cellsBack`).
 */
function write(view: EditorView, table: Span, own: DrawnTable, changes: readonly LineChange[], to: number, at: Cell, end: Commit): boolean {
	const { state } = view;
	const { main } = state.selection;
	const inTable = main.from >= table.from && main.to <= table.to;
	const side = inTable && sideOf(state);
	const span = { from: table.from, to };
	const was = pickedIn(view, table);
	const held = !!was && was !== 'table';
	const selecting = held ? byCell(span, caretAt(ChangeSet.of(changes, state.doc.length).apply(state.doc), span, at), side, state.field(selectedRecord, false)?.goal) : wholeTable(span, side);
	// What the edit leaves selected, which Redo selects again: an opened cell selected, not open.
	const back = cellsBack.of({ from: table.from, was, now: { cell: at, anchor: end.anchor ?? null, ...(end.whole ? { whole: end.whole } : {}) } });
	const annotations = [writesTable.of(end.kind), isolateHistory.of('full')];
	if (changes.length) view.dispatch({ changes, selection: selecting.selection, effects: [selecting.effects, back], annotations, scrollIntoView: false });
	// The keys go to the note, as they do after a menu's edit: a + button or a handle leaves them where they were.
	if (!view.hasFocus && !end.keepsKeys) view.focus();
	const now = changes.length ? ownTable(view, { from: table.from, to }) : own;
	const finish = () => {
		const cells = view.plugin(cellSelection);
		const anchor = end.whole ? wholeEnd((now ?? own).grid, at, end.whole) : end.anchor;
		if (anchor) cells?.selectRange(anchor, at, undefined, false);
		else cells?.select(at);
		if (!end.opens) return;
		cells?.opening();
		now?.openCell(at);
	};
	// A table out of the page draws nothing: the cell is shown from its estimated place at once, as a key would show it.
	if (changes.length && now?.shown) now.afterDraw(at, finish);
	else finish();
	return true;
}

// A selected cell or a range of cells: Backspace, Delete, Cut and Paste --------------------------------------------------

/** The note's selected cell of the plugin's table, with the range it ends, if any, and the table. */
export function selectedCells(view: EditorView): { table: Span; own: DrawnTable; cell: Cell; anchor: Cell | null } | null {
	const cells = view.plugin(cellSelection);
	const found = targetIn(view);
	const own = found && !found.open ? ownTable(view, found.table) : null;
	if (!cells?.selected || !found || !own) return null;
	return { table: found.table, own, cell: cells.selected, anchor: cells.anchor };
}

/**
 * Writes one cell's text, as an open cell writes it: only that cell, padded as the table is, a table spaced by hand
 * keeping its spacing. A pipe or a line break stays in the cell, and the table's settings in a header cell stay before
 * the text.
 * The cell stays selected.
 */
function writeOne(view: EditorView, table: Span, own: DrawnTable, cell: Cell, text: string): void {
	const { doc } = view.state;
	const place = cellPlace(doc, table, cell);
	if (!place) return;
	// A table's settings belong to their table: any in the text are left out, and the header cell's own stay before it.
	// Its column's stay after it, unless the text brings its own (BMT-207).
	let source = toCellSource(cell.row === 0 ? withoutMark(text) : text).text;
	if (cell.row === 0) source = withKeptMarks(place.source, source);
	const written = writeCell(doc, table, cell, source, paddingFor(doc, table, cell));
	if (!written) return;
	const to = ChangeSet.of(written.changes, doc.length).mapPos(table.to, 1);
	write(view, table, own, written.changes, to, cell, { opens: false, kind: 'cells' });
}

/**
 * Writes what was picked from a select cell's list (BMT-208): the cell's new Markdown, escaped as a cell's, and with a
 * value added to the list, the header cell's too, in one step that Undo takes back alone. Each is written as an open cell
 * writes it, only its own line changing. `to` is the cell selected afterwards. The keyboard stays where it is.
 */
export function writePick(view: EditorView, table: Span, own: DrawnTable, cell: Cell, { text, header, to }: { text: string; header: string | null; to: Cell }): void {
	const { doc } = view.state;
	const head = { row: 0, column: cell.column };
	const added = header === null ? null : writeCell(doc, table, head, header, paddingFor(doc, table, head));
	const written = writeCell(doc, table, cell, toCellSource(text).text, paddingFor(doc, table, cell));
	if (!written || (header !== null && !added)) return;
	const changes = [...(added?.changes ?? []), ...written.changes];
	const end = ChangeSet.of(changes, doc.length).mapPos(table.to, 1);
	write(view, table, own, changes, end, to, { opens: false, kind: 'cells', keepsKeys: true });
}

/**
 * Gives a table new lines, as many as before, changing only the characters that differ on each line, so the note stays
 * still and a caret elsewhere stays where it was: formatting on a selected cell or a range of cells. The cell, and the
 * range it ends, stay selected.
 */
export function writeLines(view: EditorView, table: Span, own: DrawnTable, lines: readonly string[], cell: Cell, anchor: Cell | null): void {
	const { doc } = view.state;
	const first = doc.lineAt(table.from).number;
	const changes: LineChange[] = [];
	let shift = 0;
	lines.forEach((text, index) => {
		const line = doc.line(first + index);
		const change = difference(line.text, text, line.from);
		if (!change) return;
		changes.push(change);
		shift += change.insert.length - (change.to - change.from);
	});
	write(view, table, own, changes, table.to + shift, cell, { opens: false, kind: 'cells', anchor });
}

/**
 * Backspace and Delete on a selected cell of the plugin's table, and Cut after its copy: one cell is emptied and stays
 * selected; a range of cells is emptied, or its rows or columns, or the whole table, deleted, as Obsidian's range does,
 * and a cell is selected where Obsidian puts it (`editCells`).
 */
export function clearCells(view: EditorView, forward: boolean): void {
	const found = selectedCells(view);
	if (!found) return;
	const { table, own, cell, anchor } = found;
	if (!anchor) {
		writeOne(view, table, own, cell, '');
		return;
	}
	const edited = editCells(linesOf(view, table), { kind: 'delete', bounds: boundsOf(anchor, cell), head: cell, forward });
	if (edited) commit(view, table, own, edited, { opens: false, kind: 'cells' });
}

/**
 * Paste on a selected cell of the plugin's table: cells copied from a table, Obsidian's or the plugin's, are written over
 * the cells from the selected one, or the range's first, on, the table growing to fit, and the last one pasted is
 * selected. Otherwise text goes into one selected cell, as a paste into its open cell would put it; on a range, nothing.
 */
export function pasteCells(view: EditorView, data: DataTransfer): void {
	const found = selectedCells(view);
	if (!found) return;
	const { table, own, cell, anchor } = found;
	const cells = readTableData(data.getData(TABLE_DATA));
	if (cells) {
		const at = anchor ? { row: Math.min(anchor.row, cell.row), column: Math.min(anchor.column, cell.column) } : cell;
		const edited = editCells(linesOf(view, table), { kind: 'paste', at, ...cells });
		if (edited) commit(view, table, own, edited, { opens: false, kind: 'cells' });
		return;
	}
	if (anchor) return;
	const text = pastedText(view, data);
	if (text !== null) writeOne(view, table, own, cell, text);
}

/** The note's range of cells of the plugin's table, if it's still the one from `anchor` to `cell` in the table at `from`. */
function rangeStill(view: EditorView, from: number, anchor: Cell, cell: Cell): { table: Span; own: DrawnTable; cell: Cell; anchor: Cell; bounds: Bounds } | null {
	const found = selectedCells(view);
	if (!found?.anchor || found.table.from !== from || !sameCell(found.anchor, anchor) || !sameCell(found.cell, cell)) return null;
	return { ...found, anchor: found.anchor, bounds: boundsOf(found.anchor, found.cell) };
}

/**
 * The range menu's *Clear cells*, as Obsidian's: the range's cells are emptied, never its rows or columns, each column
 * keeping its width, and the range's first cell is selected. Nothing happens when the range has changed since the menu.
 */
export function clearRange(view: EditorView, from: number, anchor: Cell, cell: Cell): void {
	const found = rangeStill(view, from, anchor, cell);
	if (!found) return;
	const edited = editCells(linesOf(view, found.table), { kind: 'clear', bounds: found.bounds });
	if (edited) commit(view, found.table, found.own, edited, { opens: false, kind: 'cells' });
}

/** The range menu's *Delete cells*, as Backspace on the range. */
export function deleteRange(view: EditorView, from: number, anchor: Cell, cell: Cell): void {
	if (rangeStill(view, from, anchor, cell)) clearCells(view, false);
}

/**
 * The range menu's *Align left*, *center* and *right*, on each of the range's columns, as Obsidian's: to the start or
 * the end of the table's direction. *Reset column alignment* takes each column's alignment away. The range stays
 * selected.
 */
export function alignRange(view: EditorView, from: number, anchor: Cell, cell: Cell, edit: TableEdit): void {
	const found = rangeStill(view, from, anchor, cell);
	if (!found) return;
	const rtl = found.own.rtl;
	const alignment = edit === 'col-align-default' ? null : edit === 'col-align-center' ? 'center' : (edit === 'col-align-left') !== rtl ? 'left' : 'right';
	const edited = editCells(linesOf(view, found.table), { kind: 'align', bounds: found.bounds, head: found.cell, alignment });
	if (edited) commit(view, found.table, found.own, edited, { opens: false, kind: 'cells', anchor: found.anchor });
}

/**
 * Paste of cells copied from a table into an open cell of the plugin's table, as into Obsidian's: the cell closes, the
 * cells are written over it and on, and the last one pasted opens. Anything else on the clipboard is the cell editor's
 * own paste: says whether it was cells.
 */
export function pasteIntoCell(open: OwnCell, json: string): boolean {
	const cells = readTableData(json);
	if (!cells) return false;
	const { note } = open;
	if (!escapeCell(open.view)) return true;
	const target = targetIn(note);
	const own = target && ownTable(note, target.table);
	if (!target || !own) return true;
	const edited = editCells(linesOf(note, target.table), { kind: 'paste', at: target.cell, ...cells });
	if (edited) commit(note, target.table, own, edited, { opens: true, kind: 'cells' });
	return true;
}

/** Obsidian's own type for its table data on the clipboard. */
const TABLE_DATA = 'obsidian/table';
/** At the start of the HTML Obsidian copies, so its own paste takes the plain text. */
const OBSIDIAN_HTML = '<!-- obsidian -->';

/**
 * The text a paste puts in a cell, as Obsidian's editor makes it from what's on the clipboard (read from 1.15.1's
 * `handleDataTransfer`, which its cells' editors use too): plain text when the HTML is Obsidian's own, else the
 * Markdown, else the HTML as Markdown while the vault converts pasted HTML, else a link from a link's address, else the
 * plain text. Null with no text at all, such as a picture alone, which does nothing, as before.
 */
function pastedText(view: EditorView, data: DataTransfer): string | null {
	const html = data.getData('text/html');
	const plain = data.getData('text/plain');
	if (html && html.includes(OBSIDIAN_HTML) && plain) return plain.trim();
	const markdown = data.getData('text/markdown');
	if (markdown) return markdown.trim();
	if (html) return (convertsHtml(view) ? htmlText(html) : plain).trim() || null;
	const address = data.getData('text/uri-list');
	if (address && plain && address.toLowerCase() !== plain.toLowerCase() && decoded(address.toLowerCase()) !== plain.toLowerCase()) return `[${plain}](${address})`;
	return (plain || address).trim() || null;
}

/** An address with its escapes read, or as it is when they don't read. */
function decoded(address: string): string {
	try {
		return decodeURIComponent(address);
	} catch {
		return address;
	}
}

/**
 * Whether the vault converts pasted HTML to Markdown, Editor › Auto convert HTML, on unless turned off. Read through
 * the vault's private `getConfig`, as Obsidian's paste reads it, only where it's there.
 */
function convertsHtml(view: EditorView): boolean {
	const vault = view.state.field(editorInfoField, false)?.app.vault as { getConfig?: (key: string) => unknown } | undefined;
	return typeof vault?.getConfig === 'function' ? !!vault.getConfig('autoConvertHtml') : true;
}

/** HTML as Markdown, through Obsidian's public converter, leaving out large pictures held in the HTML itself, as Obsidian's paste does. */
function htmlText(html: string): string {
	const page = new DOMParser().parseFromString(html, 'text/html');
	for (const media of Array.from(page.body.querySelectorAll('img, audio, video'))) {
		const src = media.getAttribute('src') ?? '';
		if (src.startsWith('data:') && src.length > 1000) media.remove();
	}
	return htmlToMarkdown(page.body);
}

/**
 * A fresh press of Tab in a table's last cell, or of Enter on its last row, in an open cell: a row is added below the
 * cell's, and its cell opens, the first one for Tab, as Obsidian has it. A held key's repeats never come here.
 */
export function addRowFrom(open: OwnCell, firstColumn: boolean): void {
	runEdit(open.note, 'row-after', { open: true, ...(firstColumn ? { column: 0 } : {}) });
}

/** The + buttons: a row at the table's end, or a column, as Obsidian's buttons add them, its first cell open. */
export function addAtEnd(view: EditorView, table: Span, what: 'row' | 'column'): void {
	runEditAt(view, table, { row: 0, column: 0 }, what === 'row' ? 'row-end' : 'col-end', { open: true });
}

/**
 * A drag handle let go: its row moves to the row it was let go on, or its column to the column. With a mouse or a pen
 * the moved row or column is selected as a range of cells, as Obsidian has it; after a finger's drag, which makes no
 * range yet, its first cell, or the column's header cell.
 */
export function moveTo(view: EditorView, table: Span, what: 'row' | 'column', from: number, to: number, whole: boolean): void {
	const cell = what === 'row' ? { row: from, column: 0 } : { row: 0, column: from };
	runEditAt(view, table, cell, what === 'row' ? 'row-move' : 'col-move', { to, ...(whole ? { whole: what } : {}) });
}

/**
 * A press on a drag handle with a mouse or a pen: its row or column is selected as a range of cells, from its first cell,
 * as Obsidian's handle selects it, and an open cell closes first. Its first cell is the range's cell moved to last, so
 * Escape goes back to it, at the handle, and the note is kept to it, not to the far end: a column's last cell can be
 * 2,000 rows down.
 */
export function selectWhole(view: EditorView, table: Span & { readonly grid: Grid }, what: 'row' | 'column', index: number): void {
	const first = what === 'row' ? { row: index, column: 0 } : { row: 0, column: index };
	if (!selectAt(view, { table: () => table, cell: first })) return;
	view.plugin(cellSelection)?.selectRange(wholeEnd(table.grid, first, what), first, undefined, false);
}

// A column's select list: made, edited and removed (BMT-209) -------------------------------------------------------------

type SelectAction = 'make' | 'edit' | 'remove';

/** The Column items after Obsidian's own: the first for an ordinary column, the others for a select column. */
const SELECT_ITEMS: { action: SelectAction; name: string; icon: IconName }[] = [
	{ action: 'make', name: 'Make a select list…', icon: 'lucide-list-plus' },
	{ action: 'edit', name: 'Edit select list…', icon: 'lucide-list' },
	{ action: 'remove', name: 'Remove select list', icon: 'lucide-list-x' },
];

const SELECT_SECTION = 'table-select';

const headerCell = (lines: readonly string[], column: number) => rowCells(lines[0] ?? '')[column];

/** The items a column offers, by whether its header cell holds a list. */
function selectItemsAt(view: EditorView, table: Span, column: number): typeof SELECT_ITEMS {
	const listed = readSelect(headerCell([view.state.doc.lineAt(table.from).text], column) ?? '') !== null;
	return SELECT_ITEMS.filter(({ action }) => (action === 'make') !== listed);
}

/**
 * Makes, edits or removes the select list of the selected or open cell's column, an open cell closing first, as Escape
 * closes it. The list, and the cells a new name changes, are written in one step that Undo takes back alone, and the cell
 * stays selected. The window reads the table as it opens; if the column's header cell or its table has changed by OK, from
 * another pane or Sync, it says so and writes nothing. A cell changed meanwhile is read again, so it's kept.
 */
function runSelect(view: EditorView, action: SelectAction): void {
	const found = targetIn(view);
	if (!found || (found.open && !escapeCell(found.open))) return;
	const app = view.state.field(editorInfoField, false)?.app;
	const target = targetIn(view);
	if (!target || !app) return;
	const { column } = target.cell;
	const lines = linesOf(view, target.table);
	const header = headerCell(lines, column);
	/** The write, from the table as it is now, or null, saying why. */
	const writes = (edit: Parameters<typeof withEdit>[2]): (() => void) | null => {
		const now = targetIn(view);
		const own = now && ownTable(view, now.table);
		if (!now || now.open || !own || now.cell.column !== column || headerCell(linesOf(view, now.table), column) !== header) {
			new Notice('The table has changed since this window opened. Close it and open it again.');
			return null;
		}
		const next = withEdit(linesOf(view, now.table), column, edit);
		if (!next) {
			new Notice("This table's header row can't take the list where it is. Edit the column's settings by hand.");
			return null;
		}
		return () => writeLines(view, now.table, own, next, now.cell, null);
	};
	if (action === 'remove') {
		writes(null)?.();
		return;
	}
	new SelectWindow(app, { title: action === 'make' ? 'Make a select list' : 'Edit select list', ...startEdit(lines, column), save: writes }).open();
}

/** The same three as commands, offered as the menu offers them, with a cell of the plugin's table selected or open. */
export function selectCommands(): Command[] {
	return SELECT_ITEMS.map((each) => ({
		id: `${each.action}-select-list`,
		name: each.name.replace('…', ''),
		icon: each.icon,
		editorCheckCallback(checking, editor) {
			const view = noteView(editor);
			const target = view && targetIn(view);
			if (!view || !target || !ownTable(view, target.table) || !selectItemsAt(view, target.table, target.cell.column).includes(each)) return false;
			if (!checking) runSelect(view, each.action);
			return true;
		},
	}));
}

/** Whether a cell is the note's open cell. */
function isOpen(view: EditorView, { row, column }: Cell): boolean {
	const open = openCells.get(view);
	return !!open && open.note === view && open.cell.row === row && open.cell.column === column;
}

/** A menu item's submenu, made by Obsidian's private `setSubmenu`, or null without it. */
export function submenuOf(item: MenuItem): Menu | null {
	const submenu = (item as unknown as { setSubmenu?: () => Menu }).setSubmenu;
	return typeof submenu === 'function' ? submenu.call(item) : null;
}

/**
 * A group of items under a title, as Obsidian's table menu has *Row* and *Column*: a submenu, which only Obsidian's
 * private `setSubmenu` makes. Without it, the items follow a heading in the menu itself.
 */
function group(menu: Menu, title: string, key: string): (item: Pick<Item, 'section'>, add: (item: MenuItem) => void) => void {
	const sub: { menu: Menu | null } = { menu: null };
	menu.addItem((item) => {
		sub.menu = submenuOf(item);
		item.setSection(sub.menu ? 'table' : `table-${key}`).setIcon('lucide-table').setTitle(title);
		if (!sub.menu) item.setIsLabel(true);
	});
	return (each, add) => (sub.menu ?? menu).addItem((item) => add(item.setSection(sub.menu ? each.section : `table-${key}`)));
}

/**
 * The Row and Column submenus and Sort, for a right-clicked cell of the plugin's table, before the freeze items. A drag
 * handle's menu is its row's items, or Sort and its column's items, in the menu itself, as Obsidian's handles have them
 * (`makeRowMenu`, then `makeSortMenu` and `makeColMenu`), with no freeze items. A column's items end with those for its
 * select list (BMT-209).
 */
export function tableItems(menu: Menu, view: EditorView, place: Place, grip?: 'row' | 'column'): void {
	const table = place.table();
	const own = table && ownTable(view, table);
	if (!own) return;
	const size = sizeOf(own);
	const { cell } = place;
	const item = (each: Item) => (entry: MenuItem) =>
		entry
			.setTitle(each.name)
			.setIcon(each.icon)
			.onClick(() => {
				const open = isOpen(view, cell);
				if (selectAt(view, place)) runEdit(view, each.edit, { open });
			});
	const offered = (each: Item) => !each.offered || each.offered(cell, size);
	const flat = (items: Item[]) => {
		for (const each of items) if (offered(each)) menu.addItem((entry) => item(each)(entry.setSection(each.section)));
	};
	// Obsidian's items first, then the column's select list, in a section of its own.
	const selects = selectItemsAt(view, table, cell.column).map((each) => (entry: MenuItem) =>
		entry
			.setTitle(each.name)
			.setIcon(each.icon)
			.onClick(() => {
				if (selectAt(view, place)) runSelect(view, each.action);
			}),
	);
	if (grip === 'row') return flat(ROW_ITEMS);
	if (grip === 'column') {
		flat([...SORT_ITEMS, ...COLUMN_ITEMS]);
		for (const add of selects) menu.addItem((entry) => add(entry.setSection(SELECT_SECTION)));
		return;
	}
	const rows = group(menu, 'Row', 'row');
	for (const each of ROW_ITEMS) if (offered(each)) rows(each, item(each));
	const columns = group(menu, 'Column', 'column');
	for (const each of COLUMN_ITEMS) if (offered(each)) columns(each, item(each));
	for (const add of selects) columns({ section: SELECT_SECTION }, add);
	flat(SORT_ITEMS);
}

/**
 * A right-click on a drag handle: its row or column is selected as a range of cells first, as a click on it selects
 * it, so the range shows what the menu is for, and stays after the menu (Brian's hand check, 11/25; Obsidian's handle
 * selects nothing at a right-click). A phone's long press, which Obsidian turns into a right-click, keeps the row's
 * first cell: a finger makes no range yet.
 */
export function gripItems(menu: Menu, view: EditorView, place: Place, grip: 'row' | 'column'): void {
	const table = place.table();
	const own = table && ownTable(view, table);
	if (table && own && !Platform.isMobile) selectWhole(view, { from: table.from, to: table.to, grid: own.grid }, grip, grip === 'row' ? place.cell.row : place.cell.column);
	tableItems(menu, view, place, grip);
}

/** A drag handle's menu, at a finger's tap on it: the same items as a right-click on it. */
export function gripMenu(view: EditorView, place: Place, grip: 'row' | 'column', at: MouseEvent): void {
	if (!selectAt(view, place)) return;
	const menu = new Menu();
	tableItems(menu, view, place, grip);
	menu.showAtMouseEvent(at);
}

/** Whether a table's column has an alignment, read from its delimiter cell. */
function alignedAt(view: EditorView, table: Span, column: number): boolean {
	const { doc } = view.state;
	const header = doc.lineAt(table.from).number;
	return header < doc.lines && alignmentOf(rowCells(doc.line(header + 1).text)[column] ?? '') !== null;
}

/** The table commands, offered with a cell of the plugin's table selected or open, under Obsidian's names. */
export function tableCommands(): Command[] {
	return COMMANDS.map((each) => ({
		id: `table-${each.edit}`,
		name: each.name,
		icon: each.icon,
		editorCheckCallback(checking, editor) {
			const view = noteView(editor);
			const target = view && targetIn(view);
			const own = view && target && ownTable(view, target.table);
			if (!view || !target || !own || (each.offered && !each.offered(target.cell, sizeOf(own)))) return false;
			if (each.aligned && !alignedAt(view, target.table, target.cell.column)) return false;
			if (!checking) runEdit(view, each.edit);
			return true;
		},
	}));
}
