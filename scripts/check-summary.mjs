// The end of a check run in short: which misses are new, and which master's build has too, from known-misses.json.
// Nothing here touches Obsidian, so test/check-summary.test.ts tests it.
//
// A known miss is { name, error?, section?, themes?, issue, sometimes?, seen }:
//   name       how the check's name starts, far enough to tell it from others with the same number
//   error      how the error starts that the check stops its part of the section with, or the section, when it can
//   section    the section that error comes in, for an error that doesn't name its check
//   themes     the themes it misses under, '' for Obsidian's own; without it, every theme
//   issue      the Linear issue that will fix it; the pull request that does takes it off the list
//   sometimes  true when it passes in some runs, so a pass says nothing
//   seen       when it last missed on master: the date, the plugin's commit and Obsidian's version

/** The result obsidian-check.js adds when an error ends a section, so the checks after it didn't run. */
export const ENDED = 'the check script itself';

/** The result it adds when an error skips the rest of one part: `skipped` holds the names of the checks that didn't run, `maybe` those of checks that ran for some notes or cases and may have had more to come. */
export const WENT_ON = 'an error, and the run went on';

/** Whether a check is the one a skipped name stands for, where an ellipsis is what the name takes from a variable. */
export function isSkipped(name, skipped) {
	const pieces = skipped.split('…').map((each) => each.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
	return new RegExp(`^${pieces.join('.*')}$`, 's').test(String(name));
}

const under = (entry, theme) => !entry.themes || entry.themes.includes(theme);

/** The error that skipped checks or ended a section, without its stack, or null when the result is a check's own. */
function errorOf(result) {
	if (result.name !== ENDED && result.name !== WENT_ON) return null;
	return String(result.detail ?? '').split('\n')[0].replace(/^Error: /, '');
}

/**
 * Sorts a run's misses into new and known, and finds the known ones that now pass. `passedAlone` is the misses that
 * passed when their section ran again alone, so they came only from running beside other windows.
 */
export function summarize(results, known, theme, passedAlone = []) {
	const here = known.filter((entry) => under(entry, theme));
	const summary = { checks: results.length, new: [], known: [], passes: [] };
	for (const result of results) {
		if (result.ok) continue;
		const error = errorOf(result);
		const entry = here.find((each) => (error === null ? String(result.name).startsWith(each.name) : !!each.error && error.startsWith(each.error) && (!each.section || each.section === result.section)));
		const miss = { name: error ?? String(result.name), section: result.section, ended: result.name === ENDED, ...(result.name === WENT_ON ? { skipped: result.skipped ?? [], maybe: result.maybe ?? [] } : {}) };
		if (entry) summary.known.push({ ...miss, issue: entry.issue });
		else summary.new.push(miss);
	}
	for (const entry of here) {
		// One that passed only when its section ran again alone still misses.
		if (entry.sometimes || passedAlone.some((result) => String(result.name).startsWith(entry.name))) continue;
		const ran = results.filter((result) => String(result.name).startsWith(entry.name));
		if (ran.length && ran.every((result) => result.ok)) summary.passes.push({ name: ran[0].name, issue: entry.issue });
	}
	if (passedAlone.length) summary.passedAlone = passedAlone.map((result) => ({ name: errorOf(result) ?? String(result.name), section: result.section }));
	return summary;
}

/** A name on one line: its number, then what it checks, cut short at a word. */
function short(name) {
	const [, label, rest] = /^([A-Z][A-Za-z]* [A-Z]?\d+[a-z]?):? (.*)$/s.exec(name) ?? [null, '', name];
	const text = rest.replace(/\s+/g, ' ');
	return `${label.padEnd(10)} ${text.length > 90 ? `${text.slice(0, 90).replace(/\s+\S*$/, '')}…` : text}`.trimStart();
}

/** The summary as the lines a run ends with. */
export function summaryLines(summary) {
	const missed = summary.new.length + summary.known.length;
	const lines = [`${summary.checks} checks, ${missed ? `${missed} missed: ${summary.new.length} new, ${summary.known.length} known on master` : 'none missed'}`];
	const ending = (miss) => {
		if (miss.ended) return `; it ended the ${miss.section} section, so the checks after it didn't run`;
		if (!miss.skipped) return '';
		const count = miss.skipped.length;
		return `; an error in the ${miss.section} section, which skipped ${count ? `${count === 1 ? 'this check' : `these ${count} checks`} and went on:` : `no ${miss.maybe?.length ? 'whole ' : ''}check and went on${miss.maybe?.length ? ':' : ''}`}`;
	};
	const add = (miss, line) => {
		lines.push(`${line}${ending(miss)}`);
		for (const name of miss.skipped ?? []) lines.push(`         skipped  ${short(name)}`);
		for (const name of miss.maybe ?? []) lines.push(`         in part  ${short(name)}: it ran, perhaps not for every case`);
	};
	for (const miss of summary.new) add(miss, `NEW    ${short(miss.name)}`);
	for (const miss of summary.known) add(miss, `known  ${short(miss.name)} (${miss.issue})`);
	for (const miss of summary.passedAlone ?? []) lines.push(`alone  ${short(miss.name)}: it missed beside other windows, and passed when the ${miss.section} section ran again alone`);
	for (const pass of summary.passes) lines.push(`passes ${short(pass.name)} (${pass.issue}): it's on the list of known misses, and can come off`);
	return lines;
}

/** A check's number, such as Own 96, or its whole name when it has none. */
const numberOf = (name) => /^[A-Za-z]+ [A-Z]?\d+[a-z]?(?=\W|$)/.exec(name)?.[0] ?? name;

/**
 * The checks that took longest, by number, since one number can have several results. A check reported at once with the
 * one before it was timed together with it, so it's named there, under `with`.
 */
export function slowest(results, count = 10) {
	const checks = new Map();
	let timed = null;
	for (const result of results) {
		if (typeof result.seconds !== 'number') continue;
		const number = numberOf(String(result.name));
		const key = `${result.section}: ${number}`;
		if (timed && timed.section === result.section && timed.number !== number && result.seconds < 0.1) {
			timed.with.add(number);
			continue;
		}
		if (!checks.has(key)) checks.set(key, { number, name: String(result.name), section: result.section, seconds: 0, with: new Set() });
		timed = checks.get(key);
		timed.seconds += result.seconds;
	}
	return [...checks.values()].sort((a, b) => b.seconds - a.seconds).slice(0, count).map((each) => ({ ...each, seconds: Math.round(each.seconds * 10) / 10, with: [...each.with] }));
}

/** The slowest checks as the lines a run ends with. */
export function slowestLines(results, count = 10) {
	const list = slowest(results, count);
	if (!list.length) return [];
	const lines = [`The ${list.length} slowest checks, each with its setup:`];
	for (const each of list) {
		const others = each.with.length > 3 ? `${each.with.slice(0, 3).join(', ')} and ${each.with.length - 3} more` : each.with.join(', ');
		lines.push(`${each.seconds.toFixed(1).padStart(7)} s  ${short(each.name)} (${each.section}${others ? `, timed together with ${others}` : ''})`);
	}
	return lines;
}
