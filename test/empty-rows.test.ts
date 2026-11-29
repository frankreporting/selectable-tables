import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyRows, type RowLook } from '../src/own-table/empty-rows';

// Invented colors, standing for what a theme paints.
const LINE = 'rgb(1, 2, 3)';
const plain: RowLook = { cells: [[[], []], [[], []]], top: { width: 0, color: LINE }, bottom: { width: 1, color: LINE } };
const striped: RowLook = {
	cells: [
		[['rgba(0, 0, 0, 0.1)'], ['rgba(0, 0, 0, 0.1)']],
		[[], []],
	],
	top: { width: 1, color: LINE },
	bottom: { width: 0, color: LINE },
};

// Under the default theme each row draws its line below it, and nothing behind it: a line at the foot of each row,
// repeating at the rows' average height, so the stand-in's ends meet the rows drawn beside it.
test('empty rows repeat each row’s line at the rows’ average height', () => {
	assert.equal(emptyRows(plain, 0, { first: 10, end: 14, height: 134 }), `repeating-linear-gradient(transparent 0px 32.5px, ${LINE} 32.5px 33.5px)`);
});

// Baseline draws each row's line above it.
test('a line above each row starts the pattern', () => {
	const above = { ...plain, top: { width: 1, color: LINE }, bottom: { width: 0, color: LINE } };
	assert.equal(emptyRows(above, 1, { first: 0, end: 2, height: 60 }), `repeating-linear-gradient(${LINE} 0 1px, transparent 1px 30px)`);
});

// Row r is the table's (r + 1)th body row, so a stand-in starting on an even row starts on an odd row's stripe.
test('stripes start with the stripe of the stand-in’s first row', () => {
	const fromOdd = emptyRows(striped, 0, { first: 4, end: 6, height: 60 });
	assert.match(fromOdd, /repeating-linear-gradient\(rgba\(0, 0, 0, 0\.1\) 0 30px, transparent 30px 60px\)$/);
	const fromEven = emptyRows(striped, 0, { first: 5, end: 7, height: 60 });
	assert.match(fromEven, /repeating-linear-gradient\(transparent 0 30px, rgba\(0, 0, 0, 0\.1\) 30px 60px\)$/);
	// The lines are the top layer.
	assert.ok(fromOdd.startsWith(`repeating-linear-gradient(${LINE} 0 1px, transparent 1px 30px)`));
});

// Rows that look alike need no stripe: one layer of the color, or none.
test('a color every row has is one flat layer', () => {
	const same: RowLook = { ...plain, cells: [[['red'], ['blue']], [['red'], ['blue']]] };
	assert.ok(emptyRows(same, 0, { first: 0, end: 3, height: 90 }).endsWith(', linear-gradient(red 0 0)'));
	assert.ok(emptyRows(same, 1, { first: 0, end: 3, height: 90 }).endsWith(', linear-gradient(blue 0 0)'));
	const bare: RowLook = { ...plain, bottom: { width: 0, color: LINE } };
	assert.equal(emptyRows(bare, 0, { first: 0, end: 3, height: 90 }), 'none');
});

test('a stand-in for no rows paints nothing', () => {
	assert.equal(emptyRows(plain, 0, { first: 3, end: 3, height: 0 }), 'none');
	assert.equal(emptyRows(plain, 0, { first: 3, end: 5, height: 0 }), 'none');
});

// A stand-in ends part way into a pixel, so its pattern starts at the edge that meets the rows drawn: above them, its
// bottom, with the last row it stands for, whose line below it comes first.
test('a stand-in above the rows drawn starts its pattern at its bottom', () => {
	assert.equal(emptyRows(plain, 0, { first: 10, end: 14, height: 134 }, 'bottom'), `repeating-linear-gradient(to top, ${LINE} 0 1px, transparent 1px 33.5px)`);
	// Row 13 is the table's 14th, an even row, so the pattern from the bottom starts on the even row's stripe.
	assert.match(emptyRows(striped, 0, { first: 10, end: 14, height: 120 }, 'bottom'), /repeating-linear-gradient\(to top, transparent 0 30px, rgba\(0, 0, 0, 0\.1\) 30px 60px\)$/);
});
