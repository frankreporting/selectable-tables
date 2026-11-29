import { test } from 'node:test';
import assert from 'node:assert/strict';
import { history, isolateHistory, undo, undoDepth } from '@codemirror/commands';
import { type Annotation, type ChangeSet, EditorSelection, EditorState, Transaction, type TransactionSpec } from '@codemirror/state';
import { Held } from '../src/own-table/held';

/**
 * The same typing played two ways into a note with CodeMirror's history: a write a key, as the open cell wrote before,
 * and held until a pause, as it writes now. Undo has to take both back in the same steps.
 */

type Step =
	| { at: number; type: string }
	| { at: number; back: true }
	| { at: number; move: number }
	| { at: number; paste: string }
	| { at: number; compose: string }
	/** Typing over a selected cell: the cell is emptied in a step of its own, which the key's typing joins. */
	| { at: number; over: true }
	/** A way out that writes without closing, such as a hotkey. */
	| { at: number; out: true };

/** What a step dispatches in the cell's editor. */
function spec(state: EditorState, step: Step): TransactionSpec | null {
	const { head } = state.selection.main;
	const time = Transaction.time.of(step.at);
	if ('type' in step) return { changes: { from: head, insert: step.type }, selection: EditorSelection.cursor(head + step.type.length), userEvent: 'input.type', annotations: time };
	if ('compose' in step) return { changes: { from: head, insert: step.compose }, selection: EditorSelection.cursor(head + step.compose.length), userEvent: 'input.type.compose', annotations: time };
	if ('back' in step) return head ? { changes: { from: head - 1, to: head }, selection: EditorSelection.cursor(head - 1), userEvent: 'delete.backward', annotations: time } : null;
	if ('move' in step) return { selection: EditorSelection.cursor(step.move), userEvent: 'select', annotations: time };
	if ('paste' in step) return { changes: { from: head, insert: step.paste }, selection: EditorSelection.cursor(head + step.paste.length), userEvent: 'input.paste', annotations: time };
	if ('over' in step) return { changes: { from: 0, to: state.doc.length }, selection: EditorSelection.cursor(0), userEvent: 'delete.selection', annotations: [time, isolateHistory.of('before')] };
	return null;
}

/** A cell transaction as the note takes it: its changes, its selection, its user event unless it's a selection's. */
function toNote(tr: Transaction, extra: Annotation<unknown>[] = []): TransactionSpec {
	const annotations = [Transaction.time.of(tr.annotation(Transaction.time)!), ...extra];
	const event = tr.annotation(Transaction.userEvent);
	if (event && !event.startsWith('select')) annotations.push(Transaction.userEvent.of(event));
	const isolate = tr.annotation(isolateHistory);
	if (isolate) annotations.push(isolateHistory.of(isolate));
	return { changes: tr.changes, selection: tr.newSelection, annotations };
}

const start = (text: string) => EditorState.create({ doc: text, selection: EditorSelection.cursor(text.length), extensions: [history()] });

/** A write a key. */
function eachKey(text: string, steps: Step[]): EditorState {
	let note = start(text);
	for (const step of steps) {
		const made = spec(note, step);
		if (!made) continue;
		const tr = note.update(made);
		note = note.update(toNote(tr)).state;
	}
	return note;
}

/** Held until a pause, wired as `onCellUpdate` and `flush` wire it in open-cell.ts. */
function heldUntilPause(text: string, steps: Step[]): EditorState {
	let note = start(text);
	let cell = EditorState.create({ doc: text, selection: EditorSelection.cursor(text.length) });
	const held = new Held();
	let pending: ChangeSet | null = null;
	const flush = (selection: EditorSelection) => {
		const stamp = held.stamp();
		if (!stamp || !pending) return;
		held.end(stamp);
		const annotations: Annotation<unknown>[] = [Transaction.time.of(stamp.time)];
		if (stamp.event) annotations.push(Transaction.userEvent.of(stamp.event));
		if (stamp.before) annotations.push(isolateHistory.of('before'));
		note = note.update({ changes: pending, selection, annotations }).state;
		pending = null;
	};
	for (const step of steps) {
		// The timer fires a pause after the last key.
		if (held.run && step.at - held.run.last >= held.pause) flush(cell.selection);
		if ('out' in step) {
			flush(cell.selection);
			continue;
		}
		const made = spec(cell, step);
		if (!made) continue;
		const tr = cell.update(made);
		cell = tr.state;
		if (held.holds(tr)) {
			if (held.splits(tr)) flush(tr.startState.selection);
			held.add(tr);
			pending = pending ? pending.compose(tr.changes) : tr.changes;
			continue;
		}
		flush(tr.startState.selection);
		const sent = note.update(toNote(tr));
		held.saw(sent);
		note = sent.state;
	}
	flush(cell.selection);
	return note;
}

/** The note's text after each Undo, until nothing's left to undo. */
function undone(note: EditorState): string[] {
	const texts = [note.doc.toString()];
	let state = note;
	while (undoDepth(state)) {
		undo({ state, dispatch: (tr) => (state = tr.state) });
		texts.push(state.doc.toString());
	}
	return texts;
}

const typing = (at: number, text: string, gap = 80): Step[] => [...text].map((letter, index) => ({ at: at + index * gap, type: letter }));

function same(name: string, text: string, steps: Step[], expected?: string[]) {
	test(name, () => {
		const before = undone(eachKey(text, steps));
		assert.deepEqual(undone(heldUntilPause(text, steps)), before);
		if (expected) assert.deepEqual(before, expected);
	});
}

same('three words with a pause after each are three steps', 'Fern ', [...typing(1000, 'one'), ...typing(2000, 'two'), ...typing(3000, 'three')], ['Fern onetwothree', 'Fern onetwo', 'Fern one', 'Fern ']);

same('typing with no pause is one step, however long it runs', '', typing(1000, 'a long sentence typed in one go'), ['a long sentence typed in one go', '']);

same('a gap just short of the pause joins, and one as long as it starts a step', '', [...typing(1000, 'ab', 499), ...typing(1000 + 499 + 500, 'cd', 100)], ['abcd', 'ab', '']);

same('typing and deleting without a pause is one step', '', [...typing(1000, 'onex'), { at: 1400, back: true }, { at: 1480, type: 'y' }], ['oney', '']);

same('a caret move in the middle of typing starts a step', '', [...typing(1000, 'ab'), { at: 1200, move: 1 }, ...typing(1300, 'c')], ['acb', 'ab', '']);

same('a paste is a step of its own, and typing right after it joins it as before', '', [...typing(1000, 'ab'), { at: 1200, paste: 'PASTED' }, ...typing(1300, 'cd')]);

same('typing over a cell is one step with its emptying', 'Old text', [{ at: 1000, over: true }, ...typing(1010, 'new')], ['new', 'Old text']);

same('typing over a cell right after other typing still starts its own step', 'Old', [...typing(1000, 'er'), { at: 1200, over: true }, ...typing(1210, 'new')], ['new', 'Older', 'Old']);

same('a write forced in the middle of a run, as a hotkey forces one, leaves the run one step', '', [...typing(1000, 'abc'), { at: 1250, out: true }, ...typing(1300, 'defghijkl')], ['abcdefghijkl', '']);

same('a write forced after a pause leaves two steps', '', [...typing(1000, 'abc'), ...typing(2000, 'de'), { at: 2100, out: true }, ...typing(2150, 'f')], ['abcdef', 'abc', '']);

same('a composition joins the step before it whatever the gap', '', [...typing(1000, 'a'), { at: 3000, compose: 'é' }, { at: 3100, compose: 'e' }]);

same('a word, a pause, a word typed up to leaving the cell', '', [...typing(1000, 'one'), ...typing(1000 + 160 + 505, 'two')], ['onetwo', 'one', '']);

test('a paste, a line break and a caret move are written at once, and typing and deleting wait', () => {
	const held = new Held();
	const state = EditorState.create({ doc: 'abc' });
	assert.ok(held.holds(state.update({ changes: { from: 3, insert: 'd' }, userEvent: 'input.type' })));
	assert.ok(held.holds(state.update({ changes: { from: 2, to: 3 }, userEvent: 'delete.backward' })));
	assert.ok(held.holds(state.update({ changes: { from: 3, insert: 'd' } })));
	assert.ok(held.holds(state.update({ changes: { from: 0, to: 3 }, userEvent: 'delete.selection', annotations: isolateHistory.of('before') })));
	assert.ok(!held.holds(state.update({ changes: { from: 3, insert: 'pasted' }, userEvent: 'input.paste' })));
	assert.ok(!held.holds(state.update({ changes: { from: 3, insert: '\n' }, userEvent: 'input' })));
	assert.ok(!held.holds(state.update({ changes: { from: 3, insert: 'd' }, userEvent: 'input.type', annotations: isolateHistory.of('full') })));
	assert.ok(!held.holds(state.update({ selection: EditorSelection.cursor(1), userEvent: 'select' })));
});
