import { invertedEffects } from '@codemirror/commands';
import { type ChangeDesc, EditorSelection, StateEffect, StateField } from '@codemirror/state';
import type { Span } from './table-text';

/**
 * The plugin's record of the table it selected: where the table starts, the side it was selected from, and a caret's place
 * across, in px from the content's left, for ↑ and ↓ to go on at.
 */
export interface Selected {
	from: number;
	fromAbove: boolean;
	goal?: number;
}

/** A record through changes: text put in right at the table's start, such as a blank line put back, is before it. */
function mapped(record: Selected | null, changes: ChangeDesc): Selected | null {
	if (!record) return null;
	const from = changes.mapPos(record.from, 1);
	return from === record.from ? record : { ...record, from };
}

/** Records the table a dispatch selects, with the selection that selects it (`wholeTable`, below). Null forgets it. */
export const recordTable = StateEffect.define<Selected | null>({ map: (record, changes) => mapped(record, changes) });

/**
 * The plugin's own record of which table is selected, which `selectedTable` in decide.ts reads. It comes with the selection
 * that selects a table, follows the table through edits, and comes back with Undo and Redo. Any other selection forgets
 * it. `selectedTable` takes the record only while the note's selection covers exactly the recorded table, so the two
 * always agree. Code that reads the side or the place across from the whole-table selection itself says so where it does.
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
		return recorded || !tr.selection ? next : null;
	},
	// Undo puts back the record a change started from, as it puts back the selection the change started from. Changes the
	// history joins into one step undo with the oldest's record, which comes last and wins. Redo puts back the record from
	// just before the Undo, while CodeMirror puts back the selection from before the change, moved through it: where that's
	// the table selected whole with no record, the selection alone still selects it.
	provide: (field) => invertedEffects.of((tr) => (tr.docChanged ? [recordTable.of(tr.startState.field(field, false) ?? null)] : [])),
});

/**
 * What a dispatch takes to select exactly a table, from the side the keys can later go back to, with a caret's place across
 * for ↑ and ↓: the selection, and the plugin's record of it. Positions are in the text after the dispatch's changes.
 */
export function wholeTable({ from, to }: Span, fromAbove: boolean, goal?: number): { selection: EditorSelection; effects: StateEffect<Selected | null> } {
	// A range alone would be read as an anchor and a head, and lose the place across ↑ and ↓ go on at.
	const range = fromAbove ? EditorSelection.range(from, to, goal) : EditorSelection.range(to, from, goal);
	return { selection: EditorSelection.create([range]), effects: recordTable.of({ from, fromAbove, goal }) };
}
