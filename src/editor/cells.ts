import type { EditorState } from '@codemirror/state';
import { EditorView, PluginValue, ViewPlugin, ViewUpdate } from '@codemirror/view';
import { Cells, Grid, noCells, sameCell, selectedTable } from './decide';
import { type DrawnTable, ownTables, viewLayout } from './layout';
import type { Cell, Span } from './table-text';

/** On a table's box, the plugin's and Obsidian's widget alike, and so around an open cell's editor. */
export const TABLE_CLASS = 'cm-table-widget';
/** On the selected cell; styles.css draws it the way Obsidian draws selected cells. */
export const CELL_CLASS = 'selectable-tables-cell';
/** On a table while one of its cells is selected; styles.css takes the table's own tint off then. */
export const HOLDS_CELL_CLASS = 'selectable-tables-holds-cell';

/** The editor states with a cell selected, for the edit guard, which sees states but not editors. */
const statesWithCell = new WeakSet<EditorState>();

export function cellSelected(state: EditorState): boolean {
	return statesWithCell.has(state);
}

/**
 * The selected cell of an editor's selected table. The note's selection stays on the whole table, and the
 * selected cell is only a class on it, which the table draws. A move dispatches no transaction: in Live Preview
 * each one walks the whole note and runs every plugin's listeners, while swapping a class inside a widget costs
 * the same on any note, and CodeMirror doesn't take it for an edit.
 */
class CellSelection implements PluginValue, Cells {
	/** The selected cell, or the end of a range of cells moved to last. */
	selected: Cell | null = null;
	/** The cell a range of cells started from; none while one cell is selected. */
	anchor: Cell | null = null;
	left: Cell | null = null;
	/** Where the table all this belongs to starts. */
	private start: number | null = null;
	/** Whether the table was selected from above, kept while a cell is open so Escape can come back to it. */
	private side: boolean | null = null;
	/** The table drawing the selected cell. */
	private drawing: DrawnTable | null = null;

	constructor(private readonly view: EditorView) {
		view.contentDOM.addEventListener('pointerdown', this.onLeave, true);
		view.contentDOM.addEventListener('dragenter', this.onLeave, true);
		view.contentDOM.addEventListener('focusin', this.onFocus, true);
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
		statesWithCell.add(view.state);
		const own = this.ownTable();
		if (own && this.draw(own)) own.showCell(cell, toward);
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
		statesWithCell.add(view.state);
		if (!this.draw(own)) return;
		if (show) own.showCell(cell, toward);
		else own.holdStill();
	}

	/** Escape on the selected cell: back to the selected table, remembering the cell for Enter. */
	climb() {
		this.left = this.selected;
		this.deselect();
	}

	/**
	 * Enter on the selected cell. Opening it takes the note's selection off the table, into the cell's text, so the
	 * cell comes off first, and the side the table was selected from is kept for Escape.
	 */
	opening() {
		// The side is read from the whole-table selection itself, which carries it as the plugin's record does.
		const { main } = this.view.state.selection;
		this.side = main.anchor < main.head;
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
		if (this.start === null) return;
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
	}

	destroy() {
		const { contentDOM } = this.view;
		contentDOM.removeEventListener('pointerdown', this.onLeave, true);
		contentDOM.removeEventListener('dragenter', this.onLeave, true);
		contentDOM.removeEventListener('focusin', this.onFocus, true);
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
	};

	/** The same for anything inside the content taking the focus, such as a cell's editor. */
	private readonly onFocus = (event: FocusEvent) => {
		if (event.target !== this.view.contentDOM) this.onLeave(event);
	};

	private deselect() {
		this.selected = null;
		this.anchor = null;
		statesWithCell.delete(this.view.state);
		this.drawing?.markCell(null);
		this.drawing = null;
	}

	private forget() {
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
