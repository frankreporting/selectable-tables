// What a build's own copy of the test vault is called, and which of its notes someone changed. Nothing here touches
// Obsidian, so test/build-vault.test.ts tests it.
import { createHash } from 'node:crypto';
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync } from 'node:fs';
import path from 'node:path';

/** The names .gitignore covers, so a vault never reaches a commit. */
const NAME = /^BMT [A-Za-z0-9][A-Za-z0-9 ._-]* Test$/;
/** In the vault: which vault it is, and each note's hash as it was written. */
const RECORD = '.obsidian/build-vault.json';

export const isVaultName = (name) => NAME.test(name);

/** The vault a branch gets: brian/bmt-198-test-vaults gives BMT 198 Test. Null when it names no issue. */
export function nameFor(branch) {
	const number = /(?:^|[^a-z0-9])bmt-(\d+)(?![a-z0-9])/i.exec(branch)?.[1];
	return number ? `BMT ${number} Test` : null;
}

/** What the vault tool is told the vault is for: BMT-198, or, for a name with no issue, the name without Test. */
export const issueFor = (name) => name.replace(/ Test$/, '').replace(/^BMT (\d+)$/, 'BMT-$1');

/** A vault's record. Null for any folder build-vault.mjs didn't make. One that can't be read stops here, never taken for none. */
export function readRecord(vault) {
	const file = path.join(vault, RECORD);
	if (!existsSync(file)) return null;
	const record = JSON.parse(readFileSync(file, 'utf8'));
	return record.name === path.basename(vault) && record.files ? record : null;
}
export const recordFile = (vault) => path.join(vault, RECORD);

/** The build's own vault in a clone or worktree, or null. */
export function buildVaultIn(repo) {
	const folder = path.join(repo, 'test-vault');
	const made = (existsSync(folder) ? readdirSync(folder, { withFileTypes: true }) : [])
		.filter((each) => each.isDirectory() && isVaultName(each.name))
		.map((each) => path.join(folder, each.name))
		.filter((each) => readRecord(each));
	if (made.length > 1) throw new Error(`${folder} holds more than one build's vault: ${made.map((each) => path.basename(each)).join(', ')}`);
	return made[0] ?? null;
}

/** Every file in a vault but its settings, with a hash of each. Obsidian's trash counts: a note deleted there was still typed. */
export function hashes(vault) {
	const found = {};
	const walk = (folder) => {
		for (const each of readdirSync(path.join(vault, folder), { withFileTypes: true })) {
			const file = path.join(folder, each.name);
			if (file === '.obsidian' || each.name === '.DS_Store') continue;
			if (each.isDirectory()) walk(file);
			else found[file] = createHash('sha256').update(each.isSymbolicLink() ? `link ${readlinkSync(path.join(vault, file))}` : readFileSync(path.join(vault, file))).digest('hex');
		}
	};
	walk('');
	return found;
}

/** The files that hold something this vault wasn't made with: changed or new. A deleted one holds nothing to lose. */
export function changedIn(vault, record) {
	return Object.entries(hashes(vault))
		.filter(([file, hash]) => record.files[file] !== hash)
		.map(([file, hash]) => ({ file, hash, how: record.files[file] ? 'changed' : 'new' }))
		.sort((a, b) => (a.file < b.file ? -1 : 1));
}

/** A short code for exactly these changes, so saying they've been read can't cover anything typed since. */
export const codeFor = (changed) => createHash('sha256').update(JSON.stringify(changed.map((each) => [each.file, each.hash]))).digest('hex').slice(0, 10);

/**
 * What bringing a vault up to date does to each file, from its hashes as made, now, and in the branch. A file someone
 * changed, or added, stays as it is. Gives the files to write and to delete, those kept though the branch's differ, and
 * the hashes to record.
 */
export function updateFor(made, now, fresh) {
	const write = [];
	const remove = [];
	const kept = [];
	const files = {};
	for (const file of new Set([...Object.keys(made), ...Object.keys(fresh)])) {
		const touched = now[file] !== undefined && now[file] !== made[file];
		if (fresh[file] === undefined) {
			// The branch no longer has it.
			if (touched) files[file] = made[file];
			else if (now[file] !== undefined) remove.push(file);
		} else if (now[file] === fresh[file]) files[file] = fresh[file];
		else if (touched) {
			if (made[file]) files[file] = made[file];
			if (fresh[file] !== made[file]) kept.push(file);
		} else {
			write.push(file);
			files[file] = fresh[file];
		}
	}
	return { write, remove, kept, files };
}

/** Does it, from a fresh copy of the branch's notes: how many notes it changed, those kept, and the hashes to record. */
export function updateNotes(vault, fresh, made) {
	const now = hashes(vault);
	const { write, remove, kept, files } = updateFor(made, now, hashes(fresh));
	let notes = remove.length;
	// First, since a note the branch renamed only in its capitals is the same file here.
	for (const file of remove) rmSync(path.join(vault, file));
	for (const file of write) {
		mkdirSync(path.dirname(path.join(vault, file)), { recursive: true });
		try {
			// One that isn't there by that name can still be, in other capitals: seeds.md for Seeds.md. That's someone's own.
			copyFileSync(path.join(fresh, file), path.join(vault, file), now[file] === undefined ? constants.COPYFILE_EXCL : 0);
			notes++;
		} catch (error) {
			if (error.code !== 'EEXIST') throw error;
			kept.push(file);
			delete files[file];
		}
	}
	return { notes, kept, files };
}

/** Why a folder mustn't be deleted as a build's vault, or null. Everything about it has to match, since deleting is for good. */
export function whyNotDelete(vault, repo) {
	const folder = path.join(repo, 'test-vault');
	if (path.dirname(vault) !== folder) return `it isn't in ${folder}`;
	if (!isVaultName(path.basename(vault))) return "its name isn't a build's";
	const stat = lstatSync(vault, { throwIfNoEntry: false });
	if (!stat?.isDirectory()) return "it isn't a folder of its own";
	if (!readRecord(vault)) return "build-vault.mjs didn't make it";
	return null;
}
