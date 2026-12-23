import assert from 'node:assert/strict';
import test from 'node:test';
import { barClasses, barPlaceOf, readsRtl } from '../src/own-table/bars';
import { linesAt, textLines, type Words } from '../src/own-table/estimate';

/** A cell's words, each `width` wide with spaces 5 wide, a line a list. */
const words = (lines: number[][], extra: Partial<Words> = {}): Words => {
	const all = lines.flat();
	return { runs: lines.flatMap((line) => [...line.flatMap((width) => [width, 5]), NaN]), keep: false, embed: false, min: Math.max(0, ...all), max: Math.max(0, ...lines.map((line) => line.reduce((sum, width) => sum + width, 5 * (line.length - 1)))), ...extra };
};
const short = (names: string[]) => names.map((name) => name.replace('selectable-tables-', ''));

test("a cell's lines are as many as its row's height counts, with the widest one's width and the last one's", () => {
	const text = words([[40, 40, 40, 30]]);
	assert.deepEqual(textLines(text, 200), { count: 1, widest: 165, last: 165 });
	assert.deepEqual(textLines(text, 90), { count: 2, widest: 85, last: 75 });
	for (const width of [40, 50, 90, 130, 200]) assert.equal(textLines(text, width)?.count, linesAt(text, width));
});

test('a line break starts a line, and the last line is the last one written', () => {
	assert.deepEqual(textLines(words([[80], [20]]), 100), { count: 2, widest: 80, last: 20 });
});

test('a cell with no text has no lines and no bars', () => {
	assert.equal(textLines(words([[]]), 100), null);
	assert.deepEqual(barClasses(null, 100, 'left', false), []);
});

test('a picture alone has bars, for the lines it is counted at', () => {
	const lines = textLines(words([[]], { embed: true, min: 40, max: 40 }), 100);
	assert.deepEqual(lines, { count: 3, widest: 40, last: 40 });
});

test("a bar's length is the part of the cell's room its text takes, in eighths, never none and never past it", () => {
	const last = (width: number) => short(barClasses({ count: 1, widest: width, last: width }, 80, 'left', false));
	assert.deepEqual(last(80), ['bars', 'bars-last-8']);
	assert.deepEqual(last(41), ['bars', 'bars-last-4']);
	assert.deepEqual(last(1), ['bars', 'bars-last-1']);
	assert.deepEqual(last(300), ['bars', 'bars-last-8']);
});

test('more lines say how many and how long those above the last are; past eight, the cell says how many itself', () => {
	assert.deepEqual(short(barClasses({ count: 3, widest: 80, last: 20 }, 80, 'left', false)), ['bars', 'bars-last-2', 'bars-wide-8', 'bars-lines-3']);
	assert.deepEqual(short(barClasses({ count: 9, widest: 80, last: 20 }, 80, 'left', false)), ['bars', 'bars-last-2', 'bars-wide-8']);
	assert.deepEqual(short(barClasses({ count: 2, widest: 40, last: 40 }, 80, 'left', true)), ['bars', 'bars-last-4', 'bars-wide-4', 'bars-lines-2', 'bars-pills']);
});

test('bars sit where the text does: at its start, middle or end, by the way the cell reads', () => {
	assert.equal(barPlaceOf(null, false), 'left');
	assert.equal(barPlaceOf('left', true), 'right');
	assert.equal(barPlaceOf('right', false), 'right');
	assert.equal(barPlaceOf('right', true), 'left');
	assert.equal(barPlaceOf('center', true), 'center');
	assert.equal(readsRtl('12 שתילה', false), true);
	assert.equal(readsRtl('Plant שתילה', true), false);
	assert.equal(readsRtl('1.25', true), true);
	assert.equal(readsRtl('1.25', false), false);
});
