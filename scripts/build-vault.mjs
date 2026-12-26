#!/usr/bin/env node
// A build's own copy of the test vault, named for its issue, such as BMT 198 Test, so builds don't share one (BMT-198).
//
//   node scripts/build-vault.mjs [--name "<name>"]     makes it, or brings it up to date, and opens it minimized
//   node scripts/build-vault.mjs remove [--read <code>] closes it, takes it off Obsidian's list and deletes it
//
//   --name <name>     its name, "BMT <something> Test". Without it, the issue in the branch's name: brian/bmt-198-…
//                     gives BMT 198 Test. A branch that names no issue needs it the first time.
//   --read <code>     removes it though notes in it were changed or added, once they've been read. A remove that stops
//                     lists them and gives the code, which covers only what they held then.
//   --user-said-go    goes ahead while someone tests by hand, in this vault or another. Only after their yes.
//
// It's in this folder's test-vault/, which git ignores: this branch's plugin and sample notes as they're saved now, the
// large tables, and the main clone's test vault's theme and settings. Run again, it builds and copies the plugin in,
// reloads it, and updates only the notes nobody changed. A window in front stays in front.
// scripts/run-check.mjs uses the vault without being told to. Remove it before the worktree, which would delete it unasked.
//
// The window opens and closes with the automate-obsidian skill's obsidian-vault.mjs, at OBSIDIAN_VAULT_TOOL or in
// ~/.claude/skills. Exit codes, as that tool's: 0 done, 1 failed, 2 someone is testing by hand, 3 refused, nothing changed.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildVaultIn, changedIn, codeFor, hashes, isVaultName, issueFor, nameFor, readRecord, recordFile, updateNotes, whyNotDelete } from './build-vault-notes.mjs';
import { fillVault, forgetCode, frontAbandoned, frontOwner, isOpen, listedVaults, NOTES, PLUGIN, readVaults, SIZE_COPY, tool, TOOL } from './check-windows.mjs';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** An expected stop: its message says what to do, and its code is the exit code. */
class Stop extends Error {
	constructor(code, message) {
		super(message);
		this.code = code;
	}
}

const args = process.argv.slice(2);
const command = args[0] && !args[0].startsWith('--') ? args.shift() : 'make';
const given = {};
for (let i = 0; i < args.length; i++) {
	const valued = args[i] === '--name' || args[i] === '--read';
	if (args[i] === '--user-said-go') given.go = true;
	else if (valued && args[i + 1]) given[args[i].slice(2)] = args[++i];
	else given.unknown = args[i];
}
const git = (...rest) => spawnSync('git', ['-C', repo, ...rest], { encoding: 'utf8' }).stdout.trim();
const quoted = (file) => `"${file}"`;

/** One eval in an open vault's window, by the vault's ID: its answer, or null. Never sent to a closed one, which it would open. */
function evaluate(id, code) {
	if (!isOpen(id)) return null;
	const run = spawnSync('obsidian', [`vault=${id}`, 'eval', `code=${code}`], { encoding: 'utf8', timeout: 20_000, killSignal: 'SIGKILL' });
	try {
		return JSON.parse(String(run.stdout).split('\n').reverse().find((line) => line.startsWith('=> ')).slice(3));
	} catch {
		return null;
	}
}
const ask = (id, code) => evaluate(id, code) ?? evaluate(id, code);

/** In the vault's window: saves its open notes, so what's typed is on disk, and says what the window is doing. */
const LOOK = `(async () => {
	const views = [];
	app.workspace.iterateAllLeaves((leaf) => views.push(leaf.view));
	for (const view of views) if (typeof view.save === 'function' && view.file) await view.save();
	const win = require('electron').remote.getCurrentWindow();
	return JSON.stringify({ base: app.vault.adapter.basePath, onScreen: win.isVisible() && !win.isMinimized(), checking: !!window.__checkProgress?.running, runLeft: !!window.__runCheckSaved });
})()`;
/** In the vault's window: seen or not. It's sized hidden, then goes into the Dock unseen, and must be seen when it comes back up. */
const seen = (opacity) => `(() => { require('electron').remote.getCurrentWindow().setOpacity(${opacity}); return JSON.stringify({ done: true }); })()`;
/** In the vault's window: reloads the plugin from disk, its manifest too. */
const RELOAD = `(async () => {
	await app.plugins.disablePlugin('selectable-tables');
	await app.plugins.loadManifests();
	await app.plugins.enablePlugin('selectable-tables');
	return JSON.stringify({ version: app.plugins.plugins['selectable-tables']?.manifest.version ?? null });
})()`;

/** The vault's place on Obsidian's list. Stops when the list can't be read: taken for empty, it would hide an open window. */
function listedAt(vault) {
	for (let i = 0; i < 10; i++) {
		const vaults = readVaults();
		if (vaults) return vaults.find((each) => each.path === vault);
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
	}
	throw new Stop(1, `Obsidian's list of vaults can't be read, so whether ${path.basename(vault)} is open isn't known. Nothing more was done.`);
}

/** Whether a check run holds the timing lock. Between its sections nothing in the window says that it's going on. */
function checkRunOn() {
	try {
		const owner = readFileSync('/tmp/obsidian-timing.lock/owner', 'utf8');
		process.kill(Number(/^pid=(\d+)$/m.exec(owner)?.[1]), 0);
		return owner.includes('what=obsidian-check run');
	} catch {
		return false;
	}
}

/**
 * Stops when someone may be testing in the vault: it's on the screen, or a hand test holds the front lock, since its
 * tester can have minimized the window for a moment.
 */
function mustBeFree(name, window) {
	if (given.go) return;
	const owner = frontOwner();
	const testing = owner?.kind === 'hand' && !frontAbandoned(owner);
	if (testing || window?.onScreen) throw new Stop(2, `${testing ? `Someone is testing by hand (${owner.what})` : `${name} is on the screen, so someone may be testing there`}. Nothing was changed. Ask them, then add --user-said-go.`);
}

/** What the vault's open window is doing, or null when it's closed. Stops when it can't say, or a check run is using it. */
function windowOf(vault) {
	const at = listedAt(vault);
	if (!at?.open || !isOpen(at.id)) return null;
	const { id } = at;
	const state = ask(id, LOOK);
	if (state?.base !== vault) throw new Stop(1, `${path.basename(vault)}'s window isn't answering. Nothing was changed.`);
	if (state.checking || (state.runLeft && checkRunOn())) throw new Stop(3, `A check run is using ${path.basename(vault)}. Nothing was changed. Run this again once it ends.`);
	return { id, ...state };
}

const toolFlags = (vault) => ['--issue', issueFor(path.basename(vault)), '--wait', '5', ...(given.go ? ['--user-said-go'] : [])];
async function callTool(what, vault, ...more) {
	const answer = await tool([what, vault, ...more, ...toolFlags(vault)]);
	if (answer.out) console.log(answer.out);
	return answer;
}

/** Copies the branch's build and notes into the vault, leaving every note someone changed. */
function update(vault, fresh) {
	const record = readRecord(vault);
	const { notes, kept, files } = updateNotes(vault, fresh, record.files);
	mkdirSync(path.join(vault, PLUGIN), { recursive: true });
	for (const file of ['main.js', 'manifest.json', 'styles.css']) copyFileSync(path.join(fresh, PLUGIN, file), path.join(vault, PLUGIN, file));
	// Last, so stopping partway leaves a note counted as changed, never one counted as read.
	const next = `${recordFile(vault)}.new`;
	writeFileSync(next, JSON.stringify({ ...record, files }, null, '\t'));
	renameSync(next, recordFile(vault));
	console.log(`Copied the plugin in${notes ? `, and updated ${notes} note${notes === 1 ? '' : 's'}` : '; no note needed updating'}.`);
	const changed = changedIn(vault, { files });
	if (changed.length) console.log(`Kept as they are, since someone changed or added them: ${changed.map((each) => each.file).join(', ')}.`);
	if (kept.length) console.log(`The branch's own version of these is newer, and isn't in the vault: ${kept.join(', ')}.`);
}

async function make() {
	const existing = buildVaultIn(repo);
	const name = given.name ?? (existing ? path.basename(existing) : nameFor(git('rev-parse', '--abbrev-ref', 'HEAD')));
	if (!name) throw new Stop(3, 'This branch names no issue, so say what to call the vault: --name "BMT 198 Test".');
	if (!isVaultName(name)) throw new Stop(3, `A build's vault is called "BMT <something> Test", which git ignores, not "${name}".`);
	const vault = path.join(repo, 'test-vault', name);
	if (existing && existing !== vault) throw new Stop(3, `This folder already has ${path.basename(existing)}, and its check runs use that one. Remove it first.`);
	if (!existing && existsSync(vault)) throw new Stop(3, `${vault} is there already, and this command didn't make it. It leaves it alone.`);

	mustBeFree(name, windowOf(vault));

	console.log(`Building the plugin in ${repo}`);
	const build = spawnSync('npm', ['run', 'build'], { cwd: repo, encoding: 'utf8' });
	if (build.status !== 0) throw new Stop(1, `${build.stdout}${build.stderr}\nThe build failed, so nothing was changed.`);

	// Made whole beside the check windows' copies, which git ignores, so stopping partway leaves no half-made vault.
	const staging = path.join(repo, 'test-vault', 'copies', `new-${process.pid}`);
	let window;
	try {
		const fresh = path.join(staging, name);
		const mainClone = path.dirname(git('rev-parse', '--path-format=absolute', '--git-common-dir'));
		fillVault(fresh, { repo, testVault: path.join(mainClone, NOTES), asSaved: true });
		// Asked again: the build took a while.
		window = windowOf(vault);
		mustBeFree(name, window);
		if (existing) update(vault, fresh);
		else {
			writeFileSync(recordFile(fresh), JSON.stringify({ name, files: hashes(fresh) }, null, '\t'));
			renameSync(fresh, vault);
			console.log(`Made ${vault}`);
		}
	} finally {
		rmSync(staging, { recursive: true, force: true });
	}

	if (window) {
		const loaded = ask(window.id, RELOAD);
		if (!loaded?.version) throw new Stop(1, `${name} has the new build, but the plugin didn't load again.`);
		console.log(`Reloaded the plugin, version ${loaded.version}.`);
	}
	if (!existsSync(TOOL)) {
		console.log(`There's no vault tool at ${TOOL}, so ${window ? 'its window is as it was' : 'open the folder in Obsidian by hand'}.`);
		return;
	}
	if (window?.onScreen) console.log(`${name} is still in front.`);
	else await openMinimized(vault, !!window);
	const at = `${quoted(name)} --issue ${quoted(issueFor(name))}`;
	console.log(`\nIts window's title says ${name}. Its link: obsidian://open?vault=${encodeURIComponent(name)}\nFor a hand test: node ${quoted(TOOL)} show ${at}, and hide to put it away.`);
}

/** Opens the vault's window without showing it, at a size the checks pass in, and leaves it minimized. */
async function openMinimized(vault, wasOpen) {
	const name = path.basename(vault);
	const must = (answer) => {
		if (answer.code !== 0) throw new Stop(answer.code, `${answer.err || answer.out}\n${name} is made, but its window isn't ready. Run this again.`);
	};
	if (!wasOpen) {
		// Hidden first: a window sized while minimized can fall to 1 frame a second for good (BMT-191).
		must(await callTool('open', vault, '--hidden'));
		const id = listedAt(vault)?.id;
		if (!ask(id, seen(0)) || !ask(id, SIZE_COPY)) console.log(`warning: ${name} wasn't sized, so its pane may be too narrow for the checks.`);
	}
	must(await callTool('hide', vault));
	if (!ask(listedAt(vault)?.id, seen(1))) throw new Stop(1, `${name} may come up see-through. Run this again.`);
}

async function remove() {
	const vault = buildVaultIn(repo);
	if (!vault || (given.name && given.name !== path.basename(vault))) throw new Stop(3, `This folder has no ${given.name ?? "build's vault"} that this command made. Nothing was changed.`);
	const name = path.basename(vault);
	const refuse = () => {
		const why = whyNotDelete(vault, repo);
		if (why) throw new Stop(3, `${vault} stays: ${why}.`);
	};
	/** Stops while a note holds something nobody has said they read. */
	const unread = (after) => {
		const changed = changedIn(vault, readRecord(vault));
		const code = codeFor(changed);
		if (!changed.length || given.read === code) return;
		const lines = changed.map((each) => `  ${each.how}: ${path.join(vault, each.file)}`);
		throw new Stop(3, `${name} stays: ${given.read ? 'these are not the changes that code was for' : 'someone changed or added these'}${after}\n${lines.join('\n')}\nRead each, against ${path.join(repo, NOTES)}, and save elsewhere what's worth keeping. Then: node scripts/build-vault.mjs remove --read ${code}`);
	};
	refuse();
	mustBeFree(name, windowOf(vault));
	unread('.');

	const id = listedAt(vault)?.id;
	if (id) {
		if (!existsSync(TOOL)) throw new Stop(1, `There's no vault tool at ${TOOL}. Close ${name}, take it off Obsidian's vault list by hand, then run this again.`);
		const answer = await callTool('close', vault);
		if (answer.code !== 0) throw new Stop(answer.code, `${answer.err || answer.out}\n${name}'s folder was not deleted.`);
		if (listedAt(vault)) throw new Stop(1, `${name} is closed but still on Obsidian's list, so its folder was not deleted. Take it off in the vault switcher, then run this again.`);
	}
	// Closing saved what was still open, so it's read once more.
	refuse();
	unread(', the last as its window closed. The window is closed, and the folder is still there.');
	rmSync(vault, { recursive: true, maxRetries: 3, retryDelay: 200 });
	console.log(`Deleted ${vault}`);
	// What Obsidian keeps for a vault by its ID stays after it's off the list. Any open test vault can delete it.
	const other = listedVaults().find((each) => path.basename(each.path) === path.basename(NOTES) && isOpen(each.id));
	if (id && other) ask(other.id, forgetCode([id]));
}

try {
	if (given.unknown || !['make', 'remove'].includes(command)) throw new Stop(3, `Not something it knows: ${given.unknown ?? command}. Nothing was changed. The top of scripts/build-vault.mjs says how to run it.`);
	await (command === 'make' ? make() : remove());
} catch (error) {
	if (!(error instanceof Stop)) throw error;
	console.error(error.message);
	process.exitCode = error.code;
}
