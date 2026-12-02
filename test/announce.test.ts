import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Text } from '@codemirror/state';
import { cellMessage, spokenText } from '../src/own-table/announce';
import { cellSource } from '../src/editor/table-text';

test('a body cell says its row out of the table\'s rows, its column and the column\'s name, and its text', () => {
	assert.equal(cellMessage({ row: 97, column: 0 }, 2001, 'Name', 'Willow'), 'Row 98 of 2001, Column 1 Name: Willow');
});

test('rows count as aria-rowindex does, the header being row 1', () => {
	assert.equal(cellMessage({ row: 1, column: 2 }, 3, 'Size', 'Small'), 'Row 2 of 3, Column 3 Size: Small');
	assert.equal(cellMessage({ row: 2, column: 2 }, 3, 'Size', 'Large'), 'Row 3 of 3, Column 3 Size: Large');
});

test('an empty cell reads as blank, and a column with no name says only its number', () => {
	assert.equal(cellMessage({ row: 4, column: 1 }, 10, 'Status', ''), 'Row 5 of 10, Column 2 Status: blank');
	assert.equal(cellMessage({ row: 4, column: 1 }, 10, '', 'Open'), 'Row 5 of 10, Column 2: Open');
});

test('a header cell says it is the header, and its text once', () => {
	assert.equal(cellMessage({ row: 0, column: 1 }, 51, '', 'Status'), 'Row 1 of 51, header, Column 2: Status');
	assert.equal(cellMessage({ row: 0, column: 0 }, 51, '', ''), 'Row 1 of 51, header, Column 1: blank');
});

test('a cell\'s Markdown is said as the text it draws', () => {
	const cases: [string, string][] = [
		['plain words', 'plain words'],
		['**bold** and *italic* and _also_', 'bold and italic and also'],
		['__strong__ ~~gone~~ ==marked==', 'strong gone marked'],
		['***both***', 'both'],
		['[[Meadow note]]', 'Meadow note'],
		['[[Meadow note|the meadow]]', 'the meadow'],
		['[[Meadow note#Thistles]]', 'Meadow note > Thistles'],
		['![[canvas.png]]', 'canvas.png'],
		['[a link](https://example.com/x)', 'a link'],
		['![a picture](picture.png)', 'a picture'],
		['<span class="x">styled</span> text', 'styled text'],
		['before %%a comment%% after', 'before after'],
		['Name %%freeze 1 0%%', 'Name'],
		['`**not bold**` code', '**not bold** code'],
		['\\*not italic\\*', '*not italic*'],
		['snake_case_word', 'snake_case_word'],
		['2 * 3 * 4', '2 * 3 * 4'],
		['a < b > c', 'a < b > c'],
		['#tag', '#tag'],
		['  spaced \n out  ', 'spaced out'],
		['', ''],
	];
	for (const [markdown, said] of cases) assert.equal(spokenText(markdown), said, markdown);
});

test('the text comes from the note\'s row, escaped pipes and line breaks as the cell shows them', () => {
	const doc = Text.of(['| Name | Note |', '| --- | --- |', '| Willow | one \\| two<br>three |', '| Thistle |']);
	const table = { from: 0, to: doc.length };
	assert.equal(spokenText(cellSource(doc, table, { row: 0, column: 1 })), 'Note');
	assert.equal(spokenText(cellSource(doc, table, { row: 1, column: 1 })), 'one | two three');
	// A short row's missing cell reads as empty.
	assert.equal(spokenText(cellSource(doc, table, { row: 2, column: 1 })), '');
});
