import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	defaultFreeze,
	freezeOf,
	freezeSetting,
	hasAnyMark,
	hasOwnFreeze,
	hasTableMark,
	markedCells,
	MAX_FROZEN_COLUMNS,
	readFreeze,
	setDefaultFreeze,
	tableMarkText,
	withFreeze,
	withoutMark,
} from '../src/editor/freeze-mark';

const nothing = { rows: 0, columns: 0 };
const freeze = (rows: number, columns: number) => ({ rows, columns });

test('a header row with no settings freezes nothing', () => {
	assert.deepEqual(readFreeze('| Name | Age |'), nothing);
});

test('the table\'s settings give its frozen rows and columns, in words', () => {
	assert.deepEqual(readFreeze('| <!-- table: freeze 2 rows, 1 column --> Name | Age |'), freeze(2, 1));
	assert.deepEqual(readFreeze('| <!-- table: freeze 1 row --> Name | Age |'), freeze(1, 0));
	assert.deepEqual(readFreeze('| <!-- table: freeze 3 columns --> Name | Age |'), freeze(0, 3));
});

test('a freeze reads loosely: either order, any spacing and capitals, "1 rows", and "and"', () => {
	for (const [setting, rows, columns] of [
		['freeze 1 column, 2 rows', 2, 1],
		['FREEZE 2 Rows,1 Column', 2, 1],
		['freeze 1 rows', 1, 0],
		['freeze 2 row', 2, 0],
		['freeze 2 rows and 1 column', 2, 1],
		['freeze  2rows ,  1col', 2, 1],
		['freeze 2 1', 2, 1],
	] as const) {
		assert.deepEqual(readFreeze(`| <!-- table: ${setting} --> Name |`), freeze(rows, columns), setting);
	}
	assert.deepEqual(readFreeze('| <!--table:freeze 2 rows--> Name |'), freeze(2, 0));
	assert.deepEqual(readFreeze('| <!--  Table :  freeze 2 rows  --> Name |'), freeze(2, 0));
});

test('labels typed in Obsidian\'s own comment aren\'t read: only HTML comments hold settings', () => {
	assert.deepEqual(readFreeze('| %%table: freeze 1 row, 1 column%% Name | Age |'), freeze(0, 0));
	assert.equal(hasOwnFreeze('| %% table : freeze 1 row %% Name | Age |'), false);
	assert.equal(hasAnyMark('Status %%column: select A, B%%'), false);
});

test('the old mark, numbers for rows then columns, is read for good', () => {
	assert.deepEqual(readFreeze('| %%freeze 2 1%% Name | Age |'), freeze(2, 1));
	assert.deepEqual(readFreeze('| %% freeze  2  1 %% Name |'), freeze(2, 1));
	assert.deepEqual(readFreeze('| %%freeze 0 3%% Name |'), freeze(0, 3));
	assert.deepEqual(readFreeze('| %%freeze 0 0%% Name | Age |'), nothing);
});

test('the table\'s settings are read from anywhere in the header row', () => {
	assert.deepEqual(readFreeze('| Name | Age <!-- table: freeze 1 row, 2 columns --> |'), freeze(1, 2));
	assert.deepEqual(readFreeze('| Name | Age | %%freeze 1 2%% |'), freeze(1, 2));
});

test('freeze none, or nothing in words, freezes nothing', () => {
	assert.deepEqual(readFreeze('| <!-- table: freeze none --> Name |'), nothing);
	assert.deepEqual(readFreeze('| <!-- table: freeze 0 rows --> Name |'), nothing);
});

test('columns past the limit are clamped when read', () => {
	assert.deepEqual(readFreeze('| <!-- table: freeze 1 row, 40 columns --> Name |'), freeze(1, MAX_FROZEN_COLUMNS));
	assert.deepEqual(readFreeze('| %%freeze 1 40%% Name |'), freeze(1, MAX_FROZEN_COLUMNS));
});

test('the first table mark counts, and its first freeze that reads', () => {
	assert.deepEqual(readFreeze('| <!-- table: freeze 1 row --> Name | <!-- table: freeze 4 rows --> Age |'), freeze(1, 0));
	assert.deepEqual(readFreeze('| %%freeze 1 1%% Name | <!-- table: freeze 4 rows --> Age |'), freeze(1, 1));
	assert.deepEqual(readFreeze('| <!-- table: width full; freeze 2 rows --> Name |'), freeze(2, 0));
	assert.deepEqual(readFreeze('| <!-- table: freeze lots; freeze 3 rows --> Name |'), freeze(3, 0));
});

test('a freeze among a column\'s settings isn\'t the table\'s', () => {
	assert.deepEqual(readFreeze('| Name <!-- column: freeze 2 rows --> | Age |'), nothing);
	assert.ok(!hasOwnFreeze('| Name <!-- column: freeze 2 rows --> | Age |'));
});

test('text that only looks like the settings freezes nothing', () => {
	for (const header of [
		'| freeze 2 1 | Age |',
		'| %%freeze 2%% Name |',
		'| %%freeze two one%% Name |',
		'| %%freezes 2 1%% Name |',
		'| %freeze 2 1% Name |',
		'| %%freeze 2 1 Name |',
		'| %%freeze 2 rows%% Name |',
		'| <!-- freeze 2 1 --> Name |',
		'| <!-- tables: freeze 2 rows --> Name |',
		'| <!-- table: freeze --> Name |',
		'| <!-- table: freeze lots --> Name |',
		'| <!-- table: freeze 2 rows, 3 rows --> Name |',
		'| <!-- table: freeze 2 rows, 1 column, 9 --> Name |',
		'| <!-- table: freezes 2 rows --> Name |',
		'| <!-- table freeze 2 rows --> Name |',
		'| <!-- table: freeze 2 rows Name |',
	]) {
		assert.deepEqual(readFreeze(header), nothing, header);
	}
});

test('settings shown as code are text, not a comment, so a table can document them', () => {
	assert.deepEqual(readFreeze('| `<!-- table: freeze 2 rows -->` | What it does |'), nothing);
	assert.deepEqual(readFreeze('| `%%freeze 2 1%%` | What it does |'), nothing);
	assert.deepEqual(readFreeze('| ``%%freeze 2 1%%`` | What it does |'), nothing);
	assert.deepEqual(readFreeze('| `%%freeze 2 1%%` | <!-- table: freeze 1 row --> Name |'), freeze(1, 0));
	assert.deepEqual(readFreeze('| <!-- table: freeze 1 row; note `x` --> Name |'), freeze(1, 0), 'a comment that starts first is a comment');
});

test('a freeze is written in words, the way it reads back', () => {
	assert.equal(freezeSetting(freeze(2, 1)), 'freeze 2 rows, 1 column');
	assert.equal(freezeSetting(freeze(1, 0)), 'freeze 1 row');
	assert.equal(freezeSetting(freeze(0, 3)), 'freeze 3 columns');
	assert.equal(freezeSetting(nothing), 'freeze none');
	for (const each of [freeze(2, 1), freeze(1, 0), freeze(0, 3), freeze(5, 9)]) {
		assert.deepEqual(readFreeze(`| <!-- table: ${freezeSetting(each)} --> Name |`), each);
	}
});

test('a header row knows it has a freeze of its own, even one of nothing, and not one shown as code', () => {
	assert.ok(hasOwnFreeze('| <!-- table: freeze none --> Name |'));
	assert.ok(hasOwnFreeze('| %%freeze 0 0%% Name |'));
	assert.ok(hasOwnFreeze('| Name | <!-- table: freeze 1 row, 1 column --> |'));
	assert.ok(!hasOwnFreeze('| Name | Age |'));
	assert.ok(!hasOwnFreeze('| `%%freeze 1 1%%` | Age |'));
	assert.ok(!hasOwnFreeze('| <!-- table: width full --> Name |'), 'other settings are no freeze');
	assert.ok(hasTableMark('<!-- table: width full --> Name'));
	assert.ok(!hasTableMark('Name <!-- column: select A -->'));
});

test('new settings go at the start of the first cell\'s text', () => {
	assert.equal(withFreeze('| Name | Age |', freeze(2, 1)), '| <!-- table: freeze 2 rows, 1 column --> Name | Age |');
	assert.equal(withFreeze('|Name|Age|', freeze(2, 1)), '| <!-- table: freeze 2 rows, 1 column --> Name|Age|');
	assert.equal(withFreeze('  | Name | Age |', freeze(1, 0)), '  | <!-- table: freeze 1 row --> Name | Age |');
});

test('in an empty first cell, the settings keep a space before them', () => {
	assert.equal(withFreeze('|      | Age |', freeze(1, 1)), '| <!-- table: freeze 1 row, 1 column -->     | Age |');
	assert.equal(withFreeze('|| Age |', freeze(1, 1)), '| <!-- table: freeze 1 row, 1 column --> | Age |');
});

test('a row with no leading pipe takes them after the first cell\'s text: a line starting with <!-- is a comment', () => {
	assert.equal(withFreeze('Name | Age', freeze(2, 1)), 'Name <!-- table: freeze 2 rows, 1 column --> | Age');
	assert.equal(withFreeze('a \\| b | Age', freeze(2, 1)), 'a \\| b <!-- table: freeze 2 rows, 1 column --> | Age');
});

test('an escaped pipe stays inside the first cell', () => {
	assert.equal(withFreeze('| a \\| b | Age |', freeze(1, 1)), '| <!-- table: freeze 1 row, 1 column --> a \\| b | Age |');
});

test('the table\'s settings in the first cell are written over where they are, just their own text', () => {
	assert.equal(withFreeze('| <!-- table: freeze 2 rows --> Name | Age |', freeze(3, 1)), '| <!-- table: freeze 3 rows, 1 column --> Name | Age |');
	assert.equal(withFreeze('| Na<!-- table: freeze 2 rows -->me | Age |', freeze(3, 0)), '| Na<!-- table: freeze 3 rows -->me | Age |');
	assert.equal(withFreeze('| Name <!-- table: freeze 1 row -->| Age |', freeze(2, 0)), '| Name <!-- table: freeze 2 rows -->| Age |');
	assert.equal(withFreeze('Name <!-- table: freeze 1 row --> | Age', freeze(2, 0)), 'Name <!-- table: freeze 2 rows --> | Age');
});

test('an old mark takes the new form when the freeze is written', () => {
	assert.equal(withFreeze('| %%freeze 2 1%% Name | Age |', freeze(3, 1)), '| <!-- table: freeze 3 rows, 1 column --> Name | Age |');
	assert.equal(withFreeze('| %% freeze  2  1 %%Name | Age |', freeze(1, 1)), '| <!-- table: freeze 1 row, 1 column -->Name | Age |');
});

test('settings in another cell move to the first, where the table\'s settings are written', () => {
	assert.equal(withFreeze('| Name | Age %%freeze 2 1%% |', freeze(3, 1)), '| <!-- table: freeze 3 rows, 1 column --> Name | Age |');
	assert.equal(withFreeze('| Name | <!-- table: freeze 1 row; width full --> Age |', freeze(2, 0)), '| <!-- table: freeze 2 rows; width full --> Name | Age |');
});

test('a second table mark goes, so the one written is the one that counts', () => {
	assert.equal(withFreeze('| %%freeze 1 1%% Name | <!-- table: freeze 4 rows --> Age |', freeze(2, 2)), '| <!-- table: freeze 2 rows, 2 columns --> Name | Age |');
});

test('the table\'s other settings stay as written, the freeze in place of the first freeze, or first', () => {
	assert.equal(withFreeze('| <!-- table: width full --> Name |', freeze(1, 0)), '| <!-- table: freeze 1 row; width full --> Name |');
	assert.equal(withFreeze('| <!-- table: width FULL; freeze 1 row --> Name |', freeze(2, 0)), '| <!-- table: width FULL; freeze 2 rows --> Name |');
	assert.equal(withFreeze('| <!-- table: freeze lots; x; freeze 1 row --> Name |', freeze(2, 0)), '| <!-- table: freeze 2 rows; x --> Name |');
});

test('freezing nothing takes the freeze out, and the settings with it when nothing else is in them', () => {
	assert.equal(withFreeze('| <!-- table: freeze 2 rows, 1 column --> Name | Age |', nothing), '| Name | Age |');
	assert.equal(withFreeze('| %%freeze 2 1%% Name | Age |', nothing), '| Name | Age |');
	assert.equal(withFreeze('| Name <!-- table: freeze 1 row --> | Age |', nothing), '| Name | Age |');
	assert.equal(withFreeze('| Name <!-- table: freeze 1 row -->| Age |', nothing), '| Name| Age |');
	assert.equal(withFreeze('| <!-- table: freeze 1 row --> | Age |', nothing), '| | Age |');
	assert.equal(withFreeze('| %%freeze 1 1%% Name | <!-- table: freeze 4 rows --> Age |', nothing), '| Name | Age |');
	assert.equal(withFreeze('| Name | Age |', nothing), '| Name | Age |');
	assert.equal(withFreeze('| <!-- table: freeze 1 row; width full --> Name |', nothing), '| <!-- table: width full --> Name |');
});

test('freezing nothing with keep writes freeze none, over a freeze or where new settings go', () => {
	assert.equal(withFreeze('| %%freeze 2 1%% Name | Bed |', nothing, true), '| <!-- table: freeze none --> Name | Bed |');
	assert.equal(withFreeze('| Name | Bed |', nothing, true), '| <!-- table: freeze none --> Name | Bed |');
	assert.equal(withFreeze('| <!-- table: freeze 1 row; width full --> Name |', nothing, true), '| <!-- table: freeze none; width full --> Name |');
});

test('a column\'s settings stay as they were', () => {
	const column = '<!-- column: select To Do, Done (green) -->';
	assert.equal(withFreeze(`| Status ${column} | Age |`, freeze(1, 0)), `| <!-- table: freeze 1 row --> Status ${column} | Age |`);
	assert.equal(withFreeze(`| <!-- table: freeze 1 row --> Status ${column} | Age |`, nothing), `| Status ${column} | Age |`);
});

test('settings shown as code are left as they are', () => {
	assert.equal(withFreeze('| `%%freeze 2 1%%` | Age |', freeze(1, 0)), '| <!-- table: freeze 1 row --> `%%freeze 2 1%%` | Age |');
	assert.equal(withFreeze('| `%%freeze 2 1%%` | Age |', nothing), '| `%%freeze 2 1%%` | Age |');
});

test('the table\'s settings are carried in the plugin\'s form: an old mark in words, others as written', () => {
	assert.equal(tableMarkText('%%freeze 2 1%% Name'), '<!-- table: freeze 2 rows, 1 column -->');
	assert.equal(tableMarkText('%%freeze 0 0%% Name'), '<!-- table: freeze none -->');
	assert.equal(tableMarkText('%%table: freeze 1 row%% Name'), null);
	assert.equal(tableMarkText('<!--table:FREEZE 2 Rows;width full--> Name'), '<!-- table: freeze 2 rows; width full -->');
	assert.equal(tableMarkText('Name <!-- column: width 100 -->'), null);
	assert.equal(tableMarkText('<!--table: note a--b--> Name'), '<!-- table: note a--b -->', 'written as an HTML comment even holding --, which shows it');
});

test('a cell copied without the table\'s settings keeps the rest of its text, its column\'s settings too', () => {
	assert.equal(withoutMark('<!-- table: freeze 2 rows --> Name'), 'Name');
	assert.equal(withoutMark('%%freeze 2 1%% Name'), 'Name');
	assert.equal(withoutMark('Na <!-- table: freeze 1 row --> me'), 'Na me');
	assert.equal(withoutMark('<!-- table: freeze 1 row -->'), '');
	assert.equal(withoutMark('<!-- table: freeze 1 row --> Name <!-- column: width 100 -->'), 'Name <!-- column: width 100 -->');
	assert.equal(withoutMark('`%%freeze 2 1%%` shows the mark'), '`%%freeze 2 1%%` shows the mark');
	assert.equal(withoutMark('Name <!-- a note -->'), 'Name <!-- a note -->');
	assert.equal(withoutMark('Name'), 'Name');
});

test('the cells holding settings are found by column, wherever they sit in them', () => {
	assert.deepEqual(markedCells('| <!-- table: freeze 2 rows --> Name | Age |'), [0]);
	assert.deepEqual(markedCells('| %%freeze 2 1%% Name | Age |'), [0]);
	assert.deepEqual(markedCells('| Name | Age <!-- column: width 100 --> |'), [1]);
	assert.deepEqual(markedCells('| Name | Ag<!-- table: freeze 1 row -->e | Bed |'), [1]);
	assert.deepEqual(markedCells('| <!-- table: freeze none --> Name | Age |'), [0], 'settings that freeze nothing still leave their space');
	assert.deepEqual(markedCells('| <!-- table: freeze 1 row --> **Name** | #tag | Age |'), [0]);
	assert.deepEqual(markedCells('| <!-- table: freeze 1 row --> Name | Age | Bed <!-- column: select A --> |'), [0, 2]);
});

test('no cell holds settings in a header without any, or with them only in code, or in a comment without a label', () => {
	assert.deepEqual(markedCells('| Name | Age |'), []);
	assert.deepEqual(markedCells('| `%%freeze 2 1%%` | Age |'), []);
	assert.deepEqual(markedCells('| Name <!-- a note --> | Age %%another%% |'), []);
	assert.deepEqual(markedCells('| `%%freeze 2 1%%` | <!-- table: freeze 1 row --> Age |'), [1]);
});

test('cells are counted as Obsidian counts them: an escaped pipe is text, and a row may have no leading pipe', () => {
	assert.deepEqual(markedCells('| a \\| b | <!-- table: freeze 1 row --> Age |'), [1]);
	assert.deepEqual(markedCells('Name <!-- table: freeze 1 row --> | Age'), [0]);
	assert.deepEqual(markedCells('Name | Age <!-- column: select A -->'), [1]);
	assert.deepEqual(markedCells('|| <!-- table: freeze 1 row --> |'), [1]);
});

test('a table with no freeze of its own freezes the default while one is set, and nothing once it is cleared', () => {
	try {
		setDefaultFreeze({ rows: 1, columns: 2 });
		assert.deepEqual(freezeOf('| Name | Bed |'), freeze(1, 2));
		assert.deepEqual(freezeOf('| <!-- table: width full --> Name | Bed |'), freeze(1, 2), 'other settings are no freeze');
		assert.deepEqual(defaultFreeze(), freeze(1, 2));
		setDefaultFreeze(null);
		assert.deepEqual(freezeOf('| Name | Bed |'), nothing);
	} finally {
		setDefaultFreeze(null);
	}
});

test('a table\'s own freeze wins over the default, and freeze none keeps it unfrozen', () => {
	try {
		setDefaultFreeze({ rows: 1, columns: 1 });
		assert.deepEqual(freezeOf('| <!-- table: freeze 2 rows, 3 columns --> Name | Bed |'), freeze(2, 3));
		assert.deepEqual(freezeOf('| <!-- table: freeze none --> Name | Bed |'), nothing);
		assert.deepEqual(freezeOf('| %%freeze 0 0%% Name | Bed |'), nothing);
	} finally {
		setDefaultFreeze(null);
	}
});

test('a default of nothing is no default', () => {
	setDefaultFreeze({ rows: 0, columns: 0 });
	assert.equal(defaultFreeze(), null);
});
