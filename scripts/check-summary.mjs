// The end of a check run in short: which misses are new, and which master's build has too, from known-misses.json.
// Nothing here touches Obsidian, so test/check-summary.test.ts tests it.
//
// known-misses.json is { issues, misses }: issues says in plain words what's wrong, by the Linear issue that will fix it.
// A known miss, one check that fails, is { name, error?, section?, themes?, issue, sometimes?, seen }:
//   name       how the check's name starts, far enough to tell it from others with the same number
//   error      how the error starts that the check stops its section with, when it can
//   section    the section that error ends, for an error that doesn't name its check
//   themes     the themes it misses under, '' for Obsidian's own; without it, every theme
//   issue      the Linear issue that will fix it; the pull request that does takes it off the list
//   sometimes  true when it passes in some runs, so a pass says nothing
//   seen       when it last missed on master: the date, the plugin's commit and Obsidian's version

/** The result obsidian-check.js adds when an error ends a section, so the checks after it didn't run. */
const ENDED = 'the check script itself';

const under = (entry, theme) => !entry.themes || entry.themes.includes(theme);

/** The error that ended a section, without its stack, or null when the result is a check's own. */
function errorOf(result) {
	if (result.name !== ENDED) return null;
	return String(result.detail ?? '').split('\n')[0].replace(/^Error: /, '');
}

/** Sorts a run's misses into new and known, and finds the known ones that now pass. */
export function summarize(results, known, theme) {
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
		if (entry.sometimes) continue;
		const ran = results.filter((result) => String(result.name).startsWith(entry.name));
		if (ran.length && ran.every((result) => result.ok)) summary.passes.push({ name: ran[0].name, issue: entry.issue });
	}
	return summary;
}

/** A check's label, such as Own 115, and what it checks, on one line. */
function parts(name) {
	const [, label, rest] = /^([A-Z][A-Za-z]* [A-Z]?\d+[a-z]?):? (.*)$/s.exec(name) ?? [null, '', name];
	return { label, text: rest.replace(/\s+/g, ' ') };
}

const count = (n) => `${n} check${n === 1 ? '' : 's'}`;

/** The summary as the lines a run ends with: new failures in full, then the known ones by the issue that will fix them. */
export function summaryLines(summary, issues = {}) {
	const missed = summary.new.length + summary.known.length;
	const lines = [`${count(summary.checks)}, ${missed ? `${missed} failed: ${summary.new.length} new, ${summary.known.length} already failing on master` : 'none failed'}`];
	const early = [...new Set([...summary.new, ...summary.known].filter((miss) => miss.ended).map((miss) => miss.section))];
	if (early.length) lines.push(`NOT ALL RAN: ${early.join(', ')} stopped early, so the checks left there weren't tested.`);
	const stopped = (miss) => `It stopped the ${miss.section} section early, so the checks after it didn't run.`;
	if (summary.new.length) lines.push('', 'NEW, so look at these:');
	for (const miss of summary.new) {
		const { label, text } = parts(miss.name);
		lines.push(`  ${label ? `${label}: ` : ''}${text}`);
		if (miss.ended) lines.push(`    ${stopped(miss)}`);
	}
	if (summary.known.length) lines.push('', 'Already failing on master, by the issue that will fix them:');
	for (const issue of [...new Set(summary.known.map((miss) => miss.issue))].sort()) {
		const misses = summary.known.filter((miss) => miss.issue === issue);
		lines.push(`  ${issue}, ${count(misses.length)}: ${issues[issue] ?? ''}`.trimEnd());
		const labels = [...new Set(misses.map((miss) => parts(miss.name).label).filter(Boolean))];
		if (labels.length) lines.push(`    ${labels.join(', ')}`);
		for (const miss of misses.filter((each) => each.ended)) lines.push(`    ${stopped(miss).replace('It', parts(miss.name).label || 'An error')}`);
	}
	if (summary.passes.length) lines.push('', 'Passes now, so take it off scripts/known-misses.json:');
	for (const pass of summary.passes) lines.push(`  ${pass.name.replace(/\s+/g, ' ')} (${pass.issue})`);
	return lines;
}
