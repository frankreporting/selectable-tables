// Runs scripts/obsidian-check.js in Obsidian, and always ends with an answer: each section's results as it ends, or why
// there are none. One section runs in the test vault's window. Two or more run in four windows at once, each on a copy
// of the test vault, one section at a time in each. Either way it sets the vault up as the checks expect first, and puts
// it back and reloads the plugin between sections, so nothing one section leaves behind reaches the next.
//
//   node scripts/run-check.mjs [--only <sections>] [--windows <n>] [--install] [--minimize] [--minutes <n>] [--stall 10]
//
//   --only <sections> one section, or several split by commas, by name: tables (the plugin's table before its cells:
//                     drawing, edits, panes, sideways scrolling), cells, frozenCells, corners (part of frozenCells), edits, drags, shades, ranges, cellDrags,
//                     cellEdits, formatting, clicks, rangeMenus, typing, links, oneHeader, layouts, defaultFreeze, selects, fallback (Obsidian's own
//                     tables where the plugin's doesn't draw). own is every section. Without it, every section.
//   --windows <n>     how many windows share the sections: 4 for two or more sections, 1 for one. More than one
//                     keeps the Mac's processor busy throughout, though no window shows, so it needs no OK.
//                     --windows 1 runs them all in the test vault's window, which has to be minimized.
//   --vault <name>    the vault to use. Without it, this build's own (scripts/build-vault.mjs), which has to be open, or
//                     Selectable Tables Test when this folder has none.
//   --install         builds the plugin and copies it into the vault's plugin folder first. Several windows always do.
//   --minimize        minimizes the window if it's in front. That changes the screen, so only with Brian's OK.
//   --minutes <n>     the whole run's deadline (default 180 for every section, 90 for --only).
//   --stall <n>       stops a section that reports nothing new for this long (default 10), and goes on to the next.
//   --script <file>   another copy of obsidian-check.js, such as another worktree's.
//   --close-windows   runs nothing: closes the windows a run left open, such as one cut off or ended during a hand test.
//   --user-said-go    opens and closes the windows though someone is testing by hand, once they've agreed.
//
// With several windows, the run (check-windows.mjs) makes the copies, BMT Check 1 to 4 in test-vault/copies, afresh from
// this repo: git's notes, its build, and the test vault's theme. The test vault itself isn't touched. The windows are
// hidden from the moment they open, and are closed and their folders deleted at the end, however it ends. A section with a
// miss that isn't known runs again with nothing beside it: if it passes then, it isn't a miss, and the summary names it.
// A window that stops answering loses only its own section. The rest go to the other windows.
//
// Before the run it fixes what it can and says so: the window's throttling and focus emulation, Obsidian's own menus in
// place of the Mac's, which show on the screen even with the window minimized, leftover window.__check* flags, custom
// hotkeys (set aside in memory, never saved, since the checks press keys as Obsidian binds them by default), the
// plugin's settings (at their defaults for the run, saved, as its tab saves them), the window's zoom (100% for the
// run), what earlier runs and probes left (a debugger, hidden editors, menus, dialogs, link previews, extra panes),
// closed and named, and the build, reloaded from disk. The run starts in a new tab. It stops before starting when the
// window is on the screen, when a check script is still running there and won't stop, or when the window is still slow
// after all that: reopening it is what clears the rest, such as a probe's change to the page's own functions. It warns
// about a theme, snippets or changed sample notes, which it leaves alone. Between sections it does the same cleanup
// again, puts back the theme, light or dark, snippets and hotkeys as the run found them, and the plugin's settings and
// the zoom as the run set them, reloads the plugin, and names what the section before had left. It takes the timing
// lock (/tmp/obsidian-timing.lock) for the whole run, waiting within the deadline while another chat holds it.
// Afterwards it puts back the hotkeys from hotkeys.json, the plugin's settings and the zoom as it found them, the
// panes, the throttling and the menus, detaches the debugger, leaves nothing to undo in any note, the vault's own
// earlier edits included, writes every section's results to check-results.json, and releases the lock, whatever
// happened. An error in a check skips only the checks left in its part of the section (obsidian-check.js says how), and
// the run goes on. The run ends with each section's time in seconds, the ten slowest checks, whose times are all in
// check-results.json as `seconds`, and a summary: the misses that are new, then those scripts/known-misses.json says
// master has too, each with its issue, and under an error the checks it skipped. A known miss still counts as a miss.
// What Obsidian's own table writes for Own 75 is kept in scripts/obsidian-table-results.json, since driving its menus takes
// minutes. After an Obsidian update, or a change to that check's table or items, the run drives Obsidian's table again,
// saves what it wrote and says to commit the file.
// Exit codes: 0 all passed, 1 some failed, 2 a section gave no results and the run couldn't go on (the window stopped
// answering, or a section wouldn't stop), or the deadline cut it short, 3 the setup stopped it.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { timesAfter } from './check-share.mjs';
import { buildVaultIn, changedIn, readRecord } from './build-vault-notes.mjs';
import { slowestLines, summarize, summaryLines } from './check-summary.mjs';
import { closeCopies, isOpen, listedVaults, openedCopies, runInWindows } from './check-windows.mjs';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = (name, fallback) => {
	const at = args.indexOf(name);
	return at >= 0 && args[at + 1] ? args[at + 1] : fallback;
};
// --help, or any flag it doesn't know, prints the flags above and starts nothing: on 11/27 --help, then unknown, started
// a whole run, the timing lock and all, while another chat was about to time the same vault.
const VALUED = ['--vault', '--only', '--windows', '--minutes', '--stall', '--script', '--issue', '--until'];
// --worker and --until are the run's own, for each window's runner.
const PLAIN = ['--install', '--minimize', '--close-windows', '--user-said-go', '--worker'];
const unknown = args.filter((arg, i) => !VALUED.includes(arg) && !PLAIN.includes(arg) && !VALUED.includes(args[i - 1]));
if (unknown.length) {
	const usage = readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(5, 23).map((line) => line.replace(/^\/\/ ?/, '')).join('\n');
	const help = unknown.every((arg) => arg === '--help' || arg === '-h');
	console.log(`${help ? '' : `Not a flag it knows: ${unknown.join(' ')}. Nothing was run.\n\n`}${usage}`);
	process.exit(help ? 0 : 3);
}
// A build's own vault, when this folder has one (scripts/build-vault.mjs), otherwise the shared test vault.
const buildVault = args.includes('--vault') || args.includes('--close-windows') ? null : buildVaultIn(repo);
const vault = option('--vault', buildVault ? path.basename(buildVault) : 'Selectable Tables Test');
const only = option('--only', null);
const worker = args.includes('--worker');
const deadline = worker ? Number(option('--until')) : Date.now() + Number(option('--minutes', only && only !== 'own' ? '90' : '180')) * 60_000;
const stallAfter = Number(option('--stall', '10')) * 60_000;
const script = path.resolve(option('--script', path.join(repo, 'scripts', 'obsidian-check.js')));
const started = Date.now();
const minutes = (from = started) => Math.round((Date.now() - from) / 60_000);
// A window's own runner leaves the time to the run that started it.
const say = (line) => console.log(worker ? line : `[${minutes()} min] ${line}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Every section of the check script, in its order. Each runs alone, with the flags `flagsFor` gives it. */
const SECTIONS = ['tables', 'cells', 'frozenCells', 'edits', 'drags', 'shades', 'ranges', 'cellDrags', 'cellEdits', 'formatting', 'clicks', 'rangeMenus', 'typing', 'links', 'oneHeader', 'layouts', 'defaultFreeze', 'selects', 'fallback'];
const KNOWN = [...SECTIONS, 'corners'];

/** What Obsidian's own table writes, saved from run to run beside the check script, which reads it and says when it saves it anew. */
const TABLE_RESULTS = path.join(path.dirname(script), 'obsidian-table-results.json');

/** The checks master's build misses too, each with the issue that will fix it. */
const KNOWN_MISSES = path.join(repo, 'scripts', 'known-misses.json');

function sectionsFor(choice) {
	if (!choice || choice === 'own') return SECTIONS;
	return choice.split(',').map((each) => each.trim()).filter(Boolean);
}

/** The flags a section runs with. */
function flagsFor(section) {
	if (section === 'tables') return ['__checkEarlierOnly'];
	if (section === 'cells') return ['__checkCellsOnly'];
	if (section === 'corners') return ['__checkCellsOnly', '__checkFrozenCellsOnly', '__checkCornersOnly'];
	return ['__checkCellsOnly', `__check${section[0].toUpperCase()}${section.slice(1)}Only`];
}

/** With several windows, or a build's own vault: whether a vault is checked to be open before each call, since a call to a closed one opens it. */
let checkOpen = worker || !!buildVault;

/**
 * One call to the Obsidian CLI, never longer than `ms`: its value, or why there's none. SIGKILL, since a hung call
 * ignored the default SIGTERM for over an hour (BMT-121).
 */
function cli(command, ms = 20_000, at = vault) {
	if (checkOpen && !isOpen(at)) return { ok: false, why: 'its window is closed' };
	const run = spawnSync('obsidian', [`vault=${at}`, ...command], { encoding: 'utf8', timeout: ms, killSignal: 'SIGKILL' });
	if (run.error?.code === 'ETIMEDOUT' || run.signal) return { ok: false, why: `Obsidian didn't answer within ${ms / 1000} s` };
	if (run.error) return { ok: false, why: String(run.error.message ?? run.error) };
	const out = `${run.stdout ?? ''}${run.stderr ?? ''}`.trim();
	const line = out.split('\n').reverse().find((each) => each.startsWith('=> '));
	return line ? { ok: true, value: line.slice(3) } : { ok: run.status === 0, value: out, why: out };
}
const evaluate = (code, ms, at) => cli(['eval', `code=${code}`], ms, at);
const json = (answer) => {
	try {
		return answer.ok ? JSON.parse(answer.value) : null;
	} catch {
		return null;
	}
};
/**
 * The answer to code that's safe to run twice, asked again when it's lost. Obsidian's CLI now and then loses one while
 * other calls are on: 8 of 3,400, their windows fine (BMT-191). A window that doesn't answer a short call isn't asked again.
 */
const ask = (code, ms) => {
	const answer = json(evaluate(code, ms));
	if (answer || !evaluate('1', 10_000).ok) return answer;
	say("Obsidian's command line lost an answer: asking again");
	return json(evaluate(code, ms));
};

// The timing lock --------------------------------------------------------------------------------------------------

const LOCK = '/tmp/obsidian-timing.lock';
const session = process.env.CLAUDE_CODE_SESSION_ID ?? '-';
let locked = false;

const alive = (pid) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error.code === 'EPERM';
	}
};

/** Whether a lock's owner is gone: its process ended, its time passed, or a minute passed with no owner written. */
function abandoned() {
	try {
		const owner = Object.fromEntries(readFileSync(`${LOCK}/owner`, 'utf8').split('\n').filter(Boolean).map((line) => line.split('=')));
		// Another run of this chat's still going isn't this one's: with several windows it can be on while the test vault is free.
		const running = owner.what?.startsWith('obsidian-check run') && Number(owner.pid) !== process.pid && alive(Number(owner.pid));
		if (owner.session === session && session !== '-' && !running) return 'ours';
		if (owner.until && owner.until !== '-' && Number(owner.until) * 1000 < Date.now()) return 'expired';
		if (owner.pid && owner.pid !== '-') {
			if (!alive(Number(owner.pid))) return 'its process ended';
		}
		return null;
	} catch {
		return Date.now() - statSync(LOCK).mtimeMs > 60_000 ? 'no owner' : null;
	}
}

async function takeLock(after = 15) {
	for (;;) {
		try {
			mkdirSync(LOCK);
			break;
		} catch {
			const gone = abandoned();
			if (gone === 'ours') break;
			if (gone) {
				say(`the timing lock was left behind (${gone}): taking it`);
				rmSync(LOCK, { recursive: true, force: true });
				continue;
			}
			if (Date.now() > deadline) return false;
			let what = 'no owner yet';
			try {
				what = readFileSync(`${LOCK}/owner`, 'utf8').match(/what=(.*)/)?.[1] ?? what;
			} catch {
				// A lock just taken has no owner written yet.
			}
			say(`another chat holds the timing lock: ${what}; waiting`);
			await sleep(30_000);
		}
	}
	// Stopping a section and putting the vault back can run a few minutes past the deadline, and closing windows longer.
	writeFileSync(`${LOCK}/owner`, `pid=${process.pid}\nuntil=${Math.round(deadline / 1000) + after * 60}\nsession=${session}\nwhat=obsidian-check run${only ? ` (${only})` : ''}\n`);
	locked = true;
	return true;
}

/** Releases the lock if it's still this run's: one taken over by another chat stays. */
function releaseLock() {
	if (!locked) return;
	locked = false;
	try {
		if (!readFileSync(`${LOCK}/owner`, 'utf8').includes(`pid=${process.pid}\n`)) return;
	} catch {
		return;
	}
	rmSync(LOCK, { recursive: true, force: true });
}

// The vault's setup --------------------------------------------------------------------------------------------------

/** Run in the window first: where the vault is, and whether a check script is still running there. */
const BEFORE = `JSON.stringify({ basePath: app.vault.adapter.basePath, progress: window.__checkProgress ?? null })`;

/** Run in the window when a check script is still running: asks it to stop, and says whether it did within a minute. */
const STOP_OLD = `(async () => {
	window.__checkStop = 'a new run is starting';
	for (let i = 0; i < 60 && window.__checkProgress?.running; i++) await new Promise((resolve) => setTimeout(resolve, 1000));
	const progress = window.__checkProgress ?? null;
	if (!progress?.running) delete window.__checkStop;
	return JSON.stringify({ stopped: !progress?.running, progress });
})()`;

/** Shared by the steps below, in the window: sets the custom hotkeys aside in memory. removeHotkeys never saves. */
const HELPERS = `
	const setKeysAside = () => {
		const keys = app.hotkeyManager;
		const ids = Object.keys(keys.customKeys ?? {});
		for (const id of ids) keys.removeHotkeys(id);
		keys.bake();
		return ids;
	};
	const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
	const rootLeaves = () => {
		const leaves = [];
		// A block body: iterateRootLeaves stops at the first leaf whose callback returns something truthy, as push's count is.
		app.workspace.iterateRootLeaves((leaf) => {
			leaves.push(leaf);
		});
		return leaves;
	};
	const popouts = () => app.workspace.floatingSplit?.children?.length ?? 0;
	const HUBS = [app.vault, app.workspace, app.metadataCache];
	const listeners = () => HUBS.flatMap((hub) => Object.values(hub._ ?? {}).flat().map((ref) => ({ hub, ref })));
	const nameOf = (view) => (view.file?.path ?? view.getViewType()).replace(/\\.md$/, '');
	// Stops a component listening. One that registered a listener after it was unloaded keeps it: unload does nothing then,
	// so what it registered is let go by hand.
	const silence = (component) => {
		try {
			component.unload?.();
		} catch {
			// What's left of it is let go below.
		}
		for (const each of (component._events ?? []).splice(0)) {
			try {
				each();
			} catch {
				// Already gone.
			}
		}
		for (const { hub, ref } of listeners()) if (ref.ctx === component) hub.offref(ref);
	};
	// Views in no pane, or that their pane has since replaced, that still listen to the vault. A layout restored while a
	// note loads can leave one: a hidden editor of Table 2000 by 12 rebuilt its table on every save, 10 s each (BMT-176).
	const hiddenViews = () => {
		const live = new Set();
		app.workspace.iterateAllLeaves((leaf) => {
			live.add(leaf);
		});
		const hidden = new Set();
		for (const { ref } of listeners()) {
			const view = ref.ctx;
			if (typeof view?.getViewType === 'function' && view.leaf && (!live.has(view.leaf) || view.leaf.view !== view)) hidden.add(view);
		}
		return { hidden: [...hidden], live };
	};
	async function closeHidden(done) {
		const { hidden, live } = hiddenViews();
		for (const view of hidden) {
			const name = nameOf(view);
			try {
				if (!live.has(view.leaf) && view.leaf.view === view) view.leaf.detach();
				else await view.close?.();
			} catch {
				// Silenced below either way.
			}
			silence(view);
			done.push('closed a hidden editor of ' + name);
		}
	}
	// Menus, dialogs and link previews left open: each takes the next key or press.
	async function closePopups(done) {
		const count = (selector) => document.querySelectorAll(selector).length;
		const many = (n, one) => (n === 1 ? one : n + ' of them: ' + one);
		const menus = count('.menu');
		for (let i = 0; i < 5 && count('.menu'); i++) {
			// Escape sent to the menu itself, so the note never hears it.
			Array.from(document.querySelectorAll('.menu')).pop().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
			await pause(150);
		}
		for (const el of document.querySelectorAll('.menu')) el.remove();
		if (menus) done.push(many(menus, 'closed an open menu'));
		const dialogs = count('.modal-container');
		for (let i = 0; i < 5 && count('.modal-container'); i++) {
			Array.from(document.querySelectorAll('.modal-container')).pop().querySelector('.modal-bg')?.click();
			await pause(300);
		}
		if (dialogs) done.push(many(dialogs, count('.modal-container') ? "an open dialog that wouldn't close" : 'closed an open dialog'));
		const previews = count('.hover-popover');
		if (!previews) return;
		app.workspace.iterateAllLeaves((leaf) => {
			for (const owner of [leaf.view, leaf.view.editMode, leaf.view.metadataEditor]) owner?.hoverPopover?.hide?.();
		});
		// Any other closes on a click outside it, unless it has the focus.
		if (count('.hover-popover')) document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
		await pause(100);
		for (const el of document.querySelectorAll('.hover-popover')) {
			for (const { ref } of listeners()) if (ref.ctx?.containerEl instanceof Node && el.contains(ref.ctx.containerEl)) silence(ref.ctx);
			el.remove();
		}
		done.push(many(previews, 'closed an open link preview'));
	}
	// One pane in a tab of its own on a short note: a note opened in a tab that's already there keeps its editor, and with
	// it whatever a probe changed on that.
	async function freshTab() {
		const old = rootLeaves();
		const file = app.vault.getAbstractFileByPath('Watering schedule.md');
		if (!file) return 0;
		// The new tab opens beside the active one, which mustn't be in another window.
		if (old[0]) app.workspace.setActiveLeaf(old[0], { focus: false });
		const leaf = app.workspace.getLeaf('tab');
		await leaf.openFile(file, { active: true, state: { mode: 'source', source: false } });
		for (const each of old) each.detach();
		return old.length;
	}
	// Leaves nothing to undo in any note. Obsidian keeps the undo history of the last 20 notes closed and gives it back when
	// one is opened again at the same length. That list can't be reached, but an editor's saveHistory writes to it, so 20
	// entries for no note push every real one out. Then each open editor takes its text again, as when a note is opened.
	function clearUndo() {
		const views = [];
		app.workspace.iterateAllLeaves((leaf) => {
			if (leaf.view.getViewType() === 'markdown' && leaf.view.editMode) views.push(leaf.view);
		});
		if (!views.length) return true;
		const save = views[0].editMode.saveHistory;
		if (typeof save !== 'function') return false;
		const change = { toJSON: () => ({ changes: [0] }) };
		const state = { field: () => ({ done: [change], undone: [] }), doc: { length: -1 } };
		for (let i = 0; i < 20; i++) save.call({ path: 'no note ' + i, cm: { state } });
		for (const view of views) view.setViewData(view.getViewData(), true);
		return true;
	}
	// Every setting on the plugin's tab, in its order, its click setting, and whether it draws tables, as the run found them.
	const pluginTab = () => app.setting.pluginTabs.find((each) => each.id === 'selectable-tables');
	const hookOf = () => {
		const plugin = app.plugins.plugins['selectable-tables'];
		return plugin?.debug ?? plugin?.preview;
	};
	// Keeps the plugin's settings as the run found them, and the defaults the checks run with, once each. Needs the plugin.
	const keepSettings = (saved) => {
		const hook = hookOf();
		const tab = pluginTab();
		if (!hook) return null;
		const definitions = (tab?.getSettingDefinitions?.() ?? []).filter((each) => each.control?.key);
		if (!saved.settings) saved.settings = { clickSelects: hook.clickSelects(), drawing: hook.isOn(), tab: definitions.map((each) => [each.control.key, tab.getControlValue(each.control.key)]) };
		if (!saved.run) saved.run = { ...saved.settings, tab: definitions.map((each) => [each.control.key, each.control.defaultValue]) };
		return hook;
	};
	async function settingsBack(want, done) {
		const hook = hookOf();
		const tab = pluginTab();
		if (!want || !hook) return;
		// The tab's settings in its order: Freeze tables before its rows and columns, since turning it on sets them to 1.
		for (const [key, value] of want.tab ?? []) {
			if (tab?.getControlValue?.(key) === value) continue;
			await tab.setControlValue(key, value);
			done.push('the setting ' + key);
		}
		if (hook.clickSelects() !== want.clickSelects) {
			hook.setClickSelects(want.clickSelects);
			app.workspace.updateOptions();
			done.push('the click setting');
		}
		if (hook.isOn() !== want.drawing) {
			hook.use(want.drawing);
			done.push('the plugin drawing tables');
		}
	}
	// The theme, light or dark, and snippets, as the run found them.
	async function lookBack(look, done) {
		if (!look) return;
		if ((app.customCss.theme ?? '') !== look.theme) {
			const was = app.customCss.theme;
			// A theme set right after another may not stick (STA-106), so it's read back.
			for (let i = 0; i < 10 && (app.customCss.theme ?? '') !== look.theme; i++) {
				app.customCss.setTheme(look.theme);
				await new Promise((resolve) => setTimeout(resolve, 500));
			}
			done.push('the theme ' + JSON.stringify(was) + ', back to ' + JSON.stringify(look.theme));
		}
		if (app.vault.getConfig('theme') !== look.base) {
			done.push('light or dark, back to ' + look.base);
			app.changeTheme(look.base);
		}
		const snippets = [...(app.customCss.enabledSnippets ?? [])].sort();
		if (snippets.join() !== look.snippets.join()) {
			for (const name of new Set([...snippets, ...look.snippets])) {
				const want = look.snippets.includes(name);
				if (app.customCss.enabledSnippets.has(name) !== want) app.customCss.setCssEnabledStatus(name, want);
			}
			done.push('snippets, back to ' + (look.snippets.join(', ') || 'none'));
		}
	}
	// One step at a time: a step whose call was given up on, or killed, goes on in the window, and the put-back waits for it.
	async function alone(step) {
		for (let i = 0; i < 120 && window.__runCheckBusy; i++) await pause(500);
		window.__runCheckBusy = true;
		try {
			return await step();
		} finally {
			delete window.__runCheckBusy;
		}
	}
	const win = require('electron').remote.getCurrentWindow();
	const debug = win.webContents.debugger;
	// The window's zoom, which Obsidian keeps for each vault's window: the checks measure at 100% (11/27, 120% left them
	// missing rows, ink and drags). Set as Obsidian's zoom commands set it, in this window alone.
	const frame = require('electron').webFrame;
	async function zoomTo(level) {
		if (frame.getZoomLevel() === level) return false;
		frame.setZoomLevel(level);
		await new Promise((resolve) => setTimeout(resolve, 500));
		return true;
	}
	async function emulateFocus() {
		win.webContents.setBackgroundThrottling(false);
		// Detached first: a debugger left attached keeps what it was told, such as a slowed processor or another screen size.
		const was = debug.isAttached();
		if (was) debug.detach();
		debug.attach('1.3');
		await debug.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
		return was;
	}
	// Off the screen: minimized, as the test vault's window is, or never shown, as the windows of a run in several are.
	// The test vault's counts only when minimized: with Obsidian hidden by Cmd+H, it would come back up partway.
	const offScreen = () => win.isMinimized() || (${worker} && !win.isVisible());
	const putAway = () => (${worker} ? win.hide() : win.minimize());
	// Leftover flags. Between sections a section's own flags, which the runner set, go unnamed.
	const clearFlags = (ownToo) => {
		const cleared = [];
		for (const name of Object.keys(window).filter((name) => name.startsWith('__check'))) {
			if (name !== '__checkProgress' && name !== '__checkStop' && (ownToo || !/^__check[A-Za-z]*Only$/.test(name))) cleared.push(name);
			delete window[name];
		}
		return cleared;
	};
`;

/** Run in the window: fixes what the checks need and keeps what it changed, to put back between sections and afterwards. */
const SETUP = `(async () => {
	${HELPERS}
	return alone(async () => {
		const out = { fixed: [], warnings: [] };
		const wasOff = offScreen();
		if (!wasOff && !${args.includes('--minimize')}) return JSON.stringify({ ...out, stop: 'the window is in front: minimizing it changes the screen, so it needs an OK first (then run with --minimize)' });
		// A window of its own can't be closed while minimized, or put back without showing on the screen, so the panes can't be
		// put back as a whole while one is open. One pane alone can.
		if (popouts() && rootLeaves().length > 1) return JSON.stringify({ ...out, stop: 'a note is open in a window of its own, and the main window has several tabs or panes: close either first' });
		if (popouts()) out.warnings.push('a note is open in a window of its own, left open: its editor updates with every change to that note');
		// A run that never put its setup back left what it saved: that's the vault as it really was, so it's kept.
		const left = window.__runCheckSaved;
		if (left) out.warnings.push('an earlier run never put its setup back: putting back what it saved, at the end');
		const saved = (window.__runCheckSaved = left ?? { keys: false, panes: null, settings: null });
		const hook = keepSettings(saved);
		if (hook && !left && !saved.settings.clickSelects) out.warnings.push('a click opens a cell: an earlier run left it so');
		// The checks expect the plugin's settings at their defaults: Freeze tables on freezes every table they draw (11/27).
		// So the tab's settings go to their defaults for the run, saved, as the tab saves them, and the settings as the run
		// found them come back at the end, or in the next run if this one is cut off.
		if (hook && saved.run) {
			const changed = [];
			await settingsBack(saved.run, changed);
			if (changed.length) out.fixed.push("the plugin's settings at their defaults for the run, put back at the end: " + changed.map((each) => each.replace(/^the setting /, '')).join(', '));
		}
		// Obsidian draws its own menus for the run, inside the window: a Mac's own menus show on the screen even with the
		// window minimized, where Brian can click them by accident (11/25). Unsaved, and put back afterwards.
		const config = app.vault.config;
		if (saved.menus === undefined) saved.menus = { had: Object.hasOwn(config, 'nativeMenus'), value: config.nativeMenus };
		if (config.nativeMenus !== false) {
			config.nativeMenus = false;
			out.fixed.push('Obsidian draws its own menus, inside the window, for the run, unsaved');
		}
		// The setting takes effect only through this.
		app.updateUseNativeMenu?.();
		if (await emulateFocus()) out.fixed.push('detached a leftover debugger, with anything it had slowed or resized');
		if (!wasOff) {
			putAway();
			out.fixed.push('minimized the window');
		}
		for (const name of clearFlags(true)) out.fixed.push('cleared ' + name);
		// The checks press keys as Obsidian binds them by default. customKeys hands out a copy, so the keys come off through
		// removeHotkeys, which changes only memory; hotkeys.json is read back at the end.
		const ids = setKeysAside();
		if (ids.length || left?.keys) {
			saved.keys = true;
		}
		if (ids.length) {
			out.fixed.push('set aside custom hotkeys, unsaved: ' + ids.join(', '));
		}
		if (saved.zoom === undefined) saved.zoom = frame.getZoomLevel();
		if (await zoomTo(0)) out.fixed.push('zoom at 100% for the run, from ' + Math.round(Math.pow(1.2, saved.zoom) * 100) + '%, put back at the end');
		// The panes as they are, before anything is closed: one on its own is put back in its place, several as a layout.
		const leaves = rootLeaves();
		if (!saved.panes) saved.panes = leaves.length === 1 && !saved.layout ? { only: leaves[0].getViewState() } : { layout: saved.layout ?? app.workspace.getLayout() };
		await closePopups(out.fixed);
		await closeHidden(out.fixed);
		const before = await freshTab();
		if (before > 1) out.fixed.push('closed ' + (before - 1) + ' extra pane(s)');
		if (!clearUndo()) out.warnings.push("this Obsidian keeps notes' undo histories another way: Cmd+Z may reach the run's edits");
		if (!saved.look) saved.look = { theme: app.customCss.theme ?? '', base: app.vault.getConfig('theme'), snippets: [...(app.customCss.enabledSnippets ?? [])].sort() };
		if (saved.look.theme) out.warnings.push('a theme is on: ' + saved.look.theme);
		if (saved.look.snippets.length) out.warnings.push('snippets are on: ' + saved.look.snippets.join(', '));
		out.theme = saved.look.theme;
		return JSON.stringify(out);
	});
})()`;

/** The fewest frames a second, and the most memory, a window may have to start a run. A healthy one draws 60 or more. */
const FRAMES = 30;
const MEMORY = 4e9;

/** Run in the window after the cleanup: the most frames it drew in any of three seconds, and the memory it holds. */
const SPEED = `(async () => {
	let frames = 0;
	for (let i = 0; i < 3 && frames < ${FRAMES}; i++) {
		let count = 0;
		let going = true;
		const start = performance.now();
		const next = () => {
			if (!going) return;
			count++;
			requestAnimationFrame(next);
		};
		requestAnimationFrame(next);
		await new Promise((resolve) => setTimeout(resolve, 1000));
		going = false;
		frames = Math.max(frames, Math.round((count * 1000) / (performance.now() - start)));
	}
	return JSON.stringify({ frames, memory: process.memoryUsage().rss });
})()`;

/** Why the window is too slow to run the checks in, or null. */
function slowness() {
	const speed = ask(SPEED, 30_000);
	if (!speed) return "it didn't answer within 30 s";
	const gb = (speed.memory / 1e9).toFixed(1);
	if (speed.frames < FRAMES) return `it draws ${speed.frames} frames a second, and a healthy one 60 or more`;
	if (speed.memory > MEMORY) return `it holds ${gb} GB of memory, more than ${MEMORY / 1e9} GB`;
	say(`the window is quick enough: ${speed.frames} frames a second, ${gb} GB of memory`);
	return null;
}

/**
 * Run in the window after each section: puts back what the section left as the run found it, reloads the plugin from
 * disk, and names what it put back.
 */
const BETWEEN = `(async () => {
	${HELPERS}
	return alone(async () => {
		const saved = window.__runCheckSaved;
		const fixed = [];
		if (!saved) return JSON.stringify({ fixed, lost: true });
		for (const name of clearFlags()) fixed.push('cleared ' + name);
		const ids = setKeysAside();
		if (ids.length) fixed.push('set aside hotkeys again: ' + ids.join(', '));
		await emulateFocus();
		await closePopups(fixed);
		await closeHidden(fixed);
		const panes = await freshTab();
		if (panes > 1) fixed.push('closed ' + (panes - 1) + ' extra pane(s)');
		clearUndo();
		await lookBack(saved.look, fixed);
		if (app.vault.config.nativeMenus !== false) {
			app.vault.config.nativeMenus = false;
			app.updateUseNativeMenu?.();
			fixed.push('Obsidian\\'s own menus again');
		}
		if (!offScreen()) {
			putAway();
			fixed.push('the window had come up on the screen: put away again');
		}
		if (await zoomTo(0)) fixed.push('zoom, back to 100%');
		// The plugin reloaded from disk, so nothing a section changed in it reaches the next one.
		await app.plugins.disablePlugin('selectable-tables');
		await app.plugins.loadManifests();
		await app.plugins.enablePlugin('selectable-tables');
		for (let i = 0; i < 50 && !hookOf(); i++) await new Promise((resolve) => setTimeout(resolve, 100));
		await new Promise((resolve) => setTimeout(resolve, 500));
		const settings = [];
		// Kept here when the plugin wasn't loaded as the run started, such as after a build that didn't load.
		keepSettings(saved);
		await settingsBack(saved.run ?? saved.settings, settings);
		if (settings.length) fixed.push(...settings);
		return JSON.stringify({ fixed, loaded: !!hookOf() });
	});
})()`;

/** Run in the window afterwards: puts back what SETUP changed. With only the keys, the hotkeys alone. */
const restoreCode = (keysOnly) => `(async () => {
	${HELPERS}
	return alone(async () => {
		const saved = window.__runCheckSaved;
		const done = [];
		// A check script still running would lose its flags and focus: it's asked to stop first, and left alone if it won't.
		let stillRunning = false;
		if (window.__checkProgress?.running) {
			if (!window.__checkStop) window.__checkStop = 'the run is ending';
			for (let i = 0; i < 90 && window.__checkProgress?.running; i++) await new Promise((resolve) => setTimeout(resolve, 1000));
			stillRunning = !!window.__checkProgress?.running;
			done.push(stillRunning ? 'nothing but the hotkeys: a check script is still running in the window' : 'stopped a check script still running');
		}
		if (saved?.keys) {
			await app.hotkeyManager.load();
			app.hotkeyManager.bake();
			app.appMenuBarManager?.requestRender?.();
			done.push('hotkeys, from hotkeys.json');
		}
		if (${keysOnly} || stillRunning) return JSON.stringify({ done, stillRunning });
		clearFlags();
		const panes = saved?.panes;
		if (panes) {
			await emulateFocus();
			await closePopups([]);
			await closeHidden([]);
			// Cleared while a note is sure to be open, and again below once the panes are back, since closing one saves its history.
			await freshTab();
			clearUndo();
			if (panes.layout && !popouts()) await app.workspace.changeLayout(panes.layout);
			else if (panes.only) {
				await rootLeaves()[0]?.setViewState(panes.only);
				if (panes.only.pinned) rootLeaves()[0]?.setPinned(true);
			}
			await pause(500);
			// Putting a layout back is what can leave a hidden editor.
			await closeHidden([]);
			done.push(panes.layout && popouts() ? 'not the panes, since a note is now open in a window of its own' : 'panes');
			if (clearUndo()) done.push('nothing left to undo');
		}
		// Without the plugin there's nowhere to put its settings back, and what the run saved is the only copy of them.
		if (saved?.settings && !hookOf()) {
			await app.plugins.enablePlugin('selectable-tables');
			for (let i = 0; i < 50 && !hookOf(); i++) await pause(100);
		}
		const lost = !!saved?.settings && !hookOf();
		await settingsBack(saved?.settings, done);
		await lookBack(saved?.look, done);
		if (typeof saved?.zoom === 'number' && (await zoomTo(saved.zoom))) done.push('zoom');
		if (debug.isAttached()) {
			debug.detach();
			done.push('debugger');
		}
		if (saved?.menus) {
			if (saved.menus.had) app.vault.config.nativeMenus = saved.menus.value;
			else delete app.vault.config.nativeMenus;
			app.updateUseNativeMenu?.();
			done.push('menus');
			// A check that sets a theme saves the whole config, the run's menus included: then the file is saved back too.
			const onDisk = (await app.vault.readConfigJson('appearance')) ?? {};
			if (onDisk.nativeMenus !== app.vault.config.nativeMenus) {
				await app.vault.saveConfig();
				done.push('the saved menus setting');
			}
		}
		win.webContents.setBackgroundThrottling(true);
		// Kept for the next run to put back, once the plugin loads again.
		if (lost) window.__runCheckSaved = { keys: false, panes: null, settings: saved.settings };
		else delete window.__runCheckSaved;
		delete window.__runCheckStarted;
		return JSON.stringify({ done, lost, offScreen: offScreen() });
	});
})()`;

/** Sample notes that differ from git, which the checks assume aren't changed: left alone, and named. */
function changedNotes(basePath) {
	// Git ignores a build's own vault, which keeps its own record of its notes.
	const record = readRecord(basePath);
	if (record) return changedIn(basePath, record).map((each) => `${each.file} (${each.how})`);
	const status = spawnSync('git', ['-C', basePath, 'status', '--porcelain', '--', '.'], { encoding: 'utf8' });
	return status.status === 0 ? status.stdout.trim().split('\n').filter(Boolean) : [];
}

const fileHash = (file) => (existsSync(file) ? createHash('sha1').update(readFileSync(file)).digest('hex').slice(0, 10) : 'none');

/** Which build runs: the repo, its branch and commit, and main.js's hash, against the vault's copy. */
function buildLine(plugins) {
	const git = (...command) => spawnSync('git', ['-C', repo, ...command], { encoding: 'utf8' }).stdout.trim();
	const here = fileHash(path.join(repo, 'main.js'));
	const there = fileHash(path.join(plugins, 'main.js'));
	const line = `the build: ${repo} (${git('rev-parse', '--abbrev-ref', 'HEAD')} at ${git('rev-parse', '--short', 'HEAD')}), main.js ${here}; the vault's main.js ${there}`;
	return here === there ? line : `${line}: warning, the vault holds another build than this repo's (--install copies this one in)`;
}

// One section ----------------------------------------------------------------------------------------------------------

/**
 * Runs one section and waits for its results. A section that reports nothing new for the stall limit, or runs past the
 * deadline, is asked to stop, which makes the script unwind and write what it has. Returns its results and how it ended;
 * `fatal` when the run can't go on (the window stopped answering, or the section wouldn't stop).
 */
async function runSection(section, file) {
	const begun = Date.now();
	return { ...(await watchSection(section, file)), seconds: Math.round((Date.now() - begun) / 1000) };
}

async function watchSection(section, file) {
	const before = existsSync(file) ? statSync(file).mtimeMs : 0;
	const flags = flagsFor(section);
	const sectionStart = Date.now();
	// Started once, however often it's asked.
	const startCode = `(() => {
		if (window.__runCheckStarted === ${sectionStart}) return 'started';
		window.__runCheckStarted = ${sectionStart};
		${flags.map((flag) => `window.${flag} = true;`).join(' ')}
		window.__checkTableResults = ${JSON.stringify(TABLE_RESULTS)};
		window.__checkProgress = { running: true, count: 0, last: 'queued', at: Date.now(), queued: true };
		// A script that can't be read or throws before it starts reports that, rather than staying queued.
		setTimeout(() => {
			try {
				Promise.resolve(eval(require('fs').readFileSync(${JSON.stringify(script)}, 'utf8'))).catch((error) => {
					window.__checkProgress = { running: false, count: window.__checkProgress?.count ?? 0, last: 'failed: ' + String(error), at: Date.now() };
				});
			} catch (error) {
				window.__checkProgress = { running: false, count: 0, last: 'failed: ' + String(error), at: Date.now() };
			}
		}, 50);
		return 'started';
	})()`;
	let start = evaluate(startCode);
	if (!start.ok && evaluate('1', 10_000).ok) start = evaluate(startCode);
	if (!start.ok) return { results: [], ended: `didn't start: ${start.why}`, fatal: true };
	const written = () => existsSync(file) && statSync(file).mtimeMs > before;
	// The file can be caught as it's written, so a read that doesn't parse waits and tries again.
	const read = async () => {
		for (let i = 0; ; i++) {
			try {
				return JSON.parse(readFileSync(file, 'utf8'));
			} catch (error) {
				if (i >= 5) throw error;
				await sleep(1000);
			}
		}
	};
	let silent = 0;
	let lastSeen = { count: 0, last: 'queued', at: Date.now(), queued: true };
	let lastLine = Date.now();
	for (;;) {
		await sleep(5000);
		if (written()) {
			const got = await read();
			return { results: got.results ?? [], obsidian: got.obsidian, ended: 'done', minutes: minutes(sectionStart) };
		}
		const answer = json(evaluate('JSON.stringify(window.__checkProgress ?? null)', 15_000));
		if (answer) {
			silent = 0;
			lastSeen = answer;
			// Ended without writing its results: it never got going.
			if (!answer.running && !written()) {
				await sleep(2000);
				if (!written()) return { results: [], ended: `ended with no results: ${answer.last}`, fatal: true, minutes: minutes(sectionStart) };
			}
		} else if (++silent >= 3) {
			return { results: [], ended: `the window stopped answering, after ${lastSeen.count} results, the last: ${lastSeen.last}`, fatal: true, minutes: minutes(sectionStart) };
		}
		// A script that never reports leaves the queued mark: only the deadline applies to it.
		const stalled = !lastSeen.queued && Date.now() - lastSeen.at > stallAfter;
		const late = Date.now() > deadline;
		if (stalled || late) {
			const why = stalled ? `nothing new for ${Math.round((Date.now() - lastSeen.at) / 60_000)} min, after ${lastSeen.count} results, the last: ${lastSeen.last}` : `the run's deadline passed, after ${lastSeen.count} results, the last: ${lastSeen.last}`;
			say(`${section}: ${why}; stopping it`);
			evaluate(`window.__checkStop = ${JSON.stringify(why)}`, 15_000);
			for (let i = 0; i < 18 && !written(); i++) await sleep(5000);
			if (!written()) return { results: [], ended: `stopped: ${why}, and it wouldn't stop (the check script may still be running in the window)`, fatal: true, minutes: minutes(sectionStart) };
			const got = await read();
			const results = got.results ?? [];
			results.push({ name: `the runner stopped the ${section} section: ${why}`, ok: false });
			return { results, obsidian: got.obsidian, ended: `stopped: ${why}`, late, minutes: minutes(sectionStart) };
		}
		if (Date.now() - lastLine > 120_000) {
			say(lastSeen.queued ? `${section}: running, no progress reported by this script` : `${section}: ${lastSeen.count} results so far, the last: ${lastSeen.last}`);
			lastLine = Date.now();
		}
	}
}

function printFails(results, indent = '  ') {
	for (const result of results) {
		if (result.ok) continue;
		console.log(`${indent}FAIL ${String(result.name ?? '(no name)')}`);
		if (result.detail !== undefined) console.log(`${indent}     ${String(JSON.stringify(result.detail)).slice(0, 600)}`);
	}
}

// The run ------------------------------------------------------------------------------------------------------------

/** Puts the setup back, as far as a check script still running in the window allows. */
function putBack(what) {
	if (!what) return;
	// A copy of the vault is thrown away, so nothing needs putting back, only a check script stopped before it closes.
	if (what === 'copy') {
		evaluate(STOP_OLD, 75_000);
		return;
	}
	const back = json(evaluate(restoreCode(what === 'keys'), 240_000));
	say(back ? `put back at the end: ${back.done.join(', ') || 'nothing to put back'}` : 'warning: couldn\'t put the setup back: the window didn\'t answer');
	if (back?.lost) say("warning: the plugin didn't load, so its settings are still at the run's defaults: run this again with a build that loads, before closing the window, to put them back");
	if (back?.stillRunning) say('warning: a check script is still running in the window, so only the hotkeys were put back');
}

// Stopped by hand: the setup is put back and the lock released before it ends.
let restore = null;
let stopWindows = null;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
	process.on(signal, () => {
		if (stopWindows) return stopWindows(signal);
		say(`stopped by ${signal}: putting the setup back`);
		putBack(restore);
		releaseLock();
		process.exit(130);
	});
}

// A copy's own runner, started by check-windows.mjs: what the run sends it. When the run is gone, it ends too.
const inbox = [];
let arrived = () => {};
if (worker) {
	process.on('message', (message) => {
		inbox.push(message);
		arrived();
	});
	process.on('disconnect', () => {
		putBack(restore);
		process.exit(2);
	});
}
const send = (message) => new Promise((resolve) => process.send(message, () => resolve()));

/** The sections to run, one at a time: this run's own, or as the run that started this window's runner hands them out. */
async function* sectionsToRun(sections) {
	if (!worker) {
		yield* sections;
		return;
	}
	for (;;) {
		while (!inbox.length) {
			await new Promise((resolve) => {
				arrived = resolve;
			});
		}
		const message = inbox.shift();
		if (message.type === 'end') return;
		yield message.section;
	}
}

/** Run in a copy's window first: the size it draws at, which check-windows.mjs set. */
const COPY_SIZE = `JSON.stringify({ width: window.innerWidth, height: window.innerHeight })`;

function buildPlugin() {
	say(`building the plugin in ${repo}`);
	const build = spawnSync('npm', ['run', 'build'], { cwd: repo, encoding: 'utf8' });
	if (build.status !== 0) console.log(build.stdout, build.stderr);
	return build.status === 0;
}

/** The minutes each section took in earlier runs, kept in the results file, which each section's own results overwrite. */
function timesIn(file) {
	try {
		return JSON.parse(readFileSync(file, 'utf8')).times ?? {};
	} catch {
		return {};
	}
}

/** Writes the results file and prints the run's end. Returns the exit code. */
function finish({ file, times, known, theme, obsidian, report, all, passedAlone = [], code }) {
	const passed = all.filter((each) => each.ok).length;
	const failed = all.length - passed;
	const summary = summarize(all, known, theme, passedAlone);
	if (file && report.length) {
		writeFileSync(file, JSON.stringify({ obsidian, theme, passed, failed, summary, times: timesAfter(times, report), sections: report, results: all }, null, '\t'));
	}
	console.log(`\nObsidian ${obsidian ?? '?'}: ${passed} passed, ${failed} failed, in ${minutes()} min`);
	for (const each of report) {
		const extra = each.putBack?.length ? `; put back after it: ${each.putBack.join('; ')}` : '';
		const where = each.window ? `  window ${each.window}` : '';
		const again = each.ranAlone ? ', run again alone' : each.again ? `, and running it again alone gave nothing: ${each.again.ended}` : '';
		console.log(`  ${each.section.padEnd(14)} ${String(each.passed).padStart(4)} passed ${String(each.failed).padStart(3)} failed${each.seconds ? `  ${String(each.seconds).padStart(4)} s` : ''}${where}${again}${each.ended === 'done' ? '' : `  (${each.ended})`}${extra}`);
	}
	if (failed) {
		console.log('');
		printFails(all.map((each) => ({ ...each, name: `${each.section}: ${each.name}` })), '');
	}
	if (all.length) console.log(`\n${slowestLines(all).join('\n')}\n\n${summaryLines(summary).join('\n')}`);
	for (const each of all) if (each.note) console.log(`\n${each.note}`);
	const cut = report.filter((each) => each.ended !== 'done').map((each) => each.section);
	if (cut.length) console.log(`NOT COMPLETE: ${cut.join(', ')} (see above)`);
	if (file) console.log(`\nResults in ${file}`);
	return code || (failed ? 1 : 0);
}

/** The run in several windows, or with no sections only closing what an earlier one left open. */
async function mainInWindows(sections, count, known) {
	const testVault = listedVaults().find((each) => path.basename(each.path) === vault);
	// Obsidian can only be asked from an open vault, and a call to a closed one would open it.
	if (!testVault || !isOpen(vault)) {
		say(`stopped before starting: ${vault} isn't open in Obsidian, and the windows are opened from it`);
		return 3;
	}
	const ways = { say, evaluate, json, vault, userSaidGo: args.includes('--user-said-go') };
	if (!sections) return (await closeCopies(ways)).length ? 1 : 0;
	if (!buildPlugin()) return 3;
	const differ = changedNotes(path.join(repo, 'test-vault', 'Selectable Tables Test'));
	for (const line of differ) say(`warning: a sample note differs from the last commit, whose text the windows get: ${line}`);
	const branch = spawnSync('git', ['-C', repo, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
	const issue = option('--issue', branch.match(/bmt-\d+/i)?.[0].toUpperCase() ?? 'BMT check run');
	const file = path.join(testVault.path, '..', 'check-results.json');
	const times = timesIn(file);
	const { report, ...rest } = await runInWindows({
		...ways, sections, count, repo, testVault: testVault.path, issue, script, deadline, times, known,
		stall: option('--stall', '10'),
		onStop: (stop) => {
			stopWindows = stop;
		},
	});
	return report ? finish({ ...rest, report, file, times, known }) : rest.code;
}

async function main() {
	const sections = sectionsFor(only);
	const unknown = sections.filter((each) => !KNOWN.includes(each));
	if (unknown.length) {
		say(`no such section: ${unknown.join(', ')}. The sections: ${KNOWN.join(', ')}, or own for all`);
		return 3;
	}
	const asked = Number(option('--windows', sections.length > 1 ? '4' : '1'));
	if (![1, 2, 3, 4].includes(asked)) {
		say('--windows takes a number from 1 to 4');
		return 3;
	}
	const count = Math.min(sections.length, asked);
	const closing = args.includes('--close-windows');
	const inWindows = !worker && (count > 1 || closing);
	if (!existsSync(script)) {
		say(`no check script at ${script}`);
		return 3;
	}
	// A call to a closed vault would open its window on the screen, and falling back to the shared one would test another build.
	if (buildVault && !isOpen(buildVault)) {
		say(`stopped before starting: this build's own vault, ${vault}, isn't open. Open it with: node scripts/build-vault.mjs`);
		return 3;
	}
	if (args.includes('--install') && !inWindows && !buildPlugin()) return 3;
	// Read now, so a mistake in the list stops the run before it starts, not once it has its results.
	const known = JSON.parse(readFileSync(KNOWN_MISSES, 'utf8'));
	if (inWindows) {
		checkOpen = true;
		// Closing takes the lock too: a run still going has its windows open.
		if (!(await takeLock(45))) {
			say('the deadline passed waiting for the timing lock');
			return 2;
		}
		try {
			return await mainInWindows(closing ? null : sections, count, known);
		} finally {
			releaseLock();
		}
	}
	const version = cli(['version'], 15_000);
	if (!version.ok) {
		say(`Obsidian isn't answering (${version.why}): a crashed or looping window, or a dialog holding the app`);
		return 2;
	}
	// The run that started a copy's runner holds the lock.
	if (!worker && !(await takeLock())) {
		say('the deadline passed waiting for the timing lock');
		return 2;
	}
	const report = [];
	const all = [];
	let obsidian = null;
	let theme = '';
	let code = 0;
	let file = null;
	let times = {};
	let keysFile = null;
	let keysBefore = null;
	try {
		const answer = evaluate(BEFORE, 15_000);
		const first = json(answer) ?? json(evaluate(BEFORE, 15_000));
		if (!first) {
			say(`the window gave no answer: ${answer.why ?? answer.value}`);
			return 2;
		}
		// A check script left running from an earlier run would press keys under this one, so it's stopped first.
		if (first.progress?.running) {
			say(`a check script is still running in the window (${first.progress.count} results, the last: ${first.progress.last}): asking it to stop`);
			const old = json(evaluate(STOP_OLD, 75_000));
			if (!old?.stopped) {
				say(`stopped before starting: the check script still running in the window didn't stop within a minute${old ? ` (the last: ${old.progress?.last})` : ''}`);
				return 3;
			}
			say('it stopped');
		}
		let copy = null;
		if (worker) {
			copy = ask(COPY_SIZE, 30_000);
			if (!copy) {
				say('the window gave no answer');
				return 2;
			}
			say(`the window: ${copy.width} by ${copy.height}`);
		} else {
			keysFile = path.join(first.basePath, '.obsidian', 'hotkeys.json');
			keysBefore = existsSync(keysFile) ? readFileSync(keysFile) : null;
		}
		// Set before the setup's call, which can change the window and still get no answer back.
		restore = worker ? 'copy' : 'all';
		const setup = ask(SETUP, 120_000);
		if (!setup) {
			say('the setup got no answer from the window');
			return 2;
		}
		if (setup.stop) {
			restore = null;
			say(`stopped before starting: ${setup.stop}`);
			return 3;
		}
		for (const line of setup.fixed) say(`fixed: ${line}`);
		for (const line of setup.warnings) say(`warning: ${line}`);
		theme = setup.theme;
		const slow = slowness();
		if (slow) {
			if (worker) await send({ type: 'slow', why: slow });
			else say(`stopped before starting: the test window is slow even after the cleanup: ${slow}. Close and reopen the ${vault} window, then run this again`);
			return 3;
		}
		const plugins = path.join(first.basePath, '.obsidian', 'plugins', 'selectable-tables');
		if (!worker) for (const line of changedNotes(first.basePath)) say(`warning: a sample note differs from ${buildVault ? 'the one this vault was made with' : 'git'}: ${line}`);
		if (args.includes('--install')) {
			const copied = spawnSync('node', ['scripts/install-test-vault.mjs', '--to', plugins], { cwd: repo, encoding: 'utf8' });
			if (copied.status !== 0) {
				say(`copying the build into the vault failed: ${copied.stderr || copied.stdout}`);
				return 3;
			}
			say('copied the build into the vault');
		}
		say(buildLine(plugins));
		file = path.join(first.basePath, '..', 'check-results.json');
		if (worker) await send({ type: 'ready', theme });
		else {
			times = timesIn(file);
			const left = await openedCopies();
			if (left?.length) say(`warning: an earlier run left windows open: ${left.map((each) => each.name).join(', ')}. With Brian's OK, close them with --close-windows`);
			say(`the check script: ${script}`);
			say(`running ${sections.length === 1 ? `the ${sections[0]} section` : `${sections.length} sections, one at a time: ${sections.join(', ')}`}`);
		}
		// Whether a section ran since the vault was last put back.
		let dirty = false;
		let at = -1;
		// A copy's sections belong to the run that started it, which gives them to another window.
		const notRun = async (from, why) => {
			if (worker) await send({ type: 'notStarted' });
			else for (const rest of sections.slice(from)) report.push({ section: rest, ended: `not run: ${why}`, passed: 0, failed: 0 });
		};
		for await (const section of sectionsToRun(sections)) {
			at++;
			if (!worker && Date.now() > deadline) {
				report.push({ section, ended: 'not run: the deadline passed', passed: 0, failed: 0 });
				code = 2;
				continue;
			}
			// The vault as the run found it, and the plugin reloaded, before every section.
			const between = ask(BETWEEN, 120_000);
			if (!between) {
				say(`putting the vault back before ${section} got no answer from the window`);
				code = 2;
				await notRun(at, 'the window stopped answering');
				break;
			}
			dirty = false;
			const left = report[report.length - 1];
			if (left) left.putBack = between.fixed;
			if (between.fixed.length) say(`put back after ${left ? left.section : 'the setup'}: ${between.fixed.join('; ')}`);
			if (!between.loaded) {
				say('the plugin didn\'t load again after its reload, so no section can run');
				code = 2;
				await notRun(at, 'the plugin didn\'t load');
				break;
			}
			say(`${section}: started`);
			// A copy is thrown away, so its last section leaves nothing to put back.
			dirty = !worker;
			const result = await runSection(section, file);
			obsidian = result.obsidian ?? obsidian;
			for (const each of result.results) all.push({ ...each, section });
			const failed = result.results.filter((each) => !each.ok).length;
			say(`${section}: ${result.results.length - failed} passed, ${failed} failed, in ${result.seconds} s${result.ended === 'done' ? '' : ` (${result.ended})`}`);
			// Several windows' misses would mix here, so the run lists them at its end.
			if (!worker) printFails(result.results);
			if (result.ended === 'done' && result.results.length === 0) {
				say(`${section} gave no results`);
				result.ended = 'gave no results';
				code = 2;
			}
			report.push({ section, ended: result.ended, passed: result.results.length - failed, failed, minutes: result.minutes, seconds: result.seconds });
			if (worker) await send({ type: 'done', results: result.results, obsidian, ended: result.ended, seconds: result.seconds, late: !!result.late, fatal: !!result.fatal });
			if (result.fatal) {
				// The put-back at the end stops a script still running first, and leaves the window alone if it won't.
				code = 2;
				dirty = false;
				if (!worker) await notRun(at + 1, 'the run ended');
				break;
			}
			if (result.late) code = 2;
		}
		if (dirty) {
			const last = [...report].reverse().find((each) => !each.ended.startsWith('not run'));
			const after = ask(BETWEEN, 120_000);
			if (after?.fixed.length && last) {
				last.putBack = after.fixed;
				say(`put back after ${last.section}: ${after.fixed.join('; ')}`);
			}
		}
	} finally {
		putBack(restore);
		restore = null;
		releaseLock();
		if (keysFile) {
			const keysAfter = existsSync(keysFile) ? readFileSync(keysFile) : null;
			const same = keysBefore === null ? keysAfter === null : keysAfter !== null && keysBefore.equals(keysAfter);
			say(same ? 'hotkeys.json is as it was' : 'warning: hotkeys.json changed during the run');
		}
	}
	return worker ? code : finish({ file, times, known, theme, obsidian, report, all, code });
}

process.exitCode = await main();
// The message channel would keep a copy's runner going.
if (worker) process.exit();
