// The end of a check run in short: which misses are new, and which master's build has too, from known-misses.json.
// Nothing here touches Obsidian, so test/check-summary.test.ts tests it.
//
// A known miss is { name, error?, section?, themes?, issue, sometimes?, seen }:
//   name       how the check's name starts, far enough to tell it from others with the same number
//   error      how the error starts that the check stops its section with, when it can
//   section    the section that error ends, for an error that doesn't name its check
//   themes     the themes it misses under, '' for Obsidian's own; without it, every theme
//   issue      the Linear issue that will fix it; the pull request that does takes it off the list
//   sometimes  true when it passes in some runs, so a pass says nothing
//   seen       when it last missed on master: the date, the plugin's commit and Obsidian's version

/** The result obsidian-check.js adds when an error ends a section, so the checks after it didn't run. */
export const ENDED = 'the check script itself';

const under = (entry, theme) => !entry.themes || entry.themes.includes(theme);

/** The error that ended a section, without its stack, or null when the result is a check's own. */
function errorOf(result) {
	if (result.name !== ENDED) return null;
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
		const miss = { name: error ?? String(result.name), section: result.section, ended: error !== null };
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
	const ending = (miss) => (miss.ended ? `; it ended the ${miss.section} section, so the checks after it didn't run` : '');
	for (const miss of summary.new) lines.push(`NEW    ${short(miss.name)}${ending(miss)}`);
	for (const miss of summary.known) lines.push(`known  ${short(miss.name)} (${miss.issue})${ending(miss)}`);
	for (const miss of summary.passedAlone ?? []) lines.push(`alone  ${short(miss.name)}: it missed beside other windows, and passed when the ${miss.section} section ran again alone`);
	for (const pass of summary.passes) lines.push(`passes ${short(pass.name)} (${pass.issue}): it's on the list of known misses, and can come off`);
	return lines;
}
