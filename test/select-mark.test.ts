import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Text } from '@codemirror/state';
import { boundsOf } from '../src/editor/decide';
import { keptMarks, markedCells, readFreeze, withFreeze, withKeptMarks, withoutMark } from '../src/editor/freeze-mark';
import { freezeChanges } from '../src/editor/freeze-write';
import { colorOf, hasSelectMark, pillsOf, readSelect, selectMarkText, selectsOf, splitValues } from '../src/editor/select-mark';
import { linesAt, measurePills, type Metrics, rowHeight, type Words } from '../src/own-table/estimate';
import { markdownOf } from '../src/own-table/shape';
import { editCells } from '../src/own-table/table-edits';

const red = 'var(--color-red)';
const orange = 'var(--color-orange)';
const yellow = 'var(--color-yellow)';
const green = 'var(--color-green)';

test('a select mark gives its kind and its values, split on commas and trimmed', () => {
	assert.deepEqual(readSelect('Status %%select To Do, In Progress ,Done%%'), {
		kind: 'select',
		values: [
			{ value: 'To Do', color: red },
			{ value: 'In Progress', color: orange },
			{ value: 'Done', color: yellow },
		],
	});
	assert.equal(readSelect('Tags %%multiselect Meal, Snack%%')?.kind, 'multiselect');
	assert.equal(readSelect('%% select A %% Status')?.values[0]?.value, 'A');
});

test('a value takes the color in parentheses after it: one of Obsidian\'s eight, a CSS name or a hex value', () => {
	const list = readSelect('Status %%select To Do (blue), Doing (Teal), Done (#3B82F6), Later (#abc)%%');
	assert.deepEqual(
		list?.values.map((each) => [each.value, each.color]),
		[
			['To Do', 'var(--color-blue)'],
			['Doing', 'teal'],
			['Done', '#3b82f6'],
			['Later', '#abc'],
		],
	);
});

test('parentheses that don\'t hold a color stay part of the value', () => {
	assert.deepEqual(
		readSelect('%%select Done (old), (green), Draft (v2) (red)%%')?.values.map((each) => [each.value, each.color]),
		[
			['Done (old)', red],
			['(green)', orange],
			['Draft (v2)', red],
		],
	);
});

test('values without a color take Obsidian\'s colors by their place in the list, round again after eight', () => {
	const list = readSelect('%%select a, b (pink), c, d, e, f, g, h, i%%');
	assert.deepEqual(
		list?.values.map((each) => each.color),
		[red, 'var(--color-pink)', yellow, green, 'var(--color-cyan)', 'var(--color-blue)', 'var(--color-purple)', 'var(--color-pink)', red],
	);
});

test('a value written twice counts once, and an empty list is still a select column', () => {
	assert.deepEqual(readSelect('%%select A, B, A%%')?.values.map((each) => each.value), ['A', 'B']);
	assert.deepEqual(readSelect('Status %%select%%'), { kind: 'select', values: [] });
	assert.deepEqual(readSelect('Status %%select , ,%%'), { kind: 'select', values: [] });
});

test('only a select mark outside code makes a column a list', () => {
	assert.equal(readSelect('Status'), null);
	assert.equal(readSelect('Status %%selection A%%'), null);
	assert.equal(readSelect('Status %%note select A%%'), null);
	assert.equal(readSelect('`%%select A, B%%`'), null);
	assert.equal(hasSelectMark('Name `%%select A%%`'), false);
	assert.equal(hasSelectMark('Name %%multiselect A%%'), true);
});

test('each column\'s list comes from its own header cell', () => {
	const selects = selectsOf('| Task | Status %%select To Do, Done%% | Tags %%multiselect A, B%% |', 4);
	assert.equal(selects.length, 4);
	assert.equal(selects[0], null);
	assert.equal(selects[1]?.kind, 'select');
	assert.equal(selects[2]?.kind, 'multiselect');
	assert.equal(selects[3], null);
	assert.equal(selectsOf('| A \\| B %%select X%% | C |', 2)[0]?.values[0]?.value, 'X');
});

test('one header cell can hold the freeze mark and a select mark, and both read back', () => {
	const header = '| %%freeze 2 1%% Status %%select To Do, Done (green)%% | Notes |';
	assert.deepEqual(readFreeze(header), { rows: 2, columns: 1 });
	assert.deepEqual(selectsOf(header, 2)[0]?.values, [
		{ value: 'To Do', color: red },
		{ value: 'Done', color: green },
	]);
});

test('a header cell holding a select mark drops the space beside it, as one holding the freeze mark does', () => {
	assert.deepEqual(markedCells('| Task | Status %%select A%% | %%freeze 1 0%% Notes |'), [1, 2]);
});

test('freezing and unfreezing leave a select mark as it was', () => {
	const select = '%%select To Do, Done (green)%%';
	assert.equal(withFreeze(`| Status ${select} | Notes |`, { rows: 1, columns: 0 }), `| %%freeze 1 0%% Status ${select} | Notes |`);
	assert.equal(withFreeze(`| %%freeze 1 0%% Status ${select} | Notes |`, { rows: 3, columns: 1 }), `| %%freeze 3 1%% Status ${select} | Notes |`);
	assert.equal(withFreeze(`| %%freeze 1 0%% Status ${select} | Notes |`, { rows: 0, columns: 0 }), `| Status ${select} | Notes |`);
	const rows = [`| Status ${select} | Notes |`, '| ------ | ----- |', '| Done   | Fine  |'];
	const doc = Text.of(rows);
	const written = freezeChanges(doc, { from: 0, to: doc.length }, { rows: 1, columns: 0 });
	assert.ok(written);
	const header = written.changes.find((change) => change.from === 0)?.insert ?? '';
	assert.equal(selectMarkText(header), select);
	assert.deepEqual(readFreeze(header), { rows: 1, columns: 0 });
});

test('copying a header cell keeps its select mark, which belongs to its column, and leaves out the freeze mark', () => {
	assert.equal(withoutMark('%%freeze 1 0%% Status %%select A, B%%'), 'Status %%select A, B%%');
});

test('typing over or writing a header cell keeps the freeze mark before the text and the select mark after it', () => {
	const old = '%%freeze 1 0%% Status %%select A, B (red)%%';
	assert.deepEqual(keptMarks(old), { before: '%%freeze 1 0%%', after: '%%select A, B (red)%%' });
	assert.deepEqual(keptMarks('Status %%select A%%'), { before: '', after: '%%select A%%' });
	assert.deepEqual(keptMarks('Status'), { before: '', after: '' });
	assert.equal(withKeptMarks(old, 'State'), '%%freeze 1 0%% State %%select A, B (red)%%');
	assert.equal(withKeptMarks(old, ''), '%%freeze 1 0%% %%select A, B (red)%%');
	assert.equal(withKeptMarks('Status %%select A%%', 'Kind %%multiselect X, Y%%'), 'Kind %%multiselect X, Y%%');
	assert.equal(withKeptMarks('Status', 'State'), 'State');
});

test('clearing or pasting over a range of header cells keeps their select marks', () => {
	const lines = ['| Task | Status %%select To Do, Done%% |', '| ---- | --------------------------- |', '| Pot  | Done                        |'];
	const cleared = editCells(lines, { kind: 'clear', bounds: boundsOf({ row: 0, column: 0 }, { row: 1, column: 1 }) });
	assert.ok(cleared?.lines);
	assert.equal(selectsOf(cleared.lines[0]!, 2)[1]?.values.length, 2);
	assert.equal(selectsOf(cleared.lines[0]!, 2)[0], null);
	const pasted = editCells(lines, { kind: 'paste', at: { row: 0, column: 1 }, rows: [['State']], alignment: [null] });
	assert.ok(pasted?.lines);
	assert.match(pasted.lines[0]!, /\| State %%select To Do, Done%% +\|$/);
});

test('a cell\'s values are its text split on commas, with comments and empty parts left out', () => {
	assert.deepEqual(splitValues(' Vegan,Spicy , '), ['Vegan', 'Spicy']);
	assert.deepEqual(splitValues('Done %%was Doing%%'), ['Done']);
	assert.deepEqual(splitValues('a \\| b'), ['a | b']);
	assert.deepEqual(splitValues(''), []);
});

test('a value on the list takes its color, and one that isn\'t draws gray', () => {
	const list = readSelect('%%multiselect Meal, Snack (green)%%')!;
	assert.deepEqual(pillsOf(list, 'Snack, Dessert, Meal'), [
		{ text: 'Snack', color: green },
		{ text: 'Dessert', color: null },
		{ text: 'Meal', color: red },
	]);
	assert.deepEqual(pillsOf(list, 'meal'), [{ text: 'meal', color: null }]);
});

test('a color is one of Obsidian\'s eight, a name CSS knows, or a hex value', () => {
	assert.equal(colorOf('Green'), green);
	assert.equal(colorOf('rebeccapurple'), 'rebeccapurple');
	assert.equal(colorOf('#12345678'), '#12345678');
	assert.equal(colorOf('#12345'), null);
	assert.equal(colorOf('old'), null);
});

/**
 * Invented sizes: every character 10 px wide, a pill 16 px wider than its text, 6 px between pills and 8 between lines of
 * them, lines 20 px tall, and cells 20 px wider than their text.
 */
const metrics = {
	fonts: { pill: 'pill' },
	extra: { pill: 16 },
	pillGap: 6,
	pillLineGap: 8,
	lineHeight: 20,
	padY: 10,
	border: 1,
	side: { first: 20, middle: 20, last: 20, only: 20 },
} as Metrics;
const measure = (_font: string, text: string) => text.length * 10;

test('a select cell measures each value as a pill, which never breaks inside, with the gap between pills', () => {
	const words = measurePills(['Meal', 'Snack', 'Vegan'], metrics, measure);
	assert.equal(words.min, 50 + 16);
	assert.equal(words.max, 56 + 6 + 66 + 6 + 66);
	assert.equal(linesAt(words, words.max), 1);
	assert.equal(linesAt(words, 56 + 6 + 66), 2);
	assert.equal(linesAt(words, 66), 3);
	assert.deepEqual(measurePills([], metrics, measure), { runs: [NaN], keep: false, embed: false, min: 0, max: 0, gap: 8, exact: true });
	// Pills wrap the moment they're wider than the room, as a flex box does; text gets half a pixel.
	assert.equal(linesAt(words, words.max - 0.25), 2);
	assert.equal(linesAt({ ...words, exact: false }, words.max - 0.25), 1);
});

test('a row holding lines of pills is as tall as the lines with the room between them, and text lines take none', () => {
	const pills = measurePills(['Meal', 'Snack', 'Vegan'], metrics, measure);
	const text: Words = { runs: [40, 0, NaN], keep: false, embed: false, min: 40, max: 40 };
	assert.equal(rowHeight([text, pills], [100, 66 + 20], metrics, false), 3 * 20 + 2 * 8 + 10 + 1);
	assert.equal(rowHeight([text, pills], [100, 1000], metrics, false), 20 + 10 + 1);
	const tall: Words = { runs: [40, 0, NaN, 40, 0, NaN, 40, 0, NaN, 40, 0, NaN], keep: false, embed: false, min: 40, max: 40 };
	assert.equal(rowHeight([tall, pills], [100, 66 + 20], metrics, false), 4 * 20 + 10 + 1);
});

test('the renderer gets a select column\'s body cells empty, and its header as it is', () => {
	const markdown = markdownOf('| Task | Status %%select A%% |', ['| Pot | A |'], 2, [null, null], [false, true]);
	assert.equal(markdown, '| Task | Status %%select A%% |\n| - | - |\n| Pot |  |');
});
