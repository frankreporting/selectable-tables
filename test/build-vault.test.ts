import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildVaultIn, changedIn, codeFor, hashes, issueFor, isVaultName, nameFor, readRecord, recordFile, updateFor, updateNotes, whyNotDelete } from '../scripts/build-vault-notes.mjs';

/** A repo folder with one build's vault of two invented notes, and what's needed to change it. */
function withVault(name: string, run: (at: { repo: string; vault: string; write: (file: string, text: string) => void; changed: () => string[] }) => void) {
	const repo = mkdtempSync(path.join(tmpdir(), 'build-vault-'));
	const vault = path.join(repo, 'test-vault', name);
	const write = (file: string, text: string) => {
		mkdirSync(path.dirname(path.join(vault, file)), { recursive: true });
		writeFileSync(path.join(vault, file), text);
	};
	try {
		mkdirSync(path.join(repo, 'test-vault', 'Selectable Tables Test', '.obsidian'), { recursive: true });
		write('Seeds.md', 'Fern');
		write('Beds/North.md', 'Moss');
		write('.obsidian/app.json', '{}');
		writeFileSync(recordFile(vault), JSON.stringify({ name, files: hashes(vault) }));
		run({ repo, vault, write, changed: () => changedIn(vault, readRecord(vault)!).map((each) => `${each.how} ${each.file}`) });
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
}

test('a build\'s vault is named for the issue in its branch', () => {
	assert.equal(nameFor('brian/bmt-198-test-vaults'), 'BMT 198 Test');
	assert.equal(nameFor('BMT-7'), 'BMT 7 Test');
	for (const branch of ['brian/bmt-batch-1', 'master', 'HEAD', 'abmt-198', 'bmt-198b']) assert.equal(nameFor(branch), null, branch);
});

test('a vault can be named for something other than an issue, in the form git ignores', () => {
	for (const name of ['BMT 198 Test', 'BMT Batch 1 Test']) assert.ok(isVaultName(name), name);
	for (const name of ['Selectable Tables Test', 'BMT Check 1', 'BMT Test', 'BMT ../x Test', 'BMT a/b Test', 'BMT 198 Test ', 'copies']) assert.ok(!isVaultName(name), name);
	assert.equal(issueFor('BMT 198 Test'), 'BMT-198');
	assert.equal(issueFor('BMT Batch 1 Test'), 'BMT Batch 1');
});

test('a folder\'s own vault is found, and nothing else is taken for one', () => {
	withVault('BMT Batch 1 Test', ({ repo, vault }) => {
		mkdirSync(path.join(repo, 'test-vault', 'BMT 5 Test', '.obsidian'), { recursive: true });
		assert.equal(buildVaultIn(repo), vault);
		rmSync(recordFile(vault));
		assert.equal(buildVaultIn(repo), null);
	});
});

test('changed, added and trashed notes are found, and settings are not', () => {
	withVault('BMT 198 Test', ({ write, changed }) => {
		write('.obsidian/workspace.json', '{}');
		write('.DS_Store', 'x');
		assert.deepEqual(changed(), []);
		write('Seeds.md', 'Fern, ticked');
		write('.trash/Old.md', 'Ivy');
		write('BMT 198 Test Plan.md', '- [x] 1.');
		assert.deepEqual(changed(), ['new .trash/Old.md', 'new BMT 198 Test Plan.md', 'changed Seeds.md']);
	});
});

test('the code for changes that were read covers nothing typed since', () => {
	withVault('BMT 198 Test', ({ vault, write }) => {
		const code = () => codeFor(changedIn(vault, readRecord(vault)!));
		write('Seeds.md', 'Fern, ticked');
		const read = code();
		assert.equal(code(), read);
		write('Seeds.md', 'Fern, ticked twice');
		assert.notEqual(code(), read);
	});
});

test('an update replaces only notes nobody changed', () => {
	const made = { same: 'a', newer: 'a', typed: 'a', both: 'a', gone: 'a', goneTyped: 'a', deleted: 'a', caughtUp: 'a' };
	const now = { same: 'a', newer: 'a', typed: 'x', both: 'x', gone: 'a', goneTyped: 'x', caughtUp: 'b', own: 'x', clash: 'x' };
	const fresh = { same: 'a', newer: 'b', typed: 'a', both: 'b', deleted: 'a', caughtUp: 'b', added: 'b', clash: 'b' };
	const update = updateFor(made, now, fresh);
	assert.deepEqual(update.write.sort(), ['added', 'deleted', 'newer']);
	assert.deepEqual(update.remove, ['gone']);
	assert.deepEqual(update.kept.sort(), ['both', 'clash']);
	// What someone typed still counts as changed afterwards, and a note of theirs is never recorded as ours.
	assert.deepEqual(update.files, { same: 'a', newer: 'b', typed: 'a', both: 'a', goneTyped: 'a', deleted: 'a', caughtUp: 'b', added: 'b' });
});

test('a note renamed only in its capitals is not written over', () => {
	withVault('BMT 198 Test', ({ repo, vault, write, changed }) => {
		const fresh = path.join(repo, 'fresh');
		mkdirSync(path.join(fresh, 'Beds'), { recursive: true });
		writeFileSync(path.join(fresh, 'Seeds.md'), 'Fern, newer');
		writeFileSync(path.join(fresh, 'Beds/North.md'), 'Moss, newer');
		renameSync(path.join(vault, 'Seeds.md'), path.join(vault, 'seeds.md'));
		write('seeds.md', 'Fern, typed');
		const { files } = updateNotes(vault, fresh, readRecord(vault)!.files);
		writeFileSync(recordFile(vault), JSON.stringify({ name: 'BMT 198 Test', files }));
		assert.equal(readFileSync(path.join(vault, 'seeds.md'), 'utf8'), 'Fern, typed');
		assert.equal(readFileSync(path.join(vault, 'Beds/North.md'), 'utf8'), 'Moss, newer');
		assert.ok(changed().includes('new seeds.md'));
	});
});

test('only a vault the command made, in its own folder, may be deleted', () => {
	withVault('BMT 198 Test', ({ repo, vault }) => {
		assert.equal(whyNotDelete(vault, repo), null);
		assert.ok(whyNotDelete(vault, path.join(repo, 'elsewhere')));
		assert.ok(whyNotDelete(path.join(repo, 'test-vault', 'Selectable Tables Test'), repo));
		const link = path.join(repo, 'test-vault', 'BMT 9 Test');
		symlinkSync(vault, link);
		assert.ok(whyNotDelete(link, repo));
		writeFileSync(recordFile(vault), JSON.stringify({ name: 'BMT 5 Test', files: {} }));
		assert.ok(whyNotDelete(vault, repo));
	});
});
