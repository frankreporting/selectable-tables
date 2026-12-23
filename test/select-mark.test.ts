import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Text } from '@codemirror/state';
import { boundsOf } from '../src/editor/decide';
import { keptMarks, markedCells, readFreeze, withFreeze, withKeptMarks, withoutMark } from '../src/editor/freeze-mark';
import { freezeChanges } from '../src/editor/freeze-write';
import { columnMarkText, hasColumnMark, HIDDEN } from '../src/editor/header-marks';
import { afterPick, choicesOf, colorOf, pillsOf, readSelect, selectsOf, splitValues, typedValue, withValue, withValues } from '../src/editor/select-mark';
import { linesAt, measurePills, type Metrics, rowHeight, type Words } from '../src/own-table/estimate';
import { markdownOf } from '../src/own-table/shape';
import { editCells } from '../src/own-table/table-edits';

const red = 'var(--color-red)';
const orange = 'var(--color-orange)';
const yellow = 'var(--color-yellow)';
const green = 'var(--color-green)';

test('a column\'s select setting gives its kind and its values, split on commas and trimmed', () => {
	assert.deepEqual(readSelect('Status <!-- column: select To Do, In Progress ,Done -->'), {
		kind: 'select',
		values: [
			{ value: 'To Do', color: red },
			{ value: 'In Progress', color: orange },
			{ value: 'Done', color: yellow },
		],
	});
	assert.equal(readSelect('Tags <!-- column: multiselect Meal, Snack -->')?.kind, 'multiselect');
	assert.equal(readSelect('<!--column:SELECT A--> Status')?.values[0]?.value, 'A');
	assert.equal(readSelect('Status %%column: select A, B%%'), null, 'a label in Obsidian\'s own comment isn\'t read');
});

test('the select setting is one of a column\'s settings, split by semicolons', () => {
	assert.deepEqual(readSelect('Status <!-- column: width 100; select A, B (green) -->')?.values, [
		{ value: 'A', color: red },
		{ value: 'B', color: green },
	]);
	assert.equal(readSelect('Status <!-- column: width 100 -->'), null);
	assert.equal(readSelect('Status <!-- column: select A; multiselect B -->')?.kind, 'select', 'the first counts');
});

test('a value takes the color in parentheses after it: one of Obsidian\'s eight, a CSS name or a hex value', () => {
	const list = readSelect('Status <!-- column: select To Do (blue), Doing (Teal), Done (#3B82F6), Later (#abc) -->');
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
		readSelect('<!-- column: select Done (old), (green), Draft (v2) (red) -->')?.values.map((each) => [each.value, each.color]),
		[
			['Done (old)', red],
			['(green)', orange],
			['Draft (v2)', red],
		],
	);
});

test('values without a color take Obsidian\'s colors by their place in the list, round again after eight', () => {
	const list = readSelect('<!-- column: select a, b (pink), c, d, e, f, g, h, i -->');
	assert.deepEqual(
		list?.values.map((each) => each.color),
		[red, 'var(--color-pink)', yellow, green, 'var(--color-cyan)', 'var(--color-blue)', 'var(--color-purple)', 'var(--color-pink)', red],
	);
});

test('a value written twice counts once, and an empty list is still a select column', () => {
	assert.deepEqual(readSelect('<!-- column: select A, B, A -->')?.values.map((each) => each.value), ['A', 'B']);
	assert.deepEqual(readSelect('Status <!-- column: select -->'), { kind: 'select', values: [] });
	assert.deepEqual(readSelect('Status <!-- column: select , , -->'), { kind: 'select', values: [] });
});

test('only a column\'s select setting outside code makes a column a list', () => {
	assert.equal(readSelect('Status'), null);
	assert.equal(readSelect('Status <!-- column: selection A -->'), null);
	assert.equal(readSelect('Status <!-- note select A -->'), null);
	assert.equal(readSelect('Status <!-- table: select A -->'), null, 'the table\'s settings aren\'t a column\'s');
	assert.equal(readSelect('Status %%select A, B%%'), null, 'the form before labels isn\'t read');
	assert.equal(readSelect('`<!-- column: select A, B -->`'), null);
	assert.equal(hasColumnMark('Name `<!-- column: select A -->`'), false);
	assert.equal(hasColumnMark('Name <!-- column: multiselect A -->'), true);
	assert.equal(hasColumnMark('Name <!-- column: width 100 -->'), true);
});

test('each column\'s list comes from its own header cell', () => {
	const selects = selectsOf('| Task | Status <!-- column: select To Do, Done --> | Tags <!-- column: multiselect A, B --> |', 4);
	assert.equal(selects.length, 4);
	assert.equal(selects[0], null);
	assert.equal(selects[1]?.kind, 'select');
	assert.equal(selects[2]?.kind, 'multiselect');
	assert.equal(selects[3], null);
	assert.equal(selectsOf('| A \\| B <!-- column: select X --> | C |', 2)[0]?.values[0]?.value, 'X');
});

test('the first header cell holds the table\'s settings and its column\'s, and each reads apart', () => {
	const header = '| <!-- table: freeze 2 rows, 1 column; width full --> Status <!-- column: select To Do, Done (green); width 100 --> | Notes |';
	assert.deepEqual(readFreeze(header), { rows: 2, columns: 1 });
	assert.deepEqual(selectsOf(header, 2)[0]?.values, [
		{ value: 'To Do', color: red },
		{ value: 'Done', color: green },
	]);
	assert.equal(readSelect('<!-- table: select A --> Status'), null);
	assert.deepEqual(readFreeze('| Status <!-- column: freeze 2 rows --> |'), { rows: 0, columns: 0 });
});

test('a header cell holding a column\'s settings drops the space beside them, as one holding the table\'s does', () => {
	assert.deepEqual(markedCells('| Task | Status <!-- column: select A --> | <!-- table: freeze 1 row --> Notes |'), [1, 2]);
});

test('freezing and unfreezing leave a column\'s settings as they were', () => {
	const select = '<!-- column: select To Do, Done (green); width 100 -->';
	assert.equal(withFreeze(`| Status ${select} | Notes |`, { rows: 1, columns: 0 }), `| <!-- table: freeze 1 row --> Status ${select} | Notes |`);
	assert.equal(withFreeze(`| <!-- table: freeze 1 row --> Status ${select} | Notes |`, { rows: 3, columns: 1 }), `| <!-- table: freeze 3 rows, 1 column --> Status ${select} | Notes |`);
	assert.equal(withFreeze(`| <!-- table: freeze 1 row --> Status ${select} | Notes |`, { rows: 0, columns: 0 }), `| Status ${select} | Notes |`);
	const rows = [`| Status ${select} | Notes |`, '| ------ | ----- |', '| Done   | Fine  |'];
	const doc = Text.of(rows);
	const written = freezeChanges(doc, { from: 0, to: doc.length }, { rows: 1, columns: 0 });
	assert.ok(written);
	const header = written.changes.find((change) => change.from === 0)?.insert ?? '';
	assert.equal(columnMarkText(header), select);
	assert.deepEqual(readFreeze(header), { rows: 1, columns: 0 });
});

test('copying a header cell keeps its column\'s settings and leaves out the table\'s', () => {
	assert.equal(withoutMark('<!-- table: freeze 1 row --> Status <!-- column: select A, B -->'), 'Status <!-- column: select A, B -->');
});

test('typing over or writing a header cell keeps the table\'s settings before the text and the column\'s after it', () => {
	const old = '<!-- table: freeze 1 row; width full --> Status <!-- column: select A, B (red); width 100 -->';
	assert.deepEqual(keptMarks(old), { before: '<!-- table: freeze 1 row; width full -->', after: '<!-- column: select A, B (red); width 100 -->' });
	assert.deepEqual(keptMarks('Status <!-- column: select A -->'), { before: '', after: '<!-- column: select A -->' });
	assert.deepEqual(keptMarks('Status'), { before: '', after: '' });
	assert.equal(withKeptMarks(old, 'State'), '<!-- table: freeze 1 row; width full --> State <!-- column: select A, B (red); width 100 -->');
	assert.equal(withKeptMarks(old, ''), '<!-- table: freeze 1 row; width full --> <!-- column: select A, B (red); width 100 -->');
	assert.equal(withKeptMarks('Status <!-- column: select A -->', 'Kind <!-- column: multiselect X, Y -->'), 'Kind <!-- column: multiselect X, Y -->');
	assert.equal(withKeptMarks('Status', 'State'), 'State');
});

test('settings typed loosely, or an old freeze mark, take the plugin\'s form when the cell is written', () => {
	assert.equal(withKeptMarks('%%freeze 2 1%% Name <!--column:select A, B-->', 'Kind'), '<!-- table: freeze 2 rows, 1 column --> Kind <!-- column: select A, B -->');
	assert.equal(columnMarkText('Name <!--column:select A;width 100-->'), '<!-- column: select A; width 100 -->');
	assert.equal(columnMarkText('Name <!-- column: select A--B -->'), '<!-- column: select A--B -->', 'written as an HTML comment even holding --, which shows it');
	assert.equal(columnMarkText('Name'), null);
});

test('clearing or pasting over a range of header cells keeps their column\'s settings', () => {
	const lines = ['| Task | Status <!-- column: select To Do, Done --> |', '| ---- | ----------------------------------------- |', '| Pot  | Done                                      |'];
	const cleared = editCells(lines, { kind: 'clear', bounds: boundsOf({ row: 0, column: 0 }, { row: 1, column: 1 }) });
	assert.ok(cleared?.lines);
	assert.equal(selectsOf(cleared.lines[0]!, 2)[1]?.values.length, 2);
	assert.equal(selectsOf(cleared.lines[0]!, 2)[0], null);
	const pasted = editCells(lines, { kind: 'paste', at: { row: 0, column: 1 }, rows: [['State']], alignment: [null] });
	assert.ok(pasted?.lines);
	assert.match(pasted.lines[0]!, /\| State <!-- column: select To Do, Done --> +\|$/);
});

test('a cell\'s values are its text split on commas, with comments and empty parts left out', () => {
	assert.deepEqual(splitValues(' Vegan,Spicy , '), ['Vegan', 'Spicy']);
	assert.deepEqual(splitValues('Done %%was Doing%%'), ['Done']);
	assert.deepEqual(splitValues('Done <!-- was Doing -->, Later'), ['Done', 'Later']);
	assert.deepEqual(splitValues('Done <!-- a--b -->'), ['Done <!-- a--b -->'], 'not a comment, so it shows');
	assert.deepEqual(splitValues('a \\| b'), ['a | b']);
	assert.deepEqual(splitValues(''), []);
});

test('a value on the list takes its color, and one that isn\'t draws gray', () => {
	const list = readSelect('<!-- column: multiselect Meal, Snack (green) -->')!;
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
	// Pills wrap the moment they're wider than the room, as a flex box does; text gets a tenth of a pixel.
	assert.equal(linesAt(words, words.max - 0.25), 2);
	assert.equal(linesAt({ ...words, exact: false }, words.max - 0.05), 1);
	assert.equal(linesAt({ ...words, exact: false }, words.max - 0.25), 2);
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
	const markdown = markdownOf('| Task | Status <!-- column: select A --> |', ['| Pot | A |'], 2, [null, null], [false, true]);
	assert.equal(markdown, '| Task | Status <!-- column: select A --> |\n| - | - |\n| Pot |  |');
});

// Picking a value (BMT-208) ----------------------------------------------------------------------------------------------

test('in a list, an escaped dash is a dash, and in a cell it stays as written', () => {
	assert.deepEqual(readSelect('<!-- column: select A\\-\\-B, C (green) -->')?.values, [
		{ value: 'A--B', color: red },
		{ value: 'C', color: green },
	]);
	assert.deepEqual(splitValues('A\\-B'), ['A\\-B']);
});

test('typed text becomes a value: trimmed, commas and semicolons as spaces, pipes and double dashes escaped', () => {
	assert.deepEqual(typedValue('  Picnic '), { value: 'Picnic', written: 'Picnic' });
	assert.deepEqual(typedValue('On hold; later, maybe'), { value: 'On hold later maybe', written: 'On hold later maybe' });
	assert.deepEqual(typedValue('To-do'), { value: 'To-do', written: 'To-do' });
	assert.deepEqual(typedValue('A--B-C'), { value: 'A--B-C', written: 'A\\-\\-B\\-C' });
	assert.deepEqual(typedValue('A|B'), { value: 'A|B', written: 'A\\|B' });
	assert.deepEqual(typedValue('Later (green)'), { value: 'Later', written: 'Later (green)' });
	assert.deepEqual(typedValue('Done (old)'), { value: 'Done (old)', written: 'Done (old)' });
	for (const text of ['', '  ', ',', ';;', '%%draft%%', '<!-- x -->']) assert.equal(typedValue(text), null, text);
});

test('a value is added at the end of its column\'s list, and everything else in the comment stays', () => {
	const add = (cell: string, text: string) => withValue(cell, typedValue(text)!);
	assert.equal(add('Status <!-- column: select To Do, Done (green) -->', 'Later'), 'Status <!-- column: select To Do, Done (green), Later -->');
	assert.equal(add('Tags <!-- column: multiselect Meal; width 100 -->', 'Picnic'), 'Tags <!-- column: multiselect Meal, Picnic; width 100 -->');
	assert.equal(add('<!-- table: freeze 1 row --> Tags <!-- column: width 100; select A --> x', 'B'), '<!-- table: freeze 1 row --> Tags <!-- column: width 100; select A, B --> x');
	assert.equal(add('Status <!-- column: select -->', 'Later'), 'Status <!-- column: select Later -->');
	assert.equal(add('Status <!--column:SELECT A, -->', 'B'), 'Status <!-- column: SELECT A, B -->');
	assert.equal(add('Status <!-- column: select A -->', 'Later (green)'), 'Status <!-- column: select A, Later (green) -->');
	assert.equal(add('Status <!-- column: width 100 -->', 'Later'), null);
	assert.equal(add('Status', 'Later'), null);
});

test('a value holding two dashes keeps the list\'s comment hidden, and reads back as typed', () => {
	for (const text of ['A--B', '---', '--', 'x -->', '<!-- x', 'a - b -- c']) {
		const cell = withValue('Status <!-- column: select To Do -->', typedValue(text)!)!;
		assert.ok(hasColumnMark(cell), cell);
		assert.equal(cell.replace(HIDDEN, ''), 'Status ', cell);
		assert.deepEqual(readSelect(cell)?.values.map((each) => each.value), ['To Do', text], cell);
	}
});

test('a value that wouldn\'t read back from the header cell isn\'t added', () => {
	// The backtick in the name would pair with the value's and make the comment's start code.
	assert.equal(withValue('Sta`tus <!-- column: select A -->', typedValue('b`')!), null);
});

test('a cell\'s new values are written with commas, and a comment in it stays', () => {
	assert.equal(withValues('Meal', ['Meal', 'Spicy']), 'Meal, Spicy');
	assert.equal(withValues('Meal, <!-- ask, Ana --> Vegan', ['Meal']), 'Meal <!-- ask, Ana -->');
	assert.equal(withValues('Meal', []), '');
	assert.equal(withValues('', ['Meal']), 'Meal');
});

const status = 'Status <!-- column: select To Do, In Progress, Done (green) -->';
const tags = 'Tags <!-- column: multiselect Meal, Snack, Spicy -->';
const names = (choices: ReturnType<typeof choicesOf>) => choices.items.map(({ value, header }) => (header === null ? value : `+${value}`));

test('a list opens with every value, the cell\'s on, and Enter on it changes nothing', () => {
	const open = choicesOf(status, ['In Progress'], '');
	assert.deepEqual(names(open), ['To Do', 'In Progress', 'Done']);
	assert.deepEqual(open.items.map(({ on }) => on), [false, true, false]);
	assert.equal(open.at, 1);
	assert.equal(choicesOf(status, [], '').at, 0);
	assert.equal(choicesOf(status, ['Blocked'], '').at, 0);
	assert.equal(choicesOf(tags, ['Meal'], ' ').at, -1, 'a multi-select list has nothing to pick until an arrow key');
	assert.deepEqual(choicesOf('<!-- column: select -->', [], ''), { items: [], at: -1 });
});

test('typing keeps the values holding the text, and adds it last when the list has no such value', () => {
	assert.deepEqual(names(choicesOf(status, [], 'pro')), ['In Progress', '+pro']);
	assert.equal(choicesOf(status, [], 'pro').at, 0);
	assert.deepEqual(names(choicesOf(status, [], 'done')), ['Done']);
	assert.deepEqual(names(choicesOf(tags, [], 'Picnic')), ['+Picnic']);
	assert.equal(choicesOf(tags, [], 'Picnic (red)').items[0]?.header, 'Tags <!-- column: multiselect Meal, Snack, Spicy, Picnic (red) -->');
	assert.deepEqual(choicesOf(tags, [], '%%x%%'), { items: [], at: -1 });
	// The value typed in full is the one Enter picks, wherever it is in the list.
	const near = '<!-- column: select Not done, Done -->';
	assert.equal(choicesOf(near, [], 'done').at, 1);
	assert.equal(choicesOf(status, [], 'Done (red)').items.some(({ header }) => header !== null), false, 'on the list already, whatever its color');
});

test('a pick replaces a single-select cell\'s value, and turns a multi-select one on or off', () => {
	const pick = (header: string, values: string[], typed: string, at = 0) => afterPick(readSelect(header)!.kind, values, choicesOf(header, values, typed).items[at]!);
	assert.deepEqual(pick(status, ['To Do'], '', 2), ['Done']);
	assert.deepEqual(pick(status, ['To Do', 'Done'], '', 0), ['To Do']);
	assert.deepEqual(pick(tags, ['Meal'], 'spi'), ['Meal', 'Spicy']);
	assert.deepEqual(pick(tags, ['Meal', 'Dessert', 'Spicy'], 'spi'), ['Meal', 'Dessert']);
	assert.deepEqual(pick(tags, ['Meal'], 'Picnic'), ['Meal', 'Picnic']);
	assert.deepEqual(pick(tags, ['Dessert'], 'Dessert'), ['Dessert'], 'a gray value added to the list stays in its cell');
});
