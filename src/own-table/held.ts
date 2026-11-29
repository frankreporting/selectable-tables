import { isolateHistory } from '@codemirror/commands';
import { Transaction } from '@codemirror/state';

/**
 * What an open cell holds before it writes to the note (BMT-163): typing stays in the cell's editor, and reaches the note
 * in one change once it pauses, or before anything else reads or changes the note. A key written to the note has a long
 * table read and drawn again, 70 to 120 ms a key in a 2,000-row table, so only the pause pays that.
 *
 * The note's history still gets the steps it got from a write a key. CodeMirror joins a change to the one before it
 * when it's typing or deleting, touches it, and comes within `newGroupDelay` of it, so:
 *
 * - a run of changes it would have joined is held as one (`holds`), and a change it wouldn't have (a paste, a line
 *   break, a caret move) ends the run, which is written first;
 * - a gap as long as the pause ends the run too, even if the timer hasn't fired yet (`splits`);
 * - the write is stamped with the time that has the history join it to the step before, or not, as it would have
 *   joined the run's first change (`stamp`).
 */

/** The pause that writes: CodeMirror's `newGroupDelay`, which Obsidian leaves at its default (read from 1.15.1). */
export const PAUSE = 500;

/** The user events CodeMirror's history joins, as `@codemirror/commands` has them. */
const JOINS = /^(input\.type|delete)($|\.)/;

/** A composition's changes, which the history joins whatever the gap. */
const COMPOSE = 'input.type.compose';

const timeOf = (tr: Transaction) => tr.annotation(Transaction.time) ?? Date.now();

/** A run of changes held in the cell: its first change's user event and isolation, and when it started and last grew. */
export interface Run {
	event: string | undefined;
	before: boolean;
	first: number;
	last: number;
}

/** What a run's write carries: its time for the history, its user event, and whether it starts a step of its own. */
export interface Stamp {
	time: number;
	event: string | undefined;
	before: boolean;
}

export class Held {
	run: Run | null = null;
	/** The time the note's history has for the note's last change, and when that change was really made. */
	private stamped = 0;
	private made = 0;

	constructor(readonly pause = PAUSE) {}

	/** Whether a change of the cell's text can wait: one the history would join to typing before it. */
	holds(tr: Transaction): boolean {
		if (!tr.docChanged) return false;
		const isolate = tr.annotation(isolateHistory);
		if (isolate && isolate !== 'before') return false;
		const event = tr.annotation(Transaction.userEvent);
		return !event || JOINS.test(event);
	}

	/** Whether the run has to be written before this change joins it: the history would start a new step here. */
	splits(tr: Transaction): boolean {
		if (!this.run) return false;
		if (tr.annotation(isolateHistory)) return true;
		if (tr.annotation(Transaction.userEvent) === COMPOSE) return false;
		return timeOf(tr) - this.run.last >= this.pause;
	}

	/** Holds a change, starting a run or adding to it. */
	add(tr: Transaction): void {
		const time = timeOf(tr);
		this.run ??= { event: tr.annotation(Transaction.userEvent), before: tr.annotation(isolateHistory) === 'before', first: time, last: time };
		this.run.last = time;
	}

	/**
	 * What the run's write carries. The history compares a change's time with the time of the change before: stamped
	 * with that same time, the write joins it, as the run's first change would have; stamped with its own last change's,
	 * it doesn't, since a run only follows a pause or a change that can't be joined.
	 */
	stamp(): Stamp | null {
		const run = this.run;
		if (!run) return null;
		return { time: run.first - this.made < this.pause ? this.stamped : run.last, event: run.event, before: run.before };
	}

	/** Ends the run, once its write is in the note with `stamp`. */
	end(stamp: Stamp): void {
		if (!this.run) return;
		this.stamped = stamp.time;
		this.made = this.run.last;
		this.run = null;
	}

	/** Forgets the run without writing it. */
	drop(): void {
		this.run = null;
	}

	/** A change reached the note some other way: written at once by the cell, or made from elsewhere. */
	saw(tr: Transaction): void {
		if (!tr.docChanged) return;
		this.stamped = this.made = timeOf(tr);
	}
}
