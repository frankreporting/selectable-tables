import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clickOpens, columnExtents, columnLine, type DragArea, edgeScroll, landing, type LineArea, lookAt, overPinned, rowHandle, rowLine, targetEdge, zoneScroll } from '../src/own-table/drag-sums';

const pane = { top: 100, bottom: 700, left: 0, right: 800 };

test('a dragged handle scrolls the box only within 16 px a device pixel of its edges, faster the deeper it is', () => {
	assert.deepEqual(edgeScroll(pane, 400, 400, 16, 2), { dx: 0, dy: 0 });
	assert.deepEqual(edgeScroll(pane, 400, 100 + 32, 16, 2), { dx: 0, dy: 0 });
	// At the very edge, 2 px a millisecond, as Obsidian has it.
	assert.equal(edgeScroll(pane, 400, 700, 16, 2).dy, 32);
	assert.equal(edgeScroll(pane, 400, 100, 16, 2).dy, -32);
	// Halfway into the band, half that.
	assert.equal(edgeScroll(pane, 400, 700 - 16, 16, 2).dy, 16);
	// Past the edge, faster still.
	assert.ok(edgeScroll(pane, 400, 750, 16, 2).dy > 32);
	assert.deepEqual(edgeScroll(pane, 790, 400, 16, 1), { dx: (2 * 16 * 6) / 16, dy: 0 });
});

test('the band is a third of a small box at most', () => {
	const small = { top: 0, bottom: 30, left: 0, right: 30 };
	assert.equal(edgeScroll(small, 15, 15, 16, 2).dy, 0);
	assert.ok(edgeScroll(small, 15, 25, 16, 2).dy > 0);
});

test('a handle lands on the row or column its middle is over, kept within the table', () => {
	const columns = columnExtents([100, 50, 80], 0, 0, 230, false);
	assert.deepEqual(columns.map((c) => [c.index, c.start, c.end]), [
		[0, 0, 100],
		[1, 100, 150],
		[2, 150, 230],
	]);
	assert.equal(landing(columns, 120, 230)?.index, 1);
	assert.equal(landing(columns, -40, 230)?.index, 0);
	assert.equal(landing(columns, 900, 230)?.index, 2);
});

test('columns from the right in a table that runs right to left, with the borders\' and spacing\'s room', () => {
	const columns = columnExtents([100, 50], 2, 4, 2 + 4 * 3 + 150, true);
	// Column 0 is at the right: its right edge sits a border's half and a space in from the table's right.
	const first = columns.find((c) => c.index === 0)!;
	assert.equal(first.end, 164 - 1 - 4);
	assert.equal(first.start, 164 - 1 - 4 - 100);
	assert.equal(landing(columns, 10, 164)?.index, 1);
});

test('a dragged row\'s handle is centered on the pointer, kept within the table, and goes in the row under its bottom edge', () => {
	// Rows 45 px tall from the table's top; a handle 44 px long, its middle at 250, runs 228 to 272: its bottom is in the
	// row from 270, past the row from 225 its middle is in, so a later block can't lie over it.
	assert.deepEqual(rowHandle(4500, 250, 44), { top: 228, hostAt: 271.5 });
	// Kept within the table at either end.
	assert.deepEqual(rowHandle(4500, 5, 44), { top: 0, hostAt: 43.5 });
	assert.deepEqual(rowHandle(4500, 4495, 44), { top: 4456, hostAt: 4499.5 });
	// A table shorter than the handle: at its top, in its last row.
	assert.deepEqual(rowHandle(30, 15, 44), { top: 0, hostAt: 29.5 });
});

test('the line goes on the landing row\'s near edge, toward where the handle came from, and nowhere where it started', () => {
	assert.equal(targetEdge({ index: 2, start: 40, end: 60 }, 5), 40);
	assert.equal(targetEdge({ index: 7, start: 140, end: 160 }, 5), 160);
	assert.equal(targetEdge({ index: 5, start: 100, end: 120 }, 5), null);
});

test('in the space a theme puts between cells, a handle lands on the nearer column, never the last', () => {
	const spaced = columnExtents([100, 50, 80], 0, 10, 270, false);
	// Column 0 runs 10 to 110 and column 1 120 to 170.
	assert.equal(landing(spaced, 116, 270)?.index, 1);
	assert.equal(landing(spaced, 114, 270)?.index, 0);
	assert.equal(landing(spaced, 2, 270)?.index, 0);
});

/** A table running past the pane's top and bottom, in a box narrower than it, nothing pinned. */
const tall: DragArea = {
	pane: { top: 100, bottom: 700, left: 0, right: 800 },
	table: { top: -2000, bottom: 3000, left: -300, right: 900 },
	box: { left: 50, right: 750 },
	rows: null,
	strip: null,
	rtl: false,
};

test('a drag across cells looks for the cell under the pointer within the part of the table on the screen', () => {
	assert.deepEqual(lookAt(tall, 400, 400), { x: 400, y: 400 });
	// Past the pane's bottom and the box's sides, the nearest cell in the pointer's column or row.
	assert.deepEqual(lookAt(tall, 400, 900), { x: 400, y: 699 });
	assert.deepEqual(lookAt(tall, 10, 400), { x: 51, y: 400 });
	assert.deepEqual(lookAt(tall, 790, 400), { x: 749, y: 400 });
	// A short table: below it, its last row; above it, its header.
	const short = { ...tall, table: { top: 300, bottom: 400, left: 100, right: 300 } };
	assert.deepEqual(lookAt(short, 200, 600), { x: 200, y: 399 });
	assert.deepEqual(lookAt(short, 500, 120), { x: 299, y: 301 });
	// Above the pinned rows, in the band left for their grips, the pinned header.
	const pinned = { ...tall, rows: { top: 116, bottom: 180 } };
	assert.deepEqual(lookAt(pinned, 400, 105), { x: 400, y: 117 });
});

test('what pins is the pinned rows and the strip, on the strip\'s side', () => {
	const pinned = { ...tall, rows: { top: 116, bottom: 180 }, strip: 200 };
	assert.ok(overPinned(pinned, 400, 150));
	assert.ok(!overPinned(pinned, 400, 180));
	assert.ok(overPinned(pinned, 150, 400));
	assert.ok(!overPinned(pinned, 250, 400));
	assert.ok(overPinned({ ...pinned, rows: null, rtl: true, strip: 600 }, 650, 400));
	assert.ok(!overPinned({ ...pinned, rows: null, rtl: true, strip: 600 }, 550, 400));
});

/** Tall, slid 350 px toward its end, with its header pinned, a frozen column, and its scrollbar at the pane's bottom. */
const frozenLine: LineArea = { ...tall, rows: { top: 116, bottom: 180 }, strip: 200, inner: { left: 50, right: 750 }, rest: 50, bar: 688 };

test('in a frozen table, a dragged row\'s line runs from the table\'s start as laid out to its far end, and not under the pinned rows', () => {
	assert.deepEqual(rowLine(frozenLine, 400), { left: 50, right: 900 });
	// On the pinned rows' bottom edge, it shows; under them, or in the band above, it doesn't.
	assert.deepEqual(rowLine(frozenLine, 180), { left: 50, right: 900 });
	assert.equal(rowLine(frozenLine, 150), null);
	assert.equal(rowLine(frozenLine, 105), null);
	// Before rows pin, anywhere.
	assert.deepEqual(rowLine({ ...frozenLine, rows: null }, 150), { left: 50, right: 900 });
	// Right to left, slid the other way: from where its slide puts its left to its right as laid out.
	const rtl = { ...frozenLine, rtl: true, strip: 600, table: { ...tall.table, left: 0, right: 1200 }, rest: -350 };
	assert.deepEqual(rowLine(rtl, 400), { left: 0, right: 850 });
});

test('in a frozen table, a dragged column\'s line runs from the pinned header\'s top to the scrollbar, and not under the frozen columns', () => {
	assert.deepEqual(columnLine(frozenLine, 400), { top: 116, bottom: 688 });
	// On the strip's edge, it shows; under the strip, it doesn't.
	assert.deepEqual(columnLine(frozenLine, 200), { top: 116, bottom: 688 });
	assert.equal(columnLine(frozenLine, 150), null);
	assert.equal(columnLine({ ...frozenLine, rtl: true, strip: 600 }, 650), null);
	assert.deepEqual(columnLine({ ...frozenLine, rtl: true, strip: 600 }, 550), { top: 116, bottom: 688 });
	// Before rows pin, from the header's top; with the scrollbar under the table, to its end.
	assert.deepEqual(columnLine({ ...frozenLine, rows: null, bar: 3020 }, 400), { top: -2000, bottom: 3000 });
	assert.deepEqual(columnLine({ ...frozenLine, bar: null }, 400), { top: 116, bottom: 3000 });
	// The table's end above where rows pin: none.
	assert.equal(columnLine({ ...frozenLine, table: { ...tall.table, bottom: 110 } }, 400), null);
});

test('a drag across cells scrolls the note near the pane\'s bottom, or just under the pinned rows, faster the deeper', () => {
	assert.deepEqual(zoneScroll(tall, 400, 400, 16, 2), { dx: 0, dy: 0 });
	assert.equal(zoneScroll(tall, 400, 700, 16, 2).dy, 32);
	assert.equal(zoneScroll(tall, 400, 700 - 16, 16, 2).dy, 16);
	// Past the edge, no faster than at it.
	assert.equal(zoneScroll(tall, 400, 900, 16, 2).dy, 32);
	assert.equal(zoneScroll(tall, 400, 20, 16, 2).dy, -32);
	// With rows pinned, the zone is just under them, and a pointer on them scrolls nothing.
	const pinned = { ...tall, rows: { top: 116, bottom: 180 } };
	assert.equal(zoneScroll(pinned, 400, 180, 16, 2).dy, -32);
	assert.equal(zoneScroll(pinned, 400, 196, 16, 2).dy, -16);
	assert.equal(zoneScroll(pinned, 400, 150, 16, 2).dy, 0);
	assert.equal(zoneScroll(pinned, 400, 20, 16, 2).dy, 0);
});

test('the note scrolls only while there are rows of the table beyond the pane that way', () => {
	const ending = { ...tall, table: { ...tall.table, bottom: 650 } };
	assert.equal(zoneScroll(ending, 400, 700, 16, 2).dy, 0);
	const starting = { ...tall, table: { ...tall.table, top: 150 } };
	assert.equal(zoneScroll(starting, 400, 100, 16, 2).dy, 0);
	assert.equal(zoneScroll(starting, 400, 700, 16, 2).dy, 32);
});

test('a drag across cells moves the table sideways near its box\'s sides, or just beside the frozen columns', () => {
	assert.equal(zoneScroll(tall, 750, 400, 16, 2).dx, 32);
	assert.equal(zoneScroll(tall, 50, 400, 16, 2).dx, -32);
	assert.equal(zoneScroll(tall, 5, 400, 16, 2).dx, -32);
	const frozen = { ...tall, strip: 200 };
	assert.equal(zoneScroll(frozen, 200, 400, 16, 2).dx, -32);
	assert.equal(zoneScroll(frozen, 150, 400, 16, 2).dx, 0);
	assert.equal(zoneScroll({ ...tall, rtl: true, strip: 600 }, 600, 400, 16, 2).dx, 32);
	assert.equal(zoneScroll({ ...tall, rtl: true, strip: 600 }, 650, 400, 16, 2).dx, 0);
});

test('with the setting on, a click selects a cell, and a double-click, or a click on the cell already selected, opens it', () => {
	const click = { selects: true, count: 1, open: false, selectedAlone: false };
	assert.equal(clickOpens(click), false);
	assert.equal(clickOpens({ ...click, count: 2 }), true);
	assert.equal(clickOpens({ ...click, selectedAlone: true }), true);
	// A click in the open cell's own space keeps it open.
	assert.equal(clickOpens({ ...click, open: true }), true);
	// The setting off: every click opens, as in Obsidian.
	assert.equal(clickOpens({ ...click, selects: false }), true);
});
