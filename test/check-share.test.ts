import { test } from 'node:test';
import assert from 'node:assert/strict';
import { longestFirst, mergeRerun, timesAfter } from '../scripts/check-share.mjs';
import { ENDED, summarize, summaryLines, WENT_ON, type Result } from '../scripts/check-summary.mjs';

const pass = (name: string): Result => ({ name, ok: true, section: 'cells' });
const miss = (name: string, detail?: unknown): Result => ({ name, ok: false, section: 'cells', detail });
const names = (results: Result[]) => results.map((each) => each.name);

test('sections go out longest first, by the last run\'s times where there are any', () => {
	const order = (sections: string[], times?: Record<string, number>) => longestFirst(sections.map((section) => ({ section })), times).map((job) => job.section);
	assert.deepEqual(order(['fallback', 'cells', 'tables']), ['tables', 'cells', 'fallback']);
	assert.deepEqual(order(['fallback', 'cells', 'tables'], { fallback: 20 }), ['fallback', 'tables', 'cells']);
});

test('a run keeps the times of sections it did not finish', () => {
	const report = [{ section: 'cells', ended: 'done', seconds: 90 }, { section: 'tables', ended: 'stopped: nothing new', seconds: 600 }];
	assert.deepEqual(timesAfter({ cells: 5, tables: 8 }, report), { cells: 1.5, tables: 8 });
});

test('a miss that passes when its section runs again alone counts as passed, and is named', () => {
	const merged = mergeRerun([pass('Own 1'), miss('Own 2')], [pass('Own 1'), pass('Own 2')]);
	assert.deepEqual(names(merged.passedAlone), ['Own 2']);
	assert.ok(merged.results.every((each) => each.ok));
});

test('a miss in both runs counts once, and one only in the second counts too', () => {
	const merged = mergeRerun([miss('Own 1'), pass('Own 2')], [miss('Own 1'), miss('Own 2')]);
	assert.deepEqual(names(merged.results.filter((each) => !each.ok)), ['Own 1', 'Own 2']);
	assert.deepEqual(merged.passedAlone, []);
});

test('a miss the second run never got to stays a miss', () => {
	const merged = mergeRerun([pass('Own 1'), miss('Own 2')], [pass('Own 1'), miss(ENDED, 'Error: no table found')]);
	assert.deepEqual(names(merged.results.filter((each) => !each.ok)), [ENDED, 'Own 2']);
	assert.deepEqual(merged.passedAlone, []);
});

test('an error that ended the first run is gone only when the second got to its end', () => {
	const first = [pass('Own 1'), miss(ENDED, 'Error: not drawn')];
	assert.deepEqual(names(mergeRerun(first, [pass('Own 1'), pass('Own 2')]).passedAlone), [ENDED]);
	assert.deepEqual(mergeRerun(first, [pass('Own 1'), miss(ENDED, 'Error: not drawn')]).passedAlone, []);
	const stopped = miss('the runner stopped the cells section: nothing new for 10 min');
	assert.deepEqual(mergeRerun([stopped], [miss('the runner stopped the cells section: nothing new for 11 min')]).passedAlone, []);
});

test('a new error that ended the first run is not hidden by another that ends the second', () => {
	const merged = mergeRerun([miss(ENDED, 'Error: brand new\n at a')], [miss(ENDED, 'Error: known one\n at b')]);
	assert.deepEqual(merged.results.map((each) => String(each.detail).split('\n')[0]), ['Error: known one', 'Error: brand new']);
	assert.equal(mergeRerun([miss(ENDED, 'Error: same\n at a')], [miss(ENDED, 'Error: same\n at b')]).results.length, 1);
});

test('the summary names what passed only alone, and does not count it as missed', () => {
	const lines = summaryLines(summarize([pass('Own 2: a fast scroll')], [], '', [miss('Own 2: a fast scroll')]));
	assert.deepEqual(lines, ['1 checks, none missed', 'alone  Own 2      a fast scroll: it missed beside other windows, and passed when the cells section ran again alone']);
});

test('an error the first run went on after is gone only when the checks it skipped ran in the second', () => {
	const error = (text: string, skipped: string[]): Result => ({ ...miss(WENT_ON, `Error: ${text}\n at a`), skipped });
	const first = [pass('Own 1: a'), error('not drawn', ['Own 2: in …, a swipe', 'Own 3: b'])];
	const again = (...results: Result[]) => mergeRerun(first, results);
	assert.deepEqual(names(again(pass('Own 1: a'), pass('Own 2: in a phone, a swipe'), pass('Own 3: b')).passedAlone), [WENT_ON]);
	assert.deepEqual(names(again(pass('Own 1: a'), pass('Own 2: in a phone, a swipe'), miss('Own 3: b')).results.filter((each) => !each.ok)), ['Own 3: b']);
	assert.equal(again(pass('Own 1: a'), error('another', ['Own 3: b'])).results.filter((each) => !each.ok).length, 2);
	assert.equal(again(pass('Own 1: a'), error('not drawn', ['Own 3: b'])).results.filter((each) => !each.ok).length, 1);
});
