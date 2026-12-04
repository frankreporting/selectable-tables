import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { history, isolateHistory, redo, undo } from '@codemirror/commands';
import { EditorSelection, EditorState, type StateCommand, Transaction, type TransactionSpec } from '@codemirror/state';
import { caretInTable, escape, landing, noCells, selectedTable, typeBelow } from '../src/editor/decide';
import { byCell, cellCaret, type CellsBack, cellsBack, type Picked, selectedRecord, sideOf, wholeTable } from '../src/editor/selected';
import { caretAt, cellAt, type Span } from '../src/editor/table-text';
import { layoutOf } from './notes';

const TABLE = '| Plant  | Room |\n| ------ | ---- |\n| Fern   | Hall |';
const TEXT = `Intro\n\n${TABLE}\n\nAfter`;
const SPAN: Span = { from: TEXT.indexOf(TABLE), to: TEXT.indexOf(TABLE) + TABLE.length };

const start = (doc = TEXT) => EditorState.create({ doc, extensions: [selectedRecord, history()] });

/** Each spec dispatched in turn. */
function apply(state: EditorState, ...specs: TransactionSpec[]): EditorState {
	for (const spec of specs) state = state.update(spec).state;
	return state;
}

/** A history command, as a key runs it. */
function command(state: EditorState, run: StateCommand): EditorState {
	let next = state;
	assert.ok(run({ state, dispatch: (tr) => (next = tr.state) }));
	return next;
}

const record = (state: EditorState) => state.field(selectedRecord);
const selected = (state: EditorState) => selectedTable(state, layoutOf(state));

/** The test from before the record: one selection range over exactly a table's text. */
function covered(state: EditorState): Span | null {
	const { ranges, main } = state.selection;
	const table = main.empty ? null : layoutOf(state).tableAt(main.from);
	return ranges.length === 1 && table && table.from === main.from && table.to === main.to ? table : null;
}

describe("the plugin's record of the selected table", () => {
	test('comes with the selection that selects a table, with its side and place across', () => {
		const state = apply(start(), wholeTable(SPAN, false, 40));
		assert.deepEqual(record(state), { from: SPAN.from, fromAbove: false, goal: 40 });
		const { main } = state.selection;
		assert.deepEqual([main.anchor, main.head, main.goalColumn], [SPAN.to, SPAN.from, 40]);
		assert.deepEqual(selected(state), SPAN);
	});

	test('follows the table through an edit above it, and a blank line put back at its start', () => {
		const above = apply(start(), wholeTable(SPAN, true), { changes: { from: 0, insert: 'More ' } });
		assert.equal(record(above)?.from, SPAN.from + 5);
		assert.deepEqual(selected(above), { from: SPAN.from + 5, to: SPAN.to + 5 });
		const line = apply(start(), wholeTable(SPAN, true), { changes: { from: SPAN.from, insert: '\n' } });
		assert.equal(record(line)?.from, SPAN.from + 1);
		assert.deepEqual(selected(line), { from: SPAN.from + 1, to: SPAN.to + 1 });
	});

	test('is forgotten by any other selection, and a selection over the table selects it without the record', () => {
		const away = apply(start(), wholeTable(SPAN, true), { selection: EditorSelection.cursor(0) });
		assert.equal(record(away), null);
		assert.equal(selected(away), null);
		const shifted = apply(away, { selection: { anchor: SPAN.from, head: SPAN.to } });
		assert.equal(record(shifted), null);
		assert.deepEqual(selected(shifted), SPAN);
	});

	test('Undo and Redo put it back with the selection they put back', () => {
		// A freeze mark's or a row's write: the table selected whole again, in a step of its own.
		const before = apply(start(), wholeTable(SPAN, true, 12));
		const written = apply(before, { changes: { from: SPAN.from + 2, insert: 'Big ' }, ...wholeTable({ from: SPAN.from, to: SPAN.to + 4 }, false), annotations: isolateHistory.of('full') });
		const undone = command(written, undo);
		assert.equal(undone.doc.toString(), TEXT);
		assert.deepEqual(record(undone), { from: SPAN.from, fromAbove: true, goal: 12 });
		assert.deepEqual(selected(undone), SPAN);
		const redone = command(undone, redo);
		assert.deepEqual(record(redone), { from: SPAN.from, fromAbove: false, goal: undefined });
		assert.deepEqual(selected(redone), { from: SPAN.from, to: SPAN.to + 4 });

		// With the caret moved away after the write, Undo still puts the table back selected with its record. Redo puts back
		// the record from just before Undo, none, and CodeMirror the selection the write left, which still selects the table.
		const away = command(apply(written, { selection: EditorSelection.cursor(0), userEvent: 'select' }), undo);
		assert.deepEqual(record(away), { from: SPAN.from, fromAbove: true, goal: 12 });
		assert.deepEqual(selected(away), SPAN);
		const back = command(away, redo);
		assert.equal(record(back), null);
		assert.deepEqual(selected(back), { from: SPAN.from, to: SPAN.to + 4 });
	});

	test("Undo of typing below a selected table puts back the table and its record, from the history's oldest step", () => {
		// Typing on a table selected whole: line breaks below it, then the key's text, which the history joins into one step.
		const table = apply(start(), wholeTable(SPAN, false));
		const below = typeBelow({ state: table, layout: layoutOf(table), cells: noCells });
		assert.equal(below?.type, 'below');
		if (below?.type !== 'below') return;
		const typed = apply(
			table,
			{ changes: { from: below.from, to: below.to, insert: below.insert }, selection: EditorSelection.cursor(below.pos) },
			{ changes: { from: below.pos, insert: 'N' }, selection: EditorSelection.cursor(below.pos + 1), userEvent: 'input.type' },
		);
		assert.equal(record(typed), null);
		const undone = command(typed, undo);
		assert.equal(undone.doc.toString(), TEXT);
		assert.deepEqual(record(undone), { from: SPAN.from, fromAbove: false, goal: undefined });
		assert.deepEqual(selected(undone), SPAN);
		// Redo puts back the record from before Undo, none, while CodeMirror puts back the selection from before the typing,
		// moved through it: the table, selected whole, which still selects it.
		const redone = command(undone, redo);
		assert.equal(record(redone), null);
		assert.deepEqual(selected(redone), SPAN);
	});

	test('Redo after another table was selected keeps no record of that one', () => {
		const second = `${TEXT}\n\n${TABLE}\n`;
		const other: Span = { from: second.lastIndexOf(TABLE), to: second.lastIndexOf(TABLE) + TABLE.length };
		const written = apply(start(second), wholeTable(SPAN, true), { changes: { from: SPAN.from + 2, insert: 'Big ' }, ...wholeTable({ from: SPAN.from, to: SPAN.to + 4 }, true), annotations: isolateHistory.of('full') });
		const moved = apply(written, { ...wholeTable({ from: other.from + 4, to: other.to + 4 }, true), userEvent: 'select' });
		const redone = command(command(moved, undo), redo);
		assert.notEqual(record(redone)?.from, other.from + 4);
		assert.deepEqual(selected(redone), { from: SPAN.from, to: SPAN.to + 4 });
	});

	test('goes when an edit from elsewhere leaves the selection no longer on its table', () => {
		const state = apply(start(), wholeTable(SPAN, true), { changes: { from: SPAN.from, to: SPAN.to }, userEvent: 'set' });
		assert.equal(record(state), null);
		assert.equal(selected(state), null);
	});

	test('a step kept out of the history is still dropped from it, as before', () => {
		// Typing, a move, more typing, then a change kept out of the history that takes the second typing away: Undo takes
		// back the first.
		let state = apply(start(), { changes: { from: 0, insert: 'Q' }, selection: EditorSelection.cursor(1), userEvent: 'input.type' });
		state = apply(state, { selection: EditorSelection.cursor(TEXT.length + 1), userEvent: 'select' });
		state = apply(state, { changes: { from: TEXT.length + 1, insert: 'Z' }, selection: EditorSelection.cursor(TEXT.length + 2), userEvent: 'input.type' });
		state = apply(state, { changes: { from: TEXT.length + 1, to: TEXT.length + 2 }, annotations: Transaction.addToHistory.of(false) });
		assert.equal(command(state, undo).doc.toString(), TEXT);
	});

	test('a selection change alone adds no step to the history', () => {
		const state = apply(start(), { changes: { from: 0, insert: 'A' }, userEvent: 'input.type' }, wholeTable({ from: SPAN.from + 1, to: SPAN.to + 1 }, true));
		const undone = command(state, undo);
		assert.equal(undone.doc.toString(), TEXT);
	});

	test('always agrees with the whole-table selection, through edits, moves, Undo and Redo', () => {
		const lastRow = SPAN.to;
		const steps: [string, (state: EditorState) => EditorState][] = [
			['select it from above', (s) => apply(s, wholeTable(selected(s) ?? SPAN, true))],
			['type above it', (s) => apply(s, { changes: { from: 0, insert: 'x' }, userEvent: 'input.type' })],
			['add a row at its end, from elsewhere', (s) => apply(s, { changes: { from: s.doc.toString().indexOf('Hall |') + 6, insert: '\n| Ivy | Den |' }, userEvent: 'set' })],
			['change a cell, from elsewhere', (s) => apply(s, { changes: { from: s.doc.toString().indexOf('Fern'), to: s.doc.toString().indexOf('Fern') + 4, insert: 'Palm' }, userEvent: 'set' })],
			['move the caret away', (s) => apply(s, { selection: EditorSelection.cursor(0), userEvent: 'select' })],
			['select it from below', (s) => apply(s, wholeTable(layoutOf(s).tableAt(s.doc.toString().indexOf('| Plant'))!, false))],
			['delete it', (s) => {
				const table = layoutOf(s).tableAt(s.doc.toString().indexOf('| Plant'))!;
				return apply(s, { changes: { from: table.from, to: table.to }, userEvent: 'delete' });
			}],
			['undo', (s) => command(s, undo)],
			['undo', (s) => command(s, undo)],
			['redo', (s) => command(s, redo)],
			['undo', (s) => command(s, undo)],
			['shift over it', (s) => {
				const table = layoutOf(s).tableAt(s.doc.toString().indexOf('| Plant'))!;
				return apply(s, { selection: { anchor: table.from, head: table.to }, userEvent: 'select.extend' });
			}],
		];
		let state = start();
		assert.ok(lastRow > 0);
		for (const [step, run] of steps) {
			state = run(state);
			assert.deepEqual(selected(state), covered(state), step);
			// While it holds, the record is the table the selection covers.
			const held = record(state);
			if (held && covered(state)) assert.equal(held.from, covered(state)!.from, step);
		}
	});
});

describe('the caret rule', () => {
	test('leaves a table the plugin selected alone, and takes a caret inside it', () => {
		const whole = apply(start(), wholeTable(SPAN, true));
		assert.equal(caretInTable(whole, layoutOf(whole)), null);
		const inside = apply(whole, { selection: EditorSelection.cursor(SPAN.from + 3) });
		assert.deepEqual(caretInTable(inside, layoutOf(inside)), { table: SPAN, cell: { row: 0, column: 0 } });
	});
});

describe("the plugin's caret for a selected cell (BMT-159)", () => {
	const FERN = { row: 1, column: 0 };
	const HALL = { row: 1, column: 1 };
	/** The table selected by a cell, from above with a place across, as a click or Escape out of a cell leaves it. */
	const byFern = (state = start()) => apply(state, byCell(SPAN, caretAt(state.doc, SPAN, FERN), true, 30));

	test('sits in the cell, never on the table\'s edge, and reads back as that cell', () => {
		const doc = start().doc;
		for (const cell of [{ row: 0, column: 0 }, { row: 0, column: 1 }, FERN, HALL]) {
			const at = caretAt(doc, SPAN, cell);
			assert.ok(at > SPAN.from && at < SPAN.to, `${cell.row},${cell.column}`);
			assert.deepEqual(cellAt(doc, SPAN, at), cell);
		}
		// A table with no pipes at its ends: the first cell's caret is still past the table's start, the last's before its end.
		const bare = 'Plant | Room\n----- | ----\nFern | Hall';
		const span = { from: 0, to: bare.length };
		const bareDoc = start(bare).doc;
		assert.ok(caretAt(bareDoc, span, { row: 0, column: 0 }) > 0);
		assert.ok(caretAt(bareDoc, span, HALL) < bare.length);
	});

	test('selects its table, with the side and place across, and the caret rule and the keys leave it alone', () => {
		const state = byFern();
		assert.ok(state.selection.main.empty);
		assert.deepEqual(record(state), { from: SPAN.from, fromAbove: true, goal: 30, at: caretAt(state.doc, SPAN, FERN) });
		assert.deepEqual(cellCaret(state), record(state));
		assert.deepEqual(selected(state), SPAN);
		assert.equal(sideOf(state), true);
		assert.equal(caretInTable(state, layoutOf(state)), null);
		// The check on key moves takes no dispatch of the plugin's own, though it comes with `select`.
		const tr = start().update({ ...byCell(SPAN, caretAt(start().doc, SPAN, FERN), true), userEvent: 'select' });
		assert.equal(landing(tr, { layout: layoutOf(tr.startState), active: true, vim: false, left: null, cellSelected: false }), null);
	});

	test('holds when the same caret is set again, as Obsidian sets it after a press', () => {
		const state = byFern();
		const again = apply(state, { selection: state.selection });
		assert.deepEqual(record(again), record(state));
		assert.deepEqual(selected(again), SPAN);
	});

	test('a table selected whole again keeps its side, for Escape', () => {
		const state = byFern();
		const whole = apply(state, wholeTable(SPAN, record(state)!.fromAbove, record(state)!.goal));
		assert.deepEqual(record(whole), { from: SPAN.from, fromAbove: true, goal: 30 });
		assert.deepEqual(escape({ state: whole, layout: layoutOf(whole), cells: noCells }), { type: 'caret', pos: SPAN.from - 1 });
	});

	test('is forgotten by any other caret, even in the same table, which the caret rule then takes', () => {
		const state = byFern();
		const moved = apply(state, { selection: EditorSelection.cursor(caretAt(state.doc, SPAN, HALL)) });
		assert.equal(record(moved), null);
		assert.equal(selected(moved), null);
		assert.deepEqual(caretInTable(moved, layoutOf(moved)), { table: SPAN, cell: HALL });
	});

	test('follows the table and the caret through an edit from elsewhere', () => {
		const state = byFern();
		const above = apply(state, { changes: { from: 0, insert: 'More ' }, userEvent: 'set' });
		const span = { from: SPAN.from + 5, to: SPAN.to + 5 };
		assert.deepEqual(record(above), { from: span.from, fromAbove: true, goal: 30, at: caretAt(above.doc, span, FERN) });
		assert.deepEqual(selected(above), span);
		// A cell changed before the caret, in its row: the caret moves with the text, and stays the plugin's.
		const fern = above.doc.toString().indexOf('Fern');
		const renamed = apply(above, { changes: { from: fern, to: fern + 4, insert: 'Palm tree' }, userEvent: 'set' });
		assert.equal(record(renamed)?.at, renamed.selection.main.head);
		assert.deepEqual(selected(renamed), { from: span.from, to: span.to + 5 });
	});

	test('Undo and Redo of a write to a selected cell put back the caret and its record, so the table stays selected', () => {
		// Backspace on Fern: the cell emptied, the caret put back in its row in the new text, in a step of its own.
		const state = byFern();
		const fern = TEXT.indexOf('Fern');
		const after = state.changes({ from: fern, to: fern + 4, insert: '    ' }).apply(state.doc);
		const cleared = apply(state, { changes: { from: fern, to: fern + 4, insert: '    ' }, ...byCell(SPAN, caretAt(after, SPAN, FERN), true, 30), annotations: isolateHistory.of('full') });
		assert.deepEqual(selected(cleared), SPAN);
		const undone = command(cleared, undo);
		assert.equal(undone.doc.toString(), TEXT);
		assert.deepEqual(record(undone), record(state));
		assert.deepEqual(selected(undone), SPAN);
		const redone = command(undone, redo);
		assert.equal(redone.doc.toString(), cleared.doc.toString());
		assert.deepEqual(record(redone), record(cleared));
		assert.deepEqual(selected(redone), SPAN);
		// A write that rewrites the row moves the caret Redo puts back, mapped through it: the record takes it, and the table
		// stays selected.
		const fernLine = state.doc.lineAt(fern);
		const rewritten = apply(state, { changes: { from: fernLine.from, to: fernLine.to, insert: '| Fern  | Hall  |' }, ...byCell(SPAN, caretAt(state.changes({ from: fernLine.from, to: fernLine.to, insert: '| Fern  | Hall  |' }).apply(state.doc), SPAN, FERN), true, 30), annotations: isolateHistory.of('full') });
		const back = command(command(rewritten, undo), redo);
		assert.equal(back.doc.toString(), rewritten.doc.toString());
		assert.equal(record(back)?.at, back.selection.main.head);
		assert.deepEqual(selected(back), SPAN);
		// Undo after the caret left: the caret and its record come back together, and the table is selected by them.
		const away = command(apply(cleared, { selection: EditorSelection.cursor(0), userEvent: 'select' }), undo);
		assert.deepEqual(record(away), record(state));
		assert.deepEqual(selected(away), SPAN);
	});
});

describe("a table edit's cells through Undo and Redo (BMT-192)", () => {
	const PLANTS = '| Plant  | Room    |\n| ------ | ------- |\n| Fern   | Kitchen |\n| Basil  | Balcony |\n| Cactus | Hall    |';
	const NOTE = `Intro\n\n${PLANTS}\n\nAfter`;
	const TABLE: Span = { from: NOTE.indexOf(PLANTS), to: NOTE.indexOf(PLANTS) + PLANTS.length };
	const lines = PLANTS.split('\n');

	/** A history command, with the effect its transaction carries. */
	function history(state: EditorState, run: StateCommand): { state: EditorState; back: CellsBack | null } {
		let back: CellsBack | null = null;
		const next = command(state, (target) =>
			run({
				state: target.state,
				dispatch: (tr) => {
					for (const effect of tr.effects) if (effect.is(cellsBack)) back = effect.value;
					target.dispatch(tr);
				},
			}),
		);
		return { state: next, back };
	}

	/** A table edit as `write` makes it: the table's lines written, the table kept selected by a cell, and its cells. */
	function edit(state: EditorState, text: string, cell: { row: number; column: number }, was: Picked, now: Picked): EditorState {
		const table = layoutOf(state).tableAt(TABLE.from)!;
		const changes = state.changes({ from: table.from, to: table.to, insert: text });
		const span = { from: table.from, to: table.from + text.length };
		const selecting = byCell(span, caretAt(changes.apply(state.doc), span, cell), true);
		return apply(state, { changes, selection: selecting.selection, effects: [selecting.effects, cellsBack.of({ from: table.from, was, now })], annotations: isolateHistory.of('full') });
	}

	const row = (index: number) => ({ cell: { row: index, column: 0 }, whole: 'row' as const });
	const moved = [lines[0], lines[1], lines[3], lines[2], lines[4]].join('\n');
	const selectedAt = (index: number) => apply(start(NOTE), byCell(TABLE, caretAt(start(NOTE).doc, TABLE, { row: index, column: 0 }), true));

	test('Undo carries what was selected before the edit, and Redo what the edit left', () => {
		const written = edit(selectedAt(1), moved, { row: 2, column: 0 }, row(1), row(2));
		const undone = history(written, undo);
		assert.equal(undone.state.doc.toString(), NOTE);
		assert.deepEqual(undone.back, { from: TABLE.from, was: row(2), now: row(1) });
		assert.deepEqual(selected(undone.state), TABLE);
		const redone = history(undone.state, redo);
		assert.equal(redone.state.doc.toString(), written.doc.toString());
		assert.deepEqual(redone.back, { from: TABLE.from, was: row(1), now: row(2) });
		assert.deepEqual(selected(redone.state), { from: TABLE.from, to: TABLE.from + moved.length });
	});

	test('two edits in a row undo to the selection before each, and a range comes back a range', () => {
		const range = { cell: { row: 2, column: 1 }, anchor: { row: 1, column: 0 } };
		const cleared = [lines[0], lines[1], '| Fern   |         |', '| Basil  |         |', lines[4]].join('\n');
		const first = edit(selectedAt(1), cleared, { row: 1, column: 0 }, range, { cell: { row: 1, column: 0 }, anchor: null });
		const second = edit(first, [lines[0], lines[1], '| Basil  |         |', '| Fern   |         |', lines[4]].join('\n'), { row: 2, column: 0 }, { cell: { row: 1, column: 0 }, anchor: null }, { cell: { row: 2, column: 0 }, anchor: null });
		const once = history(second, undo);
		assert.equal(once.state.doc.toString(), first.doc.toString());
		assert.deepEqual(once.back?.now, { cell: { row: 1, column: 0 }, anchor: null });
		const twice = history(once.state, undo);
		assert.equal(twice.state.doc.toString(), NOTE);
		assert.deepEqual(twice.back?.now, range);
	});

	test("an edit that takes the table away comes back with the table's cells, where the table starts", () => {
		const state = selectedAt(2);
		const gone = apply(state, { changes: { from: TABLE.from, to: TABLE.to }, selection: EditorSelection.cursor(TABLE.from), effects: cellsBack.of({ from: TABLE.from, was: { cell: { row: 2, column: 0 }, anchor: null }, now: null }), annotations: isolateHistory.of('full') });
		const undone = history(gone, undo);
		assert.equal(undone.state.doc.toString(), NOTE);
		assert.deepEqual(undone.back, { from: TABLE.from, was: null, now: { cell: { row: 2, column: 0 }, anchor: null } });
		assert.deepEqual(selected(undone.state), TABLE);
	});

	test('follows the table through text put in above it from elsewhere, before Undo', () => {
		const written = edit(selectedAt(1), moved, { row: 2, column: 0 }, row(1), row(2));
		const above = apply(written, { changes: { from: 0, insert: 'More ' }, annotations: Transaction.addToHistory.of(false) });
		const undone = history(above, undo);
		assert.equal(undone.state.doc.toString(), `More ${NOTE}`);
		assert.deepEqual(undone.back, { from: TABLE.from + 5, was: row(2), now: row(1) });
	});
});
