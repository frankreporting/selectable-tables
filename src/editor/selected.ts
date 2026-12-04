import { invertedEffects } from '@codemirror/commands';
import { type ChangeDesc, EditorSelection, type EditorState, MapMode, StateEffect, StateField } from '@codemirror/state';
import type { Cell, Span } from './table-text';

/**
 * The plugin's record of the table it selected: where the table starts, the side it was selected from, and a caret's place
 * across, in px from the content's left, for ↑ and ↓ to go on at. While one of its cells is selected, `at` is the caret the
 * note's selection is then (BMT-159): hidden, in the cell's block of rows, so CodeMirror keeps no other block of the table
 * in the page. Without `at`, the note's selection covers the table.
 */
export interface Selected {
	from: number;
	fromAbove: boolean;
	goal?: number;
	at?: number;
}

/**
 * A record through changes: text put in right at the table's start, such as a blank line put back, is before it. The caret
 * maps as CodeMirror maps the note's own caret, so the two stay together.
 */
function mapped(record: Selected | null, changes: ChangeDesc): Selected | null {
	if (!record) return null;
	const from = changes.mapPos(record.from, 1);
	const at = record.at === undefined ? undefined : changes.mapPos(record.at, -1);
	return from === record.from && at === record.at ? record : { ...record, from, ...(at === undefined ? {} : { at }) };
}

/** Records the table a dispatch selects, with the selection that selects it (`wholeTable`, `byCell`, below). Null forgets it. */
export const recordTable = StateEffect.define<Selected | null>({ map: (record, changes) => mapped(record, changes) });

/**
 * What's selected of a table, which the plugin draws itself (`CellSelection` in cells.ts), not the note's selection: a
 * cell, a range from `anchor` to `cell`, the row or column `cell` starts selected whole, its far end read from the table
 * when it's selected, the table whole, or nothing of it.
 */
export type Picked = { cell: Cell; anchor?: Cell | null; whole?: 'row' | 'column' } | 'table' | null;

/** A table edit's change to what's selected of the table starting at `from`: from `was` to `now`. */
export interface CellsBack {
	from: number;
	was: Picked;
	now: Picked;
}

/**
 * On a table edit (`write` in table-commands.ts): what it takes the table's selection from and to. The history keeps it
 * the other way round (`cellsHistory`), so Undo carries what was selected before the edit, which `CellSelection` selects
 * again, and Redo what the edit left: the note's history puts back text and the note's selection, and the plugin's
 * selected cells aren't part of either (BMT-192). A change that takes the table's start away drops it.
 */
export const cellsBack = StateEffect.define<CellsBack>({
	map: (back, changes) => {
		const from = changes.mapPos(back.from, 1, MapMode.TrackDel);
		return from === null ? undefined : from === back.from ? back : { ...back, from };
	},
});

/**
 * Gives Undo a table edit's `cellsBack` the other way round, and Redo, from Undo's, the edit's own. The table's start is
 * taken back through the edit, text put in there staying after it, as a table the edit took away comes back there.
 */
const cellsHistory = invertedEffects.of((tr) =>
	tr.effects.flatMap((effect) => (effect.is(cellsBack) ? [cellsBack.of({ from: tr.changes.invertedDesc.mapPos(effect.value.from, -1), was: effect.value.now, now: effect.value.was })] : [])),
);

/**
 * The plugin's own record of which table is selected, which `selectedTable` in decide.ts reads. It comes with the selection
 * that selects a table, follows the table through edits, and comes back with Undo. Any other selection forgets it, and so
 * does a selection left no longer on the table as recorded, by an edit from elsewhere or by Redo: starting where the table
 * does, or the plugin's caret for a selected cell. Code that reads the side or the place across reads it here (`sideOf`).
 */
export const selectedRecord = StateField.define<Selected | null>({
	create: () => null,
	update(record, tr) {
		let next = tr.docChanged ? mapped(record, tr.changes) : record;
		let recorded = false;
		for (const effect of tr.effects) {
			if (!effect.is(recordTable)) continue;
			next = effect.value;
			recorded = true;
		}
		if (!next) return null;
		const { ranges, main } = tr.newSelection;
		if (ranges.length !== 1) return null;
		// The record goes with the selection over its table, which starts where the table does, and any other selection
		// forgets it.
		if (next.at === undefined) return !(tr.selection && !recorded) && !main.empty && main.from === next.from ? next : null;
		if (!main.empty) return null;
		// Put back with a caret, the record takes that caret: Redo puts back the selection from before a change mapped through
		// it, which a write that rewrites the table's lines moves within the table. `selectedTable` checks it's still inside.
		if (recorded) return main.head === next.at ? next : { ...next, at: main.head };
		// With the plugin's caret, any other selection forgets it, but the same caret set again: Obsidian sets the selection
		// again 50 ms after a press that moved it, to draw Live Preview again (1.15.1's mouse handler, `F2`).
		return main.head === next.at ? next : null;
	},
	// Undo puts back the record a change started from, as it puts back the selection the change started from; with none, its
	// selection forgets any. Changes the history joins into one step undo with the oldest's record, which comes last and wins.
	// Redo puts back the record from just before the Undo, and CodeMirror the selection the change left: where those differ,
	// the record goes, and a selection over a table still selects it. A step with no record carries nothing, so the history
	// drops it as before once its changes are taken away. A table edit's step carries its cells too (`cellsHistory`).
	provide: (field) => [
		invertedEffects.of((tr) => {
			const before = tr.docChanged ? tr.startState.field(field, false) : null;
			return before ? [recordTable.of(before)] : [];
		}),
		cellsHistory,
	],
});

/** The record, while the note's selection is the plugin's caret for a selected cell (`byCell`). */
export function cellCaret(state: EditorState): (Selected & { at: number }) | null {
	const record = state.field(selectedRecord, false);
	return record?.at !== undefined ? (record as Selected & { at: number }) : null;
}

/** The side a selected table was selected from: the record's, or a selection's direction where there's no record. */
export function sideOf(state: EditorState): boolean {
	const record = state.field(selectedRecord, false);
	const { main } = state.selection;
	return record ? record.fromAbove : main.anchor < main.head;
}

/** What a dispatch takes to select a table: the selection, and the plugin's record of it. */
export interface Selecting {
	selection: EditorSelection;
	effects: StateEffect<Selected | null>;
}

/**
 * What a dispatch takes to select exactly a table, from the side the keys can later go back to, with a caret's place across
 * for ↑ and ↓: the selection, and the plugin's record of it. Positions are in the text after the dispatch's changes.
 */
export function wholeTable({ from, to }: Span, fromAbove: boolean, goal?: number): Selecting {
	// A range alone would be read as an anchor and a head, and lose the place across ↑ and ↓ go on at.
	const range = fromAbove ? EditorSelection.range(from, to, goal) : EditorSelection.range(to, from, goal);
	return { selection: EditorSelection.create([range]), effects: recordTable.of({ from, fromAbove, goal }) };
}

/**
 * The same with one of the table's cells selected: the note's selection is a caret at `at`, in the cell's row (`caretAt` in
 * table-text.ts), which the editor hides, and the record keeps the side and the place across for Escape to put back.
 */
export function byCell({ from }: Span, at: number, fromAbove: boolean, goal?: number): Selecting {
	return { selection: EditorSelection.create([EditorSelection.cursor(at)]), effects: recordTable.of({ from, fromAbove, goal, at }) };
}
