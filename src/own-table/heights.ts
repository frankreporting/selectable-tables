/**
 * A table's body rows' heights, estimated from their text or measured once drawn, and where each row starts below
 * the header. Where a row starts is a running sum, kept until a height changes.
 */
export class Heights {
	private values: Float64Array;
	private real: Uint8Array;
	private sums: Float64Array | null = null;

	constructor(values: ArrayLike<number> = []) {
		this.values = Float64Array.from(values);
		this.real = new Uint8Array(this.values.length);
	}

	get count(): number {
		return this.values.length;
	}

	get(row: number): number {
		return this.values[row] ?? 0;
	}

	/** Whether a row's height was measured on screen, not estimated. */
	measured(row: number): boolean {
		return this.real[row] === 1;
	}

	/** Sets a row's height, measured or estimated, and says whether the height changed. */
	set(row: number, height: number, measured: boolean): boolean {
		if (row < 0 || row >= this.values.length) return false;
		this.real[row] = measured ? 1 : 0;
		if (Math.abs((this.values[row] ?? 0) - height) < 0.01) return false;
		this.values[row] = height;
		this.sums = null;
		return true;
	}

	/** Takes out `removed` rows at `at` and puts in estimated ones. */
	splice(at: number, removed: number, added: readonly number[]): void {
		const values = new Float64Array(this.values.length - removed + added.length);
		values.set(this.values.subarray(0, at));
		values.set(added, at);
		values.set(this.values.subarray(at + removed), at + added.length);
		const real = new Uint8Array(values.length);
		real.set(this.real.subarray(0, at));
		real.set(this.real.subarray(at + removed), at + added.length);
		this.values = values;
		this.real = real;
		this.sums = null;
	}

	private prefix(): Float64Array {
		if (this.sums) return this.sums;
		const sums = new Float64Array(this.values.length + 1);
		for (let r = 0; r < this.values.length; r++) sums[r + 1] = sums[r]! + this.values[r]!;
		return (this.sums = sums);
	}

	/** Where a row starts below the header. The row after the last is the body's height. */
	top(row: number): number {
		const sums = this.prefix();
		return sums[Math.max(0, Math.min(row, this.values.length))]!;
	}

	total(): number {
		return this.top(this.values.length);
	}

	/** The row at a height below the header: the first, above the body, and the last, below it. */
	rowAt(y: number): number {
		const sums = this.prefix();
		let lo = 0;
		let hi = this.values.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (sums[mid + 1]! <= y) lo = mid + 1;
			else hi = mid;
		}
		return Math.min(lo, Math.max(0, this.values.length - 1));
	}
}

/** The part of a table's body on screen, from the pane's top to its bottom, measured down from the body's top. */
export interface Visible {
	top: number;
	bottom: number;
}

/** A run of body rows, [first, end). */
export interface RowRange {
	first: number;
	end: number;
}

/** How far past what's on screen, in px, above it and below it. */
export interface Reach {
	above: number;
	below: number;
}

/** The rows to have in the page for what's on screen: those within `reach` of it. */
export function wanted(heights: Heights, visible: Visible, reach: Reach): RowRange {
	if (!heights.count) return { first: 0, end: 0 };
	const first = heights.rowAt(Math.max(0, visible.top - reach.above));
	const end = Math.max(first, Math.min(heights.count, heights.rowAt(Math.max(0, visible.bottom + reach.below)) + 1));
	return { first, end };
}

/**
 * The rows to have in the page, `want`, with those already drawn next to them kept out to `keep` px past what's on
 * screen. Rows past `want` are only kept, never drawn: rows already drawn that don't touch `want` go.
 */
export function keptDrawn(heights: Heights, drawn: RowRange, want: RowRange, visible: Visible, keep: number): RowRange {
	if (drawn.end <= drawn.first || drawn.end < want.first || drawn.first > want.end) return want;
	const first = Math.min(want.first, Math.max(drawn.first, heights.rowAt(Math.max(0, visible.top - keep))));
	const end = Math.max(want.end, Math.min(drawn.end, heights.rowAt(Math.max(0, visible.bottom + keep)) + 1));
	return { first, end };
}

/** Whether the rows in the page still reach `margin` past what's on screen, both ways, as far as the table goes. */
export function covers(heights: Heights, drawn: RowRange, visible: Visible, margin: Reach): boolean {
	if (drawn.end <= drawn.first) return !heights.count;
	return heights.top(drawn.first) <= Math.max(0, visible.top - margin.above) && heights.top(drawn.end) >= Math.min(heights.total(), visible.bottom + margin.below);
}

/** How far back the pane's top goes from the farthest it reached before the way it scrolls turns. */
export const TURN = 50;

/**
 * Which way a table last scrolled, 1 down or -1 up, so rows are drawn farther that way. Down until it scrolls. It
 * turns only once the pane's top has gone TURN px back from the farthest it reached, so reading a little up and down
 * doesn't move the rows at each turn. Where the pane's top was is kept as a row and how far into it, so rows above it
 * taking their real heights, which move the table under the still pane, don't count as a scroll.
 */
export class Way {
	private way: 1 | -1 = 1;
	private row = -1;
	private into = 0;
	private count = 0;

	/** Takes where the pane's top is now, down from the body's top, and says which way the table last scrolled. */
	at(heights: Heights, top: number): 1 | -1 {
		if (!heights.count) return this.way;
		// Rows put in or taken out move the rows under the mark: it starts again from here.
		if (this.row >= 0 && heights.count === this.count) {
			const moved = top - (heights.top(this.row) + this.into);
			if (moved * this.way < 0 && Math.abs(moved) < TURN) return this.way;
			if (moved * this.way < 0) this.way = this.way > 0 ? -1 : 1;
		}
		this.row = heights.rowAt(top);
		this.into = top - heights.top(this.row);
		this.count = heights.count;
		return this.way;
	}
}

/** Faster than this, in px a second, a long table scrolls fast (BMT-215): about three panes a second. */
export const FAST = 3000;
/**
 * A table with no select column turns fast only past this, since its text keeps up until about here: under Baseline, 45
 * to 60 frames a second and next to nothing blank up to 7,000 px/s, then half a second blank at 8,000 (BMT-217). It
 * stays fast until it slows to `FAST`, so a scroll near the line doesn't swap bars and text back and forth.
 */
export const FAST_TEXT = 7000;
/** That speed is read over at least this many ms: read over 150, one late frame put a scroll at 5,500 px/s past it. */
export const FAST_TEXT_SPAN = 250;
/**
 * A scroll's speed is read against its draws since it started, of the last this many ms at most. A pause is a frame in
 * which the note didn't scroll, not a long frame: a fast scroll's frames can take a few hundred ms on a busy computer,
 * and reading one as a pause drew every row's pills mid-scroll.
 */
export const SPEED_SPAN = 1000;
/**
 * The speed is read against a draw at least this many ms before, where there is one: two draws a few ms apart, as when
 * the rows' new heights move the note, read a fast scroll as slow.
 */
export const SPEED_MIN = 50;

/**
 * Whether a table scrolls fast, read at each draw the note's scroll asks for, from where the pane's top is and when
 * (BMT-215). The first read after a pause has nothing to go by, so a jump, such as Cmd+↓ or Find's, counts as at rest.
 */
export class Speed {
	private reads: { time: number; top: number }[] = [];

	/** A frame went by without a scroll: the scroll paused, and the next read starts anew. */
	pause(): void {
		this.reads = [];
	}

	/**
	 * Takes where the pane's top is, down from the body's top, at a draw the note's scroll asked for, at `time` in ms, and
	 * says whether it scrolls faster than `limit`, over at least `span` ms if one is given; null when the read says nothing, for a scroll that didn't move the pane,
	 * as the note's own move when rows take their real heights, or a scroll held up while the page was busy.
	 */
	read(time: number, top: number, limit = FAST, span = 0): boolean | null {
		const last = this.reads[this.reads.length - 1];
		if (last && Math.abs(top - last.top) < 1 && time - last.time < SPEED_SPAN) return null;
		const reads = this.reads.filter((read) => time - read.time < SPEED_SPAN && time > read.time);
		// The newest read at least `SPEED_MIN` before, else the oldest there is.
		let since = reads[0];
		for (const read of reads) if (time - read.time >= Math.max(SPEED_MIN, span)) since = read;
		reads.push({ time, top });
		this.reads = reads;
		return !!since && time - since.time >= span && (Math.abs(top - since.top) / (time - since.time)) * 1000 > limit;
	}
}
