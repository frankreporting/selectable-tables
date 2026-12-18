import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChangeSet, Text } from '@codemirror/state';
import { writtenByObsidian } from '../src/editor/table-text';
import { tidied } from '../src/own-table/tidy';

const whole = (text: Text) => ({ from: 0, to: text.length });

function tidy(lines: string[]) {
	const before = Text.of(lines);
	const written = tidied(before, whole(before));
	const after = written ? ChangeSet.of(written.changes, before.length).apply(before) : before;
	return { before, after, written, lines: after.toJSON() };
}

test('Tidy table pads every column to its longest text, the delimiter\'s dashes too, changing only the lines that differ', () => {
	const ragged = ['| Plant | Room |', '| ----- | ---- |', '| Ferns and moss | Hall |', '| Ivy   | Shed |'];
	const { lines, after, written } = tidy(ragged);
	assert.deepEqual(lines, ['| Plant          | Room |', '| -------------- | ---- |', '| Ferns and moss | Hall |', '| Ivy            | Shed |']);
	assert.ok(writtenByObsidian(after, whole(after)));
	// The long row was already as the tidy table has it.
	assert.equal(written!.changes.length, 3);
});

test('a table spaced by hand is tidied with its alignment kept, and a tidy table is left as it is', () => {
	const { lines, after } = tidy(['|Plant|Room|Shed|', '|:-|:-:|-:|', '|Fern|Hall|1|', '|Ivy|Kitchen|22|']);
	assert.deepEqual(lines, ['| Plant |  Room   | Shed |', '| :---- | :-----: | ---: |', '| Fern  |  Hall   |    1 |', '| Ivy   | Kitchen |   22 |']);
	assert.equal(tidied(after, whole(after)), null);
});

test('a header\'s settings count in their column\'s width and stay as they were, an old mark too', () => {
	const { lines } = tidy(['|%%freeze 1 1%% A|B|', '|-|-|', '|1|2|']);
	assert.deepEqual(lines, ['| %%freeze 1 1%% A | B   |', '| ---------------- | --- |', '| 1                | 2   |']);
	const both = '<!-- table: freeze 1 row; width full --> A <!-- column: width 100 -->';
	const tidied = tidy([`|${both}|B <!-- column: select X, Y -->|`, '|-|-|', '|1|X|']);
	assert.equal(tidied.lines[0], `| ${both} | B <!-- column: select X, Y --> |`);
});

test('a short row gets its missing cells, and a row of only dashes goes, as Obsidian writes the table', () => {
	const { lines } = tidy(['| a | b |', '| - | - |', '| 1 |', '| - | - |', '| 3 | 4 |']);
	assert.deepEqual(lines, ['| a   | b   |', '| --- | --- |', '| 1   |     |', '| 3   | 4   |']);
});

test('a caret keeps its spot in its cell\'s text', () => {
	const ragged = ['| Plant | Room |', '| ----- | ---- |', '| Ferns and moss | Hall |', '| Ivy   | Shed |'];
	const { before, after, written } = tidy(ragged);
	const at = (line: number, text: string, doc: Text) => doc.line(line).from + doc.line(line).text.indexOf(text);
	// In "Shed", after the "Sh", and at the start of "Room".
	assert.equal(written!.map(at(4, 'Shed', before) + 2), at(4, 'Shed', after) + 2);
	assert.equal(written!.map(at(1, 'Room', before)), at(1, 'Room', after));
	// In a cell's padding: the end of its text.
	assert.equal(written!.map(at(4, 'Ivy', before) + 5), at(4, 'Ivy', after) + 3);
});
