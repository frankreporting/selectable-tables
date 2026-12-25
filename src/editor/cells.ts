import type { EditorState } from '@codemirror/state';
import { EditorView, PluginValue, ViewPlugin, ViewUpdate } from '@codemirror/view';
import { Cells, Grid, noCells, sameCell, selectedTable, wholeEnd } from './decide';
import { type DrawnTable, openLists, ownTables, viewLayout } from './layout';
import { byCell, cellCaret, type CellsBack, cellsBack, type Picked, type Selecting, selectedRecord, sideOf, wholeTable } from './selected';
import { type Cell, caretAt, cellAt, type Span } from './table-text';

/** On a table's box, the plugin's and Obsidian's widget alike, and so around an open cell's editor. */
export const TABLE_CLASS = 'cm-table-widget';
/** On the selected cell; styles.css draws it the way Obsidian draws selected cells. */
export const CELL_CLASS = 'selectable-tables-cell';
/** On a table while one of its cells is selected; styles.css takes the table's own tint off then. */
export const HOLDS_CELL_CLASS = 'selectable-tables-holds-cell';

/**
 * What can come first after the window gets the keyboard back (`onReturn`). The pointer's events count too: a row's handle
 * comes and goes as the pointer crosses rows, and CodeMirror reads the page's selection after any change to the page.
 */
const FIRST_AFTER_RETURN = ['selectionchange', 'pointerout', 'pointerover', 'pointermove', 'pointerdown', 'keydown'];

/** The editor states with a cell selected, for the edit guard, which sees states but not editors. */
const statesWithCell = new WeakSet<EditorState>();

export function cellSelected(state: EditorState): boolean {
	return statesWithCell.has(state);
}

/**
 * What a dispatch takes to put the note's selection by a cell of a table, the plugin's caret in the cell's row (`byCell`),
 * or null when it's already in the cell's block of rows: CodeMirror keeps the block holding the selection in the page, and
 * a block is one line block to it, so a caret anywhere in the block keeps the same blocks in the page. A table already
 * selected keeps its side and place across; else it's selected from above as `fromAbove` says.
 */
export function toCell(view: EditorView, table: Span, cell: Cell, fromAbove = false): Selecting | null {
	const { state } = view;
	const own = state.facet(ownTables)?.table(view, table.from);
	const record = state.field(selectedRecord, false);
	const ours = record?.from === table.from ? record : null;
	const side = ours ? ours.fromAbove : selectedTable(state, viewLayout(view))?.from === table.from ? sideOf(state) : fromAbove;
	if (!own) return wholeTable(table, side, ours?.goal);
	const caret = cellCaret(state);
	if (ours && caret && own.blockOf(cellAt(state.doc, table, caret.at).row) === own.blockOf(cell.row)) return null;
	return byCell(table, caretAt(state.doc, table, cell), side, ours?.goal);
}

/**
 * What the last Undo or Redo of a table edit in an update puts back selected of the table (`cellsBack`), where the table
 * starts after the update.
 */
function backIn(update: ViewUpdate): Omit<CellsBack, 'was'> | null {
	let from = -1;
	let now: Picked = null;
	for (const tr of update.transactions) {
		if (from >= 0) from = tr.changes.mapPos(from, 1);
		if (!tr.isUserEvent('undo') && !tr.isUserEvent('redo')) continue;
		for (const effect of tr.effects) if (effect.is(cellsBack)) ({ from, now } = effect.value);
	}
	return from >= 0 ? { from, now } : null;
}

/**
 * The selected cell of an editor's selected table. The selected cell is only a class on the table, which the table draws,
 * and the note's selection is the plugin's caret, hidden, in the cell's block of rows (BMT-159): over the whole table, it
 * would keep the table's first and last blocks in the page, and opening a cell deep in a long table would rebuild the box
 * around its blocks. A move dispatches no transaction while it stays in the block: in Live Preview each one walks the whole
 * note and runs every plugin's listeners, while swapping a class inside a widget costs the same on any note, and
 * CodeMirror doesn't take it for an edit. A move into another block moves the caret there, one dispatch per block.
 */
class CellSelection implements PluginValue, Cells {
	/** The selected cell, or the end of a range of cells moved to last. */
	selected: Cell | null = null;
	/** The cell a range of cells started from; none while one cell is selected. */
	anchor: Cell | null = null;
	left: Cell | null = null;
	/** Where the table all this belongs to starts. */
	private start: number | null = null;
	/** Whether the table was selected from above, kept while a cell is opening or open so Escape can come back to it. */
	private side: boolean | null = null;
	/** The table drawing the selected cell. */
	private drawing: DrawnTable | null = null;
	/** Cells Undo or Redo put back, waiting for their rows to be drawn from the text put back (`putBack`). */
	private waiting: Picked = null;
	/** Whether the window lost the keyboard while the note had it. */
	private away = false;
	/** Where the page's selection was as the window got the keyboard back, until the browser's move is dealt with (`onReturn`). */
	private place: { page: Document; node: Node; offset: number; timer: number } | null = null;

	constructor(private readonly view: EditorView) {
		view.contentDOM.addEventListener('pointerdown', this.onLeave, true);
		view.contentDOM.addEventListener('dragenter', this.onLeave, true);
		view.contentDOM.addEventListener('focusin', this.onFocus, true);
		view.contentDOM.addEventListener('blur', this.onAway);
		view.contentDOM.addEventListener('focus', this.onReturn);
	}

	get grid(): Grid {
		return this.ownTable()?.grid ?? noCells.grid;
	}

	select(cell: Cell, toward?: 'up' | 'left') {
		const { view } = this;
		this.start ??= selectedTable(view.state, viewLayout(view))?.from ?? null;
		this.selected = cell;
		this.anchor = null;
		this.left = null;
		this.side = null;
		this.waiting = null;
		statesWithCell.add(view.state);
		openLists.get(view)?.check();
		const own = this.ownTable();
		if (!own || !this.draw(own)) return;
		this.follow();
		own.showCell(cell, toward);
	}

	/**
	 * Selects a range of cells, from `anchor` to `cell`, the end that moves: it's drawn as its rows
	 * are, and `cell` is brought into view, unless `show` is false, as for a drag that scrolls the note itself. A range of
	 * one cell is that cell selected. Nothing is dispatched, as for a selected cell's moves.
	 */
	selectRange(anchor: Cell, cell: Cell, toward?: 'up' | 'left', show = true) {
		const { view } = this;
		const own = this.ownTable();
		if (!own) return;
		this.start ??= selectedTable(view.state, viewLayout(view))?.from ?? null;
		this.selected = cell;
		this.anchor = sameCell(anchor, cell) ? null : anchor;
		this.left = null;
		this.side = null;
		this.waiting = null;
		statesWithCell.add(view.state);
		openLists.get(view)?.check();
		if (!this.draw(own)) return;
		this.follow();
		if (show) own.showCell(cell, toward);
		else own.holdStill();
	}

	/**
	 * Escape on the selected cell: back to the selected table, remembering the cell for Enter. The note's selection covers
	 * the table again, from the side and with the place across it was selected with.
	 */
	climb() {
		const { view } = this;
		const table = selectedTable(view.state, viewLayout(view));
		const record = cellCaret(view.state);
		this.left = this.selected;
		this.waiting = null;
		this.deselect();
		if (table && record) view.dispatch({ ...wholeTable(table, record.fromAbove, record.goal), userEvent: 'select' });
	}

	/**
	 * Enter on the selected cell. Opening it takes the note's selection off the table, into the cell's text, so the
	 * cell comes off first, and the side the table was selected from is kept for Escape.
	 */
	opening() {
		this.side = sideOf(this.view.state);
		this.waiting = null;
		this.deselect();
	}

	/** Typing on the selected table: the caret is about to leave the table, and the cell goes first. */
	leave() {
		this.forget();
	}

	/** Whether the table whose cell is closing was selected from above. */
	fromAbove(table: Span): boolean {
		return this.start === table.from && this.side === true;
	}

	update(update: ViewUpdate) {
		const back = backIn(update);
		if (back && this.putBack(update, back)) return;
		if (this.start === null) {
			this.settleLater(update.state);
			return;
		}
		const layout = viewLayout(this.view);
		const start = update.changes.mapPos(this.start, 1);
		const { head } = update.state.selection.main;
		if (selectedTable(update.state, layout)?.from === start) {
			this.start = start;
			if (this.selected) {
				statesWithCell.add(update.state);
				const own = this.ownTable();
				if (own) this.draw(own);
			}
		} else if (this.side !== null && layout.tableAt(head)?.from === start) {
			// A cell is open: the note's caret is in the table's text.
			this.start = start;
			this.left = null;
			this.deselect();
		} else {
			this.forget();
		}
		if (!this.selected) this.settleLater(update.state);
	}

	/**
	 * Undo or Redo of a table edit (`cellsBack`): what was selected of the table before the edit, or after it for Redo, is
	 * selected again, its cells once their rows are drawn from the text put back, as the edit's own write waits for them,
	 * and brought into view if they're out of it. Until then the cells selected stay drawn: for an edit to the selected
	 * cell they're the same. The history puts back the note's selection, which keeps the table selected. Says whether it
	 * took the update: not with a cell open or opening, or when the table isn't selected.
	 */
	private putBack(update: ViewUpdate, { from, now }: Omit<CellsBack, 'was'>): boolean {
		const { state } = update;
		if (!now || this.side !== null || selectedTable(state, viewLayout(this.view))?.from !== from) return false;
		// Another table's cells, or a table no longer selected, go.
		if (this.start === null || update.changes.mapPos(this.start, 1) !== from) this.forget();
		this.start = from;
		this.left = null;
		if (now === 'table') {
			this.deselect();
			this.settleLater(state);
			return true;
		}
		const own = this.selected ? this.ownTable() : null;
		if (own) {
			statesWithCell.add(state);
			this.draw(own);
		}
		this.waiting = now;
		queueMicrotask(() => {
			const table = this.waiting === now ? this.ownTable() : null;
			if (table?.shown) table.afterDraw(now.cell, () => this.pick(now));
			else if (table) this.pick(now);
		});
		return true;
	}

	/** Selects the cells Undo or Redo put back, unless something else was selected meanwhile. */
	private pick(cells: Exclude<Picked, 'table' | null>) {
		if (this.waiting !== cells) return;
		this.waiting = null;
		const { view } = this;
		if (this.side !== null || selectedTable(view.state, viewLayout(view))?.from !== this.start) return;
		const anchor = cells.whole ? wholeEnd(this.grid, cells.cell, cells.whole) : cells.anchor;
		if (anchor) this.selectRange(anchor, cells.cell);
		else this.select(cells.cell);
	}

	destroy() {
		const { contentDOM } = this.view;
		contentDOM.removeEventListener('pointerdown', this.onLeave, true);
		contentDOM.removeEventListener('dragenter', this.onLeave, true);
		contentDOM.removeEventListener('focusin', this.onFocus, true);
		contentDOM.removeEventListener('blur', this.onAway);
		contentDOM.removeEventListener('focus', this.onReturn);
		this.settled();
		this.forget();
	}

	/**
	 * A press or a drag in the note takes the cell off before anything else sees it. This runs in the capture
	 * phase, since widgets keep their events from the editor.
	 */
	private readonly onLeave = (event: Event) => {
		if (!this.selected) return;
		// A press on a cell of the same table leaves the cell to the table, which writes its own edits: Shift with it
		// extends a range from the selected cell, a click selects the cell pressed or opens the cell already selected,
		// and a drag makes a range.
		if (event.type === 'pointerdown' && this.drawing && this.start !== null) {
			const at = this.view.state.facet(ownTables)?.cellAt(this.view, event.target as Element);
			if (at?.table()?.from === this.start) return;
		}
		this.forget();
		// A press that leaves the note's selection alone, such as a right-click on text, leaves the plugin's caret with no
		// cell: once the press is handled, after its own listeners, the table is selected whole (`settle`).
		(this.view.dom.ownerDocument.defaultView ?? window).setTimeout(this.settle, 0);
	};

	/** The same for anything inside the content taking the focus, such as a cell's editor. */
	private readonly onFocus = (event: FocusEvent) => {
		if (event.target !== this.view.contentDOM) this.onLeave(event);
	};

	/** The note loses the keyboard: to another window, if it's still the page's active element, or to something in the page. */
	private readonly onAway = () => {
		const { contentDOM } = this.view;
		this.away = contentDOM.ownerDocument.activeElement === contentDOM;
		this.settled();
	};

	/**
	 * The window gets the keyboard back, with a cell selected. The browser can't show a caret between a long table's blocks
	 * of rows, where the plugin's caret is, so right after this event it moves the page's selection to the note's top, which
	 * CodeMirror would take for the user's move, and the cell would go (BMT-229). So the page's selection, still in its place
	 * here, goes back there at the first event after the move, before CodeMirror reads it or a press or a key acts on it. The
	 * timer ends the wait where no event comes. The note's own selection never changes, and nothing takes the focus.
	 */
	private readonly onReturn = () => {
		const { away, view } = this;
		this.away = false;
		this.settled();
		if (!away || !this.selected || !cellCaret(view.state)) return;
		const page = view.contentDOM.ownerDocument;
		const at = page.getSelection();
		if (!at?.focusNode || !at.isCollapsed) return;
		const timer = (page.defaultView ?? window).setTimeout(this.putPlaceBack, 0);
		this.place = { page, node: at.focusNode, offset: at.focusOffset, timer };
		for (const type of FIRST_AFTER_RETURN) page.addEventListener(type, this.putPlaceBack, true);
	};

	/** Undoes the browser's move to the note's top, if it made one. Either way, the wait is over. */
	private readonly putPlaceBack = () => {
		const { place, view } = this;
		this.settled();
		if (!place || !this.selected || !cellCaret(view.state)) return;
		const at = place.page.getSelection();
		if (!at?.focusNode || (at.focusNode === place.node && at.focusOffset === place.offset)) return;
		if (!place.node.isConnected || !view.contentDOM.contains(at.focusNode) || view.posAtDOM(at.focusNode, at.focusOffset) > 0) return;
		at.collapse(place.node, place.offset);
	};

	/** Stops waiting for the browser's move. */
	private settled() {
		const { place } = this;
		this.place = null;
		if (!place) return;
		(place.page.defaultView ?? window).clearTimeout(place.timer);
		for (const type of FIRST_AFTER_RETURN) place.page.removeEventListener(type, this.putPlaceBack, true);
	}

	/**
	 * Keeps the note's selection by the selected cell, the cell moved to last of a range: the plugin's caret in its block
	 * of rows (`toCell`), moved there when the cell has left the block it was in, or from a table selected whole.
	 */
	private follow() {
		const { view, selected } = this;
		const table = selected && selectedTable(view.state, viewLayout(view));
		const spec = table && toCell(view, table, selected);
		if (spec) view.dispatch(spec);
	}

	/**
	 * The plugin's caret with no cell selected and none opening, as Undo puts it back after the cell went, or a press that
	 * left the note's selection alone (`onLeave`): the table is selected whole, as it was before a cell was, so Copy and Cut
	 * take the table, not the caret's line. Read again once the task's other dispatches are in, since a click or Escape
	 * selects the cell right after putting the caret there.
	 */
	private settleLater(state: EditorState) {
		if (this.side === null && cellCaret(state)) queueMicrotask(this.settle);
	}

	private readonly settle = () => {
		const { view } = this;
		const record = cellCaret(view.state);
		if (this.selected || this.waiting || this.side !== null || !record || view.composing) return;
		const table = selectedTable(view.state, viewLayout(view));
		if (table) view.dispatch(wholeTable(table, record.fromAbove, record.goal));
	};

	private deselect() {
		openLists.get(this.view)?.check();
		this.selected = null;
		this.anchor = null;
		statesWithCell.delete(this.view.state);
		this.drawing?.markCell(null);
		this.drawing = null;
	}

	private forget() {
		this.waiting = null;
		this.start = null;
		this.side = null;
		this.left = null;
		this.deselect();
	}

	/** The table that is selected. */
	private ownTable(): DrawnTable | null {
		const { view } = this;
		const own = view.state.facet(ownTables);
		const table = own && selectedTable(view.state, viewLayout(view));
		return table ? own.table(view, table.from) : null;
	}

	/**
	 * Has the table draw the selected cell, whenever its row is drawn, as its rows come and go. A cell
	 * that's gone, after an edit took its row or column, leaves its table selected. Says whether the cell is there.
	 */
	private draw(own: DrawnTable): boolean {
		const { selected, anchor } = this;
		const fits = (cell: Cell) => cell.row < own.grid.rows && cell.column < own.grid.columns(cell.row);
		if (!selected || !fits(selected)) {
			this.left = null;
			this.deselect();
			return false;
		}
		// A range whose start an edit took away is the cell moved to last.
		if (anchor && !fits(anchor)) this.anchor = null;
		if (this.drawing !== own) this.drawing?.markCell(null);
		this.drawing = own;
		own.markCell(selected, this.anchor);
		return true;
	}
}

export const cellSelection = ViewPlugin.fromClass(CellSelection);
