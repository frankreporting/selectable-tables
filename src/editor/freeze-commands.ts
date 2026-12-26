import { isolateHistory } from '@codemirror/commands';
import { ChangeSet } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import { type Command, type Editor, editorInfoField, type IconName, type MarkdownFileInfo, type MarkdownView, Menu, Notice } from 'obsidian';
import { cellSelection, toCell } from './cells';
import { boundsOf, selectedTable, writesTable } from './decide';
import { escapeCell, noteView } from './extension';
import { defaultFreeze, freezeOf, hasOwnFreeze, MAX_FROZEN_COLUMNS } from './freeze-mark';
import { FreezeCommand, freezeAt, freezeChanges } from './freeze-write';
import { copyItems, dropLinkCopy } from './link-copy';
import { openCells, ownTables, viewLayout } from './layout';
import { byCell, selectedRecord, sideOf } from './selected';
import { type Cell, caretAt, type Span } from './table-text';

/** The commands, which the right-click menu offers too. */
const FREEZES: { id: string; name: string; icon: IconName; command: FreezeCommand }[] = [
	{ id: 'freeze-rows', name: 'Freeze rows up to here', icon: 'lucide-panel-top', command: 'rows' },
	{ id: 'freeze-columns', name: 'Freeze columns up to here', icon: 'lucide-panel-left', command: 'columns' },
	{ id: 'freeze-rows-and-columns', name: 'Freeze rows and columns up to here', icon: 'lucide-panels-top-left', command: 'both' },
	{ id: 'unfreeze-table', name: 'Unfreeze table', icon: 'lucide-square', command: 'none' },
];

/** The right-click menu's own section for them, which keeps them together. */
const MENU_SECTION = 'selectable-tables-freeze';

/** The handles for dragging a row or a column, inside a cell, with menus of their own. */
const HANDLES = '.table-row-drag-handle, .table-col-drag-handle';

/** A cell of one of a note's tables, and where that table is now, by the plugin's list of the note's tables. */
export interface Place {
	table(): Span | null;
	cell: Cell;
}

/** The cell a command acts on, in a note's table, and the cell's own editor when it's open. */
export interface Target {
	table: Span;
	cell: Cell;
	open: EditorView | null;
}

/** The note's open cell. */
function openCell(view: EditorView): { place: Place; editor: EditorView } | null {
	const own = openCells.get(view);
	return own && own.note === view ? { place: { table: () => own.table(), cell: own.cell }, editor: own.view } : null;
}

/** The note's selected cell, or else its open one. */
export function targetIn(view: EditorView): Target | null {
	const selected = view.plugin(cellSelection)?.selected;
	const table = selectedTable(view.state, viewLayout(view));
	if (table && selected) return { table, cell: selected, open: null };
	const open = openCell(view);
	const span = open?.place.table();
	return open && span ? { table: span, cell: open.place.cell, open: open.editor } : null;
}

/** Whether this note's tables can pin rows: only on a computer. */
function pins(view: EditorView): boolean {
	return view.state.facet(ownTables)?.pins(view) ?? false;
}

/** Whether a command does anything on a table: Unfreeze needs a freeze of its own, or a table the default freezes (BMT-140). */
function offered(command: FreezeCommand, view: EditorView, table: Span): boolean {
	if (command !== 'none') return true;
	const header = view.state.doc.lineAt(table.from).text;
	const { rows, columns } = freezeOf(header);
	return hasOwnFreeze(header) || rows > 0 || columns > 0;
}

/**
 * Writes a table's new freeze in its settings, in one step that Undo takes back alone. An open cell closes first, as Escape
 * closes it, and is selected. The selected cell stays selected, with the plugin's caret in its row.
 */
function run(view: EditorView, command: FreezeCommand) {
	const found = targetIn(view);
	if (found?.open && !escapeCell(found.open)) return;
	const target = found?.open ? targetIn(view) : found;
	if (!target) return;
	const { table, cell } = target;
	// From what the table shows: its own freeze, or the default for a table with none, so a command on a table the default
	// freezes writes a freeze of its own, which keeps that freeze when the default changes. Unfreeze, while a default
	// freezes tables with no freeze of their own, writes `freeze none`, which keeps the table unfrozen; with none, it takes
	// the freeze out.
	const { freeze, clamped } = freezeAt(command, freezeOf(view.state.doc.lineAt(table.from).text), cell);
	if (clamped) new Notice(`A table can freeze up to ${MAX_FROZEN_COLUMNS} columns.`);
	const written = freezeChanges(view.state.doc, table, freeze, command === 'none' && defaultFreeze() !== null);
	if (!written) {
		new Notice('This table\'s header row can\'t take the freeze where it is. Edit the table\'s settings by hand.');
		return;
	}
	if (!written.changes.length) return;
	const { doc } = view.state;
	const span = { from: table.from, to: written.to };
	const at = caretAt(ChangeSet.of(written.changes, doc.length).apply(doc), span, cell);
	// Kept apart in the history, so that Undo takes back the freeze alone, even with another edit right after it.
	const selecting = byCell(span, at, sideOf(view.state), view.state.field(selectedRecord, false)?.goal);
	view.dispatch({ changes: written.changes, ...selecting, annotations: [writesTable.of('freeze'), isolateHistory.of('full')] });
	if (command !== 'none' && !pins(view)) new Notice('This device can\'t pin a table\'s rows, so its tables scroll as usual.');
}

/**
 * A menu item, on the cell that was right-clicked. An open cell closes first, that one or another, and the
 * right-clicked cell is selected, as Escape leaves a cell, so the command runs from there and leaves it
 * selected, with the keyboard in the note. A table that has since gone does nothing. Says whether
 * the cell is selected.
 */
export function selectAt(view: EditorView, place: Place): boolean {
	const open = openCell(view);
	if (open && !escapeCell(open.editor)) return false;
	const table = place.table();
	const { cell } = place;
	if (!table) return false;
	// A table already selected keeps its side, and a caret already in the cell's block stays.
	const spec = toCell(view, table, cell);
	if (spec) view.dispatch({ ...spec, userEvent: 'select' });
	view.focus();
	view.plugin(cellSelection)?.select(cell);
	return true;
}

/**
 * Items tables.ts puts before the freeze items: Obsidian's Row, Column and Sort, which
 * its own table menu has over its own table (src/own-table/table-commands.ts), after Cut, Copy, Paste and Format on a
 * selected cell (`'cell'`, BMT-202). A drag handle's menu is its row's or its column's, and a right-click inside a range
 * of cells gets the range's menu (src/own-table/range-menu.ts), with no freeze items, as Obsidian's range has none.
 */
type TableItems = (menu: Menu, view: EditorView, place: Place, kind?: 'row' | 'column' | 'range' | 'cell') => void;

let tableItems: TableItems | null = null;

export function setTableItems(items: TableItems | null): void {
	tableItems = items;
}

/** The items for a cell: the table's Row, Column and Sort, then the freeze items, in a section of their own. */
function addItems(menu: Menu, view: EditorView, place: Place) {
	if (!place.table()) return;
	if (tableItems) tableItems(menu, view, place);
	addFreezeItems(menu, view, place);
}

function addFreezeItems(menu: Menu, view: EditorView, place: Place) {
	const table = place.table();
	if (!table) return;
	for (const { name, icon, command } of FREEZES) {
		if (!offered(command, view, table)) continue;
		menu.addItem((item) => item.setSection(MENU_SECTION).setTitle(name).setIcon(icon).onClick(() => {
			if (selectAt(view, place)) run(view, command);
		}));
	}
}

/**
 * The menu of an open cell, from `editor-menu`. Obsidian gives it the cell's own editor, with the note's view
 * as its info, so the info's editor is the note's. A right-click on the note's text gives the note's editor,
 * and gets nothing.
 */
export function cellMenu(menu: Menu, editor: Editor, info: MarkdownView | MarkdownFileInfo) {
	if (!info.editor || editor === info.editor) return;
	const view = noteView(info.editor);
	const open = view && openCell(view);
	if (view && open) addItems(menu, view, open.place);
}

/**
 * The menu for a cell that isn't open. It comes from Menu.forEvent, which prevents the event's default and gives the
 * same menu to a later listener on that event. A right-click inside an open cell is left to `editor-menu`. Where
 * Obsidian draws its own table, its menu is left as it is.
 */
export const tableMenus = ViewPlugin.define((view) => {
	/** A right-clicked cell of a table, or of a copy of a pinned one; null inside an open cell, left to `editor-menu`; undefined where the plugin draws no tables. */
	const ownPlace = (target: Element) => {
		const own = view.state.facet(ownTables);
		if (!own?.spans(view.state)) return undefined;
		return target.closest('.cm-editor') === view.dom ? own.cellAt(view, target) : null;
	};
	// The plugin's table has no menu of Obsidian's: a right-click on a cell makes one, which stops the editor's own
	// menu as Obsidian's table menu does. Its Row, Column and Sort items go in as the event starts, as a cell's own
	// listener adds them in Obsidian's table, so they come before a link's items, which Obsidian's editor adds from the
	// note's content, and the menu orders sections it doesn't know by when their items came.
	// The cell the event started on: selecting it can close an open header cell, which draws the header row anew, and
	// takes the event's target out of the page before the freeze items go in.
	// `copies` are the plugin's own Copy items, in a selected cell's menu or a range's.
	let caught: { event: MouseEvent; place: Place | null | undefined; copies?: unknown[] } | null = null;
	const onOwnMenu = (event: MouseEvent) => {
		const target = event.target as Element;
		const place = ownPlace(target);
		caught = { event, place };
		if (!place) return;
		// A drag handle's menu is its row's or its column's, with no freeze items, as Obsidian's handles have it.
		const handle = target.closest(HANDLES);
		if (handle) {
			caught = { event, place: null };
			if (tableItems && place.table() && selectAt(view, place)) tableItems(Menu.forEvent(event), view, place, handle.matches('.table-row-drag-handle') ? 'row' : 'column');
			return;
		}
		// Inside the range of cells selected, the range's menu, and the range stays.
		if (tableItems && inRange(view, place)) {
			const menu = Menu.forEvent(event);
			tableItems(menu, view, place, 'range');
			caught = { event, place: null, copies: copyItems(menu) };
			return;
		}
		// The cell is selected first, so it shows which cell the menu is for, and a range ends. An open cell's empty space
		// keeps it open, and its menu as it was; a selected cell's starts with Cut, Copy, Paste and Format (BMT-202).
		const open = openCell(view)?.place.cell;
		const selected = (open?.row !== place.cell.row || open?.column !== place.cell.column) && selectAt(view, place);
		if (!tableItems || !place.table()) return;
		const menu = Menu.forEvent(event);
		tableItems(menu, view, place, selected ? 'cell' : undefined);
		if (selected) caught = { event, place, copies: copyItems(menu) };
	};
	const onMenu = (event: MouseEvent) => {
		const target = event.target as Element;
		const own = caught?.event === event ? caught : null;
		const place = own ? own.place : ownPlace(target);
		caught = null;
		// Obsidian's editor has added a link's items by now: it listens on the same element since before the plugin did. Its
		// Copy goes where the plugin's is there (BMT-211). Beside the note's text there's none of Obsidian's.
		const link = own?.copies?.length && event.currentTarget === view.contentDOM ? target.closest('a.internal-link, a.external-link') : null;
		if (link && own?.copies) dropLinkCopy(Menu.forEvent(event), own.copies, link.matches('.external-link') ? 'web' : 'note');
		// The freeze items come last.
		if (place) addFreezeItems(Menu.forEvent(event), view, place);
	};
	// A long table's one header lies beside the note's text, in its scroller (own-table/header.ts), where those two hear
	// nothing and Obsidian's editor makes no menu: a right-click there makes the same menu, and a link's own items.
	const beside = (event: MouseEvent) => !view.contentDOM.contains(event.target as Node);
	const onOwnBeside = (event: MouseEvent) => {
		if (!beside(event)) return;
		onOwnMenu(event);
		const place = caught?.place;
		const link = place ? (event.target as Element).closest('a.internal-link') : null;
		const linktext = link?.getAttribute('data-href') ?? link?.getAttribute('href');
		const info = view.state.field(editorInfoField, false);
		if (linktext && info) info.app.workspace.handleLinkContextMenu(Menu.forEvent(event), linktext, info.file?.path ?? '');
	};
	const onBeside = (event: MouseEvent) => {
		if (beside(event)) onMenu(event);
		else caught = null;
	};
	view.contentDOM.addEventListener('contextmenu', onOwnMenu, true);
	view.contentDOM.addEventListener('contextmenu', onMenu);
	view.scrollDOM.addEventListener('contextmenu', onOwnBeside, true);
	view.scrollDOM.addEventListener('contextmenu', onBeside);
	return {
		destroy: () => {
			view.contentDOM.removeEventListener('contextmenu', onOwnMenu, true);
			view.contentDOM.removeEventListener('contextmenu', onMenu);
			view.scrollDOM.removeEventListener('contextmenu', onOwnBeside, true);
			view.scrollDOM.removeEventListener('contextmenu', onBeside);
		},
	};
});

/** Whether a cell is in the note's range of cells, in the same table: a range of one cell is that cell selected. */
function inRange(view: EditorView, place: Place): boolean {
	const cells = view.plugin(cellSelection);
	const table = selectedTable(view.state, viewLayout(view));
	if (!cells?.anchor || !cells.selected || !table || place.table()?.from !== table.from) return false;
	const { top, bottom, left, right } = boundsOf(cells.anchor, cells.selected);
	const { row, column } = place.cell;
	return row >= top && row <= bottom && column >= left && column <= right;
}

/** The freeze commands, offered with a cell of a table selected or open in Live Preview. */
export function freezeCommands(): Command[] {
	return FREEZES.map(({ id, name, icon, command }) => ({
		id,
		name,
		icon,
		editorCheckCallback(checking, editor) {
			const view = noteView(editor);
			const target = view && targetIn(view);
			if (!view || !target || !offered(command, view, target.table)) return false;
			if (!checking) run(view, command);
			return true;
		},
	}));
}
