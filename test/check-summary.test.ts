import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ENDED, slowest, slowestLines, summarize, summaryLines, WENT_ON, type KnownMiss, type Result } from '../scripts/check-summary.mjs';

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
	assert.match(lines[1] ?? '', /^NEW {4}no table found; it ended the cells section, so the checks after it didn't run$/);
	assert.match(lines[2] ?? '', /^known {2}Own 144 {4}row 1000 was not drawn \(BMT-2\); it ended the cells section/);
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

test('the first line counts the misses, new ones first', () => {
	const lines = summaryLines(summarize([pass('Own 1: fine'), miss('Own 89: a right-click on a link'), miss('Own 71: a header cell')], known, ''));
	assert.deepEqual(lines, ['3 checks, 2 missed: 1 new, 1 known on master', 'NEW    Own 71     a header cell', 'known  Own 89     a right-click on a link (BMT-1)']);
	assert.deepEqual(summaryLines(summarize([pass('Own 1: fine')], known, '')), ['1 checks, none missed']);
});

test('every known miss names its issue, when it was seen, and a check the script still has', () => {
	const list = JSON.parse(readFileSync('scripts/known-misses.json', 'utf8')) as KnownMiss[];
	const script = readFileSync('scripts/obsidian-check.js', 'utf8').replaceAll("\\'", "'");
	for (const entry of list) {
		assert.match(entry.issue, /^BMT-\d+$/, entry.name);
		assert.ok(entry.seen.date && entry.seen.plugin && entry.seen.obsidian, entry.name);
		assert.ok(script.includes(entry.name), `no check starts with: ${entry.name}`);
		// An error that doesn't name its check could come from anywhere, so it's known in one section only.
		if (entry.error) assert.ok(/^Own \d+: /.test(entry.error) || entry.section, `no check or section for: ${entry.error}`);
	}
});

test('a known miss that passed only when its section ran again alone stays on the list', () => {
	const passed = pass('Own 89: a right-click on a link');
	assert.equal(summarize([passed], known, '').passes.length, 1);
	assert.deepEqual(summarize([passed], known, '', [passed]).passes, []);
});

test('an error the run went on after names the checks it skipped, and is known by the check it names', () => {
	const error = (text: string, skipped: string[]): Result => ({ ...miss(WENT_ON, `Error: ${text}\n    at eval`), skipped });
	const summary = summarize([error('no table found', ['Own 7: a drag', 'Own 8: a click']), error('Own 144: not drawn', ['Own 144: on the long table']), { ...error('late', []), maybe: ['Own 3: off by …'] }], known, '');
	assert.deepEqual(summaryLines(summary).slice(1), [
		'NEW    no table found; an error in the cells section, which skipped these 2 checks and went on:',
		'         skipped  Own 7      a drag',
		'         skipped  Own 8      a click',
		'NEW    late; an error in the cells section, which skipped no whole check and went on:',
		'         in part  Own 3      off by …: it ran, perhaps not for every case',
		'known  Own 144    not drawn (BMT-2); an error in the cells section, which skipped this check and went on:',
		'         skipped  Own 144    on the long table',
	]);
});

test('the slowest checks add up by number, and name the checks timed together with them', () => {
	const timed = (name: string, seconds: number, section = 'cells'): Result => ({ name, ok: true, section, seconds });
	const results = [timed('Own 1: a', 3), timed('Own 2: b', 0), timed('Own 1: c', 2.5), timed('Own 1 times (ms)', 0), timed('Own 3: d', 4), timed('Own 1: e', 1, 'edits'), timed('Own 9: f', 0, 'drags')];
	assert.deepEqual(slowest(results, 3).map((each) => [each.number, each.section, each.seconds, each.with]), [['Own 1', 'cells', 5.5, ['Own 2']], ['Own 3', 'cells', 4, []], ['Own 1', 'edits', 1, []]]);
	assert.deepEqual(slowestLines(results, 1), ['The 1 slowest checks, each with its setup:', '    5.5 s  Own 1      a (cells, timed together with Own 2)']);
	assert.deepEqual(slowestLines([pass('Own 1: untimed')]), []);
});

test('the check script and the summary call an error by the same names', () => {
	const script = readFileSync('scripts/obsidian-check.js', 'utf8');
	for (const name of [ENDED, WENT_ON]) assert.ok(script.includes(`name: '${name}'`), name);
});
