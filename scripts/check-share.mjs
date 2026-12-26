// How a check run is shared between windows, and what a section run again alone changes. Nothing here touches Obsidian,
// so test/check-share.test.ts tests it.
import { ENDED, WENT_ON, isSkipped } from './check-summary.mjs';

/** Minutes per section, for one no run has timed yet: the usual times before 12/23, tables with Own 35 shortened. */
const USUAL = { tables: 8, frozenCells: 8, rangeMenus: 9, cells: 5, edits: 5, drags: 4, oneHeader: 3, cellDrags: 2, cellEdits: 2, formatting: 2, typing: 2, layouts: 2 };

/** The jobs, each with its `section`, longest first, so the windows end at about the same time. `times` is minutes by section, from earlier runs. */
export function longestFirst(jobs, times = {}) {
	const time = ({ section }) => times[section] ?? USUAL[section] ?? 1;
	return [...jobs].sort((a, b) => time(b) - time(a));
}

/** The minutes by section to keep for the next run: those known before, and this run's own for each section that finished. */
export function timesAfter(times, report) {
	const next = { ...times };
	for (const each of report) if (each.ended === 'done' && each.seconds) next[each.section] = Math.round(each.seconds / 6) / 10;
	return next;
}

const ended = (result) => result.name === ENDED || String(result.name).startsWith('the runner stopped ');

/** The same check, or, for an error that skipped checks or ended the section, the same error: those share a name. */
const same = (a, b) => a.name === b.name && (![ENDED, WENT_ON].includes(a.name) || String(a.detail).split('\n')[0] === String(b.detail).split('\n')[0]);

/**
 * A section's results once it has run again alone: the second run's, which count. `passedAlone` holds the misses of the
 * first run that passed then. A miss the second run says nothing about, such as when an error ended it early, stays.
 */
export function mergeRerun(first, again) {
	const cutShort = again.some((result) => ended(result) && !result.ok);
	const passes = (miss) => {
		// An error that ended the section names no check of its own: it's gone when the second run got to its end.
		if (ended(miss)) return !cutShort;
		// One that skipped checks is gone when each of them ran, whatever they found.
		if (miss.name === WENT_ON) return !cutShort && !again.some((result) => same(result, miss)) && (miss.skipped ?? []).every((name) => again.some((result) => isSkipped(result.name, name)));
		const matches = again.filter((result) => same(result, miss));
		return matches.length > 0 && matches.every((result) => result.ok);
	};
	const misses = first.filter((result) => !result.ok);
	const stays = misses.filter((miss) => !passes(miss) && !again.some((result) => same(result, miss) && !result.ok));
	return { results: [...again, ...stays], passedAlone: misses.filter(passes) };
}
