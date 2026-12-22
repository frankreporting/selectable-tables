import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type EditedValue, type ListEdit, MOST_VALUES, newValue, problemWith, startEdit, withEdit } from '../src/own-table/select-edit';
import { readSelect } from '../src/editor/select-mark';
import { linesWrittenByObsidian, rowCells } from '../src/editor/table-text';

const value = (was: string | null, name = was ?? '', color = 'red', own = false): EditedValue => ({ was, value: name, color, own });
const cells = (lines: readonly string[], column: number) => lines.filter((_, index) => index !== 1).map((line) => rowCells(line)[column]);

const TASKS = [
	'| Task | Status <!-- column: select To Do, In Progress, Done (green); width 100 --> |',
	'| --- | --- |',
	'| Fern | Done |',
	'| Trays | In Progress |',
	'| Latch | To Do |',
	'| Shears | To Do %%later%% |',
	'| Jars | Todo |',
];
const ROOMS = ['| Room    | Floor  |', '| ------- | ------ |', '| Kitchen | Ground |', '| Study   | First  |', '| Hall    | Ground |'];

/** An edit of the list in Tasks, changed as the window would change it. */
function edited(change: (edit: ListEdit) => void, lines = TASKS, column = 1): string[] {
	const { edit } = startEdit(lines, column);
	change(edit);
	const next = withEdit(lines, column, edit);
	assert.ok(next, 'the list can be written');
	return next;
}

test('a new list starts with the column\'s values, in the order they come, each with a color', () => {
	assert.deepEqual(startEdit(ROOMS, 1), { edit: { kind: 'select', values: [value('Ground'), value('First', 'First', 'orange')] }, left: 0 });
	const tags = startEdit(['| Tags |', '| --- |', '| Vegan, Spicy |', '| |', '| Meal, Vegan |'], 0).edit;
	assert.equal(tags.kind, 'multiselect', 'a cell holding several makes it multi-select');
	assert.deepEqual(tags.values.map((each) => each.value), ['Vegan', 'Spicy', 'Meal']);
});

test('a column of text starts with its first values, and says how many are left', () => {
	const lines = ['| Notes |', '| --- |', ...Array.from({ length: MOST_VALUES + 7 }, (_, index) => `| Note ${index} |`)];
	const { edit, left } = startEdit(lines, 0);
	assert.equal(edit.values.length, MOST_VALUES);
	assert.equal(left, 7);
});

test('a select column starts with its list, not its cells', () => {
	assert.deepEqual(startEdit(TASKS, 1).edit, {
		kind: 'select',
		values: [value('To Do'), value('In Progress', 'In Progress', 'orange'), value('Done', 'Done', 'green', true)],
	});
});

test('a new list goes after the header\'s name, and a table Obsidian wrote is padded again', () => {
	const next = edited((edit) => (edit.kind = 'multiselect'), ROOMS, 0);
	assert.equal(rowCells(next[0]!)[0], 'Room <!-- column: multiselect Kitchen, Study, Hall -->');
	assert.ok(linesWrittenByObsidian(next));
	assert.deepEqual(cells(next, 0).slice(1), ['Kitchen', 'Study', 'Hall']);
	const loose = edited(() => {}, ['|Room|Floor|', '|---|---|', '|Hall|Ground|'], 0);
	assert.deepEqual(loose.slice(1), ['|---|---|', '|Hall|Ground|'], 'a table spaced by hand keeps its spacing');
});

test('a list left as it was changes nothing', () => {
	assert.deepEqual(edited(() => {}), TASKS);
});

test('renaming rewrites the cells that hold the value, their comments kept, and no others', () => {
	const next = edited((edit) => (edit.values[0]!.value = 'Not started'));
	assert.equal(rowCells(next[0]!)[1], 'Status <!-- column: select Not started, In Progress, Done (green); width 100 -->');
	assert.deepEqual(cells(next, 1).slice(1), ['Done', 'In Progress', 'Not started', 'Not started %%later%%', 'Todo']);
});

test('names swapped between two values swap in the cells, and a cell holds a value once', () => {
	const swapped = edited((edit) => {
		edit.values[0]!.value = 'Done';
		edit.values[2]!.value = 'To Do';
	});
	assert.deepEqual(cells(swapped, 1).slice(1), ['To Do', 'In Progress', 'Done', 'Done %%later%%', 'Todo']);
	const tags = ['| Tags <!-- column: multiselect Meal, Snack --> |', '| --- |', '| Meal, Snack |'];
	const merged = edited((edit) => {
		edit.values.pop();
		edit.values[0]!.value = 'Snack';
	}, tags, 0);
	assert.deepEqual(cells(merged, 0), ['Tags <!-- column: multiselect Snack -->', 'Snack']);
});

test('removing or moving a value leaves the cells, and every other value\'s color, as they were', () => {
	const removed = edited((edit) => edit.values.shift());
	assert.equal(rowCells(removed[0]!)[1], 'Status <!-- column: select In Progress (orange), Done (green); width 100 -->');
	assert.deepEqual(removed.slice(1), TASKS.slice(1));
	const moved = edited((edit) => {
		const done = edit.values.pop()!;
		edit.values.unshift({ ...done, color: 'purple', own: true });
	});
	assert.equal(rowCells(moved[0]!)[1], 'Status <!-- column: select Done (purple), To Do (red), In Progress (orange); width 100 -->');
});

test('removing the list keeps the cells, the table\'s settings and the column\'s others', () => {
	assert.equal(rowCells(withEdit(TASKS, 1, null)![0]!)[1], 'Status <!-- column: width 100 -->');
	const first = ['| <!-- table: freeze 1 row --> Name <!-- column: select A --> |', '| --- |', '| A |'];
	assert.deepEqual(withEdit(first, 0, null)!.slice(1), ['| --- |', '| A |']);
	assert.equal(rowCells(withEdit(first, 0, null)![0]!)[0], '<!-- table: freeze 1 row --> Name');
	const twice = ['| A <!-- column: select B --> <!-- column: select C --> |', '| --- |'];
	assert.equal(rowCells(withEdit(twice, 0, null)![0]!)[0], 'A');
});

test('values with pipes, dashes and parentheses are written so they read back', () => {
	for (const name of ['A--B', 'a|b', 'Shirt (red)', 'Done (old)', '-', '-->', 'C++', '`x`', '<b>', 'x-', '#tag', '[[Note]]', '日本']) {
		const next = edited((edit) => (edit.values[0]!.value = name));
		assert.equal(readSelect(rowCells(next[0]!)[1]!)?.values[0]?.value, name, name);
		assert.equal(startEdit(next, 1).edit.values[0]!.value, name, name);
		const again = withEdit(next, 1, startEdit(next, 1).edit);
		assert.deepEqual(again, next, `${name}: opened again and saved, nothing changes`);
	}
});

test('what a value can\'t hold is said', () => {
	const problem = (...values: EditedValue[]) => problemWith(values, values.length - 1);
	assert.equal(problem(value('A')), null);
	assert.equal(problem(value(null)), null, 'an added value left empty is dropped');
	assert.equal(problem(value('A', ' ')), 'empty');
	assert.equal(problem(value(null, 'a, b')), 'comma');
	assert.equal(problem(value(null, 'a; b')), 'semicolon');
	assert.equal(problem(value('A'), value(null, ' A ')), 'twice');
	assert.equal(problem(value(null, 'A', 'reddish')), 'color');
	assert.equal(problem(value(null, 'A', '#3B82F6')), null);
	for (const text of ['%%hidden%%', 'half %%', '<!-- x -->', '\\-']) assert.equal(problem(value(null, text)), 'text', text);
});

test('an added value takes its place\'s color, or one no other has', () => {
	assert.equal(newValue([value('A')]).color, 'orange');
	assert.equal(newValue([value('A', 'A', 'orange')]).color, 'red');
});

test('an empty list, and values left empty, can be written', () => {
	const next = withEdit(ROOMS, 0, { kind: 'select', values: [value(null)] })!;
	assert.equal(rowCells(next[0]!)[0], 'Room <!-- column: select -->');
	assert.deepEqual(readSelect(rowCells(next[0]!)[0]!), { kind: 'select', values: [] });
});

test('a header that can\'t take the list is refused', () => {
	const edit: ListEdit = { kind: 'select', values: [value('A')] };
	assert.equal(withEdit(['| A |', '| --- | --- |', '| 1 | 2 |'], 1, edit), null, 'a cell the header lacks');
	assert.equal(withEdit(['A | B', '--- | ---', '1 | 2'], 0, edit)?.[0], 'A <!-- column: select A --> | B', 'a row with no pipe at its start takes it after the name');
	assert.equal(withEdit(['| A `code | B |', '| --- | --- |', '| 1 | 2 |'], 0, { kind: 'select', values: [value(null, 'x`y')] }), null, 'a code span would swallow the list');
});
