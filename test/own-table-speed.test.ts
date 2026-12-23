import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FAST, FAST_TEXT, FAST_TEXT_SPAN, Speed, SPEED_SPAN } from '../src/own-table/heights';

/** Reads a steady scroll at `pxPerSecond`, a frame each `frame` ms from `from` ms, and gives back each read. */
function steady(speed: Speed, pxPerSecond: number, frames: number, frame = 16, from = 0, top = 0): (boolean | null)[] {
	return Array.from({ length: frames }, (_, i) => speed.read(from + i * frame, top + (pxPerSecond * i * frame) / 1000));
}

test('a fast scroll reads fast from its second draw on, and a slow one never does', () => {
	assert.deepEqual(steady(new Speed(), 8000, 6), [false, true, true, true, true, true]);
	assert.ok(steady(new Speed(), 1000, 30).every((read) => read === false));
	assert.ok(steady(new Speed(), FAST * 0.9, 30).every((read) => read === false));
	assert.ok(steady(new Speed(), FAST * 1.2, 30).slice(1).every((read) => read === true));
});

test('a jump after a pause, as Cmd+Down or a Find match, reads as at rest', () => {
	const speed = new Speed();
	steady(speed, 8000, 10);
	speed.pause();
	assert.equal(speed.read(2000, 60000), false);
});

test('a draw long after the last reads as the first of a new scroll, even without a pause seen', () => {
	const speed = new Speed();
	steady(speed, 8000, 10);
	assert.equal(speed.read(144 + SPEED_SPAN + 1, 60000), false);
});

test('a long frame in a fast scroll still reads fast', () => {
	const speed = new Speed();
	steady(speed, 20000, 5, 20);
	// 450 ms on, the note has moved on 9,000 px.
	assert.equal(speed.read(80 + 450, 1600 + 9000), true);
});

test('a draw that didn\'t move the pane says nothing, and the next one reads the speed since the last move', () => {
	const speed = new Speed();
	steady(speed, 8000, 5);
	assert.equal(speed.read(70, 512), null);
	assert.equal(speed.read(80, 512.5), null);
	assert.equal(speed.read(96, 768), true);
});

test('two draws a few ms apart read against a draw at least 50 ms before', () => {
	const speed = new Speed();
	steady(speed, 8000, 6);
	// 3 ms after the last read, a move of 2 px: on its own, 667 px a second.
	assert.equal(speed.read(83, 642), true);
});

test('a scroll slowing down reads slow once it has slowed', () => {
	const speed = new Speed();
	const reads: (boolean | null)[] = [];
	let top = 0;
	for (let i = 0, v = 9000; i < 60; i++, v *= 0.93) {
		top += (v * 16) / 1000;
		reads.push(speed.read(i * 16, top));
	}
	const slow = reads.indexOf(false, 1);
	assert.ok(slow > 10, `slow at ${slow}`);
	assert.ok(reads.slice(slow).every((read) => read === false));
});

test('a table of text turns fast past 7,000 px/s, read over 250 ms (BMT-217)', () => {
	const read = (speed: number) => {
		const pace = new Speed();
		return Array.from({ length: 40 }, (_, i) => pace.read(i * 16, (speed * i * 16) / 1000, FAST_TEXT, FAST_TEXT_SPAN));
	};
	assert.ok(read(6500).every((fast) => fast === false));
	const fast = read(8000);
	assert.ok(fast.slice(0, 16).every((one) => one === false), 'nothing under 250 ms');
	assert.ok(fast.slice(17).every((one) => one === true));
	// One long jump, as after a slow frame, doesn't pass for a fast scroll.
	const pace = new Speed();
	const tops = Array.from({ length: 30 }, (_, i) => i * 88 + (i > 20 ? 300 : 0));
	assert.ok(tops.every((top, i) => pace.read(i * 16, top, FAST_TEXT, FAST_TEXT_SPAN) === false));
});
