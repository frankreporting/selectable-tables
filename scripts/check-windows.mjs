// A check run shared between several windows at once, for run-check.mjs (BMT-191). Each window holds a copy of the test
// vault, BMT Check 1 to 4, made fresh from this repo for each run: git's notes, the generated ones, this repo's build,
// and the test vault's theme. Each is run by a run-check.mjs of its own (--worker), which asks here for its next section.
//
// The windows open and close with the automate-obsidian skill's obsidian-vault.mjs, at OBSIDIAN_VAULT_TOOL or in
// ~/.claude/skills. It takes the front lock for each, and stops while someone is testing by hand (exit code 2).
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { longestFirst, mergeRerun } from './check-share.mjs';
import { summarize } from './check-summary.mjs';

export const TOOL = process.env.OBSIDIAN_VAULT_TOOL ?? path.join(homedir(), '.claude/skills/automate-obsidian/scripts/obsidian-vault.mjs');
const VAULTS = path.join(homedir(), 'Library/Application Support/obsidian/obsidian.json');
/** What runs in each window. A test can stand in for it. */
const RUNNER = fileURLToPath(new URL('./run-check.mjs', import.meta.url));
export const NOTES = 'test-vault/Selectable Tables Test';
export const PLUGIN = '.obsidian/plugins/selectable-tables';
const FRONT = '/tmp/obsidian-front.lock';
const nameOf = (n) => `BMT Check ${n}`;
const isCopy = (folder) => /^BMT Check \d+$/.test(path.basename(folder));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The vaults Obsidian lists, with their IDs, or null when its list can't be read, as when it's caught being written. */
export function readVaults() {
	try {
		return Object.entries(JSON.parse(readFileSync(VAULTS, 'utf8')).vaults ?? {}).map(([id, vault]) => ({ id, path: vault.path, open: vault.open === true }));
	} catch (error) {
		return error.code === 'ENOENT' ? [] : null;
	}
}

/** The same, with none for a list that can't be read. Read from Obsidian's own file, since a call to a closed vault opens it. */
export const listedVaults = () => readVaults() ?? [];

/** Whether a vault, by ID, name or folder, has a window. A call to one that hasn't would open it, or start Obsidian. */
export function isOpen(vault) {
	const at = listedVaults().find((each) => each.id === vault || each.path === vault || path.basename(each.path) === vault);
	return !!at?.open && spawnSync('pgrep', ['-ix', 'obsidian']).status === 0;
}

/** How long one call to the tool may wait for the front lock, in minutes. */
const LOCK_WAIT = '5';
const waited = (answer) => answer.code === 1 && /^Waited \d+ minutes/m.test(answer.err);
/** Whether another vault's window, not a copy's, doesn't answer: the tool then does nothing, after a minute and a half. */
const othersSilent = (answer) => {
	const name = /^(.+)'s window isn't answering/m.exec(answer.err)?.[1];
	return answer.code === 1 && !!name && !isCopy(name);
};

/** One call to the vault tool: its exit code and what it said. In a group of its own, so Ctrl+C doesn't cut it midway. */
export function tool(command, onStart = () => {}) {
	return new Promise((resolve) => {
		const child = spawn(process.execPath, [TOOL, ...command], { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
		onStart(child);
		let out = '';
		let err = '';
		child.stdout.on('data', (data) => (out += data));
		child.stderr.on('data', (data) => (err += data));
		child.on('error', (error) => resolve({ code: 1, out: '', err: String(error.message) }));
		child.on('close', (code) => resolve({ code: code ?? 1, out: out.trim(), err: err.trim() }));
	});
}

/** The copies the tool opened, in this run or one that was cut off, from any clone. Null when it can't say. */
export async function openedCopies() {
	if (!existsSync(TOOL)) return null;
	for (let i = 0; i < 4; i++) {
		const answer = await tool(['list', '--json']);
		if (answer.code === 0 && !answer.out.startsWith('[')) return [];
		try {
			if (answer.code === 0) return JSON.parse(answer.out).filter((each) => isCopy(each.path));
		} catch {
			// Asked again below.
		}
		// Obsidian's own list can be caught as it's written.
		await sleep(1000);
	}
	return null;
}

/** In the test vault's window: the copies whose window doesn't answer, by title, since the page can't say. Closes them with `destroy`. */
const silentCode = (names, destroy) => `(async () => {
	const names = ${JSON.stringify(names)};
	const { setTimeout: later } = require('timers');
	const windows = require('electron').remote.BrowserWindow.getAllWindows().filter((each) => !each.isDestroyed());
	const silent = [];
	await Promise.all(windows.map(async (win) => {
		const title = win.getTitle();
		const name = names.find((each) => title === each || title.includes(' - ' + each + ' - '));
		if (!name) return;
		const late = new Promise((resolve) => later(() => resolve(false), 8000));
		if (await Promise.race([win.webContents.executeJavaScript('true').catch(() => false), late])) return;
		silent.push(name);
		if (!${destroy}) return;
		// A window closed while minimized can leave a blank one on the screen, so it's restored first, unseen. A hidden one doesn't.
		if (win.isMinimized()) {
			win.setOpacity(0);
			win.restore();
		}
		await new Promise((resolve) => later(resolve, 300));
		win.destroy();
	}));
	return JSON.stringify({ silent });
})()`;

/**
 * In a copy's window, which is hidden and was never shown: sizes it for the checks, with its sidebars closed. A narrow
 * pane fails checks that have nothing wrong. A window sized while minimized instead falls to 1 frame a second for good
 * the next time a sidebar moves, as two sections move one. A hidden one doesn't (BMT-191, Obsidian 1.16.2).
 */
export const SIZE_COPY = `(async () => {
	const { screen, getCurrentWindow } = require('electron').remote;
	const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
	const win = getCurrentWindow();
	const area = screen.getPrimaryDisplay().workArea;
	win.setBounds({ x: area.x, y: area.y, width: Math.min(area.width, 1512), height: Math.min(area.height, 900) });
	app.workspace.leftSplit?.collapse();
	app.workspace.rightSplit?.collapse();
	await pause(400);
	return JSON.stringify({ hidden: !win.isVisible() && !win.isMinimized() });
})()`;

/** In the test vault's window: deletes what Obsidian keeps for a vault by its ID after it's off its list. */
export const forgetCode = (ids) => `(async () => {
	const ids = ${JSON.stringify(ids)};
	const ours = (name) => ids.some((id) => name.startsWith(id));
	for (const { name } of await indexedDB.databases()) {
		if (name && ours(name)) await new Promise((resolve) => {
			const request = indexedDB.deleteDatabase(name);
			request.onsuccess = request.onerror = request.onblocked = () => resolve();
		});
	}
	for (const key of Object.keys(localStorage)) if (ours(key)) localStorage.removeItem(key);
	return JSON.stringify({ done: true });
})()`;

/** Who holds the front lock, or null. */
export const frontOwner = () => {
	try {
		return Object.fromEntries(readFileSync(`${FRONT}/owner`, 'utf8').split('\n').filter(Boolean).map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
	} catch {
		return null;
	}
};

/** Whether a front lock was left behind, by the skill's rule: its process ended, its time passed, or a minute with no owner. */
export function frontAbandoned(owner) {
	if (!owner) return existsSync(FRONT) && Date.now() - statSync(FRONT).mtimeMs > 60_000;
	if (/^\d+$/.test(owner.until) && Number(owner.until) * 1000 < Date.now()) return true;
	if (!/^\d+$/.test(owner.pid)) return false;
	try {
		process.kill(Number(owner.pid), 0);
		return false;
	} catch (error) {
		return error.code !== 'EPERM';
	}
}

/** Runs `work` under the front lock. False without running it when the lock stays held for 2 minutes, or a hand test holds it. */
async function underFrontLock(what, userSaidGo, work) {
	const session = process.env.CLAUDE_CODE_SESSION_ID ?? '-';
	for (let i = 0; ; i++) {
		try {
			mkdirSync(FRONT);
			break;
		} catch {
			const owner = frontOwner();
			if (frontAbandoned(owner)) {
				rmSync(FRONT, { recursive: true, force: true });
				continue;
			}
			// Held by this chat, or by a hand test whose tester agreed: go ahead, and leave the lock to its holder.
			if ((owner && owner.kind !== 'tool' && session !== '-' && owner.session === session) || (owner?.kind === 'hand' && userSaidGo)) {
				await work();
				return true;
			}
			if (owner?.kind === 'hand' || i >= 60) return false;
			await sleep(2000);
		}
	}
	try {
		writeFileSync(`${FRONT}/owner`, `pid=${process.pid}\nuntil=${Math.round(Date.now() / 1000) + 60}\nsession=${session}\nwhat=${what}\n`);
		await work();
	} finally {
		if (frontOwner()?.pid === String(process.pid)) rmSync(FRONT, { recursive: true, force: true });
	}
	return true;
}

/**
 * Closes every copy the tool has open, takes it off Obsidian's list, and deletes its folder. `mine` are those this run
 * opened, for when the tool can't list them. Returns the names of those still open.
 */
export async function closeCopies({ say, evaluate, json, vault, userSaidGo, mine = [] }) {
	const listed = await openedCopies();
	if (!listed) say("warning: the vault tool couldn't say which windows are open");
	const copies = listed ?? mine;
	if (!copies.length) return listed ? [] : ['any window an earlier run opened'];
	const flags = ['--wait', LOCK_WAIT, ...(userSaidGo ? ['--user-said-go'] : [])];
	const ids = new Map(copies.map((each) => [each.path, listedVaults().find((at) => at.path === each.path)?.id]).filter(([, id]) => /^[0-9a-f]{16}$/.test(id ?? '')));
	const names = copies.map((each) => each.name);
	// The tool closes nothing while any window doesn't answer, so those go first.
	const closeSilent = async () => {
		// Someone testing by hand may have the test vault in front, which this asks. The tool's close then says so.
		const owner = frontOwner();
		if (owner?.kind === 'hand' && !userSaidGo && owner.session !== process.env.CLAUDE_CODE_SESSION_ID && !frontAbandoned(owner)) return;
		const silent = isOpen(vault) ? json(evaluate(silentCode(names, false), 20_000))?.silent : null;
		if (!silent?.length) return;
		await underFrontLock(`closing ${silent.join(', ')}, which stopped answering`, userSaidGo, async () => {
			const closed = json(evaluate(silentCode(silent, true), 20_000))?.silent ?? [];
			if (closed.length) say(`closed a window that had stopped answering: ${closed.join(', ')}`);
			await sleep(1000);
		});
	};
	let left = copies;
	let answer = null;
	// Held by another chat or by someone testing by hand, or a window that isn't a copy hangs: the rest would only wait as long again.
	const giveUp = () => answer && (answer.code === 2 || waited(answer) || othersSilent(answer));
	for (let pass = 0; pass < 2 && left.length; pass++) {
		await closeSilent();
		const still = [];
		for (const each of left) {
			if (giveUp()) {
				still.push(each);
				continue;
			}
			answer = await tool(['close', each.path, '--issue', each.issue, ...flags]);
			if (answer.code !== 0) {
				still.push(each);
				say(`${each.name} didn't close: ${answer.err || answer.out}`);
				continue;
			}
			// Only a folder a run made: <repo>/test-vault/copies/<n>/BMT Check <n>.
			const folder = path.dirname(each.path);
			if (path.basename(path.dirname(folder)) !== 'copies') continue;
			try {
				rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
			} catch (error) {
				say(`warning: couldn't delete ${folder}: ${error.message}`);
			}
		}
		left = still;
		if (giveUp()) break;
	}
	const gone = [...ids].filter(([target]) => !left.some((each) => each.path === target)).map(([, id]) => id);
	if (gone.length && answer.code !== 2 && isOpen(vault)) evaluate(forgetCode(gone), 20_000);
	if (left.length) return left.map((each) => each.name);
	say(`closed ${names.join(', ')}`);
	return [];
}

/**
 * Fills an empty folder with a copy of the test vault: its notes, as git has them last committed or, with `asSaved`, as
 * this folder's files are now, the generated notes, the look of the test vault at `testVault`, and this repo's build.
 */
export function fillVault(vault, { repo, testVault, asSaved = false }) {
	mkdirSync(vault, { recursive: true });
	const must = (run, what) => {
		if (run.status !== 0) throw new Error(`${what} failed: ${String(run.stderr || run.error || run.stdout).slice(0, 500)}`);
		return run;
	};
	if (asSaved) {
		const files = must(spawnSync('git', ['-C', repo, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', NOTES], { encoding: 'utf8' }), "listing git's notes");
		for (const file of files.stdout.split('\0').filter(Boolean)) {
			const from = path.join(repo, file);
			// One deleted here and not yet committed.
			if (existsSync(from)) cpSync(from, path.join(vault, path.relative(NOTES, file)));
		}
	} else {
		const notes = must(spawnSync('git', ['-C', repo, 'archive', 'HEAD', NOTES], { maxBuffer: 1 << 28 }), "reading git's notes");
		must(spawnSync('tar', ['-x', '-C', vault, '--strip-components=2'], { input: notes.stdout }), "copying git's notes");
	}
	must(spawnSync(process.execPath, ['scripts/make-table-notes.mjs', '--if-missing', vault], { cwd: repo, encoding: 'utf8' }), 'writing the large notes');
	for (const each of ['themes', 'snippets', 'appearance.json', 'core-plugins.json']) {
		const from = path.join(testVault, '.obsidian', each);
		if (existsSync(from)) cpSync(from, path.join(vault, '.obsidian', each), { recursive: true });
	}
	must(spawnSync(process.execPath, ['scripts/install-test-vault.mjs', '--to', path.join(vault, PLUGIN)], { cwd: repo, encoding: 'utf8' }), 'copying the build');
}

/** Makes copy `n` from scratch. */
function makeCopy(n, repo, testVault) {
	const folder = path.join(repo, 'test-vault', 'copies', String(n));
	const vault = path.join(folder, nameOf(n));
	rmSync(folder, { recursive: true, force: true });
	fillVault(vault, { repo, testVault });
	return vault;
}

/**
 * Runs the sections in `count` windows at once, then each section with a new miss again alone. Always closes the windows
 * it opened. Returns the results, or a `code` with no report when nothing ran.
 */
export async function runInWindows({ sections, count, repo, testVault, issue, script, deadline, stall, times, known, say, evaluate, json, vault, userSaidGo, onStop, runner = RUNNER }) {
	if (!existsSync(TOOL)) {
		say(`no vault tool at ${TOOL}, which opens the windows. Set OBSIDIAN_VAULT_TOOL, or run with --windows 1`);
		return { code: 3 };
	}
	const ways = { say, evaluate, json, vault, userSaidGo };
	const flags = ['--wait', LOCK_WAIT, ...(userSaidGo ? ['--user-said-go'] : [])];
	const mine = [];
	let opening = null;
	const windows = [];
	let stopped = null;
	let wake = () => {};
	onStop((why) => {
		if (stopped) return say('already stopping: closing the windows');
		stopped = why;
		say(`stopped by ${why}: closing the windows`);
		// The tool lets go of the front lock when it's stopped. A window it had begun to open is closed with the rest.
		opening?.kill('SIGTERM');
		for (const each of windows) each.stop();
		wake();
	});

	const left = await openedCopies();
	if (!left) {
		say("stopped before starting: the vault tool couldn't say whether an earlier run's windows are open");
		return { code: 3 };
	}
	if (left.length) {
		say(`an earlier run left windows open: ${left.map((each) => each.name).join(', ')}`);
		if ((await closeCopies(ways)).length) return { code: 3 };
	}

	const report = [];
	const byIndex = new Map();
	let obsidian = null;
	let theme = '';
	let code = 0;
	try {
		// One after another, since the tool holds the front lock as it opens each. None shows on the screen.
		const opened = [];
		for (let n = 1; n <= count && !stopped && Date.now() < deadline; n++) {
			let copy;
			try {
				copy = makeCopy(n, repo, testVault);
			} catch (error) {
				say(`couldn't make ${nameOf(n)}: ${error.message}`);
				return { code: 3 };
			}
			mine.push({ path: copy, name: nameOf(n), issue });
			let answer;
			for (let i = 0; i < 3 && !stopped; i++) {
				answer = await tool(['open', copy, '--hidden', '--issue', issue, ...flags], (child) => {
					opening = child;
				});
				opening = null;
				// Asked before the new window's command line was on: asked again, the tool finishes setting it up.
				if (answer.code !== 1 || !/is open, but not ready/.test(answer.err)) break;
				await sleep(1000);
			}
			if (!answer) break;
			say(answer.out || answer.err);
			// A hand test holds the screen: nothing opens until its tester says so.
			if (answer.code === 2 || (waited(answer) && !opened.length)) return { code: 3 };
			if (waited(answer)) break;
			if (answer.code !== 0 || stopped) continue;
			const id = listedVaults().find((each) => each.path === copy)?.id ?? nameOf(n);
			// Asked twice, since Obsidian's CLI now and then loses an answer.
			const sized = json(evaluate(SIZE_COPY, 20_000, id)) ?? json(evaluate(SIZE_COPY, 20_000, id));
			if (sized?.hidden) opened.push({ n, id });
			else say(`${nameOf(n)} ${sized ? "isn't hidden" : 'gave no answer when it was sized'}, so it gets no sections`);
		}
		if (stopped) return { code: 130 };
		if (!opened.length) return { code: 2 };

		const queue = longestFirst(sections.map((section, index) => ({ section, index })), times);

		for (const { n, id } of opened) windows.push(startWindow(n, { id, runner, script, deadline, stall, say, onChange: () => wake() }));
		// Waits until `done` says so, or the run is stopped, or every window has ended, looking again on each change.
		const until = async (done) => {
			while (!stopped && !done() && windows.some((each) => each.alive)) {
				await new Promise((resolve) => {
					const timer = setTimeout(resolve, 5000);
					wake = () => {
						clearTimeout(timer);
						resolve();
					};
				});
				// A window's own runner stops at the deadline. One that hasn't well after it never will.
				if (Date.now() > deadline + 8 * 60_000) for (const each of windows) each.kill();
			}
		};
		await until(() => windows.every((each) => each.ready || !each.alive));
		const slow = windows.find((each) => each.slow);
		if (slow) {
			say(`stopped before starting: ${nameOf(slow.n)} is slow though it just opened: ${slow.slow}. Something else is using the Mac's processor: run this again once it's quiet`);
			return { code: 3 };
		}
		theme = windows.find((each) => each.ready)?.theme ?? '';

		const take = (window) => {
			const { job, answer } = window;
			window.job = null;
			window.answer = null;
			if (answer?.type === 'done') {
				obsidian = answer.obsidian ?? obsidian;
				return { job, window: window.n, results: answer.results.map((each) => ({ ...each, section: job.section })), ended: answer.ended, seconds: answer.seconds, late: answer.late, fatal: answer.fatal };
			}
			// It never started the section, so another window can.
			if (answer?.type === 'notStarted') return { job, requeue: true };
			return { job, window: window.n, results: [], ended: stopped ? 'stopped by hand' : 'its window\'s runner ended', fatal: true };
		};
		/** Hands out the jobs to windows with nothing to do, up to `most` at once, and collects what each gives. */
		const handOut = async (jobs, most, each) => {
			const busy = () => windows.filter((window) => window.job);
			const step = () => {
				for (const window of busy()) {
					if (!window.answer && window.alive) continue;
					const outcome = take(window);
					if (outcome.requeue) jobs.unshift(outcome.job);
					else each(outcome);
				}
				for (const window of windows) {
					if (!jobs.length || busy().length >= most || stopped || Date.now() > deadline) break;
					if (window.alive && window.ready && !window.job) window.run(jobs.shift());
				}
				return !busy().length && (!jobs.length || Date.now() > deadline);
			};
			await until(step);
			step();
		};

		say(`running ${sections.length} sections in ${windows.filter((each) => each.alive).length} windows at once, longest first: ${queue.map((each) => each.section).join(', ')}`);
		await handOut(queue, Infinity, (outcome) => {
			if (outcome.fatal || outcome.late || !outcome.results.length) code = 2;
			byIndex.set(outcome.job.index, outcome);
		});
		// Stopped by hand partway: what its windows were running.
		for (const { n, job } of windows) if (job) byIndex.set(job.index, { job, window: n, results: [], ended: 'stopped by hand' });
		for (const job of queue) {
			code = 2;
			byIndex.set(job.index, { job, results: [], ended: `not run: ${stopped ? 'the run was stopped' : Date.now() > deadline ? 'the deadline passed' : 'no window was left'}` });
		}

		// A miss that isn't known may come only from the other windows, so its section runs again with none beside it.
		const suspects = [...byIndex.values()].filter((each) => !each.fatal && summarize(each.results, known, theme).new.length);
		if (suspects.length && !stopped) {
			say(`running again, one at a time with nothing beside it, for new misses: ${suspects.map((each) => each.job.section).join(', ')}`);
			const jobs = suspects.map((each) => ({ ...each.job }));
			await handOut(jobs, 1, (outcome) => {
				const first = byIndex.get(outcome.job.index);
				if (outcome.fatal || !outcome.results.length) {
					first.again = { window: outcome.window, ended: outcome.ended };
					code = 2;
					return;
				}
				const { results, passedAlone } = mergeRerun(first.results, outcome.results);
				byIndex.set(outcome.job.index, { ...outcome, results, passedAlone, first });
			});
			for (const job of jobs) byIndex.get(job.index).again = { ended: 'not run' };
		}
	} finally {
		for (const each of windows) each.end();
		const giveUp = Date.now() + 4 * 60_000;
		while (windows.some((each) => each.alive) && Date.now() < giveUp) await sleep(250);
		for (const each of windows) each.kill();
		const open = await closeCopies({ ...ways, mine });
		// A copy made but never opened, as when the run is stopped, isn't on the tool's list.
		if (!open.length) for (const each of mine) {
			try {
				rmSync(path.dirname(each.path), { recursive: true, force: true });
			} catch (error) {
				// The run's results matter more than a folder the next run makes again.
				say(`warning: couldn't delete ${path.dirname(each.path)}: ${error.message}`);
			}
		}
		if (open.length) say(`these windows are still open, hidden: ${open.join(', ')}. Close them with: node scripts/run-check.mjs --close-windows (add --user-said-go once whoever is testing by hand agrees)`);
	}
	const all = [];
	const passedAlone = [];
	for (const [, each] of [...byIndex].sort(([a], [b]) => a - b)) {
		all.push(...each.results);
		passedAlone.push(...(each.passedAlone ?? []));
		const failed = each.results.filter((result) => !result.ok).length;
		report.push({
			section: each.job.section, window: each.window, ended: each.ended, passed: each.results.length - failed, failed,
			...(each.seconds ? { seconds: each.seconds, minutes: Math.round(each.seconds / 60) } : {}),
			...(each.again ? { again: each.again } : {}),
			// The first run's results are kept too, since only the second's count.
			...(each.first ? { ranAlone: true, first: { window: each.first.window, seconds: each.first.seconds, results: each.first.results } } : {}),
		});
	}
	return { code: stopped ? 130 : code, report, all, passedAlone, obsidian, theme };
}

/** One window's own runner: what it's doing, and how to give it a section. It talks over Node's message channel. */
function startWindow(n, { id, runner, script, deadline, stall, say, onChange }) {
	const child = spawn(process.execPath, [runner, '--worker', '--vault', id, '--until', String(deadline), '--stall', stall, '--script', script], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'], detached: true });
	const window = {
		n, alive: true, ready: false, slow: null, theme: '', job: null, answer: null,
		run(job) {
			window.job = job;
			child.send({ type: 'run', section: job.section });
		},
		end() {
			if (window.alive && child.connected) child.send({ type: 'end' }, () => {});
		},
		stop() {
			if (window.alive) child.kill('SIGTERM');
		},
		kill() {
			if (window.alive) child.kill('SIGKILL');
		},
	};
	for (const stream of [child.stdout, child.stderr]) createInterface({ input: stream }).on('line', (line) => say(`window ${n}: ${line}`));
	child.on('message', (message) => {
		if (message.type === 'ready') Object.assign(window, { ready: true, theme: message.theme });
		else if (message.type === 'slow') window.slow = message.why;
		else window.answer = message;
		// Its runner ends after either of these, so it gets nothing more.
		if (message.fatal || message.type === 'notStarted') window.ready = false;
		onChange();
	});
	child.on('error', () => {});
	child.on('close', () => {
		window.alive = false;
		onChange();
	});
	return window;
}
