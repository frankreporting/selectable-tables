import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Text } from '@codemirror/state';
import { writtenByObsidian } from '../src/editor/table-text';
import { obsidianWidths, writeCells } from '../src/own-table/cell-write';
import { cellsIn, documentOf, targetsIn, withMark } from '../src/own-table/format-cells';

const cell = (row: number, column: number) => ({ row, column });

/** A table Obsidian wrote. */
const seeds = [
	'| Seed    | Sown  | Notes       |',
	'| ------- | ----- | ----------- |',
	'| Apricot | March | *Soak*      |',
	'| **Pear** |       | warm        |',
	'| apple   | May   | ==keep==    |',
];

const obsidianTable = [
	'| Seed    | Sown  | Notes    |',
	'| ------- | ----- | -------- |',
	'| Apricot | March | *Soak*   |',
	'| Pear    |       | warm     |',
	'| apple   | May   | ==keep== |',
];

test('a range\'s cells are listed row by row from its top left, as Obsidian lists its own range', () => {
	assert.deepEqual(cellsIn({ top: 1, bottom: 2, left: 0, right: 1 }), [cell(1, 0), cell(1, 1), cell(2, 0), cell(2, 1)]);
});

test('formatting skips empty cells and rows of only dashes, and acts on a header cell\'s text after the table\'s settings', () => {
	const lines = ['| %%freeze 1 1%% Name | Bed |', '| --- | --- |', '| Fern |  |', '| --- | --- |', '| Ivy | Shade |'];
	const targets = targetsIn(lines, cellsIn({ top: 0, bottom: 4, left: 0, right: 1 }));
	assert.deepEqual(
		targets.map(({ cell, text, mark }) => [cell.row, cell.column, text, mark]),
		[
			[0, 0, 'Name', '<!-- table: freeze 1 row, 1 column -->'],
			[0, 1, 'Bed', null],
			[1, 0, 'Fern', null],
			[3, 0, 'Ivy', null],
			[3, 1, 'Shade', null],
		],
	);
	assert.equal(withMark(targets[0]!, '**Name**'), '<!-- table: freeze 1 row, 1 column --> **Name**', 'an old mark takes the new form');
	assert.equal(withMark(targets[0]!, ''), '<!-- table: freeze 1 row, 1 column -->');
	assert.equal(withMark(targets[1]!, '*Bed*'), '*Bed*');
});

test('a header cell holding only the table\'s settings has nothing to format', () => {
	assert.deepEqual(targetsIn(['| <!-- table: freeze 1 row --> | B |', '| - | - |'], [cell(0, 0)]), []);
});

test('the cells are read from the table cut down to their rows and columns, the header and delimiter kept', () => {
	const lines = ['| <!-- table: freeze 1 row, 1 column --> Name | Bed | Notes |', '| --- | :-: | --- |', '| Fern | # shade | - none |', '| Ivy | a \\| b | <br>x |', '| Moss | dry | wet |'];
	const targets = targetsIn(lines, cellsIn({ top: 0, bottom: 2, left: 0, right: 1 }));
	const stand = documentOf(lines, targets);
	// After a blank line, so it reads as a table; the table's settings are left out of the header, and the third column cut away.
	assert.equal(stand.doc, '\n| Name | Bed |\n| --- | :-: |\n| Fern | # shade |\n| Ivy | a \\| b |');
	assert.deepEqual(
		stand.ranges.map(({ from, to }) => stand.doc.slice(from, to)),
		['Name', 'Bed', 'Fern', '# shade', 'Ivy', 'a \\| b'],
	);
	assert.deepEqual(stand.textsAfter('\n| **Name** | Bed |\n| --- | :-: |\n| Fern | **# shade** |\n| *Ivy* | a \\| b |'), ['**Name**', 'Bed', 'Fern', '**# shade**', '*Ivy*', 'a \\| b']);
	// A row whose cells no longer read the same, or a line more or less, can't be read back.
	assert.equal(stand.textsAfter('\n| Name | Bed |\n| --- | :-: |\n| Fern | # | shade |\n| Ivy | a \\| b |'), null);
	assert.equal(stand.textsAfter('\n| Name | Bed |\n| --- | :-: |\n| Fern | # shade |'), null);
});

test('a short row inside a range doesn\'t stop the others being read back', () => {
	const lines = ['| A | B | C |', '|---|---|---|', '| 1 | 2 | 3 |', '| 4 |', '| 5 | 6 | 7 |'];
	const stand = documentOf(lines, targetsIn(lines, cellsIn({ top: 1, bottom: 3, left: 1, right: 2 })));
	assert.deepEqual(stand.textsAfter(stand.doc), ['2', '3', '6', '7']);
	assert.deepEqual(stand.textsAfter(stand.doc.replace('| 2 |', '| **2** |')), ['**2**', '3', '6', '7']);
});

test('a range below the header still takes the header and delimiter, and only its own rows', () => {
	const lines = ['| A | B |', '| - | - |', '| 1 | 2 |', '| 3 | 4 |', '| 5 | 6 |'];
	const stand = documentOf(lines, targetsIn(lines, cellsIn({ top: 2, bottom: 3, left: 1, right: 1 })));
	assert.equal(stand.doc, '\n| B |\n| - |\n| 4 |\n| 6 |');
	assert.deepEqual(stand.textsAfter('\n| B |\n| - |\n| **4** |\n| 6 |'), ['**4**', '6']);
});

/** A table Obsidian wrote, with a column aligned right and one centered. */
const counts = [
	'| Seed           | Count | Garden bed |',
	'| -------------- | ----: | :--------: |',
	'| Apricot        |    10 |   north    |',
	'| Pear           |   100 |    east    |',
	'| apple          |     9 |   south    |',
	'| **Carrot top** |    40 |    west    |',
];

/** Formatting's write: each new text in its cell, padded as the table is, `cells` being the selection's. */
const format = (lines: readonly string[], texts: { cell: { row: number; column: number }; text: string }[], cells = texts.map(({ cell }) => cell)) =>
	writeCells(lines, texts, obsidianWidths(lines, cells));

test('in a table Obsidian wrote, a new text that fits its column changes only its own cell, padded to the column', () => {
	assert.deepEqual(obsidianWidths(obsidianTable, [cell(2, 0)]), [9, 7, 10]);
	assert.deepEqual(format(obsidianTable, [{ cell: cell(2, 0), text: '*Pear*' }]), [
		obsidianTable[0],
		obsidianTable[1],
		obsidianTable[2],
		'| *Pear*  |       | warm     |',
		obsidianTable[4],
	]);
});

test('a new text wider than its column changes only its own line, which runs past the others', () => {
	const lines = format(obsidianTable, [{ cell: cell(1, 0), text: '**Apricot**' }]);
	assert.deepEqual(lines, [obsidianTable[0], obsidianTable[1], '| **Apricot** | March | *Soak*   |', obsidianTable[3], obsidianTable[4]]);
	// Taking it off again gives the table back exactly.
	assert.deepEqual(format(lines, [{ cell: cell(1, 0), text: 'Apricot' }]), obsidianTable);
});

test('Bold on a range, then Bold off, changes only the range\'s rows and gives the lines back exactly', () => {
	const range = [cell(1, 1), cell(2, 1), cell(3, 1)];
	const bold = format(counts, [
		{ cell: cell(1, 1), text: '**10**' },
		{ cell: cell(2, 1), text: '**100**' },
		{ cell: cell(3, 1), text: '**9**' },
	]);
	assert.deepEqual(bold, [
		counts[0],
		counts[1],
		'| Apricot        | **10** |   north    |',
		'| Pear           | **100** |    east    |',
		'| apple          | **9** |   south    |',
		counts[5],
	]);
	// The lines that run long are the selected cells', so the table still reads as Obsidian's.
	assert.deepEqual(obsidianWidths(bold, range), [16, 7, 12]);
	const off = format(bold, [
		{ cell: cell(1, 1), text: '10' },
		{ cell: cell(2, 1), text: '100' },
		{ cell: cell(3, 1), text: '9' },
	]);
	assert.deepEqual(off, counts);
});

test('a whole column formatted and taken off again keeps its width, read from the header', () => {
	const column = [1, 2, 3, 4].map((row) => cell(row, 1));
	const numbers = ['10', '100', '9', '40'];
	const bold = format(counts, column.map((each, index) => ({ cell: each, text: `**${numbers[index]!}**` })));
	assert.deepEqual(bold, [
		counts[0],
		counts[1],
		'| Apricot        | **10** |   north    |',
		'| Pear           | **100** |    east    |',
		'| apple          | **9** |   south    |',
		'| **Carrot top** | **40** |    west    |',
	]);
	assert.deepEqual(format(bold, column.map((each, index) => ({ cell: each, text: numbers[index]! }))), counts);
	// With the header too, the width comes from the delimiter row.
	const all = [cell(0, 1), ...column];
	const header = format(bold, [{ cell: cell(0, 1), text: '**Count**' }], all);
	assert.equal(header[0], '| Seed           | **Count** | Garden bed |');
	assert.deepEqual(obsidianWidths(header, all), [16, 7, 12]);
	assert.deepEqual(format(header, [{ cell: cell(0, 1), text: 'Count' }, ...column.map((each, index) => ({ cell: each, text: numbers[index]! }))]), counts);
});

test('a whole column with its header, under a delimiter row narrower than the column, keeps the column\'s width', () => {
	const table = ['| Name     | Bed   |', '|-|-|', '| **Fern** | Shade |', '| Ivy      | Sun   |'];
	const all = [cell(0, 0), cell(1, 0), cell(2, 0)];
	assert.deepEqual(obsidianWidths(table, all), [10, 7]);
	assert.deepEqual(format(table, [{ cell: cell(1, 0), text: 'Fern' }], all), [table[0], table[1], '| Fern     | Shade |', table[3]]);
});

test('formatting coming off a column\'s longest text doesn\'t narrow the column', () => {
	assert.deepEqual(format(counts, [{ cell: cell(4, 0), text: 'Carrot top' }]), [...counts.slice(0, 5), '| Carrot top     |    40 |    west    |']);
});

test('an aligned column keeps its alignment, and a centered cell stays centered while it fits', () => {
	assert.equal(format(counts, [{ cell: cell(2, 2), text: '*east*' }])[3], '| Pear           |   100 |   *east*   |');
	assert.equal(format(counts, [{ cell: cell(1, 2), text: '*north*' }])[2], '| Apricot        |    10 |  *north*   |');
	assert.equal(format(counts, [{ cell: cell(1, 1), text: '*10*' }])[2], '| Apricot        |  *10* |   north    |');
	const table = ['| Name  | Count |', '| :---: | ----: |', '| Fern  |    10 |'];
	assert.deepEqual(format(table, [{ cell: cell(1, 1), text: '**10**' }]), [table[0], table[1], '| Fern  | **10** |']);
});

test('a table another row runs long in is spaced as one spaced by hand', () => {
	const ragged = format(obsidianTable, [{ cell: cell(1, 0), text: '**Apricot**' }]);
	assert.equal(obsidianWidths(ragged, [cell(2, 0)]), null);
	assert.deepEqual(format(ragged, [{ cell: cell(2, 0), text: '**Pear**' }])[3], '| **Pear** |       | warm     |');
});

test('a table spaced by hand keeps its spacing, and only the cells change', () => {
	assert.ok(!writtenByObsidian(Text.of(seeds), { from: 0, to: Text.of(seeds).length }));
	assert.equal(obsidianWidths(seeds, [cell(1, 0), cell(2, 0)]), null);
	assert.deepEqual(writeCells(seeds, [{ cell: cell(2, 0), text: 'Pear' }, { cell: cell(1, 0), text: '**Apricot**' }], null), [
		seeds[0],
		seeds[1],
		'| **Apricot** | March | *Soak*      |',
		'| Pear     |       | warm        |',
		seeds[4],
	]);
	// Aligned right, the pipes stay at the cell's end.
	assert.deepEqual(writeCells(['| A | N |', '|---|--:|', '|  x |    12 |'], [{ cell: cell(1, 1), text: '*12*' }], null), ['| A | N |', '|---|--:|', '|  x |  *12* |']);
});

test('the table\'s settings in a header cell are written back before its new text, and only the header\'s line changes', () => {
	const lines = ['| <!-- table: freeze 1 row --> Name | Bed   |', '| --------------------------------- | ----- |', '| Fern                              | Shade |'];
	const [target] = targetsIn(lines, [cell(0, 0)]);
	const bold = format(lines, [{ cell: cell(0, 0), text: withMark(target!, '**Name**') }]);
	assert.deepEqual(bold, ['| <!-- table: freeze 1 row --> **Name** | Bed   |', lines[1], lines[2]]);
	const [again] = targetsIn(bold, [cell(0, 0)]);
	assert.deepEqual(format(bold, [{ cell: cell(0, 0), text: withMark(again!, 'Name') }]), lines);
});
