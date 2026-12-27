---
paths:
  - "manifest.json"
  - "scripts/run-check.mjs"
  - "scripts/check-windows.mjs"
---

# Checking the oldest Obsidian the plugin supports

The full check run is made on the manifest's `minAppVersion` once before each release (Brian, 12/27), and for a fix that relies on Obsidian's or CodeMirror's internals, not for every change. First done on 12/27, with 0.4.0 on Obsidian 1.15.1.

It runs in a second Obsidian beside the usual one, with a home folder of its own (`$H` below). The CLI's socket and Obsidian's vault list are both found through `HOME`, so the check scripts reach the second one unchanged, and the usual one isn't touched. The second one runs the version of the installed app itself, without the updates kept in the usual settings folder. That was 1.15.1 on 12/27: check it first (`defaults read /Applications/Obsidian.app/Contents/Info CFBundleShortVersionString`), since reinstalling Obsidian changes it.

1. **The build:** a worktree of what's being released, with `npm ci` and `npm run build`. Its `test-vault/Selectable Tables Test` is the vault: run `node scripts/make-table-notes.mjs --if-missing <vault>`, copy `themes`, `snippets`, `appearance.json` and `core-plugins.json` into its `.obsidian` from the main clone's test vault, then `node scripts/install-test-vault.mjs --to <vault>/.obsidian/plugins/selectable-tables`.
2. **The home folder,** a scratch one with a short path, since a socket's path can't pass about 100 characters. In `$H/Library/Application Support/obsidian/obsidian.json`: the vault under `vaults`, by a 16-character hex ID, with its `path`, `ts` and `open: true`, and `cli: true` and `updateDisabled: true` beside `vaults`. In a folder for the vault tool, a `config.json` with `{"askFrom": ["Selectable Tables Test"]}`.
3. **Open it** under the front lock: `open -n -g -j --env HOME="$H" -a /Applications/Obsidian.app --args --user-data-dir="$H/Library/Application Support/obsidian" --use-mock-keychain`, then minimize it by eval. A window shows for a few seconds, so ask Brian first. Read its version back (`ipcRenderer.sendSync('version')`).
4. **Turn plugins on** by eval (`app.plugins.setEnable(true)`), and close the question about trusting the vault.
5. **Run it:** `node scripts/run-check.mjs --only own`, with `HOME=$H`, `OBSIDIAN_VAULT_TOOL` naming the real vault tool and `OBSIDIAN_VAULT_TOOL_HOME` the folder from step 2. It took 20 minutes in four hidden windows.
6. **Clean up:** quit the second Obsidian by its own process ID, never by name, and delete the home folder and the worktree. Don't commit the `scripts/obsidian-table-results.json` the run rewrites: that file is for the current Obsidian.

**What misses on 1.15.1** isn't on `known-misses.json`, which is for the current Obsidian. Both missed every time on 12/27, on 0.4.0 and on the build before it alike:

- *Own 150*: bold pressed twice on a range with only its first cell bold leaves different text than 1.15.1's own table does.
- *Layout 8*: a wheel scroll just as the left sidebar opens is undone, about six rows, under Baseline at 100% pane width.

Any other miss there is new: fix it before the release, or file it.
