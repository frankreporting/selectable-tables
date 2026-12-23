import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { summarize, summaryLines, type KnownMiss, type KnownMisses, type Result } from '../scripts/check-summary.mjs';

const seen = { date: '2026-12-23', plugin: 'abc1234', obsidian: '1.16.2' };
const known: KnownMiss[] = [
	{ name: 'Own 89: a right-click', issue: 'BMT-1', seen },
	{ name: 'Own 144: on the long table', error: 'Own 144: ', issue: 'BMT-2', seen },
	{ name: 'Own 129: deep in', themes: ['Baseline'], issue: 'BMT-3', seen },
	{ name: 'Own 15: Cmd+End', sometimes: true, issue: 'BMT-4', seen },
];
const pass = (name: string): Result => ({ name, ok: true, section: 'cells' });
const miss = (name: string, detail?: unknown): Result => ({ name, ok: false, section: 'cells', detail });

test('a miss is known only when the start of its name is on the list, not its number alone', () => {
	const summary = summarize([miss('Own 89: a right-click on a link'), miss('Own 89: another check')], known, '');
	assert.deepEqual(summary.known.map((each) => [each.name, each.issue]), [['Own 89: a right-click on a link', 'BMT-1']]);
	assert.deepEqual(summary.new.map((each) => each.name), ['Own 89: another check']);
});

test('a miss listed for one theme is new under another', () => {
	const results = [miss('Own 129: deep in a table')];
	assert.equal(summarize(results, known, 'Baseline').known.length, 1);
	assert.equal(summarize(results, known, '').new.length, 1);
});

test('an error that ended a section is known by the check it names, and says the rest did not run', () => {
	const error = (text: string) => miss('the check script itself', `Error: ${text}\n    at eval`);
	const summary = summarize([error('Own 144: row 1000 was not drawn'), error('no table found')], known, '');
	assert.equal(summary.known[0]?.issue, 'BMT-2');
	assert.equal(summary.new[0]?.name, 'no table found');
	const lines = summaryLines(summary);
	assert.equal(lines[1], "NOT ALL RAN: cells stopped early, so the checks left there weren't tested.");
	assert.ok(lines.includes("    It stopped the cells section early, so the checks after it didn't run."));
	assert.ok(lines.includes("    Own 144 stopped the cells section early, so the checks after it didn't run."));
});

test('an error that names no check is known only in the section it is listed for', () => {
	const list: KnownMiss[] = [{ name: 'Own 115: a click', error: 'TypeError: null', section: 'ranges', issue: 'BMT-5', seen }];
	const ended = (section: string): Result => ({ name: 'the check script itself', ok: false, section, detail: 'TypeError: null' });
	const summary = summarize([ended('ranges'), ended('cells')], list, '');
	assert.deepEqual([summary.known.length, summary.new.length], [1, 1]);
});

test('a known miss that passes can come off the list, unless it misses only sometimes or part of it still misses', () => {
	const passes = (...results: Result[]) => summarize(results, known, '').passes.map((each) => each.issue);
	assert.deepEqual(passes(pass('Own 89: a right-click on a link')), ['BMT-1']);
	assert.deepEqual(passes(pass('Own 89: a right-click on a link'), miss('Own 89: a right-click on a tag')), []);
	assert.deepEqual(passes(pass('Own 15: Cmd+End, then Cmd+Home')), []);
	assert.deepEqual(passes(pass('Own 1: something else')), []);
});

test('new failures are listed in full, then the known ones by issue, with what is wrong in plain words', () => {
	const lines = summaryLines(summarize([pass('Own 1: fine'), miss('Own 89: a right-click on a link'), miss('Own 71: a header cell')], known, ''), { 'BMT-1': 'Copy shows twice.' });
	assert.deepEqual(lines, [
		'3 checks, 2 failed: 1 new, 1 already failing on master',
		'',
		'NEW, so look at these:',
		'  Own 71: a header cell',
		'',
		'Already failing on master, by the issue that will fix them:',
		'  BMT-1, 1 check: Copy shows twice.',
		'    Own 89',
	]);
	assert.deepEqual(summaryLines(summarize([pass('Own 1: fine')], known, '')), ['1 check, none failed']);
});

test('every known miss names its issue, when it was seen, and a check the script still has', () => {
	const { issues, misses: list } = JSON.parse(readFileSync('scripts/known-misses.json', 'utf8')) as KnownMisses;
	const script = readFileSync('scripts/obsidian-check.js', 'utf8').replaceAll("\\'", "'");
	assert.deepEqual(Object.keys(issues).sort(), [...new Set(list.map((entry) => entry.issue))].sort());
	for (const entry of list) {
		assert.match(entry.issue, /^BMT-\d+$/, entry.name);
		assert.ok(entry.seen.date && entry.seen.plugin && entry.seen.obsidian, entry.name);
		assert.ok(script.includes(entry.name), `no check starts with: ${entry.name}`);
		// An error that doesn't name its check could come from anywhere, so it's known in one section only.
		if (entry.error) assert.ok(/^Own \d+: /.test(entry.error) || entry.section, `no check or section for: ${entry.error}`);
	}
});
