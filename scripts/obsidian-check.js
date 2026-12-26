// In-Obsidian checks for Better Markdown Tables. They test the plugin's own table on the test vault's notes, with
// simulated key presses, and with real ones through the browser, against Obsidian's own table where Obsidian has the
// same, and then what a user gets when the plugin's table can't be drawn. Every check that shouldn't edit a note
// compares its text before and after, and every note is put back as it was.
//
// Run in the test vault only, with the plugin built and copied in (npm run test-vault), through
// scripts/run-check.mjs, which sets the vault up first. By hand:
//   obsidian vault="Selectable Tables Test" dev:cdp method=Emulation.setFocusEmulationEnabled params='{"enabled":true}'
//   obsidian vault="Selectable Tables Test" eval code="eval(require('fs').readFileSync('<repo>/scripts/obsidian-check.js','utf8'))"
// Results go to test-vault/check-results.json (git ignores it) and to the console. Each says how long it took, in
// `seconds`: since the result before it, so a check's time includes its setup, and of checks reported together the first
// has the time of all.
//
// Each section is in parts, `await part(async () => { ... })`, and each part opens its note afresh and needs nothing the
// one before it did. An error skips the rest of its part only: the run says which checks that was, puts the notes, the
// settings and the window back as they were when the part started, and goes on with the next. So a new check that opens a
// note goes in a part of its own, and what two parts read is set in both. An error outside a part, in a section's setup or
// in the last section, which is one part's work, still ends the section. So does the runner's stop.
(async () => {
	const app = window.app;
	const results = [];
	// Progress for scripts/run-check.mjs, which watches the run: how many results, the last one, and when.
	const progress = (last) => {
		window.__checkProgress = { running: true, count: results.length, last, at: Date.now() };
	};
	const record = results.push.bind(results);
	let lastAt = Date.now();
	results.push = (...items) => {
		for (const item of items) {
			item.seconds = Math.round((Date.now() - lastAt) / 100) / 10;
			lastAt = Date.now();
		}
		const count = record(...items);
		progress(items[items.length - 1]?.name);
		return count;
	};
	progress('started');
	// scripts/run-check.mjs stops a section that hangs by setting window.__checkStop: every wait then throws, so the run
	// unwinds to its end, which puts the notes back and writes the results. Waits after that, in the put-back, go on.
	let unwinding = false;
	const sleep = (ms) => new Promise((resolve, reject) => setTimeout(() => (window.__checkStop && !unwinding ? reject(new Error(`stopped by the runner: ${window.__checkStop}`)) : resolve()), ms));
	const settle = () => sleep(120);
	const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: ok ? undefined : detail });
	// A table's settings in its header row (BMT-218): the table's, `<!-- table: freeze 2 rows, 1 column -->`, before the
	// first cell's name, as the plugin writes them, or the freeze mark written before them, `%%freeze 2 1%%`, read until a
	// later release. A column's go after its name: `<!-- column: select To Do, Done -->`.
	const TABLE_MARK = /<!--\s*table\s*:.*?-->|%%\s*freeze\s+\d+\s+\d+\s*%%/i;
	const tableMark = (text) => TABLE_MARK.exec(text ?? '')?.[0] ?? null;
	/** The freeze in some text's table settings, as rows and columns, '2 1', or null for none. */
	const frozenAs = (text) => {
		const mark = tableMark(text);
		const old = /%%\s*freeze\s+(\d+)\s+(\d+)\s*%%/i.exec(mark ?? '');
		if (old) return `${old[1]} ${old[2]}`;
		const setting = /freeze\s+([^;]*?)\s*(?:;|-->|%%)/i.exec(mark ?? '')?.[1];
		if (!setting) return null;
		return /^none$/i.test(setting) ? '0 0' : `${/(\d+)\s*rows?/i.exec(setting)?.[1] ?? 0} ${/(\d+)\s*col/i.exec(setting)?.[1] ?? 0}`;
	};
	/** A table's settings as the plugin writes a freeze of these rows and columns. */
	const freezeMark = (rows, columns) => {
		const parts = [rows && `${rows} ${rows === 1 ? 'row' : 'rows'}`, columns && `${columns} ${columns === 1 ? 'column' : 'columns'}`].filter(Boolean);
		return `<!-- table: freeze ${parts.join(', ') || 'none'} -->`;
	};
	// Obsidian 1.16's Reset column alignment, which the plugin's menus have on every version (BMT-200): where a check
	// compares with Obsidian's own menu and Obsidian's has no such item, as 1.15's hasn't, the plugin's is the one extra.
	const RESET = 'Reset column alignment';
	// The Column items of the plugin's own, after Obsidian's: a column's select list (BMT-209).
	const LIST_ITEMS = /(?:Make a|Edit|Remove) select list/;
	const resetAside = (on, off) => on.filter((each) => !LIST_ITEMS.test(each) && (off.some((other) => other.includes(RESET)) || !each.includes(RESET)));

	async function open(name) {
		progress(`opening ${name}`);
		const file = app.vault.getAbstractFileByPath(`${name}.md`);
		const leaf = app.workspace.getLeaf(false);
		await leaf.openFile(file, { state: { mode: 'source', source: false } });
		await sleep(400);
		const cm = leaf.view.editor.cm;
		cm.focus();
		await settle();
		return cm;
	}

	/** The rendered tables, found the way the plugin finds them: a block widget with the table class. */
	function tables(cm) {
		return Array.from(cm.contentDOM.querySelectorAll(':scope > .cm-table-widget')).map((el) => {
			const block = cm.lineBlockAt(cm.posAtDOM(el));
			const first = cm.state.doc.lineAt(block.from).number;
			const last = cm.state.doc.lineAt(block.to).number;
			return { el, from: block.from, to: block.to, first, last, type: block.type };
		});
	}

	const openCell = (cm) => cm.contentDOM.querySelector('.cm-table-widget.has-focus');
	const cellEditor = (cm) => openCell(cm)?.querySelector('.cm-content');
	// The open cell's own editor, its row and column, and those of the selected cell.
	const cellView = (cm) => cm.constructor.findFromDOM(openCell(cm).querySelector('.cm-editor'));
	const placeOf = (cell) => cell && `${cell.parentElement.rowIndex},${cell.cellIndex}`;
	const openAt = (cm) => placeOf(openCell(cm)?.querySelector('.cm-editor').closest('td, th'));
	const marked = (cm) => cm.contentDOM.querySelectorAll('.selectable-tables-cell');
	const at = (cm) => (marked(cm).length === 1 ? placeOf(marked(cm)[0]) : `${marked(cm).length} marked`);
	const tint = (t) => getComputedStyle(t.el.querySelector('table'), '::after').display !== 'none' && getComputedStyle(t.el.querySelector('table'), '::after').content !== 'none';
	const sel = (cm) => {
		const { anchor, head } = cm.state.selection.main;
		return { anchor, head, line: cm.state.doc.lineAt(head).number, ranges: cm.state.selection.ranges.length };
	};
	const caretOnLine = async (cm, n, column = 0) => {
		const line = cm.state.doc.line(n);
		cm.focus();
		cm.dispatch({ selection: { anchor: Math.min(line.to, line.from + column) }, scrollIntoView: true });
		await settle();
	};
	const keyCodes = { ArrowDown: 'ArrowDown', ArrowUp: 'ArrowUp', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight', Enter: 'Enter', Escape: 'Escape', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete' };
	async function press(target, key, mods = {}, wait = settle) {
		const el = target.contentDOM ?? target;
		el.dispatchEvent(new KeyboardEvent('keydown', { key, code: keyCodes[key] ?? key, bubbles: true, cancelable: true, ...mods }));
		await wait();
	}
	// The keyboard and mouse as the browser gets them, not an event sent to one element. The check on key
	// moves has to tell these apart, so its own checks use them.
	const cdp = window.electron.remote.getCurrentWebContents().debugger;
	const attachedHere = !cdp.isAttached();
	if (attachedHere) cdp.attach('1.3');
	const virtualKeys = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, PageUp: 33, PageDown: 34, End: 35, Home: 36 };
	// The key's own character, which macOS needs to match a Cmd or Ctrl shortcut to its menu item: without one it takes the
	// first item with no key of its own, About Obsidian, whose dialog then holds every Obsidian window until someone answers it.
	const macChars = { Escape: '\u001b', Enter: '\r', Tab: '\t', Backspace: '\u007f', ArrowUp: '\uf700', ArrowDown: '\uf701', ArrowLeft: '\uf702', ArrowRight: '\uf703', Home: '\uf729', End: '\uf72b', PageUp: '\uf72c', PageDown: '\uf72d' };
	const macChar = (name) => macChars[name] ?? (name.length === 1 ? name.toLowerCase() : '');
	async function real(key, { altKey, ctrlKey, metaKey, shiftKey } = {}, wait = settle) {
		const modifiers = (altKey ? 1 : 0) | (ctrlKey ? 2 : 0) | (metaKey ? 4 : 0) | (shiftKey ? 8 : 0);
		const event = { key, code: key, windowsVirtualKeyCode: virtualKeys[key], modifiers, unmodifiedText: macChar(key) };
		await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'rawKeyDown' });
		await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
		await wait();
	}
	// Typing as the keyboard sends it: each key's keydown, then its text. An event sent to one element types nothing.
	async function realType(text) {
		for (const char of text) {
			const [code, virtual] = char === ' ' ? ['Space', 32] : /\d/.test(char) ? [`Digit${char}`, char.charCodeAt(0)] : [`Key${char.toUpperCase()}`, char.toUpperCase().charCodeAt(0)];
			const event = { key: char, code, text: char, unmodifiedText: char, windowsVirtualKeyCode: virtual };
			await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'keyDown' });
			await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
		}
		await settle();
	}
	// An input method's first key, as Chromium sends it, then its composition. On a Mac the key has its real
	// letter, elsewhere Process, and a dead key is Dead, all with key code 229 and before the composition
	// starts. A composition left running freezes the window, so it always ends, with Input.insertText.
	async function realCompose({ key, code, altKey }, steps, commit) {
		const event = { key, code, windowsVirtualKeyCode: 229, modifiers: altKey ? 1 : 0 };
		try {
			await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'rawKeyDown' });
			for (const text of steps) await cdp.sendCommand('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
		} finally {
			await cdp.sendCommand('Input.insertText', { text: commit });
			await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
		}
		await settle();
	}
	async function realClick(el) {
		const { left, top, width, height } = el.getBoundingClientRect();
		const point = { x: left + width / 2, y: top + height / 2, button: 'left', clickCount: 1 };
		await cdp.sendCommand('Input.dispatchMouseEvent', { ...point, type: 'mousePressed' });
		await cdp.sendCommand('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased' });
		await sleep(400);
	}
	// What each transaction an action sends says about where it came from.
	async function eventsDuring(cm, action) {
		const seen = [];
		const update = cm.update;
		cm.update = function (transactions) {
			for (const tr of transactions) if (tr.selection && !tr.docChanged) seen.push(tr.isUserEvent('select.pointer') ? 'select.pointer' : tr.isUserEvent('select') ? 'select' : 'none');
			return update.call(this, transactions);
		};
		await action();
		delete cm.update;
		return seen;
	}
	const option = { altKey: true };
	// Closes an open cell: the note's caret leaves the table first, or focusing would open the cell again.
	async function closeCell(cm, pos) {
		cm.dispatch({ selection: { anchor: pos } });
		cm.focus();
		await sleep(250);
	}
	// The caret moves off first: on a selected cell, the edit guard stops this edit too.
	async function restore(cm, text) {
		cm.dispatch({ selection: { anchor: 0 } });
		await settle();
		if (cm.state.doc.toString() !== text) cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: text } });
		await settle();
	}
	// CodeMirror draws only what's near the view, so a table is scrolled to before it's looked up.
	async function tableUnder(cm, heading) {
		const start = cm.state.doc.toString().indexOf(`## ${heading}`);
		cm.focus();
		cm.dispatch({ selection: { anchor: start }, scrollIntoView: true });
		await sleep(300);
		return tables(cm).find((t) => t.from > start);
	}
	// A press on a cell, as the mouse sends it.
	async function click(cell) {
		const { left, top, width, height } = cell.getBoundingClientRect();
		const point = { bubbles: true, cancelable: true, button: 0, clientX: left + width / 2, clientY: top + height / 2, view: window };
		cell.dispatchEvent(new PointerEvent('pointerdown', { ...point, isPrimary: true, pointerId: 1, pointerType: 'mouse' }));
		cell.dispatchEvent(new MouseEvent('click', point));
		await sleep(400);
	}
	// A clipboard event of the browser's own kind, which leaves the real clipboard alone.
	function clipboard(cm, type, text) {
		const data = new DataTransfer();
		if (text) data.setData('text/plain', text);
		const event = new ClipboardEvent(type, { clipboardData: data, bubbles: true, cancelable: true });
		cm.contentDOM.dispatchEvent(event);
		return { taken: event.defaultPrevented, text: data.getData('text/plain') };
	}

	// Every note's text as the run starts, put back at its end, even after a check fails midway. Sections put back what
	// they change in the editor, but a note's undo history lasts the whole session, so random Undo and Redo can reach an
	// earlier run's edits, and git keeps neither of the large table notes (STA-97, 11/22).
	const notesAtStart = new Map();
	// Test plans are left out: Brian may be writing in one while a run goes.
	for (const file of app.vault.getMarkdownFiles()) if (!/Test Plan$/.test(file.basename)) notesAtStart.set(file.path, await app.vault.read(file));

	const pluginDebug = () => app.plugins.plugins['selectable-tables']?.debug;
	// How long a cell holds typing before it's written, kept since the plugin only takes it: no number is its default.
	let heldFor;
	const holdFor = (ms) => {
		heldFor = ms;
		pluginDebug()?.holdFor?.(ms);
	};

	// What a check may change outside the notes, read as each part starts and put back after an error.
	const PATCHED = [[app.workspace, 'openLinkText'], [window, 'open'], [window, 'addEventListener'], [window, 'removeEventListener']];
	const LOOKS = ['theme', 'cssTheme', 'enabledCssSnippets'];
	const settingsTab = () => app.setting.pluginTabs.find((each) => each.id === 'selectable-tables');
	const stateNow = () => ({
		drawing: pluginDebug()?.isOn(),
		clicks: pluginDebug()?.clickSelects(),
		heldFor,
		settings: (settingsTab()?.getSettingDefinitions?.() ?? []).filter((each) => each.control?.key).map((each) => [each.control.key, settingsTab().getControlValue(each.control.key)]),
		config: { ...app.vault.config },
		theme: app.customCss.theme ?? '',
		dark: document.body.classList.contains('theme-dark'),
		snippets: [...(app.customCss.enabledSnippets ?? [])],
		body: [...document.body.classList],
		sideCollapsed: app.workspace.leftSplit.collapsed,
		patched: PATCHED.map(([on, name]) => (Object.hasOwn(on, name) ? { value: on[name] } : null)),
	});
	async function stateBack(was) {
		for (const [i, [on, name]] of PATCHED.entries()) {
			if (was.patched[i]) on[name] = was.patched[i].value;
			else delete on[name];
		}
		for (let i = 0; i < 10 && (app.customCss.theme ?? '') !== was.theme; i++) {
			app.customCss.setTheme(was.theme);
			await sleep(500);
		}
		if (document.body.classList.contains('theme-dark') !== was.dark) app.changeTheme(was.dark ? 'obsidian' : 'moonstone');
		for (const name of new Set([...was.snippets, ...(app.customCss.enabledSnippets ?? [])])) {
			if (app.customCss.enabledSnippets.has(name) !== was.snippets.includes(name)) app.customCss.setCssEnabledStatus(name, was.snippets.includes(name));
		}
		const { config } = app.vault;
		for (const key of new Set([...Object.keys(was.config), ...Object.keys(config)])) {
			if (LOOKS.includes(key) || JSON.stringify(config[key]) === JSON.stringify(was.config[key])) continue;
			// Obsidian's own menus are on for the run only, so that one is never saved.
			if (key === 'nativeMenus') config[key] = was.config[key];
			else app.vault.setConfig(key, was.config[key]);
			if (!Object.hasOwn(was.config, key)) delete config[key];
		}
		app.updateUseNativeMenu?.();
		// `is-focused` follows the window, not a check.
		const now = [...document.body.classList];
		document.body.classList.remove(...now.filter((cls) => cls !== 'is-focused' && !was.body.includes(cls)));
		document.body.classList.add(...was.body.filter((cls) => cls !== 'is-focused' && !now.includes(cls)));
		app.workspace.trigger('css-change');
		const side = app.workspace.leftSplit;
		if (side.collapsed !== was.sideCollapsed) (was.sideCollapsed ? side.collapse() : side.expand());
		// In the tab's order: Freeze tables before its rows and columns, since turning it on sets them.
		for (const [key, value] of was.settings) if (settingsTab()?.getControlValue(key) !== value) await settingsTab()?.setControlValue(key, value);
		const debug = pluginDebug();
		debug?.skew(0);
		debug?.forcePlain(false);
		holdFor(was.heldFor);
		if (debug && debug.clickSelects() !== was.clicks) debug.setClickSelects(was.clicks);
		if (debug && debug.isOn() !== was.drawing) debug.use(was.drawing);
	}

	/** Lets go of the keys and the mouse, and closes what takes the next key or press: a drag, an open cell, menus, dialogs, previews. */
	async function letGo() {
		if (!cdp.isAttached()) cdp.attach('1.3');
		await cdp.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
		await cdp.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: false });
		for (const [key, code, windowsVirtualKeyCode] of [['Meta', 'MetaLeft', 91], ['Shift', 'ShiftLeft', 16], ['Alt', 'AltLeft', 18], ['Control', 'ControlLeft', 17]]) {
			await cdp.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode });
		}
		// Escape first, which ends a drag with nothing moved.
		const escape = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, unmodifiedText: macChar('Escape') };
		await cdp.sendCommand('Input.dispatchKeyEvent', { ...escape, type: 'rawKeyDown' });
		await cdp.sendCommand('Input.dispatchKeyEvent', { ...escape, type: 'keyUp' });
		await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 3, y: 3, button: 'left', clickCount: 1 });
		await settle();
		for (let i = 0; i < 5 && document.querySelector('.menu'); i++) {
			Array.from(document.querySelectorAll('.menu')).pop().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
			await settle();
		}
		for (let i = 0; i < 5 && document.querySelector('.modal-container'); i++) {
			Array.from(document.querySelectorAll('.modal-container')).pop().querySelector('.modal-bg')?.click();
			await sleep(300);
		}
		app.workspace.iterateAllLeaves((leaf) => {
			for (const owner of [leaf.view, leaf.view.editMode]) owner?.hoverPopover?.hide?.();
		});
		for (const el of document.querySelectorAll('.menu, .hover-popover')) el.remove();
	}

	/** After an error partway through a part: the notes, the settings and the window as they were when the part started. */
	async function backAfterError(was) {
		await letGo();
		// One new tab on a short note: whatever a check changed on an editor, a second pane or a find bar goes with the old ones.
		const old = [];
		app.workspace.iterateRootLeaves((leaf) => {
			old.push(leaf);
		});
		const leaf = app.workspace.getLeaf('tab');
		await leaf.openFile(app.vault.getAbstractFileByPath('Watering schedule.md'), { active: true, state: { mode: 'source', source: false } });
		for (const each of old) each.detach();
		await stateBack(was);
		// Twice, since Obsidian can still save an editor's text up to 2 s after its last change.
		for (const wait of [500, 2500]) {
			await sleep(wait);
			for (const [path, text] of notesAtStart) {
				const file = app.vault.getAbstractFileByPath(path);
				if (file && (await app.vault.read(file)) !== text) await app.vault.modify(file, text);
			}
		}
		await sleep(500);
	}

	/**
	 * The checks a part's own code names that gave no result since `from`. What a name takes from a variable is an ellipsis,
	 * and one of those that gave a result may have had more to come, as a check in a loop has: those are `maybe`.
	 */
	function skippedIn(run, from) {
		const done = results.slice(from).map((each) => String(each.name));
		const names = Array.from(String(run).matchAll(/\bcheck\(\s*(?:'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`)/g), ([, plain, template]) => (plain ?? template.replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, '…')).replace(/\\(.)/g, '$1'));
		const like = (name) => new RegExp(`^${name.split('…').map((each) => each.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 's');
		const ran = (name) => done.some((each) => like(name).test(each));
		const all = [...new Set(names)];
		return { skipped: all.filter((name) => !ran(name)), maybe: all.filter((name) => name.includes('…') && ran(name)) };
	}

	/**
	 * Runs one part of a section. An error in it is a miss of its own, which names the checks it skipped, and the run goes on
	 * with the next part. The runner's stop goes through, and so does an error while things are put back: both end the section.
	 */
	async function part(run) {
		if (window.__checkStop) await sleep(0);
		// The plugin draws tables as each part starts, whatever the one before it left.
		if (pluginDebug()?.isOn() === false) {
			pluginDebug().use(true);
			await sleep(500);
		}
		const was = stateNow();
		const from = results.length;
		try {
			await run();
		} catch (error) {
			if (window.__checkStop) throw error;
			results.push({ name: 'an error, and the run went on', ok: false, detail: String(error && error.stack || error), ...skippedIn(run, from) });
			await backAfterError(was);
			lastAt = Date.now();
		}
	}

	// Whether the plugin draws its tables as the run starts: some sections leave them to Obsidian to compare against, and
	// the plugin's table is put back at the end.
	const drewAtStart = !!app.plugins.plugins['selectable-tables']?.debug?.isOn();
	try {
		// --- Own table: the plugin draws Live Preview tables itself. Each check that compares against Obsidian's own table
		// leaves the note's tables to Obsidian for a moment (`use(false)`, as when the plugin can't draw them). Its
		// cells' section runs alone with window.__checkCellsOnly = true;
		// with window.__checkFrozenCellsOnly as well, only the section on its frozen tables' cells (with
		// window.__checkCornersOnly too, only its checks against Obsidian's frozen tables, Own 87 to Own 91), with
		// window.__checkEditsOnly instead, only the section on editing its rows and columns, with
		// window.__checkDragsOnly instead, only the section on its drag handles and + buttons, with
		// window.__checkShadesOnly instead, only the section on its frozen tables' shadows, with
		// window.__checkRangesOnly instead, only the section on its ranges of cells, with
		// window.__checkCellDragsOnly instead, only the section on dragging across its cells, with
		// window.__checkCellEditsOnly instead, only the section on clearing, cutting and pasting its cells, with
		// window.__checkFormattingOnly instead, only the section on formatting its cells, with
		// window.__checkClicksOnly instead, only the section on clicks, which selects a cell, and double-clicks, with
		// window.__checkRangeMenusOnly instead, only the section on a range's right-click menu and the grips' clicks, and with
		// window.__checkTypingOnly instead, only the section on typing over a selected cell, with window.__checkLinksOnly instead,
		// only the section on following links from a cell, with window.__checkDefaultFreezeOnly instead, only the section on
		// freezing tables by default, with window.__checkOneHeaderOnly instead, only the section on a long table's one
		// header, with window.__checkSelectsOnly instead, only the section on select columns' pills and lists. With window.__checkEarlierOnly
		// instead of __checkCellsOnly, only the sections before the cells'. With
		// window.__checkFallbackOnly instead, only the last section: Obsidian's own tables where the plugin's doesn't draw.
		// The note texts are put back as they were, and so is the plugin's table.
		const preview = app.plugins.plugins['selectable-tables']?.debug;
		if (preview) {
			// Every section but the clicks' has a click open a cell, through the plugin's own switch, which users no longer see
			// (BMT-137): they test a click opening a cell, as it did before STA-112. It's put back as it was at the end.
			const clicksWere = preview.clickSelects();
			preview.setClickSelects(false);
			// An open cell holds typing until a pause (BMT-163). The checks read the note right after a key, so they run with
			// no pause, which writes every change at once through the same code. Own 64's random steps and Own 220 to 224 set
			// the real pause.
			holdFor(0);
			const frames = async (n = 2) => {
				for (let i = 0; i < n; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
			};
			// A row's handle is in the page only while the pointer is over its row (BMT-152): a check that presses one moves the
			// pointer onto the row's first cell first, then finds the handle the plugin put there, in the cell or in its copy on
			// top, a frozen column's or a pinned row's.
			const rowGripOf = async (model, row) => {
				const cell = model.cellElement({ row, column: 0 });
				if (!cell) return null;
				const r = cell.getBoundingClientRect();
				await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(r.left + Math.min(20, r.width / 2)), y: Math.round(r.top + r.height / 2) });
				await frames(2);
				return Array.from(document.querySelectorAll('.selectable-tables-moving-grip')).find((grip) => grip.isConnected && model.cellAt(grip)?.row === row) ?? null;
			};
			const crashed = (view) => view.plugins.filter((plugin) => !plugin.spec).length;
			const spansOf = (list) => (list ?? []).map(({ from, to }) => `${from}-${to}`).join(' ');
			const models = (view) => preview.models(view);
			// A table the note hasn't drawn yet has no editor of its own, so the plugin can't bring its cells into view: under
			// Baseline's taller lines, Table 2000 by 12 starts just past what CodeMirror draws when the note opens, and a cell
			// shown there never came (BMT-193). A user reaches a cell only from a table on the screen, so its start is brought
			// into the pane first. `model` gives the table's model, which may be a new one once it's drawn.
			const drawTable = async (view, model) => {
				for (let i = 0; i < 20 && !model().view; i++) {
					view.dispatch({ effects: view.constructor.scrollIntoView(model().from, { y: 'start' }) });
					await sleep(100);
					await frames(2);
				}
				return !!model().view;
			};
			// Whether a table is selected: the note's selection over exactly its text, or, with one of its cells selected, the
			// plugin's caret in its row, which the plugin's record says is its own (BMT-159).
			const tableSelected = (view, model) => {
				const { ranges, main } = view.state.selection;
				const record = preview.record(view.state);
				if (ranges.length !== 1) return false;
				if (record?.at !== undefined) return record.from === model.from && main.empty && main.head === record.at && record.at >= model.from && record.at <= model.to;
				return main.from === model.from && main.to === model.to;
			};
			// The plugin's blocks: a table's one block, or the blocks in the box around a longer table's.
			const ownBoxes = (view) => view.contentDOM.querySelectorAll(':scope > .cm-table-widget.selectable-tables-own, :scope > .selectable-tables-blocks > .selectable-tables-own');
			const obsidianBoxes = (view) => view.contentDOM.querySelectorAll(':scope > .cm-table-widget:not(.selectable-tables-own, .selectable-tables-blocks)');
			// A table's first block, which holds its header, and the blocks in the page.
			const firstBox = (model) => model.boxes[0];
			const shownBoxes = (model) => model.boxes.filter((box) => box.isConnected);
			// Obsidian's own table objects among the editor's decorations, its Live Preview's included.
			const obsidianObjects = (view) => {
				let found = 0;
				for (const source of view.state.facet(view.constructor.decorations)) {
					const set = typeof source === 'function' ? source(view) : source;
					set?.between?.(0, view.state.doc.length, (from, to, deco) => {
						const widget = deco.spec?.widget;
						if (widget && typeof widget.receiveSelection === 'function' && typeof widget.placeCursorAround === 'function') found++;
					});
				}
				return found;
			};
			// The window loses the keyboard to another app and gets it back, as the page sees it (BMT-229): a real `blur`, once
			// focus emulation no longer hides it, then the browser's own `focus`, which the debugger's mouse move gives the page,
			// or `back` instead. Keys and presses sent through the debugger give the page the focus again each time, which moves
			// the page's selection just as coming back does (BMT-195), so around a switch both go through `sent`.
			const appSwitch = async (back = () => cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 3, y: 3 })) => {
				await cdp.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: false });
				let left = false;
				try {
					window.electron.remote.getCurrentWindow().blurWebView();
					await sleep(200);
					left = !document.hasFocus();
					await back();
					await sleep(300);
				} finally {
					await cdp.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
				}
				return left && document.hasFocus();
			};
			const sent = {
				async key(keyCode, modifiers = []) {
					const contents = window.electron.remote.getCurrentWebContents();
					contents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
					if (keyCode.length === 1 && !modifiers.length) contents.sendInputEvent({ type: 'char', keyCode });
					contents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
					await sleep(250);
				},
				move({ x, y }) {
					window.electron.remote.getCurrentWebContents().sendInputEvent({ type: 'mouseMove', x: Math.round(x), y: Math.round(y) });
				},
				press({ x, y }) {
					const contents = window.electron.remote.getCurrentWebContents();
					for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) contents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 });
				},
				/** Selects a cell of a drawn table with a click, from no cell selected, once its row is in the pane. */
				async select(view, model, row, column) {
					view.dispatch({ selection: { anchor: 0 } });
					await sleep(80);
					model.showCell({ row, column });
					await sleep(600);
					await frames(3);
					let r = model.cellElement({ row, column })?.getBoundingClientRect();
					if (!r) return false;
					// A row brought in at the pane's bottom can lie under the bar there, which would take the press.
					if (document.elementFromPoint(r.left + 5, r.top + r.height / 2)?.closest('.selectable-tables-bar')) {
						view.scrollDOM.scrollTop += 150;
						await sleep(300);
						await frames(3);
						r = model.cellElement({ row, column }).getBoundingClientRect();
					}
					const clicked = preview.clickSelects();
					preview.setClickSelects(true);
					try {
						sent.press({ x: r.left + 5, y: r.top + r.height / 2 });
						await sleep(350);
					} finally {
						preview.setClickSelects(clicked);
					}
					const cells = preview.cells(view);
					return cells?.selected?.row === row && cells.selected.column === column && !cells.anchor;
				},
			};
			// Every drawn row shows its own line: the text it was drawn from is that line's now.
			const rowsRight = (view) => {
				const wrong = [];
				for (const model of models(view)) {
					if (!model.shown) continue;
					const header = view.state.doc.lineAt(model.from).number;
					for (const { row, tr, text } of model.drawnRows()) {
						if (!tr.isConnected) continue;
						const line = header + 2 + row;
						if (row >= model.count || line > view.state.doc.lines || view.state.doc.line(line).text !== text) wrong.push(`${model.from}:${row}`);
					}
				}
				return wrong;
			};
			// The tables kept as the note changed are the tables found from scratch.
			const keptRight = (view) => spansOf(models(view)) === spansOf(preview.scan(view.state));
			// Drawn spans of Obsidian's own tables, scrolling the whole note through, as the switch-off reference.
			async function drawnSpans(view) {
				const spans = new Set();
				view.scrollDOM.scrollTop = 0;
				await sleep(300);
				for (let i = 0; i < 400; i++) {
					for (const el of obsidianBoxes(view)) {
						const block = view.lineBlockAt(view.posAtDOM(el));
						spans.add(`${block.from}-${block.to}`);
					}
					const before = view.scrollDOM.scrollTop;
					view.scrollDOM.scrollTop += view.scrollDOM.clientHeight / 2;
					await sleep(120);
					if (view.scrollDOM.scrollTop === before) break;
				}
				return [...spans].sort((a, b) => parseInt(a) - parseInt(b)).join(' ');
			}
			const notes = app.vault.getMarkdownFiles().map((file) => file.basename).filter((name) => !/Test Plan$/.test(name)).sort();
			const small = notes.filter((name) => app.vault.getAbstractFileByPath(`${name}.md`).stat.size < 60000);
			// Every section but the last, which window.__checkFallbackOnly runs alone.
			ownSections: {
			if (window.__checkFallbackOnly) break ownSections;
			try {
				// Every own-table section before the cells', which window.__checkCellsOnly skips.
				earlier: {
				if (window.__checkCellsOnly) break earlier;
				// Read by more than one part, each of which sets its own.
				let view, big, table;
				const original = notesAtStart.get('Table 50 by 8.md');
				const lineOfRow = (row) => view.state.doc.lineAt(big.from).number + 2 + row;
				const toRow = async (row, y = 'center') => {
					view.dispatch({ effects: view.constructor.scrollIntoView(view.state.doc.line(lineOfRow(row)).from, { y }) });
					await sleep(600);
					await frames(3);
					[big] = models(view);
				};
				const drawnRow = (row) => big.drawnRows().find((entry) => entry.row === row && entry.tr.isConnected)?.tr;

				// --- What the plugin's table still relies on in Obsidian itself: items 9, 12, 19, 20 and 21 of the list in
				// `.claude/rules/obsidian-table.md`. Checked here, on a note's text and Obsidian's own table with the switch off,
				// since the plugin's table has no check of its own for them: an Obsidian update that changes one fails here.
				await part(async () => {
					preview.use(false);
					await sleep(400);
					{
						let cm = await open('Two report tables');
						const original = cm.state.doc.toString();
						let [t1] = tables(cm);
						await caretOnLine(cm, 3);
						const wordEvents = await eventsDuring(cm, () => real('ArrowRight', option));
						const lineEvents = await eventsDuring(cm, () => real('ArrowDown', option));
						check('relies 9a: a word jump and Option+↓ send select', wordEvents.join() === 'select' && lineEvents.join() === 'select', { wordEvents, lineEvents });
						const textLine = cm.contentDOM.querySelectorAll('.cm-line')[1];
						const clickEvents = await eventsDuring(cm, () => realClick(textLine));
						check('relies 9b: a click sends select.pointer', clickEvents.includes('select.pointer') && !clickEvents.includes('select'), clickEvents);

						// The right-click menus, drawn by Obsidian for the check: a Mac's own menus would show over other windows.
						const config = app.vault.config;
						const hadNative = Object.hasOwn(config, 'nativeMenus');
						const nativeBefore = config.nativeMenus;
						const shownMenu = () => Array.from(document.querySelectorAll('.menu')).pop() ?? null;
						const menuSections = () => [...new Set(Array.from(shownMenu()?.querySelectorAll('.menu-item') ?? []).map((item) => item.dataset.section ?? ''))];
						// Escape sent to the menu itself, so the note's editor never hears it.
						const closeMenu = async () => {
							shownMenu()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
							await sleep(200);
						};
						const rightClick = async (el) => {
							const { left, top, width, height } = el.getBoundingClientRect();
							const point = { x: left + width / 2, y: top + height / 2, button: 'right', clickCount: 1 };
							await cdp.sendCommand('Input.dispatchMouseEvent', { ...point, type: 'mousePressed' });
							await cdp.sendCommand('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased' });
							await sleep(500);
						};
						try {
							config.nativeMenus = false;
							app.updateUseNativeMenu();
							// A cell that isn't open, with the caret on the line above the table.
							await caretOnLine(cm, t1.first - 1);
							[t1] = tables(cm);
							let heard = null;
							const hear = (event) => {
								heard = { prevented: event.defaultPrevented, pointer: event.pointerType };
							};
							cm.contentDOM.addEventListener('contextmenu', hear);
							await rightClick(t1.el.querySelector('table').rows[2].cells[1]);
							cm.contentDOM.removeEventListener('contextmenu', hear);
							check('relies 21: a right-click on a cell that isn\'t open reaches the note\'s content with its default prevented, by Obsidian\'s Menu.forEvent', heard?.prevented === true && heard.pointer === 'mouse', heard);
							check('relies 21: it shows Obsidian\'s own items for the table, and opens no cell', menuSections().includes('table') && menuSections().includes('table-sort') && !openCell(cm), { sections: menuSections(), open: openAt(cm) });
							await closeMenu();

							// One of Obsidian's cells, opened by a click.
							await realClick(t1.el.querySelector('table').rows[2].cells[0]);
							check('relies: a click on one of Obsidian\'s cells opens it', openAt(cm) === '2,0' && cm.state.doc.toString() === original, openAt(cm));
							check('relies 20: with a cell open, an editor command gets the note\'s editor', !!openCell(cm) && app.workspace.activeEditor?.editor?.cm === cm, { open: openAt(cm), type: app.workspace.activeEditor?.getViewType?.() });
							let fromMenu = null;
							const ref = app.workspace.on('editor-menu', (menu, editor, info) => {
								fromMenu = { cellEditor: editor !== info.editor, noteInfo: info.editor?.cm === cm, own: editor.cm === cellView(cm) };
							});
							await rightClick(cellEditor(cm));
							app.workspace.offref(ref);
							check('relies 21: a right-click in an open cell fires editor-menu with the cell\'s own editor, and the note\'s view as its info', fromMenu?.cellEditor && fromMenu.noteInfo && fromMenu.own, fromMenu);
							await closeMenu();
							const betweenCells = await eventsDuring(cm, () => press(cellEditor(cm), 'Tab'));
							await sleep(200);
							check('relies 9c: Obsidian\'s own moves between cells send no user event', openAt(cm) === '2,1' && !betweenCells.some((e) => e.startsWith('select')), { open: openAt(cm), betweenCells });
						} finally {
							await closeMenu();
							if (hadNative) config.nativeMenus = nativeBefore;
							else delete config.nativeMenus;
							app.updateUseNativeMenu();
							await closeCell(cm, 0);
							await restore(cm, original);
						}

						// Light and dark: Obsidian toggles the body's classes, then sends css-change.
						const scheme = app.vault.getConfig('theme');
						let changed = 0;
						const listening = app.workspace.on('css-change', () => changed++);
						try {
							app.changeTheme(document.body.classList.contains('theme-dark') ? 'moonstone' : 'obsidian');
							await sleep(400);
							check('relies 19: switching between light and dark sends css-change', changed > 0, changed);
						} finally {
							app.workspace.offref(listening);
							app.changeTheme(scheme);
							await sleep(400);
						}

						// Vim. Turning it on writes the vault's tracked app.json, so that goes back exactly as it was, whatever happens here.
						const fs = window.require('fs');
						const appConfig = window.require('path').join(app.vault.adapter.basePath, '.obsidian', 'app.json');
						const savedConfig = fs.readFileSync(appConfig, 'utf8');
						try {
							app.vault.setConfig('vimMode', true);
							await sleep(800);
							cm = await open('Two report tables');
							const normal = cm.scrollDOM.classList.contains('cm-vimMode');
							await press(cm, 'i');
							await settle();
							const insert = cm.scrollDOM.classList.contains('cm-vimMode');
							await press(cm, 'Escape');
							check('relies 12: Vim puts cm-vimMode on the scroller outside insert mode, and takes it off in insert mode', normal && !insert && cm.scrollDOM.classList.contains('cm-vimMode') && cm.state.doc.toString() === original, { normal, insert, classes: cm.scrollDOM.className });
						} finally {
							app.vault.setConfig('vimMode', undefined);
							await sleep(2500);
							fs.writeFileSync(appConfig, savedConfig);
						}
						check('relies: the note is as it was', (await open('Two report tables')).state.doc.toString() === original);
					}
				});
				await part(async () => {
					// Switch off: Obsidian's tables, drawn, against where its parser puts them.
					preview.use(false);
					await sleep(400);
					const reference = {};
					for (const name of small) {
						const view = await open(name);
						reference[name] = await drawnSpans(view);
					}
					const parsedRuns = {};
					const someNote = await open('Watering schedule');
					for (const name of notes) parsedRuns[name] = preview.runs(await app.vault.cachedRead(app.vault.getAbstractFileByPath(`${name}.md`)), someNote);
					check('Own 0: Obsidian draws its tables where its parser puts them', small.every((name) => reference[name] === spansOf(parsedRuns[name].obsidian)), Object.fromEntries(small.map((name) => [name, { drawn: reference[name], parsed: spansOf(parsedRuns[name].obsidian) }])));
					check('Own 0: the language copy marks the same lines as tables as Obsidian\'s, in every note', notes.every((name) => spansOf(parsedRuns[name].obsidian) === spansOf(parsedRuns[name].copy)), Object.fromEntries(notes.map((name) => [name, [spansOf(parsedRuns[name].obsidian), spansOf(parsedRuns[name].copy)]])));

					// Switch on: the same tables, drawn by the plugin, and none of Obsidian's.
					preview.use(true);
					await sleep(500);
					const same = {};
					const kept = {};
					let objects = 0;
					let boxes = 0;
					for (const name of notes) {
						const view = await open(name);
						preview.forceParse(view);
						await sleep(name === 'Table 2000 by 12' ? 1500 : 300);
						same[name] = { drawn: spansOf(models(view)), obsidian: spansOf(parsedRuns[name].obsidian) };
						kept[name] = keptRight(view);
						objects += obsidianObjects(view);
						boxes += obsidianBoxes(view).length;
						check(`Own 1 ${name}: nothing crashed`, crashed(view) === 0, crashed(view));
					}
					check('Own 1: in every note, the plugin draws the tables Obsidian does, from the same start to the same end', notes.every((name) => same[name].drawn === same[name].obsidian), same);
					check('Own 1: Obsidian builds no table of its own with the switch on', objects === 0 && boxes === 0, { objects, boxes });
					check('Own 1: the tables kept as the note was read are the tables found from scratch', Object.values(kept).every(Boolean), kept);
				});

				// The large table: rows land right and columns hold, at its top, its middle and its end.
				await part(async () => {
					view = await open('Table 2000 by 12');
					[big] = models(view);
					// The columns' widths, from a row drawn near the pane: the header's block is in the page only at the table's top.
					const widthsAt = () => {
						const drawn = big.drawnRows().find(({ tr }) => tr.isConnected);
						return drawn ? [...drawn.tr.cells].map((cell) => Math.round(cell.getBoundingClientRect().width * 100) / 100).join(',') : '';
					};
					const places = {};
					for (const [place, row] of [['top', 0], ['middle', 1000], ['end', 1997]]) {
						const line = view.state.doc.lineAt(big.from).number + 2 + row;
						view.dispatch({ effects: view.constructor.scrollIntoView(view.state.doc.line(line).from, { y: 'center' }) });
						await sleep(600);
						await frames(3);
						[big] = models(view);
						const drawn = big.drawnRows().filter(({ tr }) => tr.isConnected);
						const labels = drawn.every(({ row, tr }) => tr.cells[0].innerText.trim() === `Row ${row + 1}`);
						const target = drawn.find((entry) => entry.row === row);
						const pane = view.scrollDOM.getBoundingClientRect();
						const onScreen = target && target.tr.getBoundingClientRect().bottom > pane.top && target.tr.getBoundingClientRect().top < pane.bottom;
						// A screen reader hears each drawn row's place in the whole table, and skips the rows that only hold room.
						const numbered = drawn.every(({ row, tr }) => tr.getAttribute('aria-rowindex') === String(row + 2));
						const spacers = shownBoxes(big).flatMap((box) => [...box.querySelectorAll('tbody tr.selectable-tables-spacer')]);
						const hidden = spacers.every((tr) => tr.getAttribute('aria-hidden') === 'true');
						const count = shownBoxes(big).every((box) => box.querySelector('table').getAttribute('aria-rowcount') === String(big.count + 1)) && firstBox(big).querySelector('thead tr')?.getAttribute('aria-rowindex') === '1';
						places[place] = { rows: drawn.length, labels, wrong: rowsRight(view), onScreen: !!onScreen, widths: widthsAt(), numbered, hidden, count };
					}
					check('Own 2: the rows drawn at the large table\'s top, middle and end show their own lines', Object.values(places).every((p) => p.rows > 0 && p.labels && !p.wrong.length && p.onScreen), places);
					check('Own 2: no column changes width from the table\'s top to its end', places.top.widths === places.middle.widths && places.top.widths === places.end.widths, places);
					check('Own 2: each drawn row gives its row number and the table its row count, and the filler rows are hidden from screen readers', Object.values(places).every((p) => p.numbered && p.hidden && p.count), places);
					// Joined borders belong to the whole table, so each row added would repaint all of it: the cells draw their own.
					const joined = (() => {
						const probe = createDiv({ cls: 'cm-embed-block cm-table-widget markdown-rendered' });
						probe.createDiv('table-wrapper').createEl('table', { cls: 'table-editor' });
						view.contentDOM.parentElement.appendChild(probe);
						const value = getComputedStyle(probe.querySelector('table')).borderCollapse;
						probe.remove();
						return value === 'collapse';
					})();
					const ownTable = shownBoxes(big)[0].querySelector('table');
					check('Own 2: where the theme joins borders, the cells draw their own, as a frozen table\'s do', !joined || (big.boxes.every((box) => box.classList.contains('selectable-tables-own-borders')) && getComputedStyle(ownTable).borderCollapse === 'separate'), { joined, classes: shownBoxes(big)[0].className, collapse: getComputedStyle(ownTable).borderCollapse });

					// The note holds while rows above the pane take their real heights, scrolling up through rows not drawn.
					for (const skew of [0, 0.4]) {
						preview.skew(skew);
						await open('Blank');
						view = await open('Table 2000 by 12');
						[big] = models(view);
						const end = view.state.doc.lineAt(big.to).number;
						view.dispatch({ effects: view.constructor.scrollIntoView(view.state.doc.line(end - 5).from, { y: 'end' }) });
						await sleep(800);
						let worst = 0;
						const moves = [];
						const seams = new Set();
						for (let step = 0; step < 40; step++) {
							[big] = models(view);
							const pane = view.scrollDOM.getBoundingClientRect();
							const middle = big
								.drawnRows()
								.filter(({ tr }) => tr.isConnected)
								.sort((a, b) => a.row - b.row)
								.find(({ tr }) => tr.getBoundingClientRect().top > pane.top + pane.height / 2);
							if (!middle) break;
							const before = middle.tr.getBoundingClientRect().top;
							view.scrollDOM.scrollTop -= 300;
							await frames(4);
							await sleep(60);
							if (!middle.tr.isConnected) continue;
							const moved = middle.tr.getBoundingClientRect().top - before;
							moves.push(Math.round(moved * 10) / 10);
							worst = Math.max(worst, Math.abs(moved - 300));
							seams.add(Math.floor(middle.row / 100));
						}
						// Part B's limit is 1 px, across the seams between blocks of 100 rows.
						check(`Own 3 scrolling up through rows not yet drawn and across seams, estimates off by ${skew * 100}%: a row on screen moves at most 1 px more than the scroll`, moves.length > 20 && seams.size > 2 && worst <= 1, { worst, seams: [...seams], moves });
					}
					preview.skew(0);
				});
				await part(async () => {
					await open('Blank');

					// A press on a cell selects the whole table, tinted, with no caret; typing over it does nothing.
					view = await open('Table 50 by 8');
					[table] = models(view);
					view.dispatch({ effects: view.constructor.scrollIntoView(table.from, { y: 'start' }) });
					await sleep(400);
					[table] = models(view);
					// Beside the cells: a press on a cell opens it (STA-81).
					const cell = firstBox(table);
					await click(cell);
					const chosen = view.state.selection.main;
					check('Own 4: a press beside the cells selects the whole table, tinted, framed, with no caret', chosen.from === table.from && chosen.to === table.to && firstBox(table).classList.contains('is-selected') && view.dom.classList.contains('selectable-tables-selected') && getComputedStyle(view.dom.querySelector('.cm-cursorLayer')).display === 'none', { chosen: [chosen.from, chosen.to], table: [table.from, table.to] });
					view.dispatch({ ...view.state.replaceSelection('x'), userEvent: 'input.type' });
					await settle();
					check('Own 4: typing over the selected table does nothing', view.state.doc.toString() === original);
					view.dispatch({ selection: { anchor: 0 } });
					await settle();
					check('Own 4: the tint goes with the selection', !firstBox(table).classList.contains('is-selected') && !view.dom.classList.contains('selectable-tables-selected'));

					// A key typed on the selected table starts a paragraph below it, with the text, and leaves the table.
					await click(cell);
					await realType('y');
					await sleep(200);
					const typedBelow = view.state.doc.toString();
					const afterTable = typedBelow.slice(table.to);
					check('Own 4: a key typed on the selected table starts a paragraph below it, and the table stays', typedBelow.slice(0, table.to) === original.slice(0, table.to) && /^\n\ny\n/.test(afterTable), JSON.stringify(afterTable.slice(0, 12)));
					await restore(view, original);
				});

				// A link in a cell opens its note, and the table stays as it is.
				await part(async () => {
					view = await open('Markdown in cells');
					[table] = models(view);
					const link = firstBox(table).querySelector('a.internal-link');
					link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, view: window }));
					await sleep(500);
					check('Own 5: a link in a cell opens its note', app.workspace.getActiveFile()?.basename === 'Watering schedule', app.workspace.getActiveFile()?.basename);
				});

				// Edits from anywhere: seeded random edits, undo and redo, each checked against the text.
				await part(async () => {
					view = await open('Table 50 by 8');
					const editor = app.workspace.activeEditor.editor;
					let seed = 86;
					const random = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
					const inserts = ['x', 'Wide text for a cell ', '\n', ' | ', '\n| New | row | here | a | b | c | d | e |', '|', ''];
					const steps = [];
					let bad = null;
					for (let step = 0; step < 60 && !bad; step++) {
						const doc = view.state.doc;
						const kind = random();
						if (kind < 0.15 && steps.length) {
							editor.undo();
							steps.push('undo');
						} else if (kind < 0.2) {
							editor.redo();
							steps.push('redo');
						} else {
							// Mostly in or around the table.
							const [m] = models(view);
							const lo = m ? Math.max(0, m.from - 40) : 0;
							const hi = m ? Math.min(doc.length, m.to + 40) : doc.length;
							const from = Math.floor(lo + random() * (hi - lo));
							const to = Math.min(doc.length, from + Math.floor(random() * 30));
							const insert = inserts[Math.floor(random() * inserts.length)];
							view.dispatch({ changes: { from, to, insert }, userEvent: random() < 0.5 ? 'input.type' : 'delete' });
							steps.push([from, to, insert]);
						}
						await frames(3);
						await sleep(30);
						if (crashed(view) || !keptRight(view) || rowsRight(view).length) bad = { step, crashed: crashed(view), kept: [spansOf(models(view)), spansOf(preview.scan(view.state))], rows: rowsRight(view), steps: steps.slice(-5) };
					}
					check('Own 6: after each of 60 random edits, undos and redos, the tables are found right and every drawn row shows its line', !bad, bad);
					await restore(view, original);
				});

				// Whole rows added and taken out in the middle of the rows drawn, in the large table, then undone.
				await part(async () => {
					view = await open('Table 2000 by 12');
					const bigText = view.state.doc.toString();
					[big] = models(view);
					const midLine = view.state.doc.lineAt(big.from).number + 2 + 1000;
					view.dispatch({ effects: view.constructor.scrollIntoView(view.state.doc.line(midLine).from, { y: 'center' }) });
					await sleep(600);
					const cells = (label) => `| ${[label, ...Array(11).fill('x')].join(' | ')} |`;
					const rowEdits = [];
					let rowsBad = null;
					const afterEdit = async (what) => {
						await frames(3);
						await sleep(80);
						rowEdits.push(what);
						if (!rowsBad && (crashed(view) || !keptRight(view) || rowsRight(view).length)) rowsBad = { what, crashed: crashed(view), kept: keptRight(view), rows: rowsRight(view) };
					};
					view.dispatch({ changes: { from: view.state.doc.line(midLine).from, insert: `${cells('New A')}\n${cells('New B')}\n` }, userEvent: 'input.paste' });
					await afterEdit('two rows added');
					view.dispatch({ changes: { from: view.state.doc.line(midLine + 5).from, to: view.state.doc.line(midLine + 8).from }, userEvent: 'delete' });
					await afterEdit('three rows taken out');
					view.dispatch({ changes: { from: view.state.doc.line(midLine - 3).to, insert: `\n${cells('New C')}` }, userEvent: 'input.type' });
					await afterEdit('a row added at a line\'s end');
					const bigEditor = app.workspace.activeEditor.editor;
					for (let i = 0; i < 3; i++) {
						bigEditor.undo();
						await afterEdit('undo');
					}
					check('Own 6: whole rows added and taken out in the middle of the rows drawn, then undone, draw right and crash nothing', !rowsBad && view.state.doc.toString() === bigText, rowsBad ?? { restored: view.state.doc.toString() === bigText });
					await restore(view, bigText);
				});

				// Select All then Delete, and Undo: the tables go and come back, and nothing crashes.
				await part(async () => {
					view = await open('Markdown in cells');
					const cellsText = view.state.doc.toString();
					view.dispatch({ changes: { from: 0, to: view.state.doc.length }, userEvent: 'delete' });
					await frames(3);
					const emptied = { tables: models(view).length, crashed: crashed(view), text: view.state.doc.length };
					app.workspace.activeEditor.editor.undo();
					await sleep(400);
					check('Own 6: deleting the whole note takes its tables, and Undo brings them back, with nothing crashed', emptied.tables === 0 && emptied.text === 0 && !emptied.crashed && view.state.doc.toString() === cellsText && models(view).length === 3 && keptRight(view) && !crashed(view), { emptied, after: models(view).length });
					await restore(view, cellsText);
				});

				// A second pane edits in Source mode: this pane's table follows as it types.
				await part(async () => {
					view = await open('Table 50 by 8');
					[table] = models(view);
					const second = app.workspace.getLeaf('split', 'vertical');
					await second.openFile(app.vault.getAbstractFileByPath('Table 50 by 8.md'), { state: { mode: 'source', source: true } });
					await sleep(500);
					const other = second.view.editor.cm;
					const rowTen = view.state.doc.lineAt(table.from).number + 2 + 9;
					view.dispatch({ effects: view.constructor.scrollIntoView(view.state.doc.line(rowTen).from, { y: 'center' }) });
					await sleep(500);
					const widthBefore = firstBox(models(view)[0]).querySelector('thead th:nth-child(1)').getBoundingClientRect().width;
					const at = other.state.doc.line(rowTen);
					const pipe = at.text.indexOf('|', 1);
					// A long word, since this table's columns are already as narrow as their longest words.
					other.dispatch({ changes: { from: at.from + pipe - 1, insert: ' and Averyveryverylongwordthatwidensitscolumn' }, userEvent: 'input.type' });
					await sleep(400);
					await frames(3);
					[table] = models(view);
					const drawnTen = table.drawnRows().find(({ row }) => row === 9);
					check('Own 7: an edit in a second pane shows in this pane\'s table as it\'s typed, and its column widens', drawnTen?.tr.isConnected && drawnTen.tr.cells[0].innerText.includes('widensitscolumn') && firstBox(table).querySelector('thead th:nth-child(1)').getBoundingClientRect().width > widthBefore && !rowsRight(view).length, { text: drawnTen?.tr.cells[0].innerText });
					const count = table.count;
					other.dispatch({ changes: { from: other.state.doc.line(view.state.doc.lineAt(table.to).number).to, insert: '\n| Row 50 | added | in | the | other | pane | x | y |' }, userEvent: 'input.type' });
					await sleep(400);
					check('Own 7: a row added in the second pane shows in this one', models(view)[0].count === count + 1 && keptRight(view), { count: models(view)[0].count });
					second.detach();
					await sleep(300);
					await restore(view, original);
				});

				// A narrower pane refits the columns, and a wider one brings them back: two more panes beside this one.
				await part(async () => {
					view = await open('Markdown in cells');
					const widths = () => models(view).map((model) => firstBox(model)?.querySelector('table')?.style.width).join(' ');
					const wide = widths();
					const panes = [app.workspace.getLeaf('split', 'vertical'), app.workspace.getLeaf('split', 'vertical')];
					await sleep(800);
					const narrow = widths();
					for (const pane of panes) pane.detach();
					await sleep(800);
					check('Own 8: a narrower pane refits the columns, and a wider one brings them back', narrow !== wide && widths() === wide, { wide, narrow, back: widths() });
				});

				// A freeze mark draws nothing, and its header cell takes the class that keeps it one line.
				await part(async () => {
					view = await open('Frozen tables');
					[table] = models(view);
					view.dispatch({ effects: view.constructor.scrollIntoView(table.from, { y: 'start' }) });
					await sleep(400);
					[table] = models(view);
					const head = firstBox(table).querySelector('thead tr');
					const body = firstBox(table).querySelector('tbody tr:not(.selectable-tables-spacer)');
					check('Own 9: a frozen table draws unfrozen, its marked header cell keeps the mark\'s class, and the header row is no taller than a body row', !firstBox(table).classList.contains('selectable-tables-frozen') && head.querySelector('.selectable-tables-mark-cell') && !/%%|<!--|freeze/.test(head.innerText) && head.getBoundingClientRect().height <= body.getBoundingClientRect().height + 1, { head: head.getBoundingClientRect().height, body: body.getBoundingClientRect().height });
				});

				// Part B: a table of more than 100 rows is drawn as a block per 100 rows, in one box around them.
				await part(async () => {
					view = await open('Table 2000 by 12');
					[big] = models(view);
					await toRow(100);
					const blockBox = shownBoxes(big)[0]?.parentElement;
					const layout = {
						blocks: big.blockCount,
						inOneBox: shownBoxes(big).every((box) => box.parentElement === blockBox),
						boxClasses: !!blockBox && ['cm-embed-block', 'cm-table-widget', 'markdown-rendered', 'selectable-tables-blocks'].every((name) => blockBox.classList.contains(name)),
						shown: shownBoxes(big).length,
						boxes: view.contentDOM.querySelectorAll(':scope > .selectable-tables-blocks').length,
					};
					check('Own 12: the large table is drawn as a block per 100 rows, in one box with the classes of Obsidian\'s table box, and only the blocks near the pane are in the page', layout.blocks === 20 && layout.inOneBox && layout.boxClasses && layout.shown >= 1 && layout.shown < 6 && layout.boxes === 1, layout);

					// Seams: rows on either side of a seam meet as rows within a block do, their cells line up, and every row
					// keeps its odd or even place, and the table's first and last rows theirs, in each theme there is.
					const seamAt = (seam) => {
						const [a, b, c, d] = [seam - 2, seam - 1, seam, seam + 1].map(drawnRow);
						if (!a || !b || !c || !d) return { missing: true };
						const box = (tr) => tr.getBoundingClientRect();
						const within = box(b).top - box(a).bottom;
						const across = box(c).top - box(b).bottom;
						const after = box(d).top - box(c).bottom;
						const cells = [...b.cells].every((cell, i) => Math.abs(cell.getBoundingClientRect().left - c.cells[i].getBoundingClientRect().left) <= 1 && Math.abs(cell.getBoundingClientRect().right - c.cells[i].getBoundingClientRect().right) <= 1);
						const style = (tr, side) => getComputedStyle(tr.cells[1])[`border${side}Width`];
						const borders = style(b, 'Bottom') === style(a, 'Bottom') && style(c, 'Top') === style(d, 'Top');
						const shade = (tr) => getComputedStyle(tr.cells[1]).backgroundColor;
						const stripes = shade(a) === shade(c) && shade(b) === shade(d);
						return { ok: Math.abs(across - within) <= 1 && Math.abs(after - within) <= 1 && cells && borders && stripes, within, across, after, cells, borders, stripes };
					};
					const inPlace = () => big.drawnRows().filter(({ tr }) => tr.isConnected).every(({ row, tr }) => tr.matches(':nth-child(odd)') === (row % 2 === 0) && tr.matches(':first-child') === (row === 0) && tr.matches(':last-child') === (row === big.count - 1));
					const themeWas = app.customCss.theme;
					// Baseline's Table width setting at Auto (Center) makes a table's box a flex row; its blocks still stack.
					const themes = [['', ''], ['Minimal', ''], ['Baseline', ''], ['Baseline', 'table-width-fit-center']].filter(([name]) => !name || app.customCss.themes[name]);
					const stacked = () => {
						const boxes = shownBoxes(big).map((box) => box.getBoundingClientRect());
						return boxes.every((box, i) => i === 0 || (box.top >= boxes[i - 1].bottom - 1 && Math.abs(box.left - boxes[i - 1].left) < 1));
					};
					const seams = {};
					try {
						for (const [name, setting] of themes) {
							app.customCss.setTheme(name);
							document.body.toggleClass('table-width-fit-center', !!setting);
							await sleep(1200);
							view = await open('Table 2000 by 12');
							const found = {};
							for (const seam of [100, 200, 1900]) {
								await toRow(seam);
								found[seam] = { ...seamAt(seam), places: inPlace(), stacked: stacked() };
							}
							await toRow(0, 'start');
							found.ends = inPlace();
							await toRow(big.count - 1, 'end');
							found.ends = found.ends && inPlace();
							seams[[name || 'default', setting].filter(Boolean).join(' ')] = found;
						}
					} finally {
						document.body.removeClass('table-width-fit-center');
						app.customCss.setTheme(themeWas);
						await sleep(800);
					}
					check(`Own 13: seams between blocks look as rows within one block do, in ${Object.keys(seams).join(', ')}`, Object.values(seams).every((found) => found.ends && [100, 200, 1900].every((seam) => found[seam].ok && found[seam].places && found[seam].stacked)), seams);
				});

				// Sideways, on a computer (STA-79): no box scrolls the table. A scrollbar of the plugin's own, in the note's
				// scroller, moves every block's table by a transform, and a sideways swipe over the table is passed on to it.
				await part(async () => {
					view = await open('Table 2000 by 12');
					[big] = models(view);
					await toRow(100);
					const pane = () => view.scrollDOM.getBoundingClientRect();
					const barOf = () => big.sideways().bar;
					// Where row 100's first cell sits against its box: how far the table is moved.
					const rawMoved = (row = 100) => {
						const tr = drawnRow(row);
						const box = shownBoxes(big)[0].parentElement;
						return tr ? box.getBoundingClientRect().left - tr.cells[0].getBoundingClientRect().left : NaN;
					};
					let rest = 0;
					const moved = (row = 100) => rawMoved(row) - rest;
					// Over a drawn row in the middle of the pane, or the given place.
					const midRow = () => {
						const middle = pane().top + view.scrollDOM.clientHeight / 2;
						return big.drawnRows().map((entry) => entry.tr).filter((tr) => tr.isConnected).sort((a, b) => Math.abs(a.getBoundingClientRect().top - middle) - Math.abs(b.getBoundingClientRect().top - middle))[0];
					};
					// A point on a row's own text, off its links: a preview open over the table takes the wheel events, as one did for 2
					// of 7 swipes on 11/27, when a link's preview opened with no key held. Since BMT-143 one needs Cmd, as in the note's
					// text (Own 210 to Own 219). Each swipe and wheel first moves the pointer there, and counts a preview open at that
					// moment, so a miss shows whether one took the swipe.
					const previews = { open: 0 };
					const plainPoint = (tr) => {
						const box = shownBoxes(big)[0]?.parentElement?.getBoundingClientRect();
						const r = tr.getBoundingClientRect();
						const y = r.top + r.height / 2;
						for (let x = Math.max(r.left, box?.left ?? r.left) + 8; x < Math.min(r.right, box?.right ?? r.right) - 8; x += 12) {
							const hit = document.elementFromPoint(x, y);
							if (hit?.closest('[data-selectable-tables-table]') && !hit.closest('a, .internal-link, .external-link, .tag')) return { x: Math.round(x), y: Math.round(y) };
						}
						return { x: Math.round(r.left + Math.min(300, r.width / 2)), y: Math.round(y) };
					};
					const pointAt = async (point) => {
						await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
						if (document.querySelector('.popover.hover-popover')) previews.open++;
					};
					const swipe = async (dx, dy = 0, at = null) => {
						const point = at ? { x: Math.round(at.left + Math.min(300, at.width / 2)), y: Math.round(at.top + at.height / 2) } : plainPoint(midRow());
						await pointAt(point);
						await cdp.sendCommand('Input.synthesizeScrollGesture', { x: point.x, y: point.y, xDistance: -dx, yDistance: -dy, speed: 1200, gestureSourceType: 'mouse', preventFling: true });
						await sleep(250);
						await frames(3);
					};
					const wheelAt = async (el, deltaX, deltaY, modifiers = 0) => {
						const point = plainPoint(el);
						await pointAt(point);
						await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseWheel', x: point.x, y: point.y, deltaX, deltaY, modifiers });
						await sleep(200);
						await frames(3);
					};
					const bar0 = barOf();
					if (bar0) bar0.scrollLeft = 0;
					await frames(3);
					rest = rawMoved();
					const sideBox0 = shownBoxes(big)[0].parentElement;
					check('Own 14: a wide table gets a scrollbar of the plugin\'s own in the note\'s scroller, as wide as its box, and its box clips it instead of scrolling it', !!bar0 && bar0.parentElement === view.scrollDOM && getComputedStyle(sideBox0).overflowX === 'clip' && Math.abs(bar0.getBoundingClientRect().width - sideBox0.clientWidth) <= 1 && Math.abs(bar0.getBoundingClientRect().left - sideBox0.getBoundingClientRect().left - sideBox0.clientLeft) <= 1 && big.sideways().slide > 0, { bar: !!bar0, overflow: getComputedStyle(sideBox0).overflowX, slide: big.sideways().slide });
					check('Own 18: the scrollbar takes no keyboard focus and screen readers skip it', bar0?.tabIndex === -1 && bar0?.getAttribute('aria-hidden') === 'true');
					// The bar at the pane's bottom while the table crosses it, clear of the status bar.
					const status = document.querySelector('.status-bar')?.getBoundingClientRect();
					const paneBottom = pane().top + view.scrollDOM.clientTop + view.scrollDOM.clientHeight;
					const inset = status && status.height && status.top < paneBottom && status.bottom >= paneBottom - 1 ? paneBottom - status.top : 0;
					const atBottom = bar0.getBoundingClientRect().bottom;
					check('Own 18: while the table crosses the pane\'s bottom, the bar sits there, clear of the status bar', Math.abs(atBottom - (paneBottom - inset)) <= 1, { bar: atBottom, paneBottom, inset });

					// A swipe passed on: the table moves as far as the bar, every block together, and the note doesn't move. The wheel
					// events are counted as they arrive, by where they land: in a box of this table, which the plugin knows, or not.
					const wheels = { events: 0, inBox: 0, known: 0, other: [] };
					const countWheel = (event) => {
						wheels.events++;
						const box = event.target?.closest?.('[data-selectable-tables-table]');
						if (box) wheels.inBox++;
						if (box && models(view).some((model) => model.id === Number(box.getAttribute('data-selectable-tables-table')))) wheels.known++;
						else if (wheels.other.length < 3) wheels.other.push(`${event.target?.tagName}.${String(event.target?.className).slice(0, 30)} box ${box?.getAttribute('data-selectable-tables-table') ?? '-'}`);
					};
					window.addEventListener('wheel', countWheel, true);
					const topBefore = view.scrollDOM.scrollTop;
					await swipe(300, 12);
					window.removeEventListener('wheel', countWheel, true);
					const after = { scroll: bar0.scrollLeft, moved: moved(), seam: Math.abs(drawnRow(99).cells[0].getBoundingClientRect().left - drawnRow(100).cells[0].getBoundingClientRect().left), top: view.scrollDOM.scrollTop - topBefore, wheels, previews: { ...previews }, same: models(view)[0] === big && barOf() === bar0 };
					check('Own 19: a mostly sideways swipe over the table moves it as far as its bar, every block together, and the note not at all', after.scroll > 150 && Math.abs(after.moved - after.scroll) <= 1 && after.seam <= 0.5 && Math.abs(after.top) <= 1, after);
					// A mostly vertical scroll moves the note, and leaves the table where it is sideways.
					await swipe(10, 300);
					const vertical = { scroll: bar0.scrollLeft, top: view.scrollDOM.scrollTop - topBefore };
					check('Own 19: a mostly vertical scroll over the table moves the note and not the table', Math.abs(vertical.scroll - after.scroll) <= 0.5 && vertical.top > 100, vertical);
					await toRow(100);
					// Shift with a mouse wheel moves the table sideways and not the note; Ctrl with the wheel is left to Obsidian.
					const shiftFrom = { scroll: bar0.scrollLeft, top: view.scrollDOM.scrollTop };
					const shiftWheels = { events: 0, inBox: 0, known: 0, other: [] };
					wheels.events = wheels.inBox = wheels.known = 0;
					wheels.other = [];
					window.addEventListener('wheel', countWheel, true);
					await wheelAt(drawnRow(100), 0, 120, 8);
					window.removeEventListener('wheel', countWheel, true);
					Object.assign(shiftWheels, wheels);
					const shifted = { by: bar0.scrollLeft - shiftFrom.scroll, top: view.scrollDOM.scrollTop - shiftFrom.top, wheels: shiftWheels, previews: { ...previews }, same: models(view)[0] === big && barOf() === bar0 };
					check('Own 19: Shift with a mouse wheel moves the table sideways, and the note not at all', shifted.by > 50 && Math.abs(shifted.top) <= 1, shifted);
					await sleep(150);
					const zoom = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: 80, ctrlKey: true });
					const zoomFrom = bar0.scrollLeft;
					drawnRow(100).cells[1].dispatchEvent(zoom);
					await frames(2);
					check('Own 19: Ctrl with the wheel, as a pinch arrives, is left to Obsidian: the table doesn\'t move and the plugin doesn\'t stop it', !zoom.defaultPrevented && bar0.scrollLeft === zoomFrom, { prevented: zoom.defaultPrevented, by: bar0.scrollLeft - zoomFrom });

					// The place is kept: scrolling far down and back, an edit elsewhere, and CodeMirror building the box anew.
					const placeAt = bar0.scrollLeft;
					const movedAt = moved();
					await toRow(1500);
					await toRow(100);
					const keptFar = { scroll: barOf()?.scrollLeft, moved: moved(), same: barOf() === bar0 };
					const editText = view.state.doc.toString();
					view.dispatch({ changes: { from: 0, insert: 'An edit above. ' } });
					await sleep(300);
					await frames(3);
					const keptEdit = { scroll: barOf()?.scrollLeft, moved: moved() };
					await restore(view, editText);
					await toRow(100);
					check('Own 20: the table keeps its place sideways after scrolling far down and back, and after an edit above it', keptFar.same && Math.abs(keptFar.scroll - placeAt) <= 0.5 && Math.abs(keptFar.moved - movedAt) <= 1 && Math.abs(keptEdit.scroll - placeAt) <= 0.5 && Math.abs(keptEdit.moved - movedAt) <= 1, { placeAt, movedAt, keptFar, keptEdit });

					// A vertical scroll with the pointer over the bar scrolls the note.
					// Putting the note's whole text back made its tables anew, with a bar each.
					await sleep(300);
					const barNow = barOf();
					const overBar = barNow.getBoundingClientRect();
					const onBar = document.elementFromPoint(Math.round(overBar.left + Math.min(300, overBar.width / 2)), Math.round(overBar.top + overBar.height / 2)) === barNow;
					const beforeBar = view.scrollDOM.scrollTop;
					await swipe(0, 200, { left: overBar.left, top: overBar.top + overBar.height / 2 - 0.5, width: overBar.width, height: 1 });
					check('Own 20: scrolling up and down with the pointer over the bar scrolls the note', onBar && view.scrollDOM.scrollTop - beforeBar > 100, { onBar, by: view.scrollDOM.scrollTop - beforeBar });

					// The table's end: the bar right under the last row. Before the table: no bar in the pane.
					view.dispatch({ effects: view.constructor.scrollIntoView(big.to, { y: 'center' }) });
					await sleep(700);
					await frames(4);
					[big] = models(view);
					const lastTable = big.boxes.find((box) => box.isConnected && box.classList.contains('selectable-tables-last'))?.querySelector('table');
					// Under the + below the last row (STA-98), which the box's padding there holds.
					const plusBelow = lastTable?.parentElement?.querySelector('.table-row-btn')?.getBoundingClientRect().height ?? NaN;
					const endGap = lastTable?.isConnected ? barOf().getBoundingClientRect().top - lastTable.getBoundingClientRect().bottom : NaN;
					check('Own 21: once the last row is in the pane, the bar sits right under the + below it', Math.abs(endGap - plusBelow) <= 1, { endGap, plusBelow });
					view.scrollDOM.scrollTop = 0;
					await sleep(500);
					await frames(4);
					const headTop = big.boxes[0]?.querySelector('thead')?.getBoundingClientRect().top ?? 0;
					const beforeTable = { barTop: barOf().getBoundingClientRect().top, paneBottom: pane().bottom, headTop };
					check('Own 21: before the table\'s first rows reach the pane\'s bottom, no bar shows in the pane', headTop < pane().bottom || beforeTable.barTop >= pane().bottom, beforeTable);
					barOf().scrollLeft = 0;

					// A table no wider than its box gets no bar and doesn't move.
					view = await open('Two report tables');
					await sleep(300);
					check('Own 22: a table no wider than its box gets no scrollbar and doesn\'t move', !view.scrollDOM.querySelector('.selectable-tables-bar') && !view.contentDOM.querySelector('.selectable-tables-slides'), { bars: view.scrollDOM.querySelectorAll('.selectable-tables-bar').length });

					// A selected table, moved to its middle: tinted, and its box clips the table and the tint.
					view = await open('Table 2000 by 12');
					[big] = models(view);
					await toRow(100);
					{
						// Beside the cells, in the box's padding: a press on a cell opens it (STA-81).
						const box = shownBoxes(big)[0].parentElement.getBoundingClientRect();
						const row = drawnRow(100).getBoundingClientRect();
						const point = { x: box.left + 4, y: row.top + row.height / 2, button: 'left', clickCount: 1 };
						await cdp.sendCommand('Input.dispatchMouseEvent', { ...point, type: 'mousePressed' });
						await cdp.sendCommand('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased' });
						await sleep(400);
					}
					await swipe(250, 0);
					const tintBox = shownBoxes(big)[0].parentElement;
					const tinted = shownBoxes(big).filter((b) => b.classList.contains('is-selected')).length;
					const tintOk = tinted === shownBoxes(big).length && getComputedStyle(tintBox).overflowX === 'clip' && getComputedStyle(shownBoxes(big)[0].querySelector('table'), '::after').content !== 'none';
					check('Own 22: a selected table, moved sideways, is tinted in every block in the page, inside its box', tintOk, { tinted, shown: shownBoxes(big).length });
					await caretOnLine(view, 1);
					barOf().scrollLeft = 0;

					// A phone or tablet, and the box timing runs compare against: the box scrolls every block together, and keeps
					// the table's place after the note scrolls far and back.
					for (const [label, on, off] of [['a phone\'s layout', () => document.body.classList.add('is-mobile'), () => document.body.classList.remove('is-mobile')], ['the box', () => preview.boxes(true), () => preview.boxes(false)]]) {
						on();
						try {
							view = await open('Table 2000 by 12');
							view.dispatch({});
							for (const model of models(view)) model.placeBar();
							await toRow(100);
							let sideBox = shownBoxes(big)[0].parentElement;
							const reach = sideBox.scrollWidth - sideBox.clientWidth;
							sideBox.scrollLeft = Math.min(200, reach);
							await sleep(200);
							const left = sideBox.scrollLeft;
							const together = Math.abs(drawnRow(99).cells[0].getBoundingClientRect().left - drawnRow(100).cells[0].getBoundingClientRect().left) <= 0.5;
							await toRow(1500);
							await toRow(100);
							sideBox = shownBoxes(big)[0].parentElement;
							check(`Own 14, ${label}: no scrollbar, the box scrolls every block sideways together, and keeps the table's place after scrolling far down and back`, !view.scrollDOM.querySelector('.selectable-tables-bar') && reach > 0 && left > 0 && together && Math.abs(sideBox.scrollLeft - left) < 0.5, { reach, left, together, after: sideBox.scrollLeft });
							sideBox.scrollLeft = 0;
						} finally {
							off();
							view.dispatch({});
							for (const model of models(view)) model.placeBar();
							await sleep(200);
						}
					}

					// 30 seeded random steps: swipes, scrolls, edits and a narrower pane. After each, nothing crashed, every drawn
					// row shows its line, and the table sits where its bar says.
					{
						view = await open('Table 2000 by 12');
						const randomText = view.state.doc.toString();
						let seed = 79;
						const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
						const pick = (list) => list[Math.floor(random() * list.length)];
						const sizer = view.dom.closest('.workspace-leaf-content');
						let bad = null;
						try {
							for (let step = 0; step < 30 && !bad; step++) {
								await toRow(Math.floor(random() * 1990));
								const action = pick(['swipe', 'swipe', 'scroll', 'edit', 'narrow']);
								if (action === 'swipe') await swipe(pick([-400, -120, 120, 400]), pick([0, 8]));
								else if (action === 'scroll') await swipe(0, pick([-900, 900]));
								else if (action === 'edit') {
									const line = view.state.doc.line(view.state.doc.lineAt(big.from).number + 2 + Math.floor(random() * big.count));
									view.dispatch({ changes: { from: line.from + 2, insert: pick(['x', 'a longer cell text ', 'y']) } });
									await sleep(300);
								} else {
									sizer.style.width = sizer.style.width ? '' : '70%';
									await sleep(500);
								}
								await frames(3);
								[big] = models(view);
								const bar = barOf();
								const row = big.drawnRows().find((entry) => entry.tr.isConnected)?.row;
								const offBy = bar && row !== undefined ? Math.abs(moved(row) - bar.scrollLeft) : 0;
								if (crashed(view) || rowsRight(view).length || !keptRight(view) || offBy > 1) bad = { step, action, crashed: crashed(view), wrong: rowsRight(view).slice(0, 5), kept: keptRight(view), offBy };
							}
						} finally {
							sizer.style.width = '';
							await restore(view, randomText);
						}
						check('Own 23: after each of 30 seeded random swipes, scrolls, edits and pane resizes, nothing crashed, the drawing matches the text, and the table sits where its bar says', !bad, bad);
					}
				});

				// A press on the box beside the large table selects it whole, and a key typed then starts a paragraph below it.
				await part(async () => {
					view = await open('Table 2000 by 12');
					[big] = models(view);
					await toRow(150);
					const besideText = view.state.doc.toString();
					const besideBox = shownBoxes(big)[0].parentElement;
					const row150 = drawnRow(150).getBoundingClientRect();
					const atPadding = { clientX: besideBox.getBoundingClientRect().left + 4, clientY: row150.top + row150.height / 2 };
					besideBox.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, view: window, ...atPadding }));
					besideBox.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0, view: window, ...atPadding }));
					await settle();
					const beside = view.state.selection.main;
					const besideSelected = beside.from === big.from && beside.to === big.to && view.state.doc.toString() === besideText;
					await realType('y');
					await sleep(300);
					const typedAfter = view.state.doc.toString().slice(big.to);
					check('Own 16: a press beside the large table, on its box, selects it whole, and a key typed then starts a paragraph below it', besideSelected && view.state.doc.toString().slice(0, big.to) === besideText.slice(0, big.to) && /^\n\ny\n/.test(typedAfter), { selection: [beside.from, beside.to], table: [big.from, big.to], after: JSON.stringify(typedAfter.slice(0, 12)) });
					await restore(view, besideText);

					// The parser's jump: at the note's end, an edit above the table (as Sync makes one) has the parser start
					// again near the screen, inside the table, and read its rows there as text. It reads the header again a
					// moment later. The table stays drawn all the while, at both ends, never as lines of text.
					const asText = () => [...view.contentDOM.querySelectorAll(':scope > .cm-line')].filter((line) => line.textContent.startsWith('| Row')).length;
					const drawnRight = () => {
						const [model] = models(view);
						return !!model && model.from === big.from && view.state.doc.lineAt(model.to).text.startsWith('| Row') && !rowsRight(view).length && shownBoxes(model).length > 0 && asText() === 0;
					};
					view.dispatch({ selection: { anchor: view.state.doc.length }, scrollIntoView: true });
					await sleep(800);
					await frames(3);
					const atEnd = drawnRight();
					const bigOriginal = view.state.doc.toString();
					view.dispatch({ changes: { from: view.state.doc.line(1).to, insert: ' edited' } });
					[big] = models(view);
					let skipped = 0;
					let wrong = 0;
					for (let frame = 0; frame < 90; frame++) {
						await frames(1);
						if (!preview.scan(view.state).some((found) => found.from === big.from)) skipped++;
						if (!drawnRight()) wrong++;
					}
					view.dispatch({ selection: { anchor: 0 }, scrollIntoView: true });
					await sleep(800);
					await frames(3);
					const atStart = drawnRight() && !!firstBox(models(view)[0])?.isConnected;
					check('Own 15: Cmd+End, an edit above the table, then Cmd+Home: the parser skips the table\'s header, and the table stays drawn at both ends, never as text', atEnd && skipped > 0 && wrong === 0 && atStart, { atEnd, framesSkipped: skipped, framesWrong: wrong, atStart });
					await restore(view, bigOriginal);

					// Reading view keeps Obsidian's tables.
					const leaf = app.workspace.getLeaf(false);
					await leaf.setViewState({ ...leaf.getViewState(), state: { ...leaf.getViewState().state, mode: 'preview' } });
					await sleep(500);
					check('Own 10: Reading view keeps Obsidian\'s tables', leaf.view.previewMode.containerEl.querySelectorAll('table').length > 0 && !leaf.view.containerEl.querySelector('.selectable-tables-own:not(.cm-content *)'));
					await leaf.setViewState({ ...leaf.getViewState(), state: { ...leaf.getViewState().state, mode: 'source', source: false } });
					await sleep(300);
				});
				await part(async () => {
					// Left to Obsidian, as when the plugin can't draw them: Obsidian's tables come back, with none of the plugin's keys.
					preview.use(false);
					await sleep(500);
					view = await open('Two report tables');
					check('Own 11: with its tables left to Obsidian, Obsidian draws the tables again, with none of the plugin\'s keys', obsidianBoxes(view).length > 0 && ownBoxes(view).length === 0 && !view.dom.classList.contains('selectable-tables'));

					// A theme changed with the switch off is taken up once it's turned on again: the plugin forgot its sizes
					// only in notes it was drawing, so a table came back laid out with the theme before (STA-88's hand check).
					if (app.customCss.themes.Baseline) {
						const lookWas = app.customCss.theme;
						const widthOf = (v) => v.contentDOM.querySelector(':scope > .cm-table-widget table')?.getBoundingClientRect().width ?? 0;
						try {
							app.customCss.setTheme('Baseline');
							await sleep(1200);
							preview.use(true);
							view = await open('Markdown in cells');
							await sleep(600);
							preview.use(false);
							await sleep(500);
							app.customCss.setTheme('');
							await sleep(1200);
							view = await open('Markdown in cells');
							await sleep(600);
							const obsidian = widthOf(view);
							preview.use(true);
							view = await open('Markdown in cells');
							await sleep(1000);
							const own = widthOf(view);
							check('Own 17: a theme changed with the switch off is taken up once it\'s on: the table is as wide as Obsidian\'s', obsidian > 0 && Math.abs(own - obsidian) <= 1, { obsidian, own });
						} finally {
							preview.use(false);
							app.customCss.setTheme(lookWas);
							await sleep(800);
						}
					}
				});

				{
					// --- Keys on the plugin's table (STA-80): the navigation layer runs on it, across its blocks. ↑ and ↓ stop
					// on a table with a tap, Enter selects a cell but opens none yet, Find shows its match in the cell, and a
					// caret put inside a table by anything but a key selects the table and that cell.
					preview.use(true);
					await sleep(400);
					// After every step: nothing crashed, every drawn row shows its line, and a selected cell is outlined once.
					const steady = (view) => {
						const marks = view.contentDOM.querySelectorAll('.selectable-tables-cell').length;
						return { crashed: crashed(view), rows: rowsRight(view).length, marks };
					};
					const steadyOk = (s, cell) => s.crashed === 0 && s.rows === 0 && (cell ? s.marks === 1 : s.marks === 0);
					const whole = (view, model) => tableSelected(view, model);
					const cellOf = (view) => {
						const el = view.contentDOM.querySelector('.selectable-tables-cell');
						if (!el) return null;
						const tr = el.parentElement;
						const label = tr.parentElement.localName === 'thead' ? 0 : Number(tr.getAttribute('aria-rowindex')) - 1;
						return `${label},${el.cellIndex}`;
					};
					const inPane = (view, el) => {
						const r = el.getBoundingClientRect();
						const p = view.scrollDOM.getBoundingClientRect();
						return r.top >= p.top - 1 && r.bottom <= p.bottom + 1;
					};
					const lineOf = (view, text) => {
						for (let n = 1; n <= view.state.doc.lines; n++) if (view.state.doc.line(n).text.startsWith(text)) return n;
						return -1;
					};
					const tint = (model) => firstBox(model).classList.contains('is-selected') && view.dom.classList.contains('selectable-tables-selected');

					// Read by more than one part, each of which sets its own.
					let seed, aboveSeed, big, aboveBig, find;
					const cellsText = notesAtStart.get('Cell moves.md');
					const bigText = notesAtStart.get('Table 2000 by 12.md');
					const sideBox = (model) => (model.boxes[0].parentElement.classList.contains('selectable-tables-blocks') ? model.boxes[0].parentElement : model.boxes[0]);
					// Find: the table stays drawn and shows the match in its cell, and the match's cell comes into view sideways.
					const findIn = async () => {
						app.workspace.getLeaf(false).view.showSearch(false);
						await settle();
						return Object.values(app.workspace.getLeaf(false).view.editMode).find((value) => value?.searchInputEl);
					};
					const search = async (find, text) => {
						find.searchInputEl.value = text;
						find.searchInputEl.dispatchEvent(new Event('input'));
						await sleep(400);
					};
					const findHighlight = () => Array.from(view.contentDOM.querySelectorAll('.selectable-tables-own span.obsidian-search-match-highlight')).filter((span) => span.isConnected);

					// ↑ and ↓ stop on a table with a tap, and pass it held.
					await part(async () => {
						view = await open('Cell moves');
						seed = models(view)[0];
						aboveSeed = view.state.doc.lineAt(seed.from).number - 1;
						const belowSeed = view.state.doc.lineAt(seed.to).number + 1;
						await caretOnLine(view, aboveSeed);
						await press(view, 'ArrowDown');
						const stopped = whole(view, seed) && view.state.selection.main.head === seed.to && tint(seed);
						await press(view, 'ArrowDown');
						const onBelow = sel(view).line === belowSeed && sel(view).anchor === sel(view).head;
						await press(view, 'ArrowUp');
						const fromBelow = whole(view, seed) && view.state.selection.main.head === seed.from;
						await press(view, 'ArrowUp');
						check('Own 30: a tap of ↓ above a table selects it, ↓ again goes to the line below, ↑ selects it from below, ↑ again goes back above', stopped && onBelow && fromBelow && sel(view).line === aboveSeed, { stopped, onBelow, fromBelow, line: sel(view).line, steady: steady(view) });
						await press(view, 'ArrowDown', { repeat: true });
						check('Own 30: a held ↓ passes the table in one press', sel(view).line === belowSeed && sel(view).anchor === sel(view).head, sel(view));
						await caretOnLine(view, aboveSeed);
						await press(view, 'ArrowRight');
						const rightSelects = whole(view, seed);
						await press(view, 'ArrowRight');
						const rightLeaves = sel(view).line === belowSeed;
						await press(view, 'ArrowLeft');
						const leftSelects = whole(view, seed);
						await press(view, 'ArrowLeft');
						check('Own 31: → and ← at the table\'s edge select it, and leave it again', rightSelects && rightLeaves && leftSelects && sel(view).line === aboveSeed, { rightSelects, rightLeaves, leftSelects, line: sel(view).line });

						// Backspace below selects the table, a second removes it, and Undo brings it back.
						await caretOnLine(view, belowSeed);
						await press(view, 'Backspace');
						const backSelects = whole(view, seed) && view.state.doc.toString() === cellsText;
						await press(view, 'Backspace');
						const removed = !view.state.doc.toString().includes('| A1   |');
						await press(view, 'z', { metaKey: true, code: 'KeyZ' });
						await settle();
						check('Own 32: Backspace on the line below a table selects it and deletes nothing, a second removes it, and Undo brings it back', backSelects && removed && view.state.doc.toString() === cellsText, { backSelects, removed, back: view.state.doc.toString() === cellsText });
						await restore(view, cellsText);

						// Delete above does nothing; typing above keeps a blank line between the text and the table, in one undo step.
						seed = models(view)[0];
						await caretOnLine(view, aboveSeed);
						await press(view, 'Delete');
						const deleteQuiet = view.state.doc.toString() === cellsText && !whole(view, seed);
						await caretOnLine(view, aboveSeed);
						await realType('w');
						const typedAbove = view.state.doc.toString();
						const kept = typedAbove.includes('## Seed trays\nw\n\n| Tray') && models(view).length === models(view).length && ownBoxes(view).length > 0;
						await press(view, 'z', { metaKey: true, code: 'KeyZ' });
						await settle();
						check('Own 33: Delete at the end of the blank line above a table does nothing', deleteQuiet);
						check('Own 33: typing on the blank line above a table keeps a blank line under the text, and one Undo takes both back', kept && view.state.doc.toString() === cellsText, { kept, typed: JSON.stringify(typedAbove.slice(typedAbove.indexOf('## Seed trays'), typedAbove.indexOf('## Seed trays') + 26)), undone: view.state.doc.toString() === cellsText });
						await restore(view, cellsText);
						// Backspace at the start of that blank line moves the caret up, and deletes nothing.
						await caretOnLine(view, aboveSeed);
						await press(view, 'Backspace');
						check('Own 33: Backspace on the blank line above a table, under text, moves the caret up and deletes nothing', view.state.doc.toString() === cellsText && sel(view).line === aboveSeed - 1, sel(view));
					});

					// The caret keeps its place across a table it stopped on.
					await part(async () => {
						view = await open('Two report tables');
						const startLine = lineOf(view, 'Plants checked');
						const shortLine = lineOf(view, 'A short line between the tables');
						const placeAfter = async (presses) => {
							const line = view.state.doc.line(startLine);
							view.focus();
							view.dispatch({ selection: { anchor: line.from + 'Plants checked'.length }, scrollIntoView: true });
							await settle();
							for (let i = 0; i < presses; i++) await press(view, 'ArrowDown');
							const { head } = view.state.selection.main;
							return { line: view.state.doc.lineAt(head).number, x: view.coordsAtPos(head)?.left, start: view.coordsAtPos(view.state.doc.lineAt(head).from)?.left };
						};
						const startX = (() => {
							const line = view.state.doc.line(startLine);
							return view.coordsAtPos(line.from + 'Plants checked'.length)?.left;
						})();
						const across = await placeAfter(4);
						preview.use(false);
						await sleep(500);
						view = await open('Two report tables');
						const stock = await placeAfter(3);
						preview.use(true);
						await sleep(500);
						view = await open('Two report tables');
						// With the switch off, passing a table loses the place across and lands at the line's start: kept for reference.
						check('Own 34: ↓ four times past a table it stops on lands at the place across it started at, within 1 px', across.line === shortLine && Math.abs(across.x - startX) <= 1, { across, stock, startX });
					});

					// A held ↓ and ↑ pass every table in Long note, and never select one. Two frames between presses, about as fast as
					// a key held down repeats, and a sleep now and then, which is what stops here when the runner asks.
					await part(async () => {
						view = await open('Long note');
						await caretOnLine(view, 1);
						let selectedOnce = false;
						let presses = 0;
						const heldStart = performance.now();
						while (sel(view).line < view.state.doc.lines && presses < 2000) {
							await press(view, 'ArrowDown', { repeat: true }, frames);
							presses++;
							// Minutes with no result, so the runner is told it's still going.
							if (presses % 50 === 0) {
								progress(`Own 35: holding ↓, ${presses} presses`);
								await sleep(0);
							}
							if (sel(view).anchor !== sel(view).head) selectedOnce = true;
						}
						await settle();
						const downMs = performance.now() - heldStart;
						let upSelected = false;
						let upPresses = 0;
						while (sel(view).line > 1 && upPresses < 2000) {
							await press(view, 'ArrowUp', { repeat: true }, frames);
							upPresses++;
							if (upPresses % 50 === 0) {
								progress(`Own 35: holding ↑, ${upPresses} presses`);
								await sleep(0);
							}
							if (sel(view).anchor !== sel(view).head) upSelected = true;
						}
						await settle();
						check('Own 35: a held ↓ and ↑ go through Long note past every table without selecting one', !selectedOnce && !upSelected && sel(view).line === 1 && steadyOk(steady(view)), { presses, upPresses, selectedOnce, upSelected, downMs: Math.round(downMs) });
					});

					// Selecting a 2,000-row table from above doesn't move the note, and ↓ passes all its rows.
					await part(async () => {
						view = await open('Table 2000 by 12');
						big = models(view).find((model) => model.count > 1000);
						aboveBig = view.state.doc.lineAt(big.from).number - 1;
						await caretOnLine(view, aboveBig);
						view.dispatch({ effects: view.constructor.scrollIntoView(view.state.doc.line(aboveBig).from, { y: 'start', yMargin: 40 }) });
						await sleep(300);
						let top = view.scrollDOM.scrollTop;
						await press(view, 'ArrowRight');
						await frames(3);
						check('Own 36: → on the line above the 2,000-row table selects it, and the note doesn\'t move', whole(view, big) && Math.abs(view.scrollDOM.scrollTop - top) <= 1, { moved: view.scrollDOM.scrollTop - top });
						await press(view, 'Escape');
						top = view.scrollDOM.scrollTop;
						await press(view, 'ArrowDown');
						await frames(3);
						const downSelects = whole(view, big) && Math.abs(view.scrollDOM.scrollTop - top) <= 1;
						let t0 = performance.now();
						await press(view, 'ArrowDown');
						const passMs = performance.now() - t0 - 120;
						const pastAll = sel(view).line === view.state.doc.lineAt(big.to).number + 1;
						await press(view, 'ArrowUp');
						check('Own 36: ↓ selects it too without moving the note, ↓ again puts the caret below all 2,000 rows, and ↑ selects it from below', downSelects && pastAll && whole(view, big) && view.state.selection.main.head === big.from, { downSelects, pastAll, passMs: Math.round(passMs) });
					});

					// Cells: Enter selects one, the arrows, Tab and Shift+Tab move it, and nothing opens or changes.
					await part(async () => {
						view = await open('Cell moves');
						seed = models(view)[0];
						aboveSeed = view.state.doc.lineAt(seed.from).number - 1;
						await caretOnLine(view, aboveSeed);
						await press(view, 'ArrowDown');
						await press(view, 'Enter');
						const first = cellOf(view);
						const tintOff = getComputedStyle(firstBox(seed).querySelector('table'), '::after').display === 'none';
						const walk = [];
						for (const key of ['ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowLeft', 'ArrowUp']) {
							await press(view, key);
							walk.push(cellOf(view));
						}
						await press(view, 'Tab');
						walk.push(cellOf(view));
						await press(view, 'Tab', { shiftKey: true });
						await press(view, 'Tab', { shiftKey: true });
						walk.push(cellOf(view));
						check('Own 37: Enter on the selected table selects its first cell and takes the tint off; the arrows stop at the edges, Tab and Shift+Tab wrap between rows', first === '0,0' && tintOff && walk.join(' ') === '0,1 0,2 0,2 1,2 2,2 3,2 4,2 4,2 4,1 3,1 3,2 3,0' && view.state.doc.toString() === cellsText && steadyOk(steady(view), true), { first, tintOff, walk: walk.join(' '), steady: steady(view) });
						await press(view, 'Enter');
						// Enter on the selected cell opens it (STA-81); Escape in it selects it again.
						const opened = preview.openCell(view);
						const enterOpens = !!opened && opened.cell.row === 3 && opened.cell.column === 0 && view.state.doc.toString() === cellsText;
						if (opened) await press(opened.view, 'Escape');
						const backToCell = !preview.openCell(view) && cellOf(view) === '3,0';
						await press(view, 'Escape');
						const backToTable = !cellOf(view) && whole(view, seed) && tint(seed);
						await press(view, 'Enter');
						const sameCell = cellOf(view) === '3,0';
						await press(view, 'Escape');
						await press(view, 'Escape');
						check('Own 38: Enter on a selected cell opens it, Escape selects it again, Escape goes back to the table, Enter to the same cell, and Escape twice to the line above', enterOpens && backToCell && backToTable && sameCell && sel(view).line === aboveSeed, { enterOpens, backToCell, backToTable, sameCell, line: sel(view).line });

						// Copy gives the cell's Markdown; Toggle checkbox changes nothing; typing replaces the cell's text (Own 175 on). Cut
						// and Paste act on the cell (Own 134 on), and so do Toggle comment and the other formatting commands (Own 146 on).
						await caretOnLine(view, aboveSeed);
						await press(view, 'ArrowDown');
						await press(view, 'Enter');
						await press(view, 'ArrowDown');
						await press(view, 'ArrowRight');
						await press(view, 'ArrowRight');
						const copied = clipboard(view, 'copy');
						app.commands.executeCommandById('editor:toggle-checklist-status');
						await settle();
						const checkboxQuiet = view.state.doc.toString() === cellsText;
						app.commands.executeCommandById('editor:toggle-comments');
						await settle();
						const commented = view.state.doc.toString().includes('%%**Keep damp**%%');
						await press(view, 'z', { metaKey: true, code: 'KeyZ' });
						await settle();
						check('Own 39: on a selected cell, Copy gives its Markdown, Toggle checkbox changes nothing, and Toggle comment comments the cell, which Undo takes back', copied.text === '**Keep damp**' && checkboxQuiet && commented && view.state.doc.toString() === cellsText && cellOf(view) === '1,2', { copied, checkboxQuiet, commented, cell: cellOf(view) });
						await realType('q');
						const typedOpen = preview.openCell(view);
						const over = { open: typedOpen ? `${typedOpen.cell.row},${typedOpen.cell.column}` : null, cell: typedOpen?.view.state.doc.toString(), note: typedOpen?.texts().source };
						await press(view, 'z', { metaKey: true, code: 'KeyZ' });
						await settle();
						over.undone = view.state.doc.toString() === cellsText;
						check('Own 39: a letter typed on a selected cell replaces its text, in the cell, opened, and Undo takes it back', over.open === '1,2' && over.cell === 'q' && over.note === 'q' && over.undone, over);
						await restore(view, cellsText);
					});

					// A held ↓ through the 2,000-row table: the cell moves a row at a time across the seams, and stays in view.
					await part(async () => {
						view = await open('Table 2000 by 12');
						big = models(view).find((model) => model.count > 1000);
						aboveBig = view.state.doc.lineAt(big.from).number - 1;
						await caretOnLine(view, aboveBig);
						await press(view, 'ArrowDown');
						await press(view, 'Enter');
						let heldBad = null;
						for (let i = 1; i <= 230 && !heldBad; i++) {
							await press(view, 'ArrowDown', { repeat: true });
							await frames(1);
							const el = view.contentDOM.querySelector('.selectable-tables-cell');
							if (cellOf(view) !== `${i},0` || !el || !inPane(view, el) || !steadyOk(steady(view), true)) heldBad = { i, cell: cellOf(view), inPane: el && inPane(view, el), steady: steady(view) };
						}
						check('Own 40: holding ↓ on a selected cell moves it a row at a time past rows 100 and 200, with the cell in view and outlined after every press', !heldBad, heldBad);

						// Cmd+↓ to row 2,000, drawn and in view in the frame it's painted; Cmd+↑ back to the header; Page Down and Page Up the same.
						const jump = async (key, mods, want) => {
							const start = performance.now();
							await view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true, ...mods }));
							await frames(1);
							const el = view.contentDOM.querySelector('.selectable-tables-cell');
							const first = { cell: cellOf(view), inPane: !!el && inPane(view, el), ms: Math.round(performance.now() - start) };
							await sleep(200);
							return { ...first, ok: first.cell === want && first.inPane && steadyOk(steady(view), true) };
						};
						// The header is row 0, so the 2,000th row is the last body row.
						const lastRow = `${big.count},0`;
						const jumps = {
							end: await jump('ArrowDown', { metaKey: true }, lastRow),
							start: await jump('ArrowUp', { metaKey: true }, '0,0'),
							pageDown: await jump('PageDown', {}, lastRow),
							pageUp: await jump('PageUp', {}, '0,0'),
						};
						check('Own 41: Cmd+↓ and Page Down jump a selected cell to row 2,000, and Cmd+↑ and Page Up back to the header, each in view and outlined in the first frame after the key', Object.values(jumps).every((j) => j.ok && j.ms < 100), jumps);

						// End and Home go to the row's ends, scrolling the table sideways to show the cell; → across shows each cell.
						await press(view, 'ArrowDown');
						const sideways = () => {
							const el = view.contentDOM.querySelector('.selectable-tables-cell');
							const box = sideBox(big).getBoundingClientRect();
							const r = el?.getBoundingClientRect();
							return !!r && r.left >= box.left - 1 && r.right <= box.right + 1;
						};
						await press(view, 'End');
						await frames(3);
						const endShown = cellOf(view) === '1,11' && sideways();
						await press(view, 'Home');
						await frames(3);
						const homeShown = cellOf(view) === '1,0' && sideways() && big.sideways().scroll <= 1;
						let acrossOk = true;
						for (let c = 1; c < 12; c++) {
							await press(view, 'ArrowRight');
							await frames(2);
							if (cellOf(view) !== `1,${c}` || !sideways()) acrossOk = false;
						}
						check('Own 42: End, Home and → on a selected cell scroll the wide table sideways to show it', endShown && homeShown && acrossOk, { endShown, homeShown, acrossOk, scroll: big.sideways() });
						await press(view, 'Home');

						// The cell stays outlined as its row leaves the pane and comes back, and ↓ from far away brings the note back to it.
						view.scrollDOM.scrollTop += 30000;
						await sleep(400);
						view.scrollDOM.scrollTop -= 30000;
						await sleep(400);
						const backOutlined = cellOf(view) === '1,0';
						view.scrollDOM.scrollTop += 20000;
						await sleep(400);
						await press(view, 'ArrowDown');
						await frames(3);
						const el2 = view.contentDOM.querySelector('.selectable-tables-cell');
						check('Own 43: the selected cell stays outlined as its row scrolls out and back, and ↓ from far away shows the cell below', backOutlined && cellOf(view) === '2,0' && !!el2 && inPane(view, el2), { backOutlined, cell: cellOf(view) });
						await press(view, 'Escape');
						await press(view, 'Escape');
					});
					await part(async () => {
						view = await open('Cell moves');
						find = await findIn();
						await search(find, 'Frost');
						const wide = models(view).find((model) => model.from > view.state.doc.toString().indexOf('## Wide table'));
						const highlighted = findHighlight();
						const firstMatch = highlighted.length === 1 && highlighted[0].textContent === 'Frost' && highlighted[0].closest('td').cellIndex === 7;
						find.findNext();
						await sleep(500);
						const next = findHighlight();
						const nextBox = sideBox(wide).getBoundingClientRect();
						const nextRect = next[0]?.getBoundingClientRect();
						const nextShown = next.length === 1 && next[0].closest('td').cellIndex === 15 && nextRect.left >= nextBox.left - 1 && nextRect.right <= nextBox.right + 1;
						check('Own 44: Find keeps the table drawn and highlights the matched word in its cell, and the next match at the table\'s far right comes into view sideways', ownBoxes(view).length >= 3 && firstMatch && nextShown, { firstMatch, nextShown, count: next.length, scroll: wide.sideways() });
						const matchStart = view.state.doc.toString().indexOf('Frost', view.state.doc.toString().indexOf('Frost') + 1);
						find.searchInputEl.focus();
						find.hide();
						await sleep(300);
						const afterFind = { cell: cellOf(view), whole: whole(view, wide) };
						await press(view, 'ArrowLeft');
						const leftOne = cellOf(view);
						await press(view, 'Escape');
						await press(view, 'Escape');
						check('Own 45: closing Find on a match selects its table and the cell holding it, and the keys go on from there', afterFind.cell === '1,15' && afterFind.whole && leftOne === '1,14' && view.state.selection.main.empty && (view.state.selection.main.head < wide.from || view.state.selection.main.head > wide.to), { afterFind, leftOne, matchStart });
					});

					// Find in the 2,000-row table: row 1,500's match is drawn, highlighted and on screen at once.
					await part(async () => {
						view = await open('Table 2000 by 12');
						big = models(view).find((model) => model.count > 1000);
						find = await findIn();
						// Obsidian's part, timed apart from the plugin's: its search of the note's text, from the input to the first
						// update of the editor, which carries the match's highlight, and its count of every match 20 ms later
						// (`getIndexAndCount`). The rest, from that update to the highlight on screen, is the editor drawing the match,
						// the plugin's rows and cells included.
						let searched = null;
						let counting = 0;
						const editorUpdate = view.update;
						view.update = function (transactions) {
							if (searched === null) searched = performance.now();
							return editorUpdate.call(this, transactions);
						};
						const searchCursor = find.editor.searchCursor;
						find.editor.searchCursor = function (...args) {
							const cursor = searchCursor.apply(this, args);
							const count = cursor.getIndexAndCount;
							cursor.getIndexAndCount = function (...countArgs) {
								const start = performance.now();
								try {
									return count.apply(this, countArgs);
								} finally {
									counting += performance.now() - start;
								}
							};
							return cursor;
						};
						let farMatch = null;
						try {
							const t0 = performance.now();
							find.searchInputEl.value = 'Row 1500 ';
							find.searchInputEl.dispatchEvent(new Event('input'));
							for (let i = 0; i < 30 && !farMatch; i++) {
								await frames(1);
								const span = findHighlight()[0];
								if (span && inPane(view, span)) {
									const ms = performance.now() - t0;
									const search = searched === null ? null : searched - t0;
									farMatch = { ms: Math.round(ms), search: search === null ? null : Math.round(search), count: Math.round(counting), plugin: search === null ? null : Math.round(ms - search - counting), text: span.textContent };
								}
							}
						} finally {
							delete view.update;
							delete find.editor.searchCursor;
						}
						find.searchInputEl.focus();
						find.hide();
						await sleep(300);
						// Up to 250 ms, within the speed budget for a command (Brian, 11/25): drawing the match takes most of it, about 90
						// ms of 150 on 11/27, with Obsidian's search about 60, so making it faster is an issue of its own (BMT-142).
						results.push({ name: 'Own 46 Find on row 1,500: the whole, Obsidian\'s search and count, and drawing the match (ms)', ok: true, detail: farMatch && { whole: farMatch.ms, search: farMatch.search, count: farMatch.count, drawing: farMatch.plugin } });
						check('Own 46: Find on row 1,500 of the 2,000-row table shows the match highlighted in its cell, on screen, within 250 ms, and closing Find selects that cell', !!farMatch && farMatch.ms <= 250 && cellOf(view) === '1500,0', { farMatch, cell: cellOf(view) });
						await press(view, 'Escape');
						await press(view, 'Escape');
					});

					// A Search pane result in a table flashes in its cell and selects that cell.
					await part(async () => {
						view = await open('Cell moves');
						const wideNow = models(view).find((model) => model.from > view.state.doc.toString().indexOf('## Wide table'));
						const frostAt = view.state.doc.toString().indexOf('Frost', wideNow.from);
						app.workspace.getLeaf(false).view.setEphemeralState({ match: { content: view.state.doc.toString(), matches: [[frostAt, frostAt + 5]] } });
						await sleep(500);
						const flashed = view.contentDOM.querySelectorAll('.selectable-tables-own span.is-flashing').length;
						check('Own 47: a Search pane result in a table flashes in its cell, and selects its table and that cell', cellOf(view) === '1,7' && whole(view, wideNow) && flashed === 1, { cell: cellOf(view), flashed });
						await press(view, 'Escape');
						await press(view, 'Escape');

						// Replace goes through, and the row shows the new text; Undo puts it back.
						app.workspace.getLeaf(false).view.showSearch(true);
						await settle();
						find = Object.values(app.workspace.getLeaf(false).view.editMode).find((value) => value?.searchInputEl);
						await search(find, 'Frost');
						find.replaceInputEl.value = 'Snow';
						find.replaceCurrentMatch();
						await sleep(400);
						const replaced = view.state.doc.toString().includes('| Snow most of the day |');
						const shownSnow = Array.from(view.contentDOM.querySelectorAll('.selectable-tables-own td')).some((td) => td.textContent.trim() === 'Snow most of the day');
						find.hide();
						await sleep(200);
						await press(view, 'Escape');
						await press(view, 'Escape');
						await press(view, 'z', { metaKey: true, code: 'KeyZ' });
						await settle();
						check('Own 48: Replace changes the matched cell, the row shows the new text, and Undo puts it back', replaced && shownSnow && view.state.doc.toString() === cellsText, { replaced, shownSnow, undone: view.state.doc.toString() === cellsText });
						await restore(view, cellsText);
					});

					// 60 seeded random steps: keys, cell moves, Find, edits elsewhere, Undo and Redo, on the 2,000-row table.
					await part(async () => {
						view = await open('Table 2000 by 12');
						let seedValue = 80;
						const random = () => {
							seedValue = (seedValue * 1103515245 + 12345) % 2147483648;
							return seedValue / 2147483648;
						};
						const keysToPress = [['ArrowDown'], ['ArrowUp'], ['ArrowLeft'], ['ArrowRight'], ['Enter'], ['Escape'], ['Tab'], ['Tab', { shiftKey: true }], ['End'], ['Home'], ['PageDown'], ['PageUp'], ['ArrowDown', { metaKey: true }], ['ArrowUp', { metaKey: true }], ['ArrowDown', { repeat: true }]];
						const fuzz = [];
						let fuzzBad = null;
						for (let step = 0; step < 60 && !fuzzBad; step++) {
							const roll = random();
							const big2 = models(view).find((model) => model.count > 1000);
							let what;
							if (roll < 0.55) {
								const [key, mods] = keysToPress[Math.floor(random() * keysToPress.length)];
								what = `${key}${mods ? JSON.stringify(mods) : ''}`;
								await press(view, key, mods);
							} else if (roll < 0.65) {
								what = 'select table';
								await caretOnLine(view, view.state.doc.lineAt(big2.from).number - 1);
								await press(view, 'ArrowDown');
							} else if (roll < 0.75) {
								const line = view.state.doc.line(1 + Math.floor(random() * 2));
								what = `edit line ${line.number}`;
								view.dispatch({ changes: { from: line.to, insert: ' x' }, userEvent: 'input.type' });
							} else if (roll < 0.85) {
								what = random() < 0.5 ? 'undo' : 'redo';
								app.commands.executeCommandById(what === 'undo' ? 'editor:undo' : 'editor:redo');
							} else {
								what = 'find';
								const f = await findIn();
								f.searchInputEl.value = `Row ${1 + Math.floor(random() * 2000)} `;
								f.searchInputEl.dispatchEvent(new Event('input'));
								await sleep(200);
								f.searchInputEl.focus();
								f.hide();
							}
							await settle();
							await frames(2);
							const s = steady(view);
							fuzz.push(what);
							const selectedCell = view.contentDOM.querySelector('.selectable-tables-holds-cell');
							if (s.crashed || s.rows || s.marks > 1 || (selectedCell && s.marks !== 1)) fuzzBad = { step, what, steady: s, last: fuzz.slice(-6) };
						}
						check('Own 49: after each of 60 seeded random keys, cell moves, Find, edits elsewhere, Undo and Redo, nothing crashed, the drawing matches the text, and a selected cell is outlined once', !fuzzBad, fuzzBad);
						await press(view, 'Escape');
						await press(view, 'Escape');
						await restore(view, bigText);
						preview.use(false);
						await sleep(300);
					});
				}
				}
				// window.__checkEarlierOnly runs only the sections before the cells'.
				if (window.__checkEarlierOnly) break ownSections;

				if (!window.__checkFrozenCellsOnly && !window.__checkEditsOnly && !window.__checkDragsOnly && !window.__checkShadesOnly && !window.__checkRangesOnly && !window.__checkCellDragsOnly && !window.__checkCellEditsOnly && !window.__checkFormattingOnly && !window.__checkClicksOnly && !window.__checkRangeMenusOnly && !window.__checkTypingOnly && !window.__checkLinksOnly && !window.__checkDefaultFreezeOnly && !window.__checkOneHeaderOnly && !window.__checkLayoutsOnly && !window.__checkSelectsOnly) {
					// --- Editing a cell of the plugin's table (STA-81): a press or Enter opens it in Obsidian's own editor,
					// borrowed, and every change goes to the note as Obsidian's own cell writes it. Real keys and presses, through
					// the window's debugger, since the cell's editor is Obsidian's. Run alone with window.__checkCellsOnly = true.
					preview.use(true);
					await sleep(400);
					const codes = { Escape: 27, Enter: 13, Tab: 9, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Backspace: 8, Home: 36, End: 35, PageUp: 33, PageDown: 34 };
					const key = async (name, { alt, ctrl, meta, shift, repeat } = {}) => {
						const modifiers = (alt ? 1 : 0) | (ctrl ? 2 : 0) | (meta ? 4 : 0) | (shift ? 8 : 0);
						const code = codes[name] ?? name.toUpperCase().charCodeAt(0);
						const event = { key: name, code: name.length === 1 ? `Key${name.toUpperCase()}` : name, windowsVirtualKeyCode: code, modifiers, autoRepeat: !!repeat, unmodifiedText: macChar(name) };
						await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'rawKeyDown' });
						await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
						await settle();
					};
					const clickAt = async ({ x, y }) => {
						await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
						await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
						await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
						await sleep(300);
					};
					// The drawn cell holding a text, and where its text ends on screen.
					const cellNamed = (view, text) => Array.from(view.contentDOM.querySelectorAll('.selectable-tables-own td, .selectable-tables-own th')).find((td) => td.isConnected && td.textContent.trim() === text) ?? null;
					const endOf = (td) => {
						const walker = document.createTreeWalker(td, NodeFilter.SHOW_TEXT);
						let last = null;
						for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.data.trim()) last = node;
						const range = document.createRange();
						range.setStart(last, last.data.trimEnd().length);
						range.collapse(true);
						const r = range.getBoundingClientRect();
						return { x: r.right - 1, y: r.top + r.height / 2 };
					};
					const openText = async (view, text) => {
						let td = cellNamed(view, text);
						if (!td) {
							// CodeMirror draws only what's near the pane: the cell's line is scrolled to first.
							const at = view.state.doc.toString().indexOf(`| ${text}`);
							if (at >= 0) view.dispatch({ effects: view.constructor.scrollIntoView(at, { y: 'center' }) });
							await sleep(400);
							td = cellNamed(view, text);
						}
						if (!td) return false;
						td.scrollIntoView({ block: 'center' });
						await sleep(200);
						await clickAt(endOf(cellNamed(view, text)));
						return !!preview.openCell(view);
					};
					const oc = (view) => preview.openCell(view);
					const where = (view) => {
						const c = oc(view);
						if (!c) return null;
						const { anchor, head } = c.view.state.selection.main;
						return `${c.cell.row},${c.cell.column} ${anchor === head ? head : `${anchor}-${head}`}`;
					};
					const lineOf = (view, text) => {
						for (let n = 1; n <= view.state.doc.lines; n++) if (view.state.doc.line(n).text.includes(text)) return view.state.doc.line(n).text;
						return null;
					};
					const outlined = (view) => {
						const el = view.contentDOM.querySelector('.selectable-tables-cell');
						if (!el) return null;
						const tr = el.parentElement;
						return `${tr.parentElement.localName === 'thead' ? 0 : Number(tr.getAttribute('aria-rowindex')) - 1},${el.cellIndex}`;
					};
					const whole = (view, model) => tableSelected(view, model);
					// After every step: nothing crashed, every drawn row shows its line, and an open cell holds its note text.
					const cellSteady = (view) => {
						const c = oc(view);
						const texts = c?.texts();
						// What the cell writes is what the note holds: a line break in code is written <br> and reads back as <br>.
						return { crashed: crashed(view), rows: rowsRight(view).length, cell: !c || (texts.source !== null && texts.source.trim() === texts.written.trim() && c.view.dom.isConnected) };
					};
					const cellSteadyOk = (s) => s.crashed === 0 && s.rows === 0 && s.cell;
					let view;
					// The notes this section edits, as on disk now, written back at its end: an edit the editor takes back can
					// still have been saved.
					const touched = ['Markdown in cells', 'Cell moves', 'Table 2000 by 12'];
					const onDiskBefore = {};
					for (const name of touched) onDiskBefore[name] = await app.vault.read(app.vault.getAbstractFileByPath(`${name}.md`));

					// Read by more than one part, each of which sets its own.
					let seed, belowSeed;
					const cellsText = notesAtStart.get('Cell moves.md');
					const colWidths = (model) => Array.from(firstBox(model).querySelectorAll('col')).map((col) => col.style.width).join();
					const typeFast = async (text) => {
						for (const char of text) {
							const event = { key: char, code: `Key${char.toUpperCase()}`, text: char, unmodifiedText: char, windowsVirtualKeyCode: char.toUpperCase().charCodeAt(0) };
							await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'keyDown' });
							await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
						}
					};
					const has = (view, text) => lineOf(view, text) !== null;

					// A press right after a word opens its cell, in Obsidian's own editor, with the caret there.
					await part(async () => {
						view = await open('Markdown in cells');
						const mdText = view.state.doc.toString();
						const widthsBefore = colWidths(models(view)[0]);
						await openText(view, 'Basil');
						const basil = oc(view);
						check('Own 50: a press right after a word opens its cell in Obsidian\'s own editor, with the caret right after the word and the column at its width', basil && basil.editor.borrowed && basil.view.state.doc.toString() === '**Basil**' && where(view) === '2,0 7' && basil.view.hasFocus && colWidths(models(view)[0]) === widthsBefore && cellSteadyOk(cellSteady(view)), { where: where(view), borrowed: basil?.editor.borrowed, widths: [widthsBefore, colWidths(models(view)[0])], steady: cellSteady(view) });

						// Typed Markdown shows as in Obsidian's cell: the stars hide once the caret leaves them. Link suggestions take
						// the keys first.
						await openText(view, 'Office');
						await realType(' **x** y');
						const shown = oc(view)?.view.contentDOM.textContent;
						await realType(' [[');
						await sleep(400);
						const suggesting = !!app.workspace.editorSuggest?.isShowingSuggestion?.();
						await key('Escape');
						const stillOpen = !!oc(view) && !app.workspace.editorSuggest?.isShowingSuggestion?.();
						check('Own 51: typed Markdown hides its stars once the caret leaves them, [[ shows link suggestions, and Escape closes them first, the cell still open', shown === 'Office x y' && lineOf(view, 'Office **x** y') !== null && suggesting && stillOpen && cellSteadyOk(cellSteady(view)), { shown, suggesting, stillOpen, line: lineOf(view, 'Office') });
						await restore(view, mdText);

						// Commands act in the cell: Bold bolds there, and Toggle checkbox leaves the row alone.
						await openText(view, 'Balcony');
						const balcony = oc(view);
						balcony?.view.dispatch({ selection: { anchor: 0, head: balcony.view.state.doc.length } });
						await settle();
						const editor = app.workspace.activeLeaf.view.editor;
						const answered = editor.inTableCell === true && app.workspace.activeLeaf.view.editMode.activeCM === balcony?.view;
						app.commands.executeCommandById('editor:toggle-bold');
						await settle();
						const bolded = oc(view)?.view.state.doc.toString() === '**Balcony**' && lineOf(view, '**Balcony**') !== null;
						const beforeCheckbox = view.state.doc.toString();
						app.commands.executeCommandById('editor:toggle-checklist-status');
						await settle();
						const checkboxQuiet = view.state.doc.toString() === beforeCheckbox;
						await key('Escape');
						await key('Escape');
						const released = editor.inTableCell === false && app.workspace.activeLeaf.view.editMode.activeCM === view;
						check('Own 52: with a cell open the note\'s editor answers for it, Bold bolds in the cell, Toggle checkbox leaves the row alone, and the answers come off as it closes', answered && bolded && checkboxQuiet && released, { answered, bolded, checkboxQuiet, released });
						await restore(view, mdText);

						// The keys in an open cell (STA-9): the arrows and the jump keys stay in its text, and stop at its ends; Enter, Tab
						// and Shift+Tab move between cells, each with its text selected, and with the setting Tab and Enter add a row off, do
						// nothing at the table's ends. Own 55 checks the setting on (BMT-138).
						const movesTab = app.setting.pluginTabs.find((each) => each.id === 'selectable-tables');
						const movesWere = movesTab?.getControlValue?.('addsRows');
						await movesTab?.setControlValue('addsRows', false);
						view = await open('Cell moves');
						seed = models(view)[0];
						const steps = [];
						await openText(view, 'Tomato');
						steps.push(where(view));
						const stepKeys = [['ArrowRight'], ['ArrowRight', { meta: true }], ['ArrowUp'], ['ArrowLeft'], ['ArrowLeft', { meta: true }], ['ArrowDown'], ['PageUp'], ['PageDown'], ['ArrowUp', { meta: true }], ['ArrowDown', { meta: true }], ['Home', { meta: true }], ['End', { meta: true }], ['ArrowUp', { ctrl: true }], ['ArrowDown', { ctrl: true }], ['PageUp', { shift: true }], ['PageDown', { shift: true }], ['Tab'], ['Tab', { shift: true }], ['Enter'], ['Enter'], ['Tab'], ['Tab'], ['Escape']];
						const scrollBefore = view.scrollDOM.scrollTop;
						let scrollMoved = 0;
						for (const [name, mods] of stepKeys) {
							await key(name, mods);
							steps.push(where(view) ?? `selected ${outlined(view)}`);
							// The jump keys stay in the cell's text and leave the note where it is.
							if (steps.length <= 17) scrollMoved = Math.max(scrollMoved, Math.abs(view.scrollDOM.scrollTop - scrollBefore));
						}
						const stepsWant = '3,1 6 | 3,1 6 | 3,1 6 | 3,1 0 | 3,1 0 | 3,1 0 | 3,1 6 | 3,1 0 | 3,1 6 | 3,1 0 | 3,1 6 | 3,1 0 | 3,1 6 | 3,1 0 | 3,1 6 | 3,1 6-0 | 3,1 6 | 3,2 0-5 | 3,1 0-6 | 4,1 0-10 | 4,1 0-10 | 4,2 0-11 | 4,2 0-11 | selected 4,2';
						const unchanged = view.state.doc.toString() === cellsText;
						check('Own 53: in an open cell ← → ↑ ↓, Cmd+← → ↑ ↓, Page Up and Down, Cmd+Home and End and Ctrl+↑ ↓ stay in its text and stop at its ends, with Shift selecting, the note still; Tab, Shift+Tab and Enter move with the text selected, and with Tab and Enter add a row off, do nothing at the table\'s end', steps.join(' | ') === stepsWant && scrollMoved <= 1 && unchanged, { got: steps.join(' | '), scrollMoved, unchanged });
						await key('Escape');
						await restore(view, cellsText);
						await frames(3);
						// At the table's four edges the keys stay in the cell, where they leave a cell of Obsidian's table. Shift+Tab on
						// the header's first cell does nothing.
						belowSeed = view.state.doc.lineAt(models(view)[0].to).number + 1;
						const stays = [];
						for (const [text, name, toStart, mods] of [['Tray', 'ArrowUp', true], ['Tray', 'ArrowLeft', true], ['Tray', 'Tab', true, { shift: true }], ['Water twice', 'ArrowDown', false], ['Water twice', 'ArrowRight', false], ['Water twice', 'PageDown', false]]) {
							await openText(view, text);
							const c = oc(view);
							if (toStart) c?.view.dispatch({ selection: { anchor: 0 } });
							await settle();
							const before = where(view);
							await key(name, mods);
							stays.push(`${mods ? 'Shift+' : ''}${name}:${oc(view) === c && oc(view)?.view.hasFocus && where(view) === before ? 'stays' : `no (${where(view)})`}`);
							await key('Escape');
							await key('Escape');
						}
						check('Own 53: at the table\'s edges ↑ ← Shift+Tab and ↓ → Page Down stay in the open cell, with its keyboard', stays.every((each) => each.endsWith(':stays')), stays.join(' '));
						// Shift+Enter is a line break, and ↑ and ↓ move between the text's lines, then to its start and end.
						await openText(view, 'Tomato');
						await key('Enter', { shift: true });
						await realType('mist');
						const lines = [];
						const doc = () => oc(view)?.view.state.doc;
						const lineAtCaret = () => {
							const c = oc(view);
							return c ? `${c.view.state.doc.lineAt(c.view.state.selection.main.head).number}:${c.view.state.selection.main.head}` : 'closed';
						};
						const twoLines = doc()?.lines === 2 && doc()?.toString() === 'Tomato\nmist';
						for (const name of ['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown']) {
							await key(name);
							lines.push(lineAtCaret());
						}
						const [lineUp, lineTop, lineDown, lineBottom] = lines;
						const linesOk = twoLines && lineUp.startsWith('1:') && lineUp !== '1:0' && lineTop === '1:0' && lineDown.startsWith('2:') && lineBottom === '2:11';
						await key('z', { meta: true });
						await key('Escape');
						await key('Escape');
						check('Own 53: after Shift+Enter, ↑ and ↓ move between the open cell\'s two lines, then to its start and end', linesOk, { twoLines, lines });
						await restore(view, cellsText);
						await movesTab?.setControlValue('addsRows', movesWere ?? true);
						// With the switch off, Obsidian's own cell keeps its keys: → at the text's end goes to the next cell, and Page Down
						// closes the cell and selects the column's bottom cell. Only the plugin's cell keeps them in its text.
						preview.use(false);
						await sleep(500);
						const stockCell = (text) => Array.from(view.contentDOM.querySelectorAll('.cm-table-widget td')).find((td) => td.textContent.trim() === text) ?? null;
						stockCell('Tomato')?.scrollIntoView({ block: 'center' });
						await sleep(300);
						if (stockCell('Tomato')) await clickAt(endOf(stockCell('Tomato')));
						await sleep(300);
						const stockOpened = openAt(view);
						await key('End');
						await key('ArrowRight');
						await sleep(250);
						const stockNext = openAt(view);
						await key('PageDown');
						await sleep(250);
						const stockJump = { open: !!openCell(view), at: at(view) };
						// Since the relaunch, Page Down there is Obsidian's alone, so only → is checked.
						check('Own 53: with its tables left to Obsidian, Obsidian\'s own cell keeps its keys: → at the text\'s end goes to the next cell', stockOpened === '3,1' && stockNext === '3,2', { stockOpened, stockNext, stockJump });
						await key('Escape');
						await key('Escape');
						preview.use(true);
						await sleep(500);
					});
					await part(async () => {
						view = await open('Cell moves');
						await restore(view, cellsText);
						// The cell Tab leaves, in the same row, is drawn with its new text.
						await openText(view, 'Tomato');
						await realType('z');
						await key('Tab');
						await frames(3);
						const leftDrawn = !!cellNamed(view, 'Tomatoz') && where(view) === '3,2 0-5';
						await key('z', { meta: true });
						await key('Escape');
						await key('Escape');
						check('Own 53: the cell Tab leaves in the same row is drawn with what was typed in it', leftDrawn, { leftDrawn, at: where(view) });
						await restore(view, cellsText);

						// Shift+Enter makes a line break, written <br>; a pipe is written \|; a dead key finishes. The text outgrows its
						// column, and only its own line changes (BMT-144): Obsidian's cell would pad the column again on every row.
						await openText(view, 'a | b');
						await realType(' c | d');
						await key('Enter', { shift: true });
						await realType('e');
						await realCompose({ key: 'Dead', code: 'KeyE', altKey: true }, ['´'], 'é');
						const typedLine = lineOf(view, '| B1');
						const typedLines = view.state.doc.toString().split('\n');
						const typedOver = typedLines.filter((line, index) => line !== cellsText.split('\n')[index]);
						check('Own 54: a pipe, a line break and a dead key typed in a cell are written as Obsidian\'s cell writes them, and the text outgrowing its column changes only its own line', typedLine?.includes('| a \\| b c \\| d<br>eé |') && typedLines.length === cellsText.split('\n').length && typedOver.length === 1 && typedOver[0] === typedLine && !oc(view)?.view.composing && cellSteadyOk(cellSteady(view)), { typedLine, typedOver, steady: cellSteady(view) });
						await key('z', { meta: true });
						await key('Escape');

						// Typing past a column's width changes only the cell's line, and with the cell opened again, shortening the text
						// lines it up as it was (BMT-144).
						await restore(view, cellsText);
						await openText(view, 'Tomato');
						await realType(' with a name much longer than its column');
						const longLines = view.state.doc.toString().split('\n');
						const longOver = longLines.filter((line, index) => line !== cellsText.split('\n')[index]);
						const longAlone = longLines.length === cellsText.split('\n').length && longOver.length === 1 && longOver[0].includes('| Tomato with a name much longer than its column |') && cellSteadyOk(cellSteady(view));
						await key('Escape');
						await key('Escape');
						const reopened54 = await openText(view, 'Tomato with a name much longer than its column');
						for (let i = 0; i < ' with a name much longer than its column'.length; i++) await key('Backspace');
						const shrunkBack = view.state.doc.toString() === cellsText;
						check('Own 54: typing past a column\'s width changes only the cell\'s line, and Backspace to its old text, the cell opened again, leaves the table as it was', longAlone && reopened54 && shrunkBack && cellSteadyOk(cellSteady(view)), { longOver, reopened54, shrunkBack, line: lineOf(view, '| B1'), steady: cellSteady(view) });
						await key('Escape');
						await key('Escape');

						// While a cell is open, its table's columns keep their widths (BMT-162): text that outgrows its column wraps in
						// the cell and its row grows, and the columns fit their text once as the cell is left, by Escape, Enter, Tab or
						// a click on another cell, to the widths the same text gets with no cell open. Shortened, it narrows on leaving.
						{
							const extra = ' with a name much longer than its column';
							const seed = () => colWidths(models(view)[0]);
							const rowHeight = () => oc(view)?.view.dom.closest('tr')?.getBoundingClientRect().height ?? 0;
							await restore(view, cellsText);
							await frames(3);
							const narrow = seed();
							const leaves = {
								Escape: () => key('Escape'),
								Enter: () => key('Enter'),
								Tab: () => key('Tab'),
								click: () => clickAt(endOf(cellNamed(view, 'A1'))),
							};
							const runs = {};
							let longDoc = null;
							for (const [name, leave] of Object.entries(leaves)) {
								await restore(view, cellsText);
								await frames(3);
								await openText(view, 'Tomato');
								const low = rowHeight();
								await realType(extra);
								await frames(3);
								const run = { held: seed() === narrow, taller: rowHeight() > low + 4, steady: cellSteadyOk(cellSteady(view)) };
								longDoc = view.state.doc.toString();
								await leave();
								await frames(3);
								run.left = seed();
								run.steadyAfter = cellSteadyOk(cellSteady(view));
								runs[name] = run;
								await key('Escape');
								await key('Escape');
							}
							// The same text with no cell open, as before this change.
							await restore(view, cellsText);
							await restore(view, longDoc);
							await frames(3);
							const fresh = seed();
							const all = Object.values(runs);
							check('Own 54: typing past a column\'s width in an open cell wraps the text in the cell and grows its row, and no column moves', all.every((run) => run.held && run.taller && run.steady), { narrow, runs });
							check('Own 54: leaving the cell by Escape, Enter, Tab or a click on another cell fits the columns once, to the widths the same text gets with no cell open', fresh !== narrow && all.every((run) => run.left === fresh && run.steadyAfter), { narrow, fresh, left: Object.fromEntries(Object.entries(runs).map(([name, run]) => [name, run.left])) });
							const reopened = await openText(view, `Tomato${extra}`);
							for (let i = 0; i < extra.length; i++) await key('Backspace');
							await frames(3);
							const heldWide = seed() === fresh;
							await key('Escape');
							await frames(3);
							const narrowed = seed() === narrow;
							await key('Escape');
							check('Own 54: text deleted in an open cell leaves the columns as they were, and they narrow on leaving it', reopened && heldWide && narrowed && view.state.doc.toString() === cellsText, { reopened, heldWide, narrowed, now: seed() });
						}

						// Tidy table (BMT-144): in Source mode, with the caret in a table, it writes the table as Obsidian does, every
						// column as wide as its longest text and two spaces, in one step Undo takes back. It isn't offered in Live
						// Preview, outside a table, or in table-like text in a code block.
						{
							await restore(view, cellsText);
							await openText(view, 'Tomato');
							await realType(' with a name much longer than its column');
							await key('Escape');
							const tidyCommand = app.commands.commands['selectable-tables:tidy-table'];
							const offeredTidy = (md) => tidyCommand?.editorCheckCallback?.(true, md.editor, md) === true;
							const runTidy = (md) => tidyCommand.editorCheckCallback(false, md.editor, md);
							const toSource = async (source) => {
								const md = app.workspace.activeLeaf.view;
								await md.setState({ ...md.getState(), mode: 'source', source }, { history: false });
								await sleep(500);
								return md;
							};
							const caretIn = (cm, text, offset = 2) => cm.dispatch({ selection: { anchor: cm.state.doc.toString().indexOf(text) + offset } });
							const tableLines = (cm, start) => {
								const lines = cm.state.doc.toString().split('\n');
								const first = lines.findIndex((line) => line.startsWith(start));
								let last = first;
								while (last + 1 < lines.length && lines[last + 1].includes('|')) last++;
								return lines.slice(first, last + 1);
							};
							let md = app.workspace.activeLeaf.view;
							const inLivePreview = offeredTidy(md);
							md = await toSource(true);
							let src = md.editor.cm;
							src.dispatch({ changes: { from: src.state.doc.length, insert: '\n\n```\n| a | b |\n| - | - |\n| 1 | 2 |\n```\n' } });
							await sleep(500);
							caretIn(src, 'A line of text below the table');
							const outside = offeredTidy(md);
							caretIn(src, '| 1 | 2 |');
							const inCode = offeredTidy(md);
							caretIn(src, 'Tomato with a name much longer than its column');
							const inTable = offeredTidy(md);
							const ragged = src.state.doc.toString();
							runTidy(md);
							await settle();
							const trays = tableLines(src, '| Tray');
							const caretKept = src.state.sliceDoc(src.state.selection.main.head - 2, src.state.selection.main.head + 4) === 'Tomato';
							const otherLines = (text) => text.split('\n').filter((line) => !/^\| (Tray|-+|A1|A2|B1|B2) /.test(line)).join('\n');
							const tidyRight = trays.length === 6 && new Set(trays.map((line) => line.length)).size === 1 && trays[0].startsWith('| Tray | Seed ') && /^\| ---- \| -{46} \| -/.test(trays[1]) && trays[4].includes('| Tomato with a name much longer than its column |') && trays[5].startsWith('| B2   | #seed/late ') && otherLines(src.state.doc.toString()) === otherLines(ragged);
							src.focus();
							await key('z', { meta: true });
							const tidyUndone = src.state.doc.toString() === ragged;
							check('Own 54: Tidy table, in Source mode, pads every column to its longest text and two spaces, the delimiter\'s dashes too, with the caret kept in its text, and one Undo takes it back', inTable && tidyRight && caretKept && tidyUndone, { inTable, tidyRight, caretKept, tidyUndone, trays });
							check('Own 54: Tidy table isn\'t offered in Live Preview, outside a table, or in table-like text in a code block', !!tidyCommand && !inLivePreview && !outside && !inCode, { command: !!tidyCommand, inLivePreview, outside, inCode });
							await toSource(false);
							await restore(view, cellsText);

							// A table spaced by hand, its centered column kept, and a tidy table left as it is.
							view = await open('Table controls');
							const controlsText = view.state.doc.toString();
							md = await toSource(true);
							src = md.editor.cm;
							caretIn(src, '|Hoe|');
							runTidy(md);
							await settle();
							const hand = tableLines(src, '| Tool');
							const handRight = hand.join('\n') === ['| Tool | Shed  |', '| ---- | :---: |', '| Rake | North |', '| Hoe  | South |'].join('\n');
							const tidyText = src.state.doc.toString();
							runTidy(md);
							await settle();
							const tidyStays = src.state.doc.toString() === tidyText;
							check('Own 54: Tidy table lines up a table spaced by hand, its centered column still centered, and leaves a tidy table as it is', handRight && tidyStays, { hand, tidyStays });
							await toSource(false);
							await restore(view, controlsText);

							// A 2,000-row table with one long cell near its end: under a second, and Undo takes it back.
							view = await open('Table 2000 by 12');
							const bigText = view.state.doc.toString();
							md = await toSource(true);
							src = md.editor.cm;
							const rowAt = src.state.doc.toString().indexOf('| Row 1990 ');
							src.dispatch({ changes: { from: rowAt + '| Row 1990'.length, insert: ' with a sentence typed well past the width of its column' }, selection: { anchor: rowAt + 4 }, scrollIntoView: true });
							await sleep(800);
							const bigRagged = src.state.doc.toString();
							const bigOffered = offeredTidy(md);
							const tidyStart = performance.now();
							runTidy(md);
							await frames(2);
							const tidyMs = Math.round(performance.now() - tidyStart);
							const bigLines = tableLines(src, '| Name ').map((line) => line.length);
							const bigRight = bigLines.length > 1990 && new Set(bigLines).size === 1 && src.state.doc.toString() !== bigRagged;
							src.focus();
							await key('z', { meta: true });
							const bigUndone = src.state.doc.toString() === bigRagged;
							check('Own 54: Tidy table lines up Table 2000 by 12 around one long cell near its end within a second, and one Undo takes it back', bigOffered && bigRight && bigUndone && tidyMs < 1000, { bigOffered, bigRight, bigUndone, tidyMs, lines: bigLines.length });
							await toSource(false);
							await restore(view, bigText);
						}
					});
					await part(async () => {
						view = await open('Cell moves');
						seed = models(view)[0];
						belowSeed = view.state.doc.lineAt(seed.to).number + 1;
						await key('Escape');
						await restore(view, cellsText);

						// Tab held runs along the rows and stops at the table's last cell, adding no row. With the setting Tab and Enter add a
						// row on, its default (BMT-138), a fresh Tab there adds a row and opens its first cell, and a fresh Enter on that row
						// adds another and opens the cell below. With it off, they do nothing, and the cell stays open.
						const rowsTab = app.setting.pluginTabs.find((each) => each.id === 'selectable-tables');
						const addsRowsWere = rowsTab?.getControlValue?.('addsRows');
						if (rowsTab && addsRowsWere !== true) await rowsTab.setControlValue('addsRows', true);
						await tableUnder(view, 'Tall table');
						const tall = models(view).find((model) => view.state.doc.sliceString(model.from, model.from + 7) === '| Row |');
						const tallLines = view.state.doc.lines;
						const lastRow = tall.count;
						const toLastCell = async () => {
							await openText(view, '1');
							for (let i = 0; i < lastRow * 3 + 6; i++) await key('Tab', { repeat: i > 0 });
						};
						const atEnd = async (name) => {
							await key(name);
							await sleep(300);
							await frames(3);
							return { at: where(view), lines: view.state.doc.lines };
						};
						await toLastCell();
						const lastCell = `${lastRow},2`;
						const heldStops = where(view)?.startsWith(lastCell) && view.state.doc.lines === tallLines;
						const tabbed = await atEnd('Tab');
						const entered = await atEnd('Enter');
						check('Own 55: a held Tab runs along the rows and stops at the table\'s last cell, adding no row', heldStops, { at: where(view), lastCell, heldStops });
						check('Own 55: with Tab and Enter add a row on, a fresh Tab there adds a row and opens its first cell, and Enter on it adds another and opens the cell below', tabbed.lines === tallLines + 1 && !!tabbed.at?.startsWith(`${lastRow + 1},0`) && entered.lines === tallLines + 2 && !!entered.at?.startsWith(`${lastRow + 2},0`), { tabbed, entered, tallLines, lastRow });
						await key('Escape');
						await key('Escape');
						await restore(view, cellsText);
						if (rowsTab) await rowsTab.setControlValue('addsRows', false);
						await toLastCell();
						const tabbedOff = await atEnd('Tab');
						const enteredOff = await atEnd('Enter');
						check('Own 55: with it off, a fresh Tab or Enter there does nothing: no row is added, and the cell stays open', !!rowsTab && tabbedOff.lines === tallLines && !!tabbedOff.at?.startsWith(lastCell) && enteredOff.lines === tallLines && !!enteredOff.at?.startsWith(lastCell), { tab: !!rowsTab, tabbedOff, enteredOff, tallLines });
						if (rowsTab) await rowsTab.setControlValue('addsRows', addsRowsWere ?? true);
						await key('Escape');
						await key('Escape');
						await restore(view, cellsText);

						// Escape in two steps, Enter back in; clicking out.
						await openText(view, 'Tomato');
						await key('Escape');
						const first = !oc(view) && outlined(view) === '3,1' && whole(view, models(view)[0]);
						await key('Escape');
						const second = !oc(view) && !outlined(view) && whole(view, models(view)[0]);
						await key('Enter');
						await key('Enter');
						const reopened = where(view) === '3,1 6';
						check('Own 56: Escape closes the cell and selects it, Escape again selects the table, and Enter, Enter opens the cell again with the caret at its end', first && second && reopened, { first, second, at: where(view) });
						const lineBelow = Array.from(view.contentDOM.querySelectorAll('.cm-line')).find((line) => line.textContent.startsWith('A line of text below'));
						const below = lineBelow.getBoundingClientRect();
						await clickAt({ x: below.left + 40, y: below.top + below.height / 2 });
						const out = !oc(view) && view.hasFocus && view.state.doc.lineAt(view.state.selection.main.head).text.startsWith('A line of text below');
						await openText(view, 'Seed');
						const top = view.scrollDOM.scrollTop;
						const header = firstBox(models(view)[0]).querySelector('thead tr').getBoundingClientRect();
						const strip = firstBox(models(view)[0]).getBoundingClientRect();
						await clickAt({ x: strip.left + 4, y: header.top + header.height / 2 });
						const besideOk = !oc(view) && whole(view, models(view)[0]) && firstBox(models(view)[0]).classList.contains('is-selected') && Math.abs(view.scrollDOM.scrollTop - top) <= 1;
						check('Own 56: a click on the line below closes the cell with the caret there, and a click beside the cells selects the whole table, tinted, the note still', out && besideOk, { out, besideOk, moved: view.scrollDOM.scrollTop - top });
						await key('Escape');

						// Undo and redo: from the cell, the cell stays open; from the note, the cell is selected; Enter opens it.
						await openText(view, 'Tomato');
						await realType(' red');
						await sleep(700);
						await key('z', { meta: true });
						const undoneInCell = where(view) === '3,1 6' && lineOf(view, '| B1').includes('| Tomato ');
						await key('z', { meta: true, shift: true });
						const redoneInCell = !!oc(view) && oc(view).view.state.doc.toString() === 'Tomato red';
						await key('Escape');
						await key('Escape');
						await caretOnLine(view, belowSeed);
						await key('z', { meta: true });
						await sleep(100);
						const undoneFromNote = !oc(view) && outlined(view) === '3,1' && lineOf(view, '| B1').includes('| Tomato ');
						await key('Enter');
						const openedAfter = where(view) === '3,1 6';
						await key('z', { meta: true, shift: true });
						const redoneAfter = oc(view)?.view.state.doc.toString() === 'Tomato red';
						check('Own 57: Undo and Redo in a cell keep it open, Undo from the note selects the cell instead of opening it, and Enter then opens it', undoneInCell && redoneInCell && undoneFromNote && openedAfter && redoneAfter, { undoneInCell, redoneInCell, undoneFromNote, openedAfter, redoneAfter });
						await key('Escape');
						await key('Escape');
						await restore(view, cellsText);

						// Edits from elsewhere reach the open cell, its caret kept: another plugin's write, a second pane in Source
						// mode, a write to the file on disk, and a rewrite of the whole table.
						await openText(view, 'Tomato');
						const tomatoLine = () => view.state.doc.line(view.state.doc.lineAt(seed.from).number + 4);
						app.workspace.activeLeaf.view.editor.replaceRange('X', { line: tomatoLine().number - 1, ch: 4 });
						await settle();
						const pluginWrite = where(view) === '3,1 6' && cellNamed(view, 'B1X') !== null && oc(view).view.hasFocus;
						const file = app.workspace.activeLeaf.view.file;
						const ownLeaf = app.workspace.activeLeaf;
						const otherLeaf = app.workspace.getLeaf('split', 'vertical');
						await otherLeaf.openFile(file, { state: { mode: 'source', source: true } });
						await sleep(400);
						const otherCm = otherLeaf.view.editor.cm;
						const otherAt = otherCm.state.doc.toString().indexOf('Tomato') + 'Tomato'.length;
						otherCm.dispatch({ changes: { from: otherAt, insert: 'es' }, userEvent: 'input.type' });
						await sleep(300);
						const fromPane = oc(view)?.view.state.doc.toString() === 'Tomatoes' && where(view) === '3,1 6';
						otherLeaf.detach();
						app.workspace.setActiveLeaf(ownLeaf, { focus: false });
						await sleep(300);
						await ownLeaf.view.save();
						const onDisk = view.state.doc.toString().replace('Tomatoes', 'Tomatoes and beans');
						await app.vault.modify(file, onDisk);
						await sleep(800);
						const fromDisk = oc(view)?.view.state.doc.toString() === 'Tomatoes and beans';
						// The second pane took the keyboard: the cell takes it back, as a click in it would.
						oc(view)?.view.focus();
						await settle();
						const rewritten = view.state.doc.sliceString(seed.from, models(view)[0].to).replace('Tomatoes and beans', 'Tomatillo');
						view.dispatch({ changes: { from: models(view)[0].from, to: models(view)[0].to, insert: rewritten } });
						await sleep(300);
						const throughRewrite = where(view)?.startsWith('3,1') && oc(view)?.view.state.doc.toString() === 'Tomatillo' && oc(view).view.hasFocus;
						const table = models(view)[0];
						view.dispatch({ changes: { from: table.from, to: table.to, insert: view.state.doc.sliceString(table.from, view.state.doc.line(view.state.doc.lineAt(table.from).number + 2).to) } });
						await sleep(300);
						const goneCloses = !oc(view) && view.hasFocus;
						check('Own 58: another plugin\'s write, a second pane in Source mode and a write to the file on disk reach the open cell, its caret kept, and a rewrite of the whole table keeps it open, while one that takes its row closes it with the note keeping the keys', pluginWrite && fromPane && fromDisk && throughRewrite && goneCloses, { pluginWrite, fromPane, fromDisk, throughRewrite, goneCloses });
						await restore(view, cellsText);
						await app.vault.modify(file, cellsText);
						await sleep(500);

						// A space typed at a cell's end is only padding to the note. A change from elsewhere then, the parser's on a long
						// note (a transaction with no text), or another plugin's write to another line, keeps the caret after it.
						await openText(view, 'Tomato');
						await realType(' ');
						view.dispatch({});
						await settle();
						const spaceKept = where(view) === '3,1 7';
						await realType('x ');
						app.workspace.activeLeaf.view.editor.replaceRange('z', { line: view.state.doc.lineAt(seed.from).number - 5, ch: 0 });
						await settle();
						await realType('y');
						const spacesText = oc(view)?.view.state.doc.toString();
						const spacesLine = lineOf(view, '| Tomato');
						check('Own 58: a space typed at a cell\'s end stays before the next letter through a change from elsewhere, with no text or on another line', spaceKept && spacesText === 'Tomato x y' && spacesLine?.includes('| Tomato x y ') && cellSteadyOk(cellSteady(view)), { spaceKept, spacesText, spacesLine, steady: cellSteady(view) });
						await key('Escape');
						await key('Escape');
						await restore(view, cellsText);
						await app.vault.modify(file, cellsText);
						await sleep(500);

						// An input method in a cell: a composition finishes, and an edit from elsewhere during it waits for its end.
						await openText(view, 'Tomato');
						await realCompose({ key: 'n', code: 'KeyN' }, ['n', 'に'], 'に');
						const composed = oc(view)?.view.state.doc.toString() === 'Tomatoに';
						const remote = view.state.update({}).constructor.remote;
						const event = { key: 'k', code: 'KeyK', windowsVirtualKeyCode: 229 };
						let waited = false;
						try {
							await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'rawKeyDown' });
							await cdp.sendCommand('Input.imeSetComposition', { text: 'k', selectionStart: 1, selectionEnd: 1 });
							const b1 = view.state.doc.toString().indexOf('| B1') + 4;
							view.dispatch({ changes: { from: b1, insert: 'Q' }, annotations: remote.of(true) });
							await settle();
							waited = oc(view)?.view.composing === true;
						} finally {
							await cdp.sendCommand('Input.insertText', { text: 'か' });
							await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
						}
						await sleep(300);
						const after = oc(view)?.texts();
						const composeOk = composed && waited && after?.cell === 'Tomatoにか' && after.note === after.cell && !oc(view).view.composing && lineOf(view, '| B1Q') !== null;
						await key('Escape');
						await key('Escape');
						await restore(view, cellsText);
						view = await open('Table 50 by 8');
						// The note may open at its top, where its table is past the drawn range.
						if (models(view)[0]) view.dispatch({ effects: view.constructor.scrollIntoView(models(view)[0].from, { y: 'start' }) });
						await sleep(400);
						const drawsAfter = ownBoxes(view).length > 0;
						check('Own 59: a composition in a cell finishes, an edit from elsewhere during it comes in after it ends, and tables still draw afterwards', composeOk && drawsAfter, { composed, waited, after, drawsAfter });
					});

					// With a cell open, scroll 20,000 px away and type: the letter goes in the cell, and the note comes back to it.
					await part(async () => {
						view = await open('Table 2000 by 12');
						const bigText = view.state.doc.toString();
						await openText(view, 'Row 5');
						view.scrollDOM.scrollTop += 20000;
						await sleep(500);
						const keptAway = !!oc(view)?.view.dom.isConnected && oc(view).view.hasFocus;
						await realType('q');
						await sleep(300);
						const cellRect = oc(view)?.view.dom.getBoundingClientRect();
						const pane = view.scrollDOM.getBoundingClientRect();
						const back = !!cellRect && cellRect.bottom > pane.top && cellRect.top < pane.bottom;
						// Past row 100, the cell's block moves into the box CodeMirror makes anew as the first block drawn changes: the
						// cell keeps the keyboard.
						await key('Escape');
						await key('Escape');
						await openText(view, 'Row 150');
						for (const dy of [-6000, 3000, 3000]) {
							view.scrollDOM.scrollTop += dy;
							await sleep(300);
						}
						await realType('k');
						await sleep(300);
						const farKept = oc(view)?.view.state.doc.toString() === 'Row 150k';
						check('Own 60: a cell open past row 100 keeps the keyboard as the note scrolls up past the table\'s start and back', farKept, { text: oc(view)?.view.state.doc.toString(), active: document.activeElement?.className });
						await key('z', { meta: true });
						await restore(view, bigText);
						await openText(view, 'Row 5');
						view.scrollDOM.scrollTop += 20000;
						await sleep(500);
						await realType('q');
						await sleep(300);
						check('Own 60: an open cell stays in the page while the note scrolls 20,000 px away, a letter typed goes in it, and the note comes back to it', keptAway && back && oc(view)?.view.state.doc.toString() === 'Row 5q' && lineOf(view, '| Row 5q') !== null && cellSteadyOk(cellSteady(view)), { keptAway, back, text: oc(view)?.view.state.doc.toString(), steady: cellSteady(view) });
						await key('Escape');
						await key('Escape');
						await restore(view, bigText);
					});

					// Switching notes, or turning the switch off, closes the cell, and nothing typed is lost.
					await part(async () => {
						view = await open('Cell moves');
						await openText(view, 'Tomato');
						await realType('w');
						view = await open('Watering schedule');
						view = await open('Cell moves');
						const switched = !oc(view) && lineOf(view, '| Tomatow') !== null;
						await openText(view, 'Tomatow');
						preview.use(false);
						await sleep(500);
						const offCloses = obsidianBoxes(view).length > 0 && !view.contentDOM.querySelector('.selectable-tables-own');
						preview.use(true);
						await sleep(500);
						view = await open('Cell moves');
						check('Own 61: switching notes closes the cell and keeps what was typed, and turning the switch off closes it, the tables Obsidian\'s again', switched && offCloses, { switched, offCloses });
						await restore(view, cellsText);

						// The plain editor: forced, cells open in it, write, undo and close, and Toggle checkbox leaves the row alone.
						preview.forcePlain(true);
						await openText(view, 'Tomato');
						const plain = oc(view);
						await realType(' **b**');
						const plainShown = plain?.view.contentDOM.textContent;
						const plainAnswer = app.workspace.activeLeaf.view.editor.inTableCell === true;
						const plainBefore = view.state.doc.toString();
						app.commands.executeCommandById('editor:toggle-checklist-status');
						await settle();
						const plainQuiet = view.state.doc.toString() === plainBefore;
						await key('Escape');
						const drawnBold = !!cellNamed(view, 'Tomato b')?.querySelector('strong');
						await key('Enter');
						await key('z', { meta: true });
						const plainUndo = lineOf(view, '| B1').includes('| Tomato ');
						await key('Escape');
						await key('Escape');
						preview.forcePlain(false);
						check('Own 62: forced, cells open in the plain editor, its Markdown shown as text, written to the note, drawn once it closes, with Toggle checkbox leaving the row alone and Undo working', plain && !plain.editor.borrowed && plainShown === 'Tomato **b**' && plainAnswer && plainQuiet && drawnBold && plainUndo, { borrowed: plain?.editor.borrowed, plainShown, plainAnswer, plainQuiet, drawnBold, plainUndo });
						await restore(view, cellsText);
						// The plain editor has the same keys: they stay in its text, and with Tab and Enter add a row off, Enter and Tab stop
						// at the table's end (STA-9). The setting's on side is the same code, which Own 55 checks.
						const plainRowsTab = app.setting.pluginTabs.find((each) => each.id === 'selectable-tables');
						const plainRowsWere = plainRowsTab?.getControlValue?.('addsRows');
						await plainRowsTab?.setControlValue('addsRows', false);
						preview.forcePlain(true);
						await openText(view, 'Tomato');
						const plainKeys = [where(view)];
						for (const [name, mods] of [['ArrowRight'], ['ArrowUp'], ['ArrowLeft'], ['PageDown'], ['PageUp'], ['ArrowDown', { meta: true }], ['Tab'], ['Enter'], ['Enter'], ['Tab']]) {
							await key(name, mods);
							plainKeys.push(where(view));
						}
						const plainStays = !oc(view)?.editor.borrowed && plainKeys.join(' | ') === '3,1 6 | 3,1 6 | 3,1 0 | 3,1 0 | 3,1 6 | 3,1 0 | 3,1 6 | 3,2 0-5 | 4,2 0-11 | 4,2 0-11 | 4,2 0-11' && view.state.doc.toString() === cellsText;
						await key('Escape');
						await key('Escape');
						preview.forcePlain(false);
						await plainRowsTab?.setControlValue('addsRows', plainRowsWere ?? true);
						check('Own 62: in the plain editor too, the arrows and Page Up and Down stay in the cell\'s text, and with Tab and Enter add a row off, Enter and Tab stop at the table\'s end', plainStays, plainKeys.join(' | '));
						await restore(view, cellsText);
						// Each private piece the borrowed editor needs, taken away in turn, is named.
						const ownerNow = app.workspace.activeLeaf.view;
						const suggest = app.workspace.editorSuggest;
						suggest.isShowingSuggestion = undefined;
						const noSuggest = preview.missingPiece(view);
						delete suggest.isShowingSuggestion;
						const pieces = {
							all: preview.missingPiece(view),
							base: preview.missingPieceOf({ editMode: {}, editor: ownerNow.editor }),
							tableCell: preview.missingPieceOf({ editMode: Object.assign(Object.create(ownerNow.editMode), { editor: {} }), editor: ownerNow.editor }),
							suggest: noSuggest,
						};
						check('Own 62: the borrowed editor finds every private piece it needs, and names each one taken away', pieces.all === null && pieces.base === 'the base Markdown editor class' && pieces.tableCell === "the editor's inTableCell" && pieces.suggest === 'editorSuggest.isShowingSuggestion', pieces);

						// The right-click menu in an open cell is Obsidian's editor menu, drawn by Obsidian for the check.
						const config = app.vault.config;
						const hadNative = Object.hasOwn(config, 'nativeMenus');
						const nativeBefore = config.nativeMenus;
						let menuItems = [];
						try {
							config.nativeMenus = false;
							app.updateUseNativeMenu();
							await openText(view, 'Tomato');
							const r = oc(view).view.contentDOM.getBoundingClientRect();
							const point = { x: r.left + 8, y: r.top + r.height / 2, button: 'right', clickCount: 1 };
							await cdp.sendCommand('Input.dispatchMouseEvent', { ...point, type: 'mousePressed' });
							await cdp.sendCommand('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased' });
							await sleep(500);
							const menu = Array.from(document.querySelectorAll('.menu')).pop();
							menuItems = Array.from(menu?.querySelectorAll('.menu-item-title') ?? []).map((item) => item.textContent);
							menu?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
							await sleep(200);
						} finally {
							if (hadNative) config.nativeMenus = nativeBefore;
							else delete config.nativeMenus;
							app.updateUseNativeMenu();
						}
						check('Own 63: a right-click in an open cell shows Obsidian\'s editor menu, and the cell stays open', menuItems.includes('Paste') && !!oc(view), { menuItems, open: !!oc(view) });
						await key('Escape');
						await key('Escape');
						await restore(view, cellsText);

						// Three seeded runs of 200 random steps each: typing, line breaks, pipes, emptying a cell, Undo, Redo, Tab,
						// Enter, Escape, Bold, clicks, scrolling away and edits from elsewhere.
						// Typing is held until a pause here, as users have it, so Undo, clicks, Bold, scrolling and edits from elsewhere
						// meet held typing. The held typing is written before each look at the note.
						holdFor();
						let cellsBad = null;
						const fuzzLog = [];
						for (const [run, note] of [[1, 'Markdown in cells'], [2, 'Cell moves'], [3, 'Table 2000 by 12']]) {
							view = await open(note);
							const text = view.state.doc.toString();
							let seedValue = 8100 + run;
							const random = () => {
								seedValue = (seedValue * 1103515245 + 12345) % 2147483648;
								return seedValue / 2147483648;
							};
							const pick = (list) => list[Math.floor(random() * list.length)];
							for (let step = 0; step < 200 && !cellsBad; step++) {
								const roll = random();
								let what;
								if (!oc(view) || roll < 0.08) {
									const cells = Array.from(view.contentDOM.querySelectorAll('.selectable-tables-own td, .selectable-tables-own th')).filter((td) => {
										const r = td.getBoundingClientRect();
										const p = view.scrollDOM.getBoundingClientRect();
										return td.isConnected && td.textContent.trim() && !td.querySelector('a') && r.top > p.top + 4 && r.bottom < p.bottom - 4 && r.left > p.left && r.right < p.right && !td.closest('tr.selectable-tables-spacer');
									});
									const td = pick(cells);
									what = `click ${td?.textContent.trim().slice(0, 12)}`;
									if (td) await clickAt(endOf(td));
								} else if (roll < 0.35) {
									const word = pick(['a', 'mint', ' sage', ' | ', '**b**', ' x', '`c`']);
									what = `type ${JSON.stringify(word)}`;
									await realType(word);
								} else if (roll < 0.42) {
									what = 'shift enter';
									await key('Enter', { shift: true });
								} else if (roll < 0.5) {
									what = 'backspace';
									for (let i = 0; i < 1 + Math.floor(random() * 8); i++) await key('Backspace');
								} else if (roll < 0.58) {
									what = 'undo';
									await key('z', { meta: true });
								} else if (roll < 0.63) {
									what = 'redo';
									await key('z', { meta: true, shift: true });
								} else if (roll < 0.71) {
									what = pick(['Tab', 'Tab shift', 'Enter']);
									await key(what.split(' ')[0], { shift: what.endsWith('shift') });
								} else if (roll < 0.76) {
									what = pick(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);
									await key(what);
								} else if (roll < 0.81) {
									what = 'escape';
									await key('Escape');
								} else if (roll < 0.86) {
									what = 'bold';
									app.commands.executeCommandById('editor:toggle-bold');
									await settle();
								} else if (roll < 0.92) {
									what = 'scroll away and back';
									const was = view.scrollDOM.scrollTop;
									view.scrollDOM.scrollTop += 3000;
									await sleep(150);
									view.scrollDOM.scrollTop = was;
									await sleep(150);
								} else {
									what = 'edit elsewhere';
									const line = view.state.doc.line(1);
									view.dispatch({ changes: { from: line.to, insert: ' e' }, annotations: view.state.update({}).constructor.remote.of(true) });
									await settle();
								}
								await frames(2);
								oc(view)?.flush();
								await frames(1);
								const s = cellSteady(view);
								fuzzLog.push(what);
								if (!cellSteadyOk(s)) cellsBad = { run, step, what, steady: s, texts: oc(view)?.texts(), last: fuzzLog.slice(-8) };
							}
							await key('Escape');
							await key('Escape');
							await restore(view, text);
						}
						check('Own 64: after each of 3 × 200 seeded random steps in open cells, nothing crashed, the drawing matches the text, and the open cell holds its note text', !cellsBad, cellsBad);
					});

					// Typing held until a pause (BMT-163), with the pause users have: the note gets nothing while keys come, the
					// typing in one change at the pause, and all of it before any way out of the cell. Each way out is checked
					// well inside the pause, so the timer can't be what wrote it.
					await part(async () => {
						holdFor();
						view = await open('Cell moves');
						await restore(view, cellsText);
						const pressAt = async ({ x, y }) => {
							await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
							await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
							await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
						};
						await openText(view, 'Tomato');
						await typeFast('abcde');
						const whileTyping = { holding: oc(view)?.holding(), note: has(view, '| Tomato '), cell: oc(view)?.view.state.doc.toString() };
						await sleep(700);
						const atPause = { holding: oc(view)?.holding(), note: has(view, '| Tomatoabcde'), open: where(view), inCell: oc(view)?.holds(view.state.selection.main.from, view.state.selection.main.to), steady: cellSteady(view) };
						await key('z', { meta: true });
						const oneStep = has(view, '| Tomato ') && oc(view)?.view.state.doc.toString() === 'Tomato';
						check('Own 220: five letters typed fast stay in the cell, reach the note in one change when the typing pauses, the caret kept, and one Undo takes them back',
							whileTyping.holding === true && whileTyping.note && whileTyping.cell === 'Tomatoabcde' && atPause.holding === false && atPause.note && atPause.open === '3,1 11' && atPause.inCell === true && cellSteadyOk(atPause.steady) && oneStep,
							{ whileTyping, atPause, oneStep });
						await key('Escape');
						await key('Escape');
						await restore(view, cellsText);

						const belowTable = () => {
							const line = Array.from(view.contentDOM.querySelectorAll('.cm-line')).find((el) => el.textContent.startsWith('A line of text below the table'));
							const r = line.getBoundingClientRect();
							return { x: r.left + 40, y: r.top + r.height / 2 };
						};
						const waysOut = {
							Escape: () => key('Escape'),
							Enter: () => key('Enter'),
							Tab: () => key('Tab'),
							'a click on another cell': async () => (await pressAt(endOf(cellNamed(view, 'A2'))), await frames(2)),
							'a click outside the table': async () => (await pressAt(belowTable()), await frames(2)),
							'a right-click in the cell': async () => {
								const r = oc(view).view.dom.getBoundingClientRect();
								await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.left + 5, y: r.top + r.height / 2, button: 'right', clickCount: 1 });
								await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.left + 5, y: r.top + r.height / 2, button: 'right', clickCount: 1 });
								await frames(2);
							},
							'a key with Cmd and Ctrl, as a hotkey has': () => key('j', { meta: true, ctrl: true }),
							'the palette': async () => (app.commands.executeCommandById('command-palette:open'), await frames(2)),
							'the plugin\'s table turned off': async () => (preview.use(false), await frames(2)),
						};
						const outs = {};
						for (const [name, leave] of Object.entries(waysOut)) {
							await openText(view, 'Tomato');
							const started = performance.now();
							await typeFast('abcde');
							const held = oc(view)?.holding() === true && has(view, '| Tomato ');
							await leave();
							const took = Math.round(performance.now() - started);
							outs[name] = { held, written: has(view, '| Tomatoabcde'), took, inTime: took < 450 };
							// Put back as it was: a menu or the palette closed, the table drawn again, the cell closed.
							await key('Escape');
							if (!preview.isOn()) {
								preview.use(true);
								await sleep(500);
								view = await open('Cell moves');
							}
							await key('Escape');
							await key('Escape');
							await restore(view, cellsText);
							await sleep(150);
						}
						const outsBad = Object.entries(outs).filter(([, out]) => !out.held || !out.written || !out.inTime).map(([name]) => name);
						check('Own 221: typing still held is in the note right after each way out of the cell, before the pause could have written it', outsBad.length === 0, { outsBad, outs });

						// Undo's steps, one for each pause, from the cell: the first Undo writes the last word, then takes it back.
						await openText(view, 'Tomato');
						const stepsSeen = [];
						const cellLine = () => lineOf(view, '| B1')?.split('|')[2].trim();
						await typeFast('one');
						await sleep(700);
						await typeFast('two');
						await sleep(700);
						await typeFast('three');
						for (let i = 0; i < 3; i++) (await key('z', { meta: true }), stepsSeen.push(cellLine()));
						for (let i = 0; i < 3; i++) (await key('z', { meta: true, shift: true }), stepsSeen.push(cellLine()));
						const stepsCell = oc(view)?.view.state.doc.toString();
						await key('Escape');
						// From the note, the cell selected: the same three steps.
						for (let i = 0; i < 3; i++) (await key('z', { meta: true }), stepsSeen.push(cellLine()));
						await key('Escape');
						await restore(view, cellsText);
						// Typing over a selected cell: one Undo takes back the typing and the emptying.
						await openText(view, 'Tomato');
						await key('Escape');
						await typeFast('xy');
						const overHeld = oc(view)?.holding();
						await sleep(700);
						const overWritten = cellLine();
						await key('z', { meta: true });
						const overUndone = cellLine();
						check('Own 222: three words typed with a pause after each are three Undo steps from the cell and from the note, Redo brings them back, and typing over a selected cell is one step',
							stepsSeen.join(' ') === 'Tomatoonetwo Tomatoone Tomato Tomatoone Tomatoonetwo Tomatoonetwothree Tomatoonetwo Tomatoone Tomato' && stepsCell === 'Tomatoonetwothree' && overHeld === true && overWritten === 'xy' && overUndone === 'Tomato',
							{ stepsSeen, stepsCell, overHeld, overWritten, overUndone });
						await key('Escape');
						await key('Escape');
						await restore(view, cellsText);

						// Edits from elsewhere while typing is held, as Sync and a second pane send them: one on another line goes in
						// beside the typing, one to the cell's own text loses to the typing, and a row put in above takes the cell,
						// its typing and its caret down a row.
						{
							const remote = view.state.update({}).constructor.remote;
							await openText(view, 'Tomato');
							await typeFast('ab');
							const first = view.state.doc.line(1);
							view.dispatch({ changes: { from: first.to, insert: ' e' }, annotations: remote.of(true) });
							await frames(2);
							const beside = { holding: oc(view)?.holding(), cell: oc(view)?.view.state.doc.toString(), heading: view.state.doc.line(1).text };
							await typeFast('c');
							const inCell = view.state.doc.toString().indexOf('| Tomato') + 2;
							view.dispatch({ changes: { from: inCell, to: inCell + 6, insert: 'Potato' }, annotations: remote.of(true) });
							await frames(2);
							const over = { holding: oc(view)?.holding(), cell: oc(view)?.view.state.doc.toString(), note: has(view, '| Potato') };
							await typeFast('d');
							const row = view.state.doc.lineAt(view.state.doc.toString().indexOf('| B1'));
							view.dispatch({ changes: { from: row.from, insert: '| A9   | Kale                        |               |\n' }, annotations: remote.of(true) });
							await sleep(200);
							const moved = { open: where(view), cell: oc(view)?.view.state.doc.toString() };
							await sleep(700);
							const after = { tomato: cellLine(), kale: has(view, '| A9   | Kale'), heading: view.state.doc.line(1).text, open: where(view), steady: cellSteady(view) };
							check('Own 223: with typing held, an edit from elsewhere on another line goes in beside it, one to the cell\'s own text loses to it, and a row put in above takes the cell and its typing down a row',
								beside.holding === true && beside.cell === 'Tomatoab' && beside.heading.endsWith(' e') && over.cell === 'Tomatoabc' && moved.open === '4,1 10' && moved.cell === 'Tomatoabcd' && after.tomato === 'Tomatoabcd' && after.kale && after.heading.endsWith(' e') && after.open === '4,1 10' && cellSteadyOk(after.steady),
								{ beside, over, moved, after });
							await key('Escape');
							await key('Escape');
							await restore(view, cellsText);
						}
					});

					// Deep in a long note Obsidian's parser sends the note a change with no text about 120 ms after each key: the
					// cell's caret stays where the typing left it, so the letters land in order.
					await part(async () => {
						{
							holdFor();
							view = await open('Table 2000 by 12');
							const bigBefore = view.state.doc.toString();
							await openText(view, 'Row 40');
							for (const letter of 'abcdef') (await typeFast(letter), await sleep(140));
							const slow = oc(view)?.view.state.doc.toString();
							await sleep(700);
							check('Own 224: letters typed 140 ms apart in a 2,000-row table land in order, and reach the note at the pause', slow === 'Row 40abcdef' && has(view, '| Row 40abcdef'), { slow, holding: oc(view)?.holding() });
							await key('Escape');
							await key('Escape');
							await restore(view, bigBefore);
						}
						holdFor(0);
						view = await open('Watering schedule');
						await sleep(300);
						for (const name of touched) {
							const file = app.vault.getAbstractFileByPath(`${name}.md`);
							if ((await app.vault.read(file)) !== onDiskBefore[name]) await app.vault.modify(file, onDiskBefore[name]);
						}
						preview.use(false);
						await sleep(300);
					});
				}

				if ((!window.__checkCellsOnly || window.__checkFrozenCellsOnly) && !window.__checkEditsOnly && !window.__checkClicksOnly) {
					// --- Cells of the plugin's frozen tables (STA-92): selecting, opening and freezing cells where frozen rows and
					// columns pin, on a computer. Real keys and presses through the window's debugger. Run alone with
					// window.__checkCellsOnly and __checkFrozenCellsOnly both true.
					preview.use(true);
					await sleep(400);
					const codes = { Escape: 27, Enter: 13, Tab: 9, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Backspace: 8, Home: 36, End: 35, PageUp: 33, PageDown: 34 };
					const key = async (name, { alt, ctrl, meta, shift, repeat } = {}) => {
						const modifiers = (alt ? 1 : 0) | (ctrl ? 2 : 0) | (meta ? 4 : 0) | (shift ? 8 : 0);
						const code = codes[name] ?? name.toUpperCase().charCodeAt(0);
						const text = name.length === 1 && !(modifiers & 6) ? name : '';
						const event = { key: name, code: name.length === 1 ? `Key${name.toUpperCase()}` : name, windowsVirtualKeyCode: code, modifiers, autoRepeat: !!repeat, unmodifiedText: macChar(name), text };
						await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: text ? 'keyDown' : 'rawKeyDown' });
						await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
						await settle();
					};
					const pointAt = async ({ x, y }, button = 'left') => {
						await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
						await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: 1 });
						await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: 1 });
						await sleep(350);
					};
					const middle = (el, dx = null) => {
						const r = el.getBoundingClientRect();
						return { x: dx === null ? r.left + r.width / 2 : dx < 0 ? r.right + dx : r.left + dx, y: r.top + r.height / 2 };
					};
					const paneOf = (view) => {
						const r = view.scrollDOM.getBoundingClientRect();
						return { top: r.top + view.scrollDOM.clientTop, bottom: r.top + view.scrollDOM.clientTop + view.scrollDOM.clientHeight };
					};
					// Where rows pin: a grip's height below the pane's top, so the pinned header's column grips show (STA-116).
					const pinOf = (view) => paneOf(view).top + (parseFloat(getComputedStyle(view.dom).getPropertyValue('--selectable-tables-band')) || 0);
					const oc = (view) => preview.openCell(view);
					const realOf = (model, el) => el && !el.closest('.selectable-tables-strip, .selectable-tables-rail');
					const realMarked = (view) => Array.from(view.contentDOM.querySelectorAll('.selectable-tables-own .selectable-tables-cell')).filter((el) => realOf(null, el));
					// What shows at an element's middle is that element: nothing pinned covers it.
					const shows = (el) => {
						if (!el?.isConnected) return false;
						const { x, y } = middle(el);
						const hit = document.elementFromPoint(x, y);
						return !!hit && el.contains(hit);
					};
					// Whether an element's box is drawn with text in it, from the window's own picture of it, not the page's state:
					// a copy painted over it is invisible to hit tests (STA-92's hand check, 11/22). Pixels that differ from the
					// box's commonest color count as ink.
					const inked = async (el) => {
						const r = el.getBoundingClientRect();
						const shot = await window.electron.remote.getCurrentWebContents().capturePage({ x: Math.round(r.left) + 2, y: Math.round(r.top) + 2, width: Math.max(1, Math.round(r.width) - 4), height: Math.max(1, Math.round(r.height) - 4) });
						const bytes = shot.toBitmap();
						const counts = new Map();
						for (let i = 0; i < bytes.length; i += 4) {
							const color = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
							counts.set(color, (counts.get(color) ?? 0) + 1);
						}
						const [background] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? [0];
						let ink = 0;
						for (let i = 0; i < bytes.length; i += 4) {
							const diff = Math.abs(bytes[i] - ((background >> 16) & 255)) + Math.abs(bytes[i + 1] - ((background >> 8) & 255)) + Math.abs(bytes[i + 2] - (background & 255));
							if (diff > 150) ink++;
						}
						return ink;
					};
					// The pinned rows' bottom, and the frozen columns' edge, on the screen.
					const cover = (view, model) => {
						const room = model.pins.room;
						const strip = model.boxes.find((box) => box.isConnected)?.querySelector('.selectable-tables-strip');
						return { bottom: paneOf(view).top + room.height, edge: room.columns && strip ? strip.getBoundingClientRect().right : null, room };
					};
					// The selected cell, real, is clear of what's pinned: below the rows and right of the columns, unless it's one of them.
					const clear = (view, model) => {
						const cell = model.cell;
						const el = cell && model.cellElement(cell);
						if (!el?.isConnected) return 'not drawn';
						const r = el.getBoundingClientRect();
						const { bottom, edge, room } = cover(view, model);
						const p = paneOf(view);
						if (r.bottom <= p.top || r.top >= p.bottom) return 'out of the pane';
						if (cell.row >= room.rows && r.top < bottom - 1) return `under the rows ${Math.round(r.top)} < ${Math.round(bottom)}`;
						if (edge !== null && cell.column >= room.columns && r.left < edge - 1) return `under the columns ${Math.round(r.left)} < ${Math.round(edge)}`;
						return 'clear';
					};
					// Every copy is drawn from the text now: the frozen rows' copies from their lines, each strip row from its real
					// row's text, as tall as it, but for the open cell's row, whose cell holds what's typed.
					const copiesRight = (view) => {
						const bad = [];
						for (const model of models(view)) {
							const pins = model.pins;
							if (!model.shown || !pins.source) continue;
							const want = pins.host.lines(Math.max(0, pins.freeze.rows - 1));
							if (want.join('\n') !== pins.source.lines.join('\n')) bad.push(`${model.from}: frozen rows' copy`);
							for (const block of model.blocks) {
								const strip = block?.dom.isConnected ? pins.parts.get(block)?.strip : null;
								if (!strip) continue;
								for (const tr of Array.from(block.tbody.rows)) {
									if (tr.classList.contains('selectable-tables-spacer')) continue;
									const mirror = strip.mirrors.get(tr);
									if (!mirror) {
										bad.push(`${model.from}:${block.index}: a row with no strip copy`);
										continue;
									}
									if (tr !== model.openRow && mirror.text !== pins.host.textOf(tr)) bad.push(`${model.from}:${tr.getAttribute('aria-rowindex')}: strip text`);
									if (Math.abs(tr.getBoundingClientRect().height - mirror.tr.getBoundingClientRect().height) > 1) bad.push(`${model.from}:${tr.getAttribute('aria-rowindex')}: strip height`);
								}
							}
						}
						return bad;
					};
					const steady = (view) => ({ crashed: crashed(view), rows: rowsRight(view).length, copies: copiesRight(view), marked: realMarked(view).length });
					const steadyOk = (s) => s.crashed === 0 && s.rows === 0 && s.copies.length === 0 && s.marked <= 1;
					const named = (view, heading) => {
						const at = view.state.doc.toString().indexOf(`## ${heading}`);
						return models(view).find((model) => model.from > at);
					};
					const selectAbove = async (view, model) => {
						const line = view.state.doc.line(view.state.doc.lineAt(model.from).number - 1);
						view.dispatch({ selection: { anchor: line.to }, scrollIntoView: true });
						view.focus();
						await sleep(250);
						await key('ArrowRight');
					};
					const toRow = async (view, model, row) => {
						view.dispatch({ effects: view.constructor.scrollIntoView(view.state.doc.line(view.state.doc.lineAt(model.from).number + 2 + row).from, { y: 'start' }) });
						await sleep(400);
						await frames(3);
					};
					const leave = async () => {
						await key('Escape');
						await key('Escape');
					};
					const touched = ['Frozen tables', 'Frozen table 2000 by 12'];
					const onDiskBefore = {};
					for (const name of touched) onDiskBefore[name] = await app.vault.read(app.vault.getAbstractFileByPath(`${name}.md`));
					let view = await open('Frozen tables');
					await sleep(400);
					const frozenText = view.state.doc.toString();
					let plants = named(view, 'Plants');
					// window.__checkCornersOnly runs only STA-106's checks, after this.
					if (!window.__checkCornersOnly) {

					await part(async () => {
						view = await open('Frozen tables');
						await sleep(400);
						plants = named(view, 'Plants');
						// The keys keep the selected cell clear of what's pinned, down the note and sideways, and going up or left
						// into what's frozen takes the table back to its top or its start.
						view.scrollDOM.scrollTop = 0;
						await sleep(200);
						await selectAbove(view, plants);
						await key('Enter');
						const moves = [];
						for (let i = 0; i < 30; i++) {
							await key('ArrowDown', { repeat: i > 0 });
							moves.push(['↓', clear(view, plants)]);
						}
						for (let i = 0; i < 8; i++) {
							await key('ArrowRight', { repeat: i > 0 });
							moves.push(['→', clear(view, plants)]);
						}
						for (let i = 0; i < 40; i++) {
							await key('ArrowUp', { repeat: i > 0 });
							if (plants.cell.row >= 2) moves.push(['↑', clear(view, plants)]);
						}
						const tableTop = firstBox(plants).querySelector('table').getBoundingClientRect().top;
						check('Own 65: holding ↓, → and ↑ in Plants keeps the selected cell clear of the pinned rows and the frozen column', moves.every(([, at]) => at === 'clear'), moves.filter(([, at]) => at !== 'clear'));
						check('Own 65: ↑ into a frozen row takes the table back to its top, where rows pin, its column grips in view', plants.cell.row === 0 && tableTop >= pinOf(view) - 1, { cell: plants.cell, tableTop, pin: pinOf(view) });
						for (let i = 0; i < 8; i++) await key('ArrowLeft', { repeat: i > 0 });
						check('Own 65: ← into a frozen column takes the table back to its start', plants.cell.column === 0 && plants.sideways().scroll === 0, { cell: plants.cell, scroll: plants.sideways().scroll });
						check('Own 65: the selected cell\'s copy in the frozen column shows its outline, once', view.contentDOM.querySelectorAll('.selectable-tables-strip .selectable-tables-cell').length === 1 && realMarked(view).length === 1);
						await leave();
					});
					// Every key that moves a cell, in Plants, Tools and the 2,000-row table, scrolled down and sideways: the cell is
					// never under what's pinned. A cell of a long table that isn't drawn yet is drawn before the frame is painted.
					await part(async () => {
						const everyKey = [['ArrowDown'], ['ArrowDown'], ['ArrowRight'], ['ArrowRight'], ['Tab'], ['End'], ['PageDown'], ['ArrowDown'], ['Home'], ['ArrowRight'], ['PageDown'], ['Tab', { shift: true }], ['PageUp'], ['ArrowDown', { meta: true }], ['ArrowLeft'], ['ArrowUp'], ['ArrowUp', { meta: true }], ['ArrowDown', { ctrl: true }], ['End'], ['ArrowUp', { ctrl: true }]];
						const keyed = [];
						for (const [note, heading] of [['Frozen tables', 'Plants'], ['Frozen tables', 'Tools'], ['Frozen table 2000 by 12', null]]) {
							view = await open(note);
							await sleep(note === 'Frozen tables' ? 400 : 800);
							const table = () => (heading ? named(view, heading) : models(view)[0]);
							await selectAbove(view, table());
							await key('Enter');
							for (const [k, mods] of everyKey) {
								await key(k, mods);
								await frames(2);
								const at = clear(view, table());
								keyed.push([note === 'Frozen tables' ? heading : '2000', `${mods ? Object.keys(mods)[0] + '+' : ''}${k}`, table().cell && `${table().cell.row},${table().cell.column}`, at]);
							}
							await leave();
							await leave();
						}
						check('Own 65: every key that moves a cell, in Plants, Tools and the 2,000-row table, leaves the selected cell clear of the pinned rows and columns, and drawn', keyed.every((step) => step[3] === 'clear'), keyed.filter((step) => step[3] !== 'clear'));
					});
					await part(async () => {
						view = await open('Frozen tables');
						await sleep(400);
						plants = named(view, 'Plants');

						// A press on a row half under the pinned rows opens it below them, and its caret stays in view as it grows.
						await toRow(view, plants, 6);
						view.scrollDOM.scrollTop += 20;
						await sleep(200);
						await frames(3);
						const pinBottom = cover(view, plants).bottom;
						const halfRow = Array.from(firstBox(plants).querySelectorAll('tbody tr')).find((tr) => {
							const r = tr.getBoundingClientRect();
							return !tr.className.includes('selectable-tables') && r.top < pinBottom - 4 && r.bottom > pinBottom + 4;
						});
						if (halfRow) {
							const r = halfRow.cells[3].getBoundingClientRect();
							await pointAt({ x: r.left + 20, y: (pinBottom + r.bottom) / 2 });
							await frames(3);
						}
						const halfOpen = oc(view);
						const halfTop = halfOpen && plants.cellElement(halfOpen.cell).getBoundingClientRect().top;
						for (let i = 0; i < 3; i++) await key('Enter', { shift: true });
						await frames(2);
						const caret = halfOpen?.view.coordsAtPos(halfOpen.view.state.selection.main.head);
						check('Own 66: a press on a row half under the pinned rows opens its cell fully below them', !!halfOpen && halfTop >= pinBottom - 1, { half: !!halfRow, open: halfOpen?.cell, halfTop, pinBottom });
						check('Own 66: three line breaks later the cell has grown and its caret is in view, clear of the pinned rows', !!caret && caret.top >= pinBottom - 1 && caret.bottom <= paneOf(view).bottom + 1 && halfOpen.view.state.doc.lines === 4, { caret, pinBottom });
						for (let i = 0; i < 3; i++) await key('z', { meta: true });
						await leave();
						check('Own 66: Cmd+Z three times takes the line breaks back', view.state.doc.toString() === frozenText);

						// Moved sideways, a press on a pinned header cell opens it where it is, and the note doesn't move. A press on
						// the frozen column's copy opens the real cell at the strip's place, which keeps the keyboard; its row grows in
						// the column and the table alike, and Tab goes on to the next cell, beside the frozen column.
						await toRow(view, plants, 12);
						const head = firstBox(plants).querySelector('thead tr');
						plants.slideToStart();
						await sleep(200);
						plants.slideBy(head.cells[1].getBoundingClientRect().width);
						await sleep(200);
						await frames(3);
						const slid = plants.sideways().scroll;
						// The row at the pane's bottom, which mustn't move: a header that grows as it opens, showing the freeze mark,
						// grows over the rows under it, and the note's scroll moves to keep them still.
						const atBottom = () => Array.from(firstBox(plants).querySelectorAll(':scope > .table-wrapper > table > tbody > tr')).find((tr) => {
							const r = tr.getBoundingClientRect();
							return r.top < paneOf(view).bottom - 30 && r.bottom >= paneOf(view).bottom - 30;
						});
						const bottomRow = atBottom();
						const bottomBefore = bottomRow?.getBoundingClientRect().top;
						await pointAt(middle(head.cells[2], 15));
						const sown = oc(view);
						const moved = bottomRow ? bottomRow.getBoundingClientRect().top - bottomBefore : null;
						check('Own 67: a press on a pinned header cell, moved sideways, opens it where it is, and the row at the pane\'s bottom and the table stay', sown?.cell.row === 0 && sown.cell.column === 2 && shows(sown.view.contentDOM) && moved !== null && Math.abs(moved) <= 1 && plants.sideways().scroll === slid, { open: sown?.cell, moved, scroll: plants.sideways().scroll, slid });
						await leave();
						const strip = () => firstBox(plants).querySelector('.selectable-tables-strip');
						const mid = (paneOf(view).top + paneOf(view).bottom) / 2;
						const copyRow = Array.from(strip().querySelectorAll('tbody tr')).find((tr) => {
							const r = tr.getBoundingClientRect();
							return r.top < mid && r.bottom > mid;
						});
						const copyAt = copyRow.cells[0].getBoundingClientRect();
						const slidNow = plants.sideways().scroll;
						await pointAt({ x: copyAt.left + 10, y: copyAt.top + copyAt.height / 2 });
						await frames(3);
						const name = oc(view);
						const nameEl = name && plants.cellElement(name.cell);
						const nameAt = nameEl?.getBoundingClientRect();
						check('Own 67: a press on the frozen column\'s copy opens the real cell where the copy was, with the keyboard, and the table stays', name?.cell.column === 0 && name.view.hasFocus && Math.abs(nameAt.left - copyAt.left) <= 1 && Math.abs(nameAt.top - copyAt.top) <= 1 && shows(name.view.contentDOM) && plants.sideways().scroll === slidNow, { open: name?.cell, nameAt, copyAt, scroll: plants.sideways().scroll });
						const nameInk = name ? await inked(name.view.contentDOM) : 0;
						check('Own 67: the frozen column\'s open cell is drawn on screen, its text showing where the copy was', nameInk > 20, { ink: nameInk });
						// Each letter, as it wraps the cell's text onto more lines, grows its row in the strip as in the table, by the next
						// frame: the copy of the row below never covers what's typed (STA-92's hand check, 11/22).
						const grown = [];
						await key('End');
						// Short words at the text's end wrap onto new lines; a longer first word would widen the column instead.
						for (const letter of ' ab cd ef gh ij') {
							await key(letter === ' ' ? ' ' : letter);
							await frames(1);
							const realHeight = nameEl.parentElement.getBoundingClientRect().height;
							const copy = Array.from(strip().querySelectorAll('tbody tr')).find((tr) => Math.abs(tr.getBoundingClientRect().top - nameEl.parentElement.getBoundingClientRect().top) < 2);
							grown.push([letter, Math.round(realHeight), copy ? Math.round(copy.getBoundingClientRect().height) : null]);
						}
						check('Own 67: after each letter typed in the frozen column\'s open cell, its row is as tall in the strip as in the table', grown.every(([, a, b]) => b !== null && Math.abs(a - b) <= 1) && grown.some(([, a]) => a > grown[0][1]), grown);
						await key('Enter', { shift: true });
						await frames(3);
						const realRow = nameEl.parentElement;
						const rowCopy = Array.from(strip().querySelectorAll('tbody tr')).find((tr) => Math.abs(tr.getBoundingClientRect().top - realRow.getBoundingClientRect().top) < 2);
						const nextReal = realRow.nextElementSibling?.getBoundingClientRect().top;
						const nextCopy = rowCopy?.nextElementSibling?.getBoundingClientRect().top;
						check('Own 67: typing grows the row in the frozen column and across the table alike, and the rows below stay lined up', !!rowCopy && Math.abs(realRow.getBoundingClientRect().height - rowCopy.getBoundingClientRect().height) <= 1 && Math.abs(nextReal - nextCopy) <= 1 && shows(name.view.contentDOM), { real: realRow.getBoundingClientRect().height, copy: rowCopy?.getBoundingClientRect().height, nextReal, nextCopy });
						await key('Tab');
						await frames(3);
						const bed = oc(view);
						const bedAt = bed && plants.cellElement(bed.cell).getBoundingClientRect();
						const edge = strip()?.getBoundingClientRect().right;
						check('Own 67: Tab opens the next cell, and the table slides to show it beside the frozen column', bed?.cell.column === 1 && bed.cell.row === name.cell.row && Math.abs(bedAt.left - edge) <= 1 && shows(bed.view.contentDOM), { open: bed?.cell, left: bedAt?.left, edge });
						await leave();
						for (let i = 0; i < 24 && view.state.doc.toString() !== frozenText; i++) await key('z', { meta: true });
						check('Own 67: Cmd+Z takes the typing back', view.state.doc.toString() === frozenText);
						// A theme's rule that tells a note's table from other tables by the box holding it lands on the copies as on the
						// real table (BMT-136): Baseline's Row lines draw a line under each cell of a table outside a `.table-wrapper`,
						// which doubled the copies' lines and moved every row below a short one a pixel down. A stand-in for that rule,
						// drawn thick, must leave each of the strip's rows on its real row.
						{
							const lines = document.createElement('style');
							lines.textContent = 'div:not(.el-table):not(.table-wrapper) > table > tbody > tr > td { border-bottom: 4px solid rgb(255, 0, 0); }';
							document.head.append(lines);
							await frames(3);
							const reals = Array.from(firstBox(plants).querySelectorAll(':scope > .table-wrapper > table > tbody > tr')).filter((tr) => !tr.hasClass('selectable-tables-spacer'));
							const copies = Array.from(strip()?.querySelectorAll('tbody > tr') ?? []).filter((tr) => !tr.hasClass('selectable-tables-spacer'));
							const off = reals.map((tr, i) => [i, Math.round(tr.getBoundingClientRect().bottom - (copies[i]?.getBoundingClientRect().bottom ?? NaN))]).filter(([, d]) => !(Math.abs(d) <= 1));
							const wrapped = Array.from(firstBox(plants).querySelectorAll('.selectable-tables-strip table')).every((table) => table.parentElement.hasClass('table-wrapper'));
							lines.remove();
							await frames(2);
							check('Own 201: under a theme rule for tables outside a table wrapper, the frozen column\'s rows stay on their real rows', !!strip() && reals.length > 0 && copies.length === reals.length && off.length === 0 && wrapped, { rows: reals.length, copies: copies.length, off: off.slice(0, 5), wrapped });
						}

						// A cell in a frozen row and a frozen column, opened with the rows pinned and the table moved sideways, opens where it
						// is and the table stays: the strip goes under the pinned rows, so rows passing under them don't cover it, and a
						// swipe moves the table while the cell stays put (STA-105). Escape brings the strip back over the table. `corner`
						// runs it on a table frozen 2 by 2 or more, its header cell at `column`, from the row `from`.
						const corner = async (model, column, label, from = 12) => {
							await toRow(view, model, from);
							model.slideToStart();
							await sleep(150);
							model.slideBy(200);
							await sleep(250);
							await frames(3);
							const box = () => model.boxes[0];
							const stripOf = () => box().querySelector('.selectable-tables-strip');
							const slidAt = model.sideways().scroll;
							const copy = stripOf()?.querySelector('thead tr')?.cells[column];
							const copyAt = copy?.getBoundingClientRect();
							if (copy) await pointAt(middle(copy, -6));
							await frames(3);
							const open = oc(view);
							const th = () => open?.view.dom.closest('th');
							const openAt = th()?.getBoundingClientRect();
							const ink = [open ? await inked(open.view.contentDOM) : 0];
							for (const step of [40, 40, 60]) {
								view.scrollDOM.scrollTop += step;
								await sleep(200);
								await frames(3);
								ink.push(open ? await inked(open.view.contentDOM) : 0);
							}
							const topNow = th()?.getBoundingClientRect().top;
							check(`Own 67: in ${label}, a cell in a frozen row and a frozen column, moved sideways, opens where it is, the table stays, and it stays drawn where rows pin as rows pass under it`, open?.cell.row === 0 && open.cell.column === column && model.sideways().scroll === slidAt && !!copyAt && Math.abs(openAt.left - copyAt.left) <= 1 && ink.every((each) => each > 20) && Math.abs(topNow - pinOf(view)) <= 2 && shows(open.view.contentDOM), { open: open?.cell, scroll: model.sideways().scroll, slidAt, openLeft: openAt?.left, copyLeft: copyAt?.left, ink, top: topNow, pin: pinOf(view) });
							const beforeSwipe = th()?.getBoundingClientRect();
							model.slideBy(-120);
							await sleep(250);
							await frames(3);
							const afterSwipe = th()?.getBoundingClientRect();
							const swipeInk = open ? await inked(open.view.contentDOM) : 0;
							check(`Own 67: in ${label}, a swipe moves the table and leaves the open cell where it is, drawn`, model.sideways().scroll === slidAt - 120 && !!afterSwipe && Math.abs(afterSwipe.left - beforeSwipe.left) <= 1 && Math.abs(afterSwipe.top - beforeSwipe.top) <= 1 && swipeInk > 20 && shows(open.view.contentDOM), { scroll: model.sideways().scroll, want: slidAt - 120, before: beforeSwipe?.left, after: afterSwipe?.left, ink: swipeInk });
							// At the text's end: End stops at the end of a wrapped cell's first line.
							open?.view.dispatch({ selection: { anchor: open.view.state.doc.length } });
							await realType('qz');
							await frames(3);
							check(`Own 67: in ${label}, what's typed in it shows in the cell`, !!open && open.view.state.doc.toString().endsWith('qz') && shows(open.view.contentDOM) && (await inked(open.view.contentDOM)) > 20, { text: open?.view.state.doc.toString() });
							// Three lines: the header grows, and the pinned row under it stays right under it, its frozen cells and the
							// rest of it alike.
							const tall = th()?.getBoundingClientRect().height ?? 0;
							for (const part of ['a', 'b']) {
								await key('Enter', { shift: true });
								await realType(part);
							}
							await frames(4);
							const grownHead = th()?.getBoundingClientRect();
							const pinnedRow = model.pins.host.rowElement(0);
							const rowTops = pinnedRow ? Array.from(pinnedRow.cells).slice(0, 4).map((cell) => Math.round(cell.getBoundingClientRect().top * 10) / 10) : [];
							const openInk = open ? await inked(open.view.contentDOM) : 0;
							check(`Own 67: in ${label}, three lines typed in it show in the cell, and the pinned row under it stays right under it, lined up across the frozen columns`, !!grownHead && grownHead.height > tall + 20 && rowTops.length > 1 && rowTops.every((top) => Math.abs(top - grownHead.bottom) <= 1) && openInk > 20 && shows(open.view.contentDOM), { tall, grown: grownHead?.height, headBottom: grownHead?.bottom, rowTops, ink: openInk });
							const slidOpen = model.sideways().scroll;
							await leave();
							await frames(2);
							const headCopy = stripOf()?.querySelector('thead tr');
							check(`Own 67: in ${label}, closed, the table stays where it is sideways and the strip is back over the table, its copy of the header showing`, model.sideways().scroll === slidOpen && stripOf()?.parentElement === box() && !!headCopy && getComputedStyle(headCopy).visibility === 'visible' && !box().querySelector('.selectable-tables-lifted, .selectable-tables-holds-strip'), { scroll: model.sideways().scroll, slidOpen, parent: stripOf()?.parentElement?.className });
						};
						await corner(plants, 0, 'Plants');
						for (let i = 0; i < 6 && view.state.doc.toString() !== frozenText; i++) await key('z', { meta: true });
						// Sheds, frozen 2 by 2 from Shed 1's Bed, as in the test plan: its header's Bed.
						view.dispatch({ effects: view.constructor.scrollIntoView(view.state.doc.toString().indexOf('## Sheds'), { y: 'start' }) });
						await sleep(500);
						let sheds2 = named(view, 'Sheds');
						await toRow(view, sheds2, 0);
						await pointAt(middle(sheds2.cellElement({ row: 1, column: 1 }), 10));
						app.commands.executeCommandById('selectable-tables:freeze-rows-and-columns');
						await sleep(400);
						await leave();
						sheds2 = named(view, 'Sheds');
						check('Own 67: Sheds freezes 2 by 2 from Shed 1\'s Bed', frozenAs(view.state.doc.lineAt(sheds2.from).text) === '2 2' && sheds2.pins.room.rows === 2 && sheds2.pins.room.columns === 2, { header: view.state.doc.lineAt(sheds2.from).text.slice(0, 30), room: sheds2.pins.room });
						await corner(sheds2, 1, 'Sheds', 4);
						await restore(view, frozenText);
						plants = named(view, 'Plants');

						// Plants' header just pinned, its first body row 30 px above the pane's top. Opening the corner shows the freeze
						// mark, which wraps and grows the header about 80 px: that took the row below the pane's top, so the note didn't
						// move with the header, the rows on screen dropped, and they stayed dropped after Escape (BMT-197). A row in the
						// middle of the pane holds still, with the corner opened by a press, by Enter and by a typed letter, which keeps
						// the mark, and with column 2's pinned cell opened too; and by a press with the header pinned but its first body
						// row still 10 px below the pane's top, as just after the header starts pinning.
						const headOf = (model) => model.blocks[0]?.thead?.rows[0]?.getBoundingClientRect().height ?? 0;
						const rounded = (n) => Math.round(n * 100) / 100;
						const settled = async () => {
							let last = NaN;
							for (let i = 0; i < 30; i++) {
								await frames(4);
								await sleep(80);
								if (view.scrollDOM.scrollTop === last) return;
								last = view.scrollDOM.scrollTop;
							}
						};
						// `first`: where the first body row's top sits, down from the pane's top.
						const justPinned = async (first = -30) => {
							view.dispatch({ effects: view.constructor.scrollIntoView(named(view, 'Plants').from, { y: 'start', yMargin: 100 }) });
							await sleep(400);
							await frames(3);
							plants = named(view, 'Plants');
							plants.slideToStart();
							for (let i = 0; i < 10; i++) {
								const off = plants.blocks[0].table.getBoundingClientRect().top - (view.scrollDOM.getBoundingClientRect().top + first - headOf(plants));
								if (Math.abs(off) < 0.3) break;
								view.scrollDOM.scrollTop += off;
								await sleep(120);
								await frames(3);
							}
							await settled();
						};
						// A body row at or below the pane's middle, and how far it has moved on the screen since.
						const rowAtMiddle = (model) => {
							const p = paneOf(view);
							const rows = Array.from(model.rendered.values()).filter((tr) => tr.isConnected);
							rows.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
							const row = rows.find((tr) => tr.getBoundingClientRect().top >= (p.top + p.bottom) / 2);
							const top = row?.getBoundingClientRect().top;
							return () => (row?.isConnected && top !== undefined ? rounded(row.getBoundingClientRect().top - top) : NaN);
						};
						const cellName = (cell) => (cell ? `${cell.row},${cell.column}` : '-');
						const opens = [
							['a press', '0,0', false, () => pointAt(middle(plants.cellElement({ row: 0, column: 0 }), -6))],
							['Enter', '0,0', true, async () => {
								await pointAt(middle(plants.cellElement({ row: 0, column: 0 }), -6));
								await key('Enter');
							}],
							['a typed letter', '0,0', true, async () => {
								await pointAt(middle(plants.cellElement({ row: 0, column: 0 }), -6));
								await key('x');
							}],
							['column 2, by a press', '0,2', false, () => pointAt(middle(plants.cellElement({ row: 0, column: 2 }), -6))],
							['a press, the first row below the pane\'s top', '0,0', false, () => pointAt(middle(plants.cellElement({ row: 0, column: 0 }), -6)), 10],
						];
						const keptRows = [];
						try {
							for (const [how, want, selects, run, first] of opens) {
								await justPinned(first);
								const by = rowAtMiddle(plants);
								const headWas = headOf(plants);
								preview.setClickSelects(selects);
								await run();
								await sleep(400);
								await settled();
								const open = cellName(oc(view)?.cell);
								const grew = rounded(headOf(plants) - headWas);
								const rowBy = by();
								await key('Escape');
								await sleep(300);
								await frames(4);
								await settled();
								keptRows.push({ how, open, want, grew, rowBy, closed: !oc(view), rowLeft: by(), mark: frozenAs(view.state.doc.lineAt(plants.from).text) === '2 1' });
								preview.setClickSelects(false);
								await key('Escape');
								await restore(view, frozenText);
							}
						} finally {
							preview.setClickSelects(false);
						}
						check('Own 254: in Plants with its header just pinned, the corner opened by a press, by Enter and by a typed letter, column 2\'s pinned cell, and the corner before the first row passes the pane\'s top, keep a row in the middle of the pane still, open and after Escape', keptRows.length === opens.length && keptRows.every((r) => r.open === r.want && r.closed && r.mark && Math.abs(r.rowBy) <= 1 && Math.abs(r.rowLeft) <= 1) && keptRows.filter((r) => r.want === '0,0').every((r) => r.grew > 20), keptRows);

						// Typed in the open corner until the frozen rows are taller than half the pane, they keep pinning while it's open,
						// and the rows on screen stay still. Closed, the mark no longer shows, so they're under half and pin by the rule
						// again (BMT-196). Each key writes the note here (`holdFor(0)`); Header 25 types with the pause too.
						await justPinned();
						const tallBy = rowAtMiddle(plants);
						await pointAt(middle(plants.cellElement({ row: 0, column: 0 }), -6));
						await sleep(300);
						const tallOpen = oc(view);
						tallOpen?.view.dispatch({ selection: { anchor: tallOpen.view.state.doc.length } });
						const frozenHigh = () => headOf(plants) + (plants.rendered.get(0)?.getBoundingClientRect().height ?? 0);
						const typedTall = { open: cellName(tallOpen?.cell), words: 0 };
						for (const word of ['meadow', 'lantern', 'harbor', 'willow', 'thistle', 'orchard', 'copper', 'pebble', 'river', 'canvas', 'bramble', 'sorrel', 'clover', 'fennel', 'juniper', 'hazel', 'marigold', 'nettle', 'yarrow', 'tansy']) {
							if (frozenHigh() * 2 > view.scrollDOM.clientHeight) break;
							await realType(` ${word}`);
							await frames(3);
							typedTall.words++;
						}
						await sleep(400);
						await settled();
						Object.assign(typedTall, { pane: view.scrollDOM.clientHeight, high: rounded(frozenHigh()), pinned: plants.pins.pinned.rows, rowBy: tallBy(), stillOpen: cellName(oc(view)?.cell) });
						await key('Escape');
						await sleep(300);
						await frames(4);
						await settled();
						Object.assign(typedTall, { closed: !oc(view), highAfter: rounded(frozenHigh()), pinnedAfter: plants.pins.pinned.rows, rowLeft: tallBy() });
						await key('Escape');
						await restore(view, frozenText);
						plants = named(view, 'Plants');
						check('Own 255: in Plants, the corner typed until the frozen rows are taller than half the pane keeps them pinned while it\'s open, a row in the middle of the pane still; closed, they pin again and the row is still where it was', typedTall.open === '0,0' && typedTall.words > 0 && typedTall.high * 2 > typedTall.pane && typedTall.pinned && typedTall.stillOpen === '0,0' && Math.abs(typedTall.rowBy) <= 1 && typedTall.closed && typedTall.highAfter * 2 <= typedTall.pane && typedTall.pinnedAfter && Math.abs(typedTall.rowLeft) <= 1, typedTall);

						// Find shows its matches in the frozen column's copies, moved sideways, and leaves the table where it is.
						view.scrollDOM.scrollTop = view.lineBlockAt(plants.from).top - 50;
						await sleep(300);
						plants.slideBy(300);
						await sleep(200);
						const slidFind = plants.sideways().scroll;
						app.workspace.getLeaf(false).view.showSearch(false);
						await settle();
						const find = Object.values(app.workspace.getLeaf(false).view.editMode).find((value) => value?.searchInputEl);
						find.searchInputEl.value = 'Plant 7';
						find.searchInputEl.dispatchEvent(new Event('input'));
						await sleep(500);
						await frames(3);
						const stripMatch = strip().querySelector('.selectable-tables-match');
						check('Own 68: Find\'s match in the frozen column shows on its copy there, and the table stays where it was', stripMatch?.closest('td').textContent.trim() === 'Plant 7' && shows(stripMatch.closest('td')) && plants.sideways().scroll === slidFind, { match: stripMatch?.closest('td')?.textContent, scroll: plants.sideways().scroll, slidFind });
						find.searchInputEl.value = '';
						find.searchInputEl.dispatchEvent(new Event('input'));
						await sleep(300);
						check('Own 68: emptying Find takes the match off the copy', !strip().querySelector('.selectable-tables-match'));
						find.hide();
						await settle();
					});

					// The freeze commands from a selected cell and an open one, Undo and Redo: the note's text as with the switch
					// off, Undo taking back the freeze alone, and the cell selected and in view after each.
					await part(async () => {
						const commandsRun = async (on) => {
							preview.use(on);
							await sleep(400);
							view = await open('Frozen tables');
							await sleep(400);
							view.scrollDOM.scrollTop = 0;
							await sleep(200);
							const table = () => (on ? named(view, 'Plants') : null);
							const texts = [];
							const seen = [];
							const after = async () => {
								await sleep(400);
								await frames(3);
								texts.push(view.state.doc.toString());
								if (on) seen.push([table().cell && `${table().cell.row},${table().cell.column}`, clear(view, table())]);
							};
							const start = on ? table() : null;
							if (on) await selectAbove(view, start);
							else {
								const line = view.state.doc.toString().indexOf('## Plants');
								view.dispatch({ selection: { anchor: view.state.doc.lineAt(line).to + 1 }, scrollIntoView: true });
								view.focus();
								await sleep(250);
								await real('ArrowRight');
							}
							await key('Enter');
							for (const k of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowRight']) await key(k);
							app.commands.executeCommandById('selectable-tables:freeze-rows-and-columns');
							await after();
							await key('z', { meta: true });
							await after();
							await key('z', { meta: true, shift: true });
							await after();
							await key('z', { meta: true });
							await after();
							await key('Enter');
							const opened = !!(on ? oc(view) : view.contentDOM.querySelector('.cm-table-widget.has-focus'));
							app.commands.executeCommandById('selectable-tables:unfreeze-table');
							await after();
							const closed = on ? !oc(view) && table().cell?.row === 3 && table().cell?.column === 1 && view.hasFocus : true;
							await key('z', { meta: true });
							await after();
							await leave();
							await restore(view, frozenText);
							return { texts, seen, opened, closed };
						};
						// Obsidian's own table has no freeze commands since the relaunch, so the marks are checked against what they should be.
						const on = await commandsRun(true);
						// The freeze on Plants' header line, two lines below its heading.
						const marks = (texts) => texts.map((text) => frozenAs(text.slice(text.indexOf('## Plants')).split('\n')[2]) ?? 'none');
						check('Own 69: Undo takes back the freeze alone, and Redo puts it back', marks(on.texts).join() === '4 2,2 1,4 2,2 1,none,2 1', marks(on.texts));
						check('Own 69: after each, the cell stays selected and in view, clear of what\'s pinned', on.seen.every(([cell, at]) => cell === '3,1' && at === 'clear'), on.seen);
						check('Own 69: Unfreeze from an open cell closes it, leaves it selected, and the keyboard in the note', on.opened && on.closed, on);

						// The right-click menu: the freeze items on a cell of the plugin's table, with Unfreeze only for a table with a
						// mark, and inside an open cell. Obsidian draws its own menus for the check.
						const config = app.vault.config;
						const hadNative = Object.hasOwn(config, 'nativeMenus');
						const nativeBefore = config.nativeMenus;
						const shownMenu = () => Array.from(document.querySelectorAll('.menu')).pop() ?? null;
						const freezeItems = () => Array.from(shownMenu()?.querySelectorAll('.menu-item') ?? []).filter((item) => item.dataset.section === 'selectable-tables-freeze').map((item) => item.querySelector('.menu-item-title')?.textContent);
						const closeMenu = async () => {
							shownMenu()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
							await sleep(200);
						};
						const choose = async (title) => {
							const item = Array.from(shownMenu()?.querySelectorAll('.menu-item') ?? []).find((el) => el.querySelector('.menu-item-title')?.textContent === title);
							if (!item) {
								await closeMenu();
								return false;
							}
							await pointAt(middle(item, 10));
							await sleep(300);
							return true;
						};
						try {
							config.nativeMenus = false;
							app.updateUseNativeMenu();
							// The parser reads only so far past the screen, so Sheds is found once it's scrolled to.
							view.dispatch({ effects: view.constructor.scrollIntoView(view.state.doc.toString().indexOf('## Sheds'), { y: 'start' }) });
							await sleep(500);
							let sheds = named(view, 'Sheds');
							view.dispatch({ effects: view.constructor.scrollIntoView(sheds.from, { y: 'start', yMargin: 120 }) });
							await sleep(400);
							await pointAt(middle(sheds.cellElement({ row: 2, column: 1 })), 'right');
							const menuOne = freezeItems();
							const menus = document.querySelectorAll('.menu').length;
							const chose = await choose('Freeze columns up to here');
							await frames(3);
							sheds = named(view, 'Sheds');
							check('Own 70: a right-click on a cell of a table nothing freezes shows the three freeze items, in their own section, in one menu', menuOne.join() === 'Freeze rows up to here,Freeze columns up to here,Freeze rows and columns up to here' && menus === 1, { menuOne, menus });
							check('Own 70: Freeze columns up to here freezes up to the right-clicked cell, which is selected', chose && frozenAs(view.state.doc.lineAt(sheds.from).text) === '0 2' && sheds.cell?.row === 2 && sheds.cell?.column === 1, { header: view.state.doc.lineAt(sheds.from).text.slice(0, 30), cell: sheds.cell });
							// The frozen header cell selected and the table moved sideways: nothing of its frame shows above the table
							// beside its copy's, as the real cell's did a pixel past it (STA-92's hand check, 11/22).
							await key('ArrowUp');
							await key('ArrowUp');
							sheds.slideToStart();
							await sleep(150);
							sheds.slideBy(250);
							await sleep(250);
							await frames(3);
							const shedsBlock = sheds.boxes[0];
							const shedsStrip = shedsBlock.querySelector('.selectable-tables-strip');
							const copyHead = shedsStrip?.querySelector('thead tr')?.cells[1];
							let peeking = null;
							if (shedsStrip && copyHead) {
								const top = Math.round(shedsStrip.getBoundingClientRect().top);
								const box = shedsBlock.getBoundingClientRect();
								const copyAt = copyHead.getBoundingClientRect();
								const shot = await window.electron.remote.getCurrentWebContents().capturePage({ x: Math.round(box.left), y: top - 3, width: Math.round(box.width), height: 3 });
								const bytes = shot.toBitmap();
								const width = Math.round(box.width);
								const [r0, g0, b0] = [bytes[2], bytes[1], bytes[0]];
								peeking = 0;
								for (let i = 0; i < bytes.length; i += 4) {
									const x = box.left + ((i / 4) % width);
									if (x >= copyAt.left - 2 && x <= copyAt.right + 2) continue;
									if (Math.abs(bytes[i + 2] - r0) + Math.abs(bytes[i + 1] - g0) + Math.abs(bytes[i] - b0) > 60) peeking++;
								}
							}
							check('Own 70: a selected frozen header cell, the table moved sideways, shows no line of its frame above the table beside its copy', sheds.cell?.row === 0 && peeking === 0, { cell: sheds.cell, peeking });
							// A cell of row 3 past the frozen columns, pressed where it shows beside them. Slid 250 px under Baseline, Sown
							// lies wholly under the frozen columns, its first pixels in the gutter beside them, where the row's handle shows
							// as the pointer comes over the row, and a press there takes the handle (BMT-174).
							const stripEdge = sheds.boxes[0].querySelector('.selectable-tables-strip')?.getBoundingClientRect().right ?? 0;
							const paneRight = view.scrollDOM.getBoundingClientRect().right;
							const pastStrip = [2, 3, 4, 5, 6, 7].map((column) => sheds.cellElement({ row: 3, column })).find((el) => {
								const r = el?.getBoundingClientRect();
								return !!r && Math.min(r.right, paneRight) - Math.max(r.left, stripEdge) > 40;
							});
							const pastAt = pastStrip?.getBoundingClientRect();
							if (pastAt) await pointAt({ x: Math.max(pastAt.left, stripEdge) + 10, y: pastAt.top + pastAt.height / 2 });
							const inside = oc(view);
							const insideAt = inside?.view.contentDOM.getBoundingClientRect();
							if (insideAt) await pointAt({ x: (Math.max(insideAt.left, stripEdge) + Math.min(insideAt.right, paneRight)) / 2, y: insideAt.top + insideAt.height / 2 }, 'right');
							const menuTwo = freezeItems();
							const choseTwo = await choose('Unfreeze table');
							await frames(3);
							sheds = named(view, 'Sheds');
							check('Own 70: a right-click inside an open cell shows the freeze items, Unfreeze too, and Unfreeze closes the cell and takes the mark out', !!inside && menuTwo.length === 4 && menuTwo[3] === 'Unfreeze table' && choseTwo && !tableMark(view.state.doc.lineAt(sheds.from).text) && !oc(view) && sheds.cell?.row === 3, { menuTwo, open: !!oc(view), header: view.state.doc.lineAt(sheds.from).text.slice(0, 30) });
							await closeMenu();
						} finally {
							if (hadNative) config.nativeMenus = nativeBefore;
							else delete config.nativeMenus;
							app.updateUseNativeMenu();
						}
						await leave();
						await restore(view, frozenText);
					});

					// The 2,000-row table, in blocks of 100: deep down, a press on the pinned header opens the cell where it's pinned
					// (STA-93), its real row carried down with the note while it's open; what's typed shows in the pinned header's
					// copy; a selected header cell's outline shows on the header past every seam.
					await part(async () => {
						view = await open('Frozen table 2000 by 12');
						await sleep(800);
						const bigText = view.state.doc.toString();
						const big = models(view)[0];
						await toRow(view, big, 520);
						// The table's one header, beside the note's text, which holds the pinned rows' copy wherever the note is.
						const pinnedHead = () => big.pins.headDom;
						const copyCell = (column) => pinnedHead()?.querySelector('.selectable-tables-copy-table table')?.rows[0]?.cells[column];
						const pressed = copyCell(2);
						const pressedText = pressed?.textContent;
						const pressedTop = pressed?.getBoundingClientRect().top;
						const pressScroll = view.scrollDOM.scrollTop;
						if (pressed) await pointAt(middle(pressed, -6));
						await sleep(400);
						await frames(4);
						const deep = oc(view);
						const deepHead = () => deep?.view.dom.closest('th');
						check('Own 71: deep in the table, a press on the pinned header opens the cell right where it\'s pinned, with the keyboard, and the note doesn\'t move', deep?.cell.row === 0 && deep.cell.column === 2 && deep.view.hasFocus && shows(deep.view.contentDOM) && deep.view.state.doc.toString() === pressedText && Math.abs(view.scrollDOM.scrollTop - pressScroll) <= 1 && Math.abs(deepHead().getBoundingClientRect().top - pressedTop) <= 1, { open: deep?.cell, shows: deep && shows(deep.view.contentDOM), text: [deep?.view.state.doc.toString(), pressedText], scroll: view.scrollDOM.scrollTop - pressScroll, top: [deepHead()?.getBoundingClientRect().top, pressedTop] });
						const deepInk = deep ? await inked(deep.view.contentDOM) : 0;
						check('Own 71: the open header cell is drawn on screen, its text showing under the hidden copy', deepInk > 20, { ink: deepInk });
						await key('End');
						await realType('q');
						view.scrollDOM.scrollTop += 600;
						await sleep(300);
						await frames(3);
						check('Own 71: scrolled on with it open, the open header cell pins where rows pin and still shows', !!deep && shows(deep.view.contentDOM) && Math.abs(deep.view.dom.closest('th').getBoundingClientRect().top - pinOf(view)) <= 2, { top: deep?.view.dom.closest('th')?.getBoundingClientRect().top, pin: pinOf(view) });
						// Shift+Enter grows the open header a line: Row 1's copy stays right under it, in the one header, and the rows
						// passing under them stay where they are on the screen.
						const midRow = () => {
							const mid = (paneOf(view).top + paneOf(view).bottom) / 2;
							return big.drawnRows().map((entry) => entry.tr).filter((tr) => tr.isConnected).sort((a, b) => Math.abs(a.getBoundingClientRect().top - mid) - Math.abs(b.getBoundingClientRect().top - mid))[0];
						};
						const watched = midRow();
						const watchedTop = watched?.getBoundingClientRect().top;
						const tallBefore = deepHead()?.getBoundingClientRect().height ?? 0;
						const shiftEnter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 8 };
						await cdp.sendCommand('Input.dispatchKeyEvent', { ...shiftEnter, type: 'rawKeyDown' });
						await cdp.sendCommand('Input.dispatchKeyEvent', { ...shiftEnter, type: 'char', text: '\r' });
						await cdp.sendCommand('Input.dispatchKeyEvent', { ...shiftEnter, type: 'keyUp' });
						await settle();
						await realType('w');
						await sleep(300);
						await frames(3);
						const grownHead = deepHead()?.getBoundingClientRect();
						const rowOnes = [pinnedHead()?.querySelector('.selectable-tables-copy-table table')].filter(Boolean).map((table) => table.rows[1].getBoundingClientRect().top - table.rows[0].getBoundingClientRect().top);
						const crossingOne = pinnedHead()?.querySelector('.selectable-tables-copy-table table')?.rows[1]?.getBoundingClientRect();
						check('Own 82: Shift+Enter in the open header deep down grows it, Row 1\'s copy stays right under it in the header, and the rows passing under don\'t move', !!grownHead && grownHead.height > tallBefore + 5 && !!crossingOne && Math.abs(crossingOne.top - grownHead.bottom) <= 1 && rowOnes.length > 0 && rowOnes.every((gap) => Math.abs(gap - grownHead.height) <= 1) && !!watched?.isConnected && Math.abs(watched.getBoundingClientRect().top - watchedTop) <= 1 && deep.view.state.doc.toString().endsWith('q\nw'), { tall: [tallBefore, grownHead?.height], rowOne: crossingOne?.top, bottom: grownHead?.bottom, rowOnes, watched: [watchedTop, watched?.getBoundingClientRect().top], text: deep.view.state.doc.toString() });
						// Scrolled on with real gestures, past three seams: the open cell stays pinned and drawn, Row 1 right under it.
						const seamsOpen = [];
						for (let i = 0; i < 3; i++) {
							const r = paneOf(view);
							await cdp.sendCommand('Input.synthesizeScrollGesture', { x: Math.round(view.scrollDOM.getBoundingClientRect().left + 300), y: Math.round((r.top + r.bottom) / 2), xDistance: 0, yDistance: -5400, speed: 6000, gestureSourceType: 'mouse', preventFling: true });
							await sleep(200);
							await frames(3);
							const head = deepHead()?.getBoundingClientRect();
							const one = pinnedHead()?.querySelector('.selectable-tables-copy-table table')?.rows[1]?.getBoundingClientRect();
							seamsOpen.push({ top: head && Math.round((head.top - pinOf(view)) * 100) / 100, under: head && one ? Math.round((one.top - head.bottom) * 100) / 100 : null, shows: shows(deep.view.contentDOM), ink: await inked(deep.view.contentDOM) });
						}
						check('Own 83: scrolled on past three seams with real gestures, the open header stays pinned and drawn, with Row 1 right under it', seamsOpen.every((s) => Math.abs(s.top) <= 1 && s.under !== null && Math.abs(s.under) <= 1 && s.shows && s.ink > 20), seamsOpen);
						// Near the table's end the open header still pins, Row 1's copy under it; past it, both leave with the table's
						// last row; and the header comes back pinned.
						await toRow(view, big, 1990);
						const lastBox = big.boxes[big.boxes.length - 1];
						const lastTable = () => lastBox.querySelector(':scope > .table-wrapper > table');
						const ends = [];
						// Near the end: the table's last row far enough below the pane's top that the open header and Row 1's copy still
						// pin above it, as tall as they are in the theme, the header grown a line by Own 82 (BMT-174: a fixed 150 px no
						// longer held them under either theme).
						const headNear = deepHead()?.getBoundingClientRect();
						const oneNear = pinnedHead()?.querySelector('.selectable-tables-copy-table table')?.rows[1]?.getBoundingClientRect();
						const near = Math.ceil(pinOf(view) - paneOf(view).top + (headNear && oneNear ? oneNear.bottom - headNear.top : 150)) + 40;
						for (const past of [near, -60]) {
							view.scrollDOM.scrollTop += lastTable().getBoundingClientRect().bottom - (paneOf(view).top + past);
							await sleep(300);
							await frames(3);
							const head = deepHead()?.getBoundingClientRect();
							const one = pinnedHead()?.querySelector('.selectable-tables-copy-table table')?.rows[1]?.getBoundingClientRect();
							ends.push({ past, head: head && [head.top, head.bottom], one: one && [one.top, one.bottom], end: lastTable().getBoundingClientRect().bottom });
						}
						await toRow(view, big, 1500);
						const back = deepHead()?.getBoundingClientRect().top;
						check('Own 84: past the table\'s end the open header leaves with its last row, Row 1\'s copy under it, and comes back pinned, still open', ends.every((e) => e.head && e.one && Math.abs(e.head[1] - e.one[0]) <= 1) && Math.abs(ends[0].head[0] - pinOf(view)) <= 1 && Math.abs(ends[1].one[1] - ends[1].end) <= 1 && Math.abs(back - pinOf(view)) <= 1 && oc(view) === deep && shows(deep.view.contentDOM), { ends, back, pin: pinOf(view) });
						// Undo and Redo in the open cell: it stays open where it's pinned.
						const undoRows = [];
						for (const redo of [false, true]) {
							await key('z', { meta: true, shift: redo });
							await sleep(400);
							await frames(3);
							undoRows.push({ redo, open: oc(view) === deep, top: deepHead()?.getBoundingClientRect().top, text: deep.view.state.doc.toString() });
						}
						check('Own 85: Undo and Redo in the open header deep down keep it open where it\'s pinned', undoRows.every((u) => u.open && Math.abs(u.top - pinOf(view)) <= 1) && undoRows[1].text.endsWith('q\nw') && !undoRows[0].text.endsWith('q\nw'), undoRows);
						await leave();
						await toRow(view, big, 520);
						check('Own 71: after Escape, the pinned header deep down shows what was typed', copyCell(2)?.textContent === `${pressedText}qw`, { copy: copyCell(2)?.textContent });
						for (let i = 0; i < 8 && view.state.doc.toString() !== bigText; i++) await key('z', { meta: true });
						await leave();
						await restore(view, bigText);
						// Deep down, between pinned cells: a press on the pinned header, Tab along it, Enter down to Row 1, then Shift+Tab and
						// Tab along Row 1, each opening in place with the note still (an open cell moves only by these, STA-9); Enter out of the
						// pinned rows goes to Row 2 at the table's top, as with the switch off.
						await toRow(view, big, 820);
						const keysScroll = view.scrollDOM.scrollTop;
						const rowOneTop = pinnedHead()?.querySelector('.selectable-tables-copy-table table')?.rows[1]?.cells[2]?.getBoundingClientRect().top;
						const headCopy = copyCell(2);
						if (headCopy) await pointAt(middle(headCopy, -6));
						await sleep(300);
						await frames(4);
						const openAt = () => {
							const c = oc(view);
							const td = c?.view.dom.closest('td, th');
							return { cell: c ? `${c.cell.row},${c.cell.column}` : null, top: td ? Math.round(td.getBoundingClientRect().top * 100) / 100 : null, scroll: Math.round(view.scrollDOM.scrollTop - keysScroll), shows: !!c && shows(c.view.contentDOM) };
						};
						const pinnedMoves = [['press', openAt()]];
						for (const [name, mods] of [['Tab'], ['Enter'], ['Tab', { shift: true }], ['Tab']]) {
							await key(name, mods);
							await sleep(300);
							await frames(4);
							pinnedMoves.push([`${mods ? 'Shift+' : ''}${name}`, openAt()]);
						}
						const pinTop = pinOf(view);
						const inPlace = pinnedMoves.every(([, m], index) => m.shows && Math.abs(m.scroll) <= 1 && Math.abs(m.top - (m.cell?.startsWith('0,') ? pinTop : rowOneTop)) <= 1 && m.cell === ['0,2', '0,3', '1,3', '1,2', '1,3'][index]);
						await key('Enter');
						await sleep(300);
						await frames(4);
						const out = openAt();
						const firstTable = big.boxes[0].querySelector(':scope > .table-wrapper > table');
						check('Own 86: deep down, a press on the pinned header, then Tab, Enter, Shift+Tab and Tab between the pinned cells each open in place with the note still; Enter out of them goes to Row 2 at the table\'s top', inPlace && out.cell === '2,3' && out.shows && Math.abs(firstTable.getBoundingClientRect().top - paneOf(view).top) <= 120, { pinnedMoves, out, rowOneTop, pinTop, tableTop: firstTable.getBoundingClientRect().top });
						await leave();
						await restore(view, bigText);
						// With the header cell open at the table's top, scrolled on within the first block past where its rows are
						// drawn, the frozen body row still pins under the header.
						view.scrollDOM.scrollTop = 0;
						await sleep(300);
						await toRow(view, big, 0);
						view.scrollDOM.scrollTop -= 200;
						await sleep(300);
						await frames(3);
						big.slideToStart();
						await sleep(200);
						await pointAt(middle(big.cellElement({ row: 0, column: 1 }), -6));
						const topOpen = oc(view);
						view.scrollDOM.scrollTop += 2400;
						await sleep(400);
						await frames(4);
						const below = big.cellElement({ row: 0, column: 1 })?.getBoundingClientRect();
						const hitRow = below && document.elementFromPoint(below.left + below.width / 2, pinOf(view) + below.height + 6)?.closest('tr');
						const rowOne = !!hitRow && (hitRow.getAttribute('data-selectable-tables-row') === '1' || hitRow.getAttribute('aria-rowindex') === '2');
						check('Own 71: with the header cell open and the note scrolled on within the first block, the header and the frozen row under it stay pinned', topOpen?.cell.row === 0 && shows(topOpen.view.contentDOM) && rowOne, { open: topOpen?.cell, shows: topOpen && shows(topOpen.view.contentDOM), hitRow: hitRow?.outerHTML.slice(0, 120) });
						await leave();
						// Selected from above, Freeze rows up to a header cell, then Undo: Undo scrolls to the table's far end, and the
						// cell still ends in view.
						view.scrollDOM.scrollTop = 0;
						await sleep(300);
						await selectAbove(view, big);
						await key('Enter');
						await key('ArrowRight');
						app.commands.executeCommandById('selectable-tables:freeze-rows');
						await sleep(400);
						await key('z', { meta: true });
						await sleep(600);
						await frames(4);
						const undoneSeen = big.pins.chosenCopies.some((el) => shows(el)) || shows(big.cellElement(big.cell));
						check('Own 71: Undo of a freeze on the long table leaves the selected header cell in view', view.state.doc.toString() === bigText && big.cell?.row === 0 && undoneSeen, { cell: big.cell, seen: undoneSeen, text: view.state.doc.toString() === bigText });
						await leave();
						await restore(view, bigText);
						view.scrollDOM.scrollTop = 0;
						await sleep(300);
						await selectAbove(view, big);
						await key('Enter');
						await key('ArrowRight');
						const seams = [];
						for (const row of [60, 99, 101, 150, 199, 205, 1990]) {
							await toRow(view, big, row);
							seams.push([row, copyCell(1)?.classList.contains('selectable-tables-cell') && shows(copyCell(1))]);
						}
						check('Own 72: a selected header cell\'s outline shows on the pinned header across every seam', seams.every(([, ok]) => ok), seams);
						await leave();

						// The 2,000-row table frozen 2 by 2, moved sideways: deep down, a press on the pinned header's Column 1 opens it
						// where it's pinned (STA-93), with the table where it was sideways (STA-105).
						view.scrollDOM.scrollTop = 0;
						await sleep(300);
						view.dispatch({ effects: view.constructor.scrollIntoView(big.from, { y: 'center' }) });
						await sleep(400);
						await frames(3);
						// Beside the cell's link, whose preview would stay over the pinned rows.
						await pointAt(middle(big.cellElement({ row: 1, column: 1 }), -10));
						app.commands.executeCommandById('selectable-tables:freeze-rows-and-columns');
						await sleep(500);
						await leave();
						check('Own 71: the 2,000-row table freezes 2 by 2 from Row 1\'s Column 1', frozenAs(view.state.doc.lineAt(big.from).text) === '2 2', { header: view.state.doc.lineAt(big.from).text.slice(0, 30) });
						await toRow(view, big, 520);
						big.slideToStart();
						await sleep(150);
						big.slideBy(200);
						await sleep(300);
						await frames(3);
						const bigSlid = big.sideways().scroll;
						const deepCorner = pinnedHead()?.querySelector('.selectable-tables-corner table')?.rows[0]?.cells[1];
						const deepAt = deepCorner?.getBoundingClientRect();
						const deepPoint = deepCorner ? middle(deepCorner, -6) : null;
						const deepHit = deepPoint ? document.elementFromPoint(deepPoint.x, deepPoint.y)?.outerHTML.slice(0, 120) : null;
						if (deepPoint) await pointAt(deepPoint);
						for (let i = 0; i < 20 && !oc(view); i++) await sleep(100);
						await frames(4);
						const deep2 = oc(view);
						const deepTh = () => deep2?.view.dom.closest('th');
						const deep2Ink = [deep2 ? await inked(deep2.view.contentDOM) : 0];
						check('Own 71: frozen 2 by 2 and moved sideways, a press deep down on the pinned header\'s Column 1 opens it where it\'s pinned, with the table where it was sideways', deep2?.cell.row === 0 && deep2.cell.column === 1 && big.sideways().scroll === bigSlid && !!deepAt && Math.abs(deepTh().getBoundingClientRect().left - deepAt.left) <= 1 && Math.abs(deepTh().getBoundingClientRect().top - deepAt.top) <= 1 && deep2Ink[0] > 20 && shows(deep2.view.contentDOM), { open: deep2?.cell, hit: deepHit, scroll: big.sideways().scroll, bigSlid, left: deepTh()?.getBoundingClientRect().left, was: deepAt?.left, top: [deepTh()?.getBoundingClientRect().top, deepAt?.top], ink: deep2Ink });
						for (const step of [500, 700, 900]) {
							view.scrollDOM.scrollTop += step;
							await sleep(300);
							await frames(3);
							deep2Ink.push(deep2 ? await inked(deep2.view.contentDOM) : 0);
						}
						const deepTop = deepTh()?.getBoundingClientRect().top;
						const deepBefore = deepTh()?.getBoundingClientRect();
						big.slideBy(150);
						await sleep(300);
						await frames(3);
						const deepAfter = deepTh()?.getBoundingClientRect();
						deep2?.view.dispatch({ selection: { anchor: deep2.view.state.doc.length } });
						await realType('q');
						await frames(3);
						check('Own 71: scrolled on, past a seam, the open cell stays drawn where rows pin; a swipe moves the table and not the cell; what\'s typed shows', !!deep2 && deep2Ink.every((each) => each > 20) && Math.abs(deepTop - pinOf(view)) <= 2 && big.sideways().scroll === bigSlid + 150 && Math.abs(deepAfter.left - deepBefore.left) <= 1 && deep2.view.state.doc.toString().endsWith('q') && shows(deep2.view.contentDOM), { ink: deep2Ink, top: deepTop, pin: pinOf(view), scroll: big.sideways().scroll, before: deepBefore?.left, after: deepAfter?.left, text: deep2?.view.state.doc.toString() });
						const bigSlidOpen = big.sideways().scroll;
						await leave();
						await frames(2);
						check('Own 71: closed, the table stays where it is sideways, and the strip is back over the table', big.sideways().scroll === bigSlidOpen && big.boxes[0]?.querySelector('.selectable-tables-strip')?.parentElement === big.boxes[0], { scroll: big.sideways().scroll, bigSlidOpen });
						for (let i = 0; i < 4 && view.state.doc.toString() !== bigText; i++) await key('z', { meta: true });
						await restore(view, bigText);
					});

					// 60 seeded random steps on both tables: keys, presses on real cells, pinned copies and the strip, the freeze
					// commands, Undo and Redo, typing, scrolling and swipes. After each, nothing crashed and the drawing, the copies
					// and the strip included, matches the text.
					await part(async () => {
						let seed = 92;
						const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
						const pick = (list) => list[Math.floor(random() * list.length)];
						let bad = null;
						const log = [];
						for (const [note, steps] of [['Frozen tables', 30], ['Frozen table 2000 by 12', 30]]) {
							view = await open(note);
							await sleep(note === 'Frozen tables' ? 400 : 800);
							const text = view.state.doc.toString();
							const table = () => (note === 'Frozen tables' ? named(view, 'Plants') : models(view)[0]);
							await selectAbove(view, table());
							await key('Enter');
							for (let step = 0; step < steps && !bad; step++) {
								const roll = random();
								let what;
								const t = table();
								if (roll < 0.35) {
									const k = pick(['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Tab', 'Enter', 'Escape', 'Home', 'End', 'PageDown', 'PageUp']);
									what = k;
									await key(k, { shift: k === 'Tab' && random() < 0.3 });
								} else if (roll < 0.55) {
									const kind = pick(['rail', 'strip', 'corner', 'real']);
									const box = t.boxes.find((b) => b.isConnected && b.getBoundingClientRect().top <= paneOf(view).bottom && b.getBoundingClientRect().bottom > paneOf(view).top);
									const sel = { rail: '.selectable-tables-copy-table td, .selectable-tables-copy-table th', strip: '.selectable-tables-strip td', corner: '.selectable-tables-corner th, .selectable-tables-corner td', real: ':scope > .table-wrapper > table td' }[kind];
									// A long table's copy of the frozen rows and its corner are in its one header, outside its blocks.
									const within = kind === 'rail' || kind === 'corner' ? (t.pins.headDom ?? box) : box;
									const cells = within ? Array.from(within.querySelectorAll(sel)).filter((el) => shows(el)) : [];
									what = `press ${kind}`;
									if (cells.length) await pointAt(middle(pick(cells), 8));
								} else if (roll < 0.65) {
									const c = pick(['freeze-rows', 'freeze-columns', 'freeze-rows-and-columns', 'unfreeze-table']);
									what = c;
									app.commands.executeCommandById(`selectable-tables:${c}`);
									await settle();
								} else if (roll < 0.75) {
									what = random() < 0.6 ? 'undo' : 'redo';
									await key('z', { meta: true, shift: what === 'redo' });
								} else if (roll < 0.85) {
									what = 'type';
									if (oc(view)) await realType('ab');
									else await key('Enter');
								} else if (roll < 0.93) {
									what = 'scroll';
									view.scrollDOM.scrollTop += (random() - 0.4) * 1500;
									await sleep(200);
								} else {
									what = 'swipe';
									t.slideBy((random() - 0.4) * 400);
									await sleep(150);
								}
								await sleep(150);
								await frames(3);
								const s = steady(view);
								log.push(what);
								if (!steadyOk(s)) bad = { note, step, what, steady: s, last: log.slice(-6) };
							}
							await leave();
							await leave();
							await restore(view, text);
						}
						check('Own 73: after each of 60 seeded random keys, presses on pinned cells and the strip, freezes, Undo, Redo, typing, scrolls and swipes, nothing crashed and the drawing matches the text, copies included', !bad, bad);
					});
					}

					// --- Where the plugin's frozen table still differed from Obsidian's frozen table (STA-106), each case run with
					// the switch off first, as the bar, then on. Run alone with window.__checkCellsOnly,
					// __checkFrozenCellsOnly and __checkCornersOnly all true.
					{
						// Read before the first part, since later parts put them back.
						const themeBefore = app.customCss.theme;
						const config = app.vault.config;
						const hadNative = Object.hasOwn(config, 'nativeMenus');
						const nativeBefore = config.nativeMenus;
						const darkBefore = document.body.classList.contains('theme-dark');
						const both = async (run) => {
							const out = {};
							for (const on of [false, true]) {
								preview.use(on);
								await sleep(700);
								out[on ? 'own' : 'off'] = await run(on);
							}
							preview.use(true);
							await sleep(400);
							return out;
						};
						const realCell = (v, first, column) => Array.from(v.contentDOM.querySelectorAll('td')).find((td) => td.parentElement.cells[0]?.textContent.trim() === first && td.cellIndex === column && !td.closest('.selectable-tables-strip, .selectable-tables-rail'));
						const headerLine = (v) => v.state.doc.lineAt(v.state.doc.toString().search(/^\| (<!-- table:|%%freeze)/m)).number;
						const atLine = async (v, line, y = 'start', yMargin = 5) => {
							v.dispatch({ effects: v.constructor.scrollIntoView(v.state.doc.line(line).from, { y, yMargin }) });
							await sleep(600);
							await frames(3);
						};
						// The table it's in, by its block, with the switch on.
						const modelOf = (v, el) => models(v).find((model) => model.boxes.some((box) => box.contains(el)));
						const opened = (v, on) => {
							const editor = v.contentDOM.querySelector('.cm-table-widget .cm-editor');
							const cell = editor?.closest('td, th');
							if (!cell) return null;
							if (on) return oc(v)?.cell ?? null;
							return { row: cell.parentElement.rowIndex, column: cell.cellIndex };
						};
						// 2. A press where pinned cells meet, under Baseline, whose header cells are rounded: in a corner's gap it opens
						// the header cell sliding under it, as Obsidian's table does, and the note stays; a press on a frozen column's
						// cell under the header still opens it.
						// A theme loads in its own time, and one set right after another may not stick: each is set till it reads back.
						const useTheme = async (name) => {
							for (let i = 0; i < 10; i++) {
								if (app.customCss.theme !== name) app.customCss.setTheme(name);
								await sleep(i ? 600 : 1500);
								if (app.customCss.theme === name) break;
							}
						};

						// 1. ←, →, Tab and ↑ to a pinned cell of the 2,000-row table, scrolled one and three screens past its end: the
						// note comes back up to show it where Obsidian's table draws it, at the table's end, or for ↑ at its top.
						await part(async () => {
							const pastEnd = await both(async () => {
								const v = await open('Frozen table 2000 by 12');
								await sleep(800);
								const hl = headerLine(v);
								let last = hl;
								while (last < v.state.doc.lines && v.state.doc.line(last + 1).text.startsWith('|')) last++;
								const seen = [];
								for (const screens of [1, 3]) {
									for (const k of ['ArrowRight', 'Tab', 'ArrowLeft', 'ArrowUp']) {
										v.dispatch({ selection: { anchor: v.state.doc.line(hl - 2).from } });
										await atLine(v, hl, 'start', 100);
										const cell = realCell(v, 'Row 1', 2);
										if (!cell) {
											seen.push({ k, screens, missing: true });
											continue;
										}
										await pointAt(middle(cell, 8));
										await key('Escape');
										const sc = v.scrollDOM;
										const offset = v.documentTop - sc.getBoundingClientRect().top - sc.clientTop + sc.scrollTop;
										sc.scrollTop = v.lineBlockAt(v.state.doc.line(last).to).bottom + offset + (screens - 1) * sc.clientHeight + 5;
										await sleep(600);
										await frames(4);
										const before = sc.scrollTop;
										await key(k);
										await sleep(300);
										await frames(4);
										// In the note's scroller: the pinned rows' copy is in the table's one header, beside the note's text.
										const shown = Array.from(v.scrollDOM.querySelectorAll('.selectable-tables-cell')).find((el) => shows(el));
										seen.push({ k, screens, scrolled: Math.round(sc.scrollTop - before), shows: !!shown, top: shown ? Math.round(shown.getBoundingClientRect().top - paneOf(v).top) : null, band: Math.round(pinOf(v) - paneOf(v).top), text: shown?.textContent.trim().slice(0, 14) });
										await leave();
									}
								}
								return seen;
							});
							// ↑ into the header takes the table back to its top, with the header where rows pin, a grip's height below the
							// pane's top. Obsidian's own frozen table, which this compared against before the relaunch, no longer pins, so
							// the other keys are checked for bringing the cell into view, the note moving back up to it.
							const shownBack = pastEnd.own.every((seen) => {
								if (seen.k === 'ArrowUp') return seen.shows && Math.abs(seen.top - seen.band) <= 3 && seen.scrolled < -50000;
								return seen.shows && seen.scrolled < 0;
							});
							check('Own 87: ←, →, Tab and ↑ to a pinned cell of the 2,000-row table, scrolled one and three screens past its end, bring it into view, and ↑ to the header at the table\'s top', shownBack, pastEnd);
							await useTheme('Baseline');
						});
						await part(async () => {
							const corners = await both(async (on) => {
								const v = await open('Frozen tables');
								await sleep(400);
								const doc = v.state.doc.toString();
								const line = v.state.doc.lineAt(doc.indexOf('\n|', doc.indexOf('## Tools')) + 1).number;
								v.dispatch({ selection: { anchor: v.state.doc.line(line - 2).from } });
								await atLine(v, line + 10);
								const widget = Array.from(v.contentDOM.querySelectorAll('.cm-table-widget')).find((w) => w.querySelector('th')?.textContent.includes('Name') && w.textContent.includes('Tool 1'));
								const model = on ? modelOf(v, widget) : null;
								if (on) model?.slideBy(300);
								else if (widget) widget.scrollLeft = 300;
								await sleep(400);
								await frames(4);
								const name = on ? model?.boxes[0].querySelector('.selectable-tables-strip thead th') : widget?.querySelector('thead th');
								if (!name) return { missing: true };
								const r = name.getBoundingClientRect();
								const result = {};
								for (const [what, point] of [['corner', { x: Math.floor(r.right) - 1, y: Math.floor(r.bottom) - 1 }], ['column', { x: Math.round(r.left + r.width / 2), y: Math.round(r.bottom + 30) }]]) {
									const before = v.scrollDOM.scrollTop;
									await pointAt(point);
									await sleep(300);
									result[what] = { cell: opened(v, on), scrolled: Math.round(v.scrollDOM.scrollTop - before) };
									await leave();
								}
								return result;
							});
							await useTheme(themeBefore);
							const same = (a, b) => !!a && !!b && a.row === b.row && a.column === b.column;
							// Obsidian's own table, which this compared against before the relaunch, no longer pins, so its result isn't a reference.
							check('Own 88: under Baseline, a press in the gap at a pinned header cell\'s rounded corner opens the header cell under it, with the note still', !!corners.own.corner?.cell && corners.own.corner.cell.row === 0 && corners.own.corner.cell.column >= 2 && corners.own.corner.scrolled === 0, corners);
							check('Own 88: a press on a frozen column\'s cell below the pinned header still opens that cell', corners.own.column?.cell?.row >= 1 && corners.own.column?.cell?.column === 0, corners);
						});

						// 3. A right-click on a link in a cell: one menu, its items and their order as with the switch off. Obsidian
						// draws its own menus for the check.
						await part(async () => {
							const menus = () => Array.from(document.querySelectorAll('.menu'));
							const items = () => Array.from(menus().pop()?.querySelectorAll('.menu-item, .menu-separator') ?? []).map((item) => (item.classList.contains('menu-separator') ? '-' : `${item.querySelector('.menu-item-title')?.textContent}${item.dataset.section ? ` [${item.dataset.section}]` : ''}`)).join(', ');
							const closeMenu = async () => {
								menus().pop()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
								await sleep(250);
							};
							let linkMenus;
							try {
								config.nativeMenus = false;
								app.updateUseNativeMenu();
								linkMenus = await both(async (on) => {
									const v = await open('Frozen table 2000 by 12');
									await sleep(800);
									const hl = headerLine(v);
									const shown = {};
									const rightClick = async (what, find) => {
										let link = find()[0];
										if (!link) {
											shown[what] = 'no link';
											return;
										}
										// Into view sideways, as a hand would scroll it, till it shows: past the table's box it's clipped.
										for (let i = 0; i < 12 && !find().some((a) => shows(a)); i++) {
											const at = find()[0];
											if (on) modelOf(v, at)?.slideBy(150);
											else if (at) at.closest('.cm-table-widget').scrollLeft += 150;
											await sleep(250);
											await frames(2);
										}
										const found = find();
										link = found.find((a) => shows(a));
										if (!link) {
											const over = found[0] && document.elementFromPoint(middle(found[0]).x, middle(found[0]).y);
											shown[what] = `not shown, under ${over?.tagName}.${over?.className}`;
											return;
										}
										await pointAt(middle(link), 'right');
										await sleep(500);
										shown[what] = { menus: menus().length, items: items() };
										await closeMenu();
										await leave();
									};
									const pane = () => paneOf(v);
									// In the note's scroller: a long table's pinned rows are in its one header, beside the note's text.
									const links = (text, first) => Array.from(v.scrollDOM.querySelectorAll('a')).filter((a) => {
										const r = a.getBoundingClientRect();
										return a.textContent.includes(text) && a.closest('tr')?.cells[0]?.textContent.trim() === first && r.width > 0 && r.top >= pane().top && r.bottom <= pane().bottom;
									});
									v.dispatch({ selection: { anchor: v.state.doc.line(hl - 2).from } });
									await atLine(v, hl, 'start', 100);
									await rightClick('web link', () => links('RiverCopperPebble', 'Row 2').filter((a) => a.classList.contains('external-link')));
									await atLine(v, hl, 'start', 100);
									await rightClick('note link', () => links('Table 50 by 8', 'Row 3'));
									await atLine(v, hl + 2 + 600);
									await rightClick('note link where it\'s pinned', () => links('Table 50 by 8', 'Row 1'));
									// A header cell right-clicked while another header cell is open, which closing draws anew.
									const f = await open('Frozen tables');
									await sleep(400);
									const headerAt = f.state.doc.lineAt(f.state.doc.toString().indexOf('\n|', f.state.doc.toString().indexOf('## Plants')) + 1).number;
									f.dispatch({ selection: { anchor: f.state.doc.line(headerAt - 2).from } });
									f.dispatch({ effects: f.constructor.scrollIntoView(f.state.doc.line(headerAt).from, { y: 'start', yMargin: 100 }) });
									await sleep(600);
									await frames(3);
									const head = (text) => Array.from(f.contentDOM.querySelectorAll('th')).find((th) => th.textContent.trim() === text && !th.closest('.selectable-tables-strip, .selectable-tables-rail') && shows(th));
									const bedCell = head('Bed');
									if (bedCell) await pointAt(middle(bedCell, 8));
									await sleep(300);
									const openBefore = !!f.contentDOM.querySelector('.cm-table-widget .cm-editor');
									const sown = head('Sown');
									if (openBefore && sown) {
										await pointAt(middle(sown, 8), 'right');
										await sleep(500);
										shown['header cell, another open'] = { menus: menus().length, items: items() };
										await closeMenu();
									} else shown['header cell, another open'] = `open ${openBefore}, Sown ${!!sown}`;
									await leave();
									return shown;
								});
							} finally {
								if (hadNative) config.nativeMenus = nativeBefore;
								else delete config.nativeMenus;
								app.updateUseNativeMenu();
							}
							// With the switch off, Obsidian draws its own table, which has no freeze items since the relaunch: the plugin's
							// table adds them as a section of their own at the menu's end (Own 70), after the same items as Obsidian's. A
							// selected cell's menu also has Cut, Copy, Paste and Format (BMT-202), and a link's has the plugin's Copy in
							// place of Obsidian's, so each item shows once (BMT-211).
							const FREEZE_SECTION = ', -, Freeze rows up to here [selectable-tables-freeze], Freeze columns up to here [selectable-tables-freeze], Freeze rows and columns up to here [selectable-tables-freeze], Unfreeze table [selectable-tables-freeze]';
							// A menu's items apart from those the plugin adds for a selected cell, and Obsidian's without its Copy, which
							// takes the separator of a section left empty with it.
							const without = (list, drop) => {
								const kept = list.split(', ').filter((item) => !drop.includes(item));
								return kept.filter((item, i) => item !== '-' || (i > 0 && kept[i - 1] !== '-' && i < kept.length - 1)).join(', ');
							};
							const withoutSelection = (list) => without(list, ['Cut [clipboard]', 'Copy [clipboard]', 'Paste [clipboard]', 'Format [selection]']);
							const withoutCopy = (list) => without(list, ['Copy [clipboard]']);
							const once = (list) => {
								const named = list.split(', ').filter((item) => item !== '-');
								return new Set(named).size === named.length;
							};
							const menuMatches = ['web link', 'note link', 'header cell, another open'].every((what) => linkMenus.own[what]?.menus === 1 && linkMenus.off[what]?.menus === 1 && withoutSelection(linkMenus.own[what].items) === withoutCopy(linkMenus.off[what].items) + FREEZE_SECTION && linkMenus.own[what].items.includes('Cut [clipboard], Copy [clipboard], Paste [clipboard]') && once(linkMenus.own[what].items));
							// A long table's pinned rows are in its one header, beside the note's text, where Obsidian's editor makes no menu:
							// the plugin makes it there, with the table's items, then the link's own, then the freeze items (BMT-170). Their
							// order isn't the editor's, and the editor's Copy isn't among them; BMT-175 holds what's left for links there.
							const pinnedMenu = linkMenus.own['note link where it\'s pinned'];
							const pinnedMatches = pinnedMenu?.menus === 1 && ['Row [table]', 'Open in new tab [open]', 'Rename... [action]', 'Reveal file in navigation'].every((item) => pinnedMenu.items.includes(item)) && pinnedMenu.items.endsWith(FREEZE_SECTION);
							check('Own 89: a right-click on a web link, a link to a note, and a header cell while another is open shows one menu with each item once: the same items, in the same order, as with the switch off, with Cut, Copy, Paste and Format for the cell and the plugin\'s Copy in place of a link\'s, then the freeze items in their own section; on a link in the pinned header deep down, one menu with the table\'s items, the link\'s own and the freeze items', menuMatches && pinnedMatches, linkMenus);

							// 4. A row put in under the header and taken out again, as Sync writes the file and as a second pane edits the
							// note, while a cell of Row 1, pinned, is open: the cell stays open in Row 1 with its caret, typing goes there,
							// and what pins follows the text, deep down too. With the switch off, Obsidian's table closes the cell.
							const bigFile = app.vault.getAbstractFileByPath('Frozen table 2000 by 12.md');
							const bigOnDisk = await app.vault.read(bigFile);
							const columnsOf = bigOnDisk.split('\n').find((l) => /^\| (<!-- table:|%%freeze)/.test(l)).split('|').length - 2;
							const newRow = `| New row | ${Array(columnsOf - 1).fill('x').join(' | ')} |`;
							const syncs = {};
							// The note is set up and put back through its editor: a file written while the editor holds other text can be
							// saved over by the editor.
							const setText = async (v, text) => {
								await restore(v, text);
								for (let i = 0; i < 20 && (await app.vault.read(bigFile)) !== text; i++) await sleep(200);
							};
							const threeRows = bigOnDisk.replace(/freeze 2 1%%|freeze 2 rows/, (two) => two.replace('2', '3'));
							try {
								preview.use(false);
								await sleep(700);
								let v = await open('Frozen table 2000 by 12');
								await sleep(800);
								await setText(v, threeRows);
								let hl = headerLine(v);
								await atLine(v, hl, 'start', 100);
								await pointAt(middle(realCell(v, 'Row 1', 2), 8));
								let lines = v.state.doc.toString().split('\n');
								lines.splice(hl + 1, 0, newRow);
								await app.vault.modify(bigFile, lines.join('\n'));
								await sleep(900);
								syncs.off = { open: !!opened(v, false) };
								await leave();
								await setText(v, threeRows);
								preview.use(true);
								await sleep(900);
								v = await open('Frozen table 2000 by 12');
								await sleep(800);
								hl = headerLine(v);
								syncs.start = v.state.doc.toString() === threeRows;
								const look = async (tag) => {
									await sleep(200);
									await frames(4);
									const model = models(v).find((each) => each.blockCount > 1);
									const editor = v.contentDOM.querySelector('.cm-table-widget .cm-editor');
									const row = editor?.closest('tr');
									const pane = paneOf(v).top;
									const hidden = [];
									const copies = [];
									for (const tr of model?.pins.headDom?.querySelectorAll('.selectable-tables-rail .selectable-tables-copy-table tr') ?? []) {
										const first = tr.cells[0]?.textContent.trim();
										if (first) (tr.classList.contains('selectable-tables-hidden-copy') ? hidden : copies).push(first);
									}
									const cell = editor?.closest('td, th');
									syncs[tag] = {
										open: !!editor,
										row: row?.cells[0]?.textContent.trim(),
										focus: !!editor && editor.contains(document.activeElement),
										cell: oc(v)?.cell,
										rowOfOpen: model?.rowOfOpen(),
										pins: model?.pins.opened?.cell,
										carried: model?.pins.carrying?.cells[0]?.textContent.trim() ?? null,
										hidden: hidden.join(),
										copies: copies.join(),
										shows: !!cell && shows(cell),
										ink: cell && shows(cell) ? await inked(cell) : 0,
										steady: steady(v),
									};
								};
								await atLine(v, hl, 'start', 100);
								await pointAt(middle(realCell(v, 'Row 1', 2), 8));
								await atLine(v, hl + 2 + 600);
								await look('deep, open');
								lines = v.state.doc.toString().split('\n');
								lines.splice(hl + 1, 0, newRow);
								await app.vault.modify(bigFile, lines.join('\n'));
								await sleep(900);
								await look('row put in, as Sync');
								await realType('q');
								syncs.typed = v.state.doc.toString().split('\n').find((l) => l.startsWith('| Row 1 '))?.includes('q');
								v.scrollDOM.scrollTop += v.scrollDOM.clientHeight;
								await sleep(400);
								v.scrollDOM.scrollTop -= v.scrollDOM.clientHeight;
								await look('scrolled a screen and back');
								await app.vault.modify(bigFile, v.state.doc.toString().split('\n').filter((l) => !l.startsWith('| New row ')).join('\n'));
								await sleep(900);
								await look('row taken out, as Sync');
								// A second pane on the note puts the row in again.
								const leaf = app.workspace.getLeaf('split');
								await leaf.openFile(bigFile, { state: { mode: 'source', source: true } });
								await sleep(600);
								const other = leaf.view.editor.cm;
								other.dispatch({ changes: { from: other.state.doc.line(hl + 2).from, insert: `${newRow}\n` } });
								await sleep(900);
								await look('row put in, from a second pane');
								leaf.detach();
								await sleep(300);
								await leave();
							} finally {
								preview.use(true);
								const v = await open('Frozen table 2000 by 12');
								await sleep(600);
								await setText(v, bigOnDisk);
							}
							const followed = (tag, row, keys = true) => {
								const s = syncs[tag];
								return !!s && s.open && s.row === 'Row 1' && (s.focus || !keys) && s.cell?.row === row && s.rowOfOpen === row && s.pins?.row === row && s.carried === 'Row 1' && s.hidden === 'Row 1' && s.shows && s.ink > 0 && steadyOk(s.steady);
							};
							check('Own 90: with the switch on, the cell stays open in Row 1 with the keyboard, typing goes into Row 1, and what pins follows it, deep down, as Sync puts a row in and takes it out and a second pane puts it in', syncs.start && followed('deep, open', 1) && followed('row put in, as Sync', 2) && syncs.typed && followed('scrolled a screen and back', 2) && followed('row taken out, as Sync', 1) && followed('row put in, from a second pane', 2, false), syncs);
						});

						// 5. 20 switches between light and dark, and a theme and back, with a frozen column's cell open and the table
						// moved sideways: in no frame does the open cell move sideways or what pins go. Sampled after layout, before
						// each frame is painted.
						await part(async () => {
							const looks = { frames: 0, moved: 0, unpinned: 0 };
							{
								const v = await open('Frozen tables');
								await sleep(400);
								const doc = v.state.doc.toString();
								const line = v.state.doc.lineAt(doc.indexOf('\n|', doc.indexOf('## Tools')) + 1).number;
								v.dispatch({ selection: { anchor: v.state.doc.line(line - 2).from } });
								await atLine(v, line, 'start', 60);
								const model = named(v, 'Tools');
								model.slideBy(250);
								await sleep(400);
								await frames(3);
								const bed = Array.from(v.contentDOM.querySelectorAll('td')).find((td) => td.parentElement.cells[0]?.textContent.trim() === 'Tool 3' && td.cellIndex === 1 && shows(td));
								if (bed) await pointAt(middle(bed, 8));
								await sleep(300);
								const editor = () => v.contentDOM.querySelector('.cm-table-widget .cm-editor');
								const base = editor()?.getBoundingClientRect().left;
								const probe = document.body.createDiv();
								probe.style.cssText = 'position: fixed; left: 0; top: 0; width: 1px; height: 1px; opacity: 0; pointer-events: none';
								let sampling = true;
								let toggling = true;
								const observer = new ResizeObserver(() => {
									if (!sampling) return;
									looks.frames++;
									const left = editor()?.getBoundingClientRect().left;
									if (toggling && (left === undefined || Math.abs(left - base) > 2)) looks.moved++;
									if (!model.boxes.filter((box) => box.isConnected).every((box) => box.classList.contains('selectable-tables-pins'))) looks.unpinned++;
								});
								observer.observe(probe);
								let flip = false;
								const tick = () => {
									if (!sampling) return;
									flip = !flip;
									probe.style.width = flip ? '2px' : '1px';
									requestAnimationFrame(tick);
								};
								requestAnimationFrame(tick);
								for (let i = 0; i < 20; i++) {
									app.commands.executeCommandById('theme:toggle-light-dark');
									await sleep(350);
								}
								// A theme moves the table with its own layout, Minimal's line width say: only the pins are watched there, and
								// the cell is back in its place once the theme is.
								toggling = false;
								for (const theme of ['Minimal', themeBefore]) await useTheme(theme);
								looks.back = Math.abs((editor()?.getBoundingClientRect().left ?? -1e9) - base) <= 2;
								sampling = false;
								observer.disconnect();
								probe.remove();
								looks.open = !!editor() && base !== undefined;
								await leave();
								if (document.body.classList.contains('theme-dark') !== darkBefore) app.commands.executeCommandById('theme:toggle-light-dark');
								await sleep(400);
								await useTheme(themeBefore);
							}
							check('Own 91: the theme and light or dark are put back as they were', app.customCss.theme === themeBefore && document.body.classList.contains('theme-dark') === darkBefore, { theme: app.customCss.theme, themeBefore, dark: document.body.classList.contains('theme-dark'), darkBefore });
							check('Own 91: through 20 switches between light and dark, a frozen column\'s open cell never moves sideways, and through those and a theme and back what pins never goes, in any frame', looks.open && looks.back && looks.frames > 200 && looks.moved === 0 && looks.unpinned === 0, looks);
						});
					}
					view = await open('Watering schedule');
					await sleep(300);
					for (const name of touched) {
						const file = app.vault.getAbstractFileByPath(`${name}.md`);
						if ((await app.vault.read(file)) !== onDiskBefore[name]) await app.vault.modify(file, onDiskBefore[name]);
					}
					preview.use(false);
					await sleep(300);
				}
				if (!window.__checkCellsOnly || window.__checkEditsOnly) {
					// --- Editing rows and columns of the plugin's table (STA-97): the right-click menu's Row, Column and Sort items,
					// the table commands, and Tab and Enter adding a row, each against Obsidian's own table with the switch off. Real
					// keys and presses through the window's debugger. Run alone with window.__checkCellsOnly and
					// __checkEditsOnly all true.
					preview.use(true);
					await sleep(400);
					const codes = { Escape: 27, Enter: 13, Tab: 9, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Backspace: 8, Home: 36, End: 35, PageUp: 33, PageDown: 34 };
					const key = async (name, { alt, ctrl, meta, shift, repeat } = {}) => {
						const modifiers = (alt ? 1 : 0) | (ctrl ? 2 : 0) | (meta ? 4 : 0) | (shift ? 8 : 0);
						const code = codes[name] ?? name.toUpperCase().charCodeAt(0);
						const text = name.length === 1 && !(modifiers & 6) ? name : '';
						const event = { key: name, code: name.length === 1 ? `Key${name.toUpperCase()}` : name, windowsVirtualKeyCode: code, modifiers, autoRepeat: !!repeat, unmodifiedText: macChar(name), text };
						await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: text ? 'keyDown' : 'rawKeyDown' });
						await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
						await settle();
					};
					const pointAt = async ({ x, y }, button = 'left') => {
						await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
						await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: 1 });
						await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: 1 });
						await sleep(350);
					};
					const hover = async ({ x, y }) => {
						await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
						await sleep(450);
					};
					const middle = (el, dx = null) => {
						const r = el.getBoundingClientRect();
						return { x: dx === null ? r.left + r.width / 2 : dx < 0 ? r.right + dx : r.left + dx, y: r.top + r.height / 2 };
					};
					const oc = (view) => preview.openCell(view);
					// A row's cells, without their padding: `\|` is a pipe in a cell's text.
					const rowCells = (line) => {
						const cells = [];
						let cell = '';
						const text = line.trim().replace(/^\|/, '');
						for (let i = 0; i < text.length; i++) {
							if (text[i] === '\\') cell += text[i] + (text[++i] ?? '');
							else if (text[i] === '|') {
								cells.push(cell.trim());
								cell = '';
							} else cell += text[i];
						}
						if (cell.trim()) cells.push(cell.trim());
						return cells;
					};
					const openAtNow = (view) => (oc(view) ? `${oc(view).cell.row},${oc(view).cell.column}` : null);
					const tableAt = (view, heading) => {
						const at = heading ? view.state.doc.toString().indexOf(`## ${heading}`) : 0;
						return models(view).find((model) => model.from > at);
					};
					// The drawn cell of a table, the plugin's or Obsidian's, by its row and column, the header being row 0.
					const cellOf = (view, on, heading, row, column) => {
						if (on) return tableAt(view, heading)?.cellElement({ row, column }) ?? null;
						const at = heading ? view.state.doc.toString().indexOf(`## ${heading}`) : 0;
						const widget = Array.from(view.contentDOM.querySelectorAll(':scope > .cm-table-widget')).find((el) => view.posAtDOM(el) > at);
						return widget?.querySelector('table')?.rows[row]?.cells[column] ?? null;
					};
					const scrollTo = async (view, heading) => {
						const at = heading ? view.state.doc.toString().indexOf(`## ${heading}`) : 0;
						view.dispatch({ effects: view.constructor.scrollIntoView(at, { y: 'start' }) });
						await sleep(400);
						await frames(3);
					};
					// Opens a cell with a press at its start, the plugin's or Obsidian's.
					const openCellAt = async (view, on, heading, row, column) => {
						const td = cellOf(view, on, heading, row, column);
						if (!td) return false;
						await pointAt(middle(td, 6));
						await sleep(200);
						return on ? openAtNow(view) === `${row},${column}` : !!view.contentDOM.querySelector('.cm-table-widget.has-focus');
					};
					// Where a right-click reaches an open cell's own menu: its text. Obsidian's open cell offers no table items in its
					// padding (STA-61), so the checks press its text.
					const menuAt = (view, on, heading, row, column) => {
						const td = cellOf(view, on, heading, row, column);
						const line = td?.querySelector('.cm-editor .cm-line');
						return middle(line ?? td, 4);
					};
					const leaveAll = async (view) => {
						await key('Escape');
						await key('Escape');
						await key('Escape');
						view.dispatch({ selection: { anchor: 0 } });
						await sleep(150);
					};
					const config = app.vault.config;
					const hadNative = Object.hasOwn(config, 'nativeMenus');
					const nativeBefore = config.nativeMenus;
					const menusShown = () => Array.from(document.querySelectorAll('.menu'));
					const titlesOf = (menu) => Array.from(menu?.querySelectorAll(':scope > .menu-scroll > .menu-group > .menu-item, :scope > .menu-scroll > .menu-item') ?? []).map((item) => item.querySelector('.menu-item-title')?.textContent ?? '');
					const closeMenus = async () => {
						for (let i = 0; i < 3 && menusShown().length; i++) {
							menusShown().pop()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
							await sleep(200);
						}
					};
					const itemIn = (menu, title) => Array.from(menu?.querySelectorAll('.menu-item') ?? []).find((el) => el.querySelector('.menu-item-title')?.textContent === title) ?? null;
					// Shows an item's submenu by hovering it. The first one in a new window can stay shut, so then it's left and hovered again.
					const openSubmenu = async (item) => {
						await hover(middle(item, 10));
						for (let i = 0; i < 3 && menusShown().length < 2; i++) {
							await hover({ x: 5, y: 5 });
							await hover(middle(item, 10));
						}
					};
					// The menu shown now, its Row and Column submenus' items too, read by hovering them.
					const readMenu = async () => {
						const top = menusShown()[0];
						const read = { top: titlesOf(top) };
						for (const title of ['Row', 'Column']) {
							const item = itemIn(top, title);
							if (!item) continue;
							await openSubmenu(item);
							read[title] = menusShown().length > 1 ? titlesOf(menusShown().pop()) : [];
						}
						return read;
					};
					// Picks an item of the menu shown, under Row or Column when it's one of theirs.
					const pick = async (under, title) => {
						const top = menusShown()[0];
						let menu = top;
						if (under) {
							const parent = itemIn(top, under);
							if (!parent) return false;
							await openSubmenu(parent);
							menu = menusShown().length > 1 ? menusShown().pop() : null;
						}
						const item = itemIn(menu, title);
						if (!item) {
							await closeMenus();
							return false;
						}
						await pointAt(middle(item, 10));
						await sleep(400);
						await frames(3);
						return true;
					};
					const touched = ['Two report tables', 'Table controls', 'Frozen tables', 'Table 2000 by 12'];
					const onDiskBefore = {};
					for (const name of touched) onDiskBefore[name] = await app.vault.read(app.vault.getAbstractFileByPath(`${name}.md`));
					let view;
					try {
						config.nativeMenus = false;
						app.updateUseNativeMenu();

						// The menu: on a cell that isn't open, over an open cell's text, and in an open cell's empty space below its
						// text, against Obsidian's own table's menus with the switch off.
						const menusFor = async (on) => {
							preview.use(on);
							await sleep(400);
							view = await open('Two report tables');
							await sleep(300);
							const read = {};
							await pointAt(middle(cellOf(view, on, null, 2, 0)), 'right');
							read.selected = on ? tableAt(view, null)?.cell ?? null : undefined;
							read.closed = await readMenu();
							await closeMenus();
							await openCellAt(view, on, null, 1, 0);
							const editor = view.contentDOM.querySelector('.cm-table-widget.has-focus .cm-content') ?? oc(view)?.view.contentDOM;
							if (editor) await pointAt(middle(editor.querySelector('.cm-line') ?? editor, 4), 'right');
							read.open = await readMenu();
							await closeMenus();
							await leaveAll(view);
							return read;
						};
						const tableTop = ['Row', 'Column', 'Sort by column (A to Z)', 'Sort by column (Z to A)', 'Freeze rows up to here', 'Freeze columns up to here', 'Freeze rows and columns up to here'];
						await part(async () => {
							const offMenus = await menusFor(false);
							const onMenus = await menusFor(true);
							// A selected cell's menu starts with a range's Cut, Copy, Paste and Format (BMT-202), where Obsidian's own table
							// has only Row, Column and the sorts on a cell it isn't editing.
							const selectionTop = ['Cut', 'Copy', 'Paste', 'Format'];
							check('Own 74: a right-click on a cell that isn\'t open shows Cut, Copy, Paste and Format, then Row, Column and the two sorts, as Obsidian\'s own table does, then the freeze items', onMenus.closed.top.join() === [...selectionTop, ...tableTop].join() && offMenus.closed.top.join() === tableTop.slice(0, 4).join(), { on: onMenus.closed.top, off: offMenus.closed.top });
							check('Own 74: the right-clicked cell is selected as its menu shows', onMenus.selected?.row === 2 && onMenus.selected?.column === 0, onMenus.selected);
							const columnOn = onMenus.closed.Column ?? [];
							check('Own 74: its Row and Column submenus hold Obsidian\'s items, worded and ordered as in Obsidian\'s, with Reset column alignment under Align right', JSON.stringify([onMenus.closed.Row, resetAside(columnOn, offMenus.closed.Column ?? [])]) === JSON.stringify([offMenus.closed.Row, offMenus.closed.Column]) && onMenus.closed.Row?.length === 6 && columnOn.length === 10 && columnOn.at(-1) === 'Make a select list…' && columnOn[columnOn.indexOf('Align right') + 1] === RESET, { on: [onMenus.closed.Row, onMenus.closed.Column], off: [offMenus.closed.Row, offMenus.closed.Column] });
							// Obsidian's open cell puts the freeze items, from editor-menu, before its own table items; the plugin's cell puts
							// the table items first, then the freeze items, as on a cell that isn't open.
							const textItems = (titles) => titles.filter((title) => !tableTop.includes(title));
							const tableItemsOf = (titles) => titles.filter((title) => ['Row', 'Column', 'Sort by column (A to Z)', 'Sort by column (Z to A)'].includes(title));
							check('Own 74: over an open cell\'s text, the same text items come first as in Obsidian\'s open cell, then the table items and the freeze items', textItems(onMenus.open.top).length > 0 && textItems(onMenus.open.top).join() === textItems(offMenus.open.top).join() && onMenus.open.top.slice(onMenus.open.top.indexOf('Row')).join() === tableTop.join() && tableItemsOf(offMenus.open.top).join() === tableItemsOf(tableTop).join() && JSON.stringify(onMenus.open.Row) === JSON.stringify(offMenus.open.Row), { on: onMenus.open.top, off: offMenus.open.top, rows: [onMenus.open.Row, offMenus.open.Row] });
						});

						// The empty space below a short cell's text in a tall row, open.
						await part(async () => {
							view = await open('Table controls');
							await sleep(300);
							await scrollTo(view, 'Seeds');
							await openCellAt(view, true, 'Seeds', 4, 0);
							const shortCell = tableAt(view, 'Seeds').cellElement({ row: 4, column: 0 });
							const below = shortCell.getBoundingClientRect();
							const textBottom = oc(view)?.view.contentDOM.getBoundingClientRect().bottom ?? below.top;
							await pointAt({ x: below.left + 12, y: Math.min(below.bottom - 4, textBottom + (below.bottom - textBottom) / 2) }, 'right');
							const empty = await readMenu();
							await closeMenus();
							check('Own 74: a right-click in an open cell\'s empty space below its text shows the table items and the freeze items', empty.top.join() === tableTop.join() && below.bottom - textBottom > 10, { top: empty.top, room: below.bottom - textBottom });
							await leaveAll(view);
						});

						// Every item, from an open cell in Seeds, against Obsidian's own: the note's text, and Undo and Redo.
						await part(async () => {
							const items = [
								['Row', 'Add row above'], ['Row', 'Add row below'], ['Row', 'Move row up'], ['Row', 'Move row down'], ['Row', 'Duplicate row'], ['Row', 'Delete row'],
								['Column', 'Add column to the left'], ['Column', 'Add column to the right'], ['Column', 'Move column left'], ['Column', 'Move column right'],
								['Column', 'Align left'], ['Column', 'Align center'], ['Column', 'Align right'], ['Column', 'Duplicate column'], ['Column', 'Delete column'],
								[null, 'Sort by column (A to Z)'], [null, 'Sort by column (Z to A)'],
							];
							const itemsRun = async (on, heading, row, column) => {
								preview.use(on);
								await sleep(400);
								view = await open('Table controls');
								await sleep(300);
								const text = view.state.doc.toString();
								const out = [];
								for (const [under, title] of items) {
									await scrollTo(view, heading);
									const opened = await openCellAt(view, on, heading, row, column);
									await pointAt(menuAt(view, on, heading, row, column), 'right');
									const picked = await pick(under, title);
									await sleep(300);
									// The cell opens again once its row is drawn: Undo is pressed once it has.
									for (let i = 0; on && i < 20 && !oc(view); i++) await sleep(100);
									const after = view.state.doc.toString();
									const where = on ? { open: openAtNow(view), selected: tableAt(view, heading)?.cell ?? null } : null;
									await key('z', { meta: true });
									await sleep(300);
									const undone = view.state.doc.toString();
									await key('z', { meta: true, shift: true });
									await sleep(300);
									const redone = view.state.doc.toString();
									const lines = (doc) => doc.slice(doc.indexOf('## Seeds')).split('\n').slice(4, 7).join(' / ');
									out.push({ title, opened, picked, after, undone: undone === text, redone: redone === after, where, seen: undone === text && redone === after ? null : { after: lines(after), undone: lines(undone), redone: lines(redone), was: lines(text), openAfterUndo: openAtNow(view) } });
									await leaveAll(view);
									await restore(view, text);
								}
								return { out, text };
							};
							const sorted = (text) => text.slice(text.indexOf('## Seeds')).split('\n').slice(6, 12).map((line) => line.split('|')[1].trim());
							const offItems = await itemsRun(false, 'Seeds', 2, 1);
							const onItems = await itemsRun(true, 'Seeds', 2, 1);
							// The two sorts on Seed too: names in mixed case, and bold ones.
							const allItems = items.splice(0, items.length, ...items.filter(([under]) => under === null));
							const offSeed = await itemsRun(false, 'Seeds', 0, 0);
							const onSeed = await itemsRun(true, 'Seeds', 0, 0);
							items.splice(0, items.length, ...allItems);
							check('Own 75: Sort A to Z and Z to A on Seed order the rows as Obsidian\'s own table does, apple beside Apricot and bold by its words', onSeed.out.length === 2 && onSeed.out.every((each, i) => each.after === offSeed.out[i]?.after && each.after !== onSeed.text), onSeed.out.map((each, i) => ({ title: each.title, on: sorted(each.after), off: sorted(offSeed.out[i]?.after ?? '') })));
							const differ = onItems.out.filter((each, i) => each.after !== offItems.out[i]?.after || each.after === onItems.text).map((each) => each.title);
							const seedsOf = (text) => text.slice(text.indexOf('## Seeds'), text.indexOf('A line between'));
							const firstDiffer = onItems.out.findIndex((each, i) => each.after !== offItems.out[i]?.after || each.after === onItems.text);
							check('Own 75: each Row, Column and Sort item, from an open cell, writes the same text as Obsidian\'s own table does', differ.length === 0 && onItems.out.every((each) => each.opened && each.picked), { differ, unpicked: onItems.out.filter((each) => !each.opened || !each.picked).map((each) => each.title), offUnpicked: offItems.out.filter((each) => !each.opened || !each.picked).map((each) => each.title), first: firstDiffer >= 0 ? { title: onItems.out[firstDiffer].title, on: seedsOf(onItems.out[firstDiffer].after), off: seedsOf(offItems.out[firstDiffer].after), was: seedsOf(onItems.text) } : null });
							check('Own 75: Undo takes each edit back alone, and Redo puts it back', onItems.out.every((each) => each.undone && each.redone), onItems.out.filter((each) => !each.undone || !each.redone).map((each) => ({ title: each.title, ...each.seen })));
							const ended = Object.fromEntries(onItems.out.map((each) => [each.title, each.where.open]));
							check('Own 76: after an item from an open cell, the new row\'s or column\'s cell opens, the moved cell opens in its place, and Delete opens the cell above or to the left', ended['Add row above'] === '2,1' && ended['Add row below'] === '3,1' && ended['Move row up'] === '1,1' && ended['Move row down'] === '3,1' && ended['Delete row'] === '1,1' && ended['Add column to the left'] === '2,1' && ended['Add column to the right'] === '2,2' && ended['Move column left'] === '2,0' && ended['Move column right'] === '2,2' && ended['Delete column'] === '2,0' && ended['Sort by column (A to Z)'] === '2,1', ended);
							const az = onItems.out.find((each) => each.title === 'Sort by column (A to Z)');
							check('Own 75: Sort orders Count as numbers, the header kept on top', sorted(az.after).join() === 'bean,apple,Apricot,Basil,**Carrot top**,**Pear**', sorted(az.after));
						});

						// The hand-spaced table: tidied on its first edit, as Obsidian's own table leaves it.
						await part(async () => {
							const handRun = async (on) => {
								preview.use(on);
								await sleep(400);
								view = await open('Table controls');
								await sleep(300);
								const text = view.state.doc.toString();
								await scrollTo(view, 'Spaced by hand');
								await openCellAt(view, on, 'Spaced by hand', 1, 0);
								await pointAt(menuAt(view, on, 'Spaced by hand', 1, 0), 'right');
								await pick('Row', 'Move row down');
								const after = view.state.doc.toString();
								await leaveAll(view);
								await restore(view, text);
								return after;
							};
							const handOff = await handRun(false);
							const handOn = await handRun(true);
							check('Own 77: a table spaced by hand comes out tidied on its first edit, as Obsidian\'s own table leaves it', handOn === handOff && handOn.includes('| Hoe  | South |'), { on: handOn.slice(handOn.indexOf('## Spaced')), off: handOff.slice(handOff.indexOf('## Spaced')) });

							// The commands, from a selected cell: Fern moves down, then right, and stays selected, with nothing open; with no
							// cell selected or open, no table command is offered, and Obsidian's own aren't either.
							preview.use(true);
							await sleep(400);
						});
						await part(async () => {
							view = await open('Two report tables');
							await sleep(300);
							const reportText = view.state.doc.toString();
							const firstTable = models(view)[0];
							const above = view.state.doc.line(view.state.doc.lineAt(firstTable.from).number - 1);
							view.dispatch({ selection: { anchor: above.to }, scrollIntoView: true });
							view.focus();
							await sleep(250);
							await key('ArrowRight');
							await key('Enter');
							await key('ArrowDown');
							const offeredNow = (id) => {
								const command = app.commands.commands[id];
								const md = app.workspace.activeEditor;
								return !!command?.editorCheckCallback?.(true, md.editor, md);
							};
							const ids = ['row-before', 'row-after', 'row-up', 'row-down', 'row-copy', 'row-delete', 'col-before', 'col-after', 'col-left', 'col-right', 'col-copy', 'col-delete', 'col-align-left', 'col-align-center', 'col-align-right'];
							const withCell = ids.filter((id) => offeredNow(`selectable-tables:table-${id}`));
							const obsidianWithCell = ids.filter((id) => offeredNow(`editor:table-${id}`));
							app.commands.executeCommandById('selectable-tables:table-row-down');
							await sleep(300);
							const afterDown = { cell: models(view)[0].cell, open: openAtNow(view), line: view.state.doc.line(view.state.doc.lineAt(models(view)[0].from).number + 3).text };
							app.commands.executeCommandById('selectable-tables:table-col-right');
							await sleep(300);
							const afterRight = { cell: models(view)[0].cell, open: openAtNow(view), line: view.state.doc.line(view.state.doc.lineAt(models(view)[0].from).number + 3).text };
							check('Own 78: with Fern selected, every table command is offered but Move column left, and none of Obsidian\'s', withCell.length === 14 && !withCell.includes('col-left') && !obsidianWithCell.length, { withCell, obsidianWithCell });
							check('Own 78: Move row down, then Move column right, from a selected cell move Fern and keep it selected, with nothing open', afterDown.cell?.row === 2 && afterDown.cell?.column === 0 && !afterDown.open && afterDown.line.startsWith('| Fern') && afterRight.cell?.row === 2 && afterRight.cell?.column === 1 && !afterRight.open && /^\| \S+ +\| Fern/.test(afterRight.line), { afterDown, afterRight });
							app.commands.executeCommandById('selectable-tables:table-row-delete');
							await sleep(300);
							check('Own 78: Delete row on a selected cell selects the cell above', models(view)[0].cell?.row === 1 && models(view)[0].cell?.column === 1 && !openAtNow(view), { cell: models(view)[0].cell });
							await leaveAll(view);
							const withoutCell = ids.filter((id) => offeredNow(`selectable-tables:table-${id}`));
							check('Own 78: with no cell selected or open, no table command is offered', withoutCell.length === 0, withoutCell);
							await restore(view, reportText);
							// Own 258 (BMT-200): Reset column alignment, Obsidian 1.16's, on every version. As a command it's offered only on a
							// column with an alignment, as 1.16's is; from the Column menu, on Fern's column with none, it writes nothing;
							// centered first, it takes the colons out of the column's delimiter cell, and Undo puts them back.
							const delimiterCell = () => view.state.doc.line(view.state.doc.lineAt(models(view)[0].from).number + 1).text.split('|')[1]?.trim() ?? '';
							const toFern = async () => {
								const lineAbove = view.state.doc.line(view.state.doc.lineAt(models(view)[0].from).number - 1);
								view.dispatch({ selection: { anchor: lineAbove.to }, scrollIntoView: true });
								view.focus();
								await sleep(250);
								await key('ArrowRight');
								await key('Enter');
								await key('ArrowDown');
							};
							const resetCheck = {};
							await toFern();
							resetCheck.offeredNone = offeredNow('selectable-tables:table-col-align-default');
							await pointAt(middle(cellOf(view, true, null, 1, 0)), 'right');
							resetCheck.pickedNone = await pick('Column', RESET);
							resetCheck.unchanged = view.state.doc.toString() === reportText;
							await leaveAll(view);
							await toFern();
							app.commands.executeCommandById('selectable-tables:table-col-align-center');
							await sleep(300);
							resetCheck.centered = delimiterCell();
							resetCheck.offeredCentered = offeredNow('selectable-tables:table-col-align-default');
							await pointAt(middle(cellOf(view, true, null, 1, 0)), 'right');
							resetCheck.picked = await pick('Column', RESET);
							resetCheck.reset = delimiterCell();
							resetCheck.back = view.state.doc.toString() === reportText;
							resetCheck.cell = models(view)[0].cell;
							await key('z', { meta: true });
							await sleep(300);
							resetCheck.undone = delimiterCell();
							await leaveAll(view);
							await restore(view, reportText);
							check('Own 258: Reset column alignment is offered as a command only on a column with an alignment, and from the Column menu writes nothing on one with none', resetCheck.offeredNone === false && resetCheck.offeredCentered === true && resetCheck.pickedNone && resetCheck.unchanged, resetCheck);
							check('Own 258: on a centered column, Reset column alignment from the Column menu takes the colons out of its delimiter cell, the cell still selected, and Undo puts them back', /^:-+:$/.test(resetCheck.centered) && resetCheck.picked && /^-+$/.test(resetCheck.reset) && resetCheck.back && resetCheck.cell?.row === 1 && resetCheck.cell?.column === 0 && /^:-+:$/.test(resetCheck.undone), resetCheck);
							// Add row above on the header puts a new header above it, and the table stays one table, with its blank line above.
							const tablesBefore = models(view).length;
							const lineAbove = view.state.doc.line(view.state.doc.lineAt(models(view)[0].from).number - 1);
							view.dispatch({ selection: { anchor: lineAbove.to }, scrollIntoView: true });
							view.focus();
							await sleep(250);
							await key('ArrowRight');
							await key('Enter');
							app.commands.executeCommandById('selectable-tables:table-row-before');
							await sleep(400);
							await frames(3);
							const headed = models(view)[0];
							const headedLines = view.state.doc.lineAt(headed.to).number - view.state.doc.lineAt(headed.from).number + 1;
							const blankAbove = view.state.doc.line(view.state.doc.lineAt(headed.from).number - 1).text === '';
							check('Own 78: Add row above on the header puts a new header above it, and the table stays one table', models(view).length === tablesBefore && headedLines === 6 && blankAbove && openAtNow(view) === '0,0', { tables: [tablesBefore, models(view).length], headedLines, blankAbove, open: openAtNow(view) });
							await leaveAll(view);
							await restore(view, reportText);

							// Tab and Enter at the table's end, tapped or held. With the setting Tab and Enter add a row off, they do nothing
							// (Brian, 11/24); on, its default, a fresh press adds a row and a held key's repeats add none (BMT-138).
							const endsTab = app.setting.pluginTabs.find((each) => each.id === 'selectable-tables');
							const endsWere = endsTab?.getControlValue?.('addsRows');
							const ends = async () => {
								const rowsNow = () => view.state.doc.toString().split('\n').filter((line) => line.startsWith('|')).length;
								const linesBefore = rowsNow();
								await scrollTo(view, null);
								await openCellAt(view, true, null, 0, 0);
								for (let i = 0; i < 11; i++) await key('Tab');
								const tapAtEnd = { open: openAtNow(view), rows: rowsNow() - linesBefore };
								await key('Tab');
								await sleep(300);
								await frames(3);
								const tapped = { open: openAtNow(view), rows: rowsNow() - linesBefore, hasFocus: oc(view)?.view.hasFocus };
								await leaveAll(view);
								await restore(view, reportText);
								await scrollTo(view, null);
								await openCellAt(view, true, null, 0, 0);
								await key('Tab');
								for (let i = 0; i < 20; i++) await key('Tab', { repeat: true });
								const held = { open: openAtNow(view), rows: rowsNow() - linesBefore };
								await leaveAll(view);
								await openCellAt(view, true, null, 3, 1);
								await key('Enter');
								await sleep(300);
								await frames(3);
								const entered = { open: openAtNow(view), rows: rowsNow() - linesBefore, hasFocus: oc(view)?.view.hasFocus };
								for (let i = 0; i < 5; i++) await key('Enter', { repeat: true });
								const enterHeld = { open: openAtNow(view), rows: rowsNow() - linesBefore };
								return { tapAtEnd, tapped, held, entered, enterHeld };
							};
							await endsTab?.setControlValue('addsRows', false);
							let { tapAtEnd, tapped, held, entered, enterHeld } = await ends();
							check('Own 79: with Tab and Enter add a row off, tapping Tab through the cells stops at the last, and one more tap does nothing: no row, the cell still open with the keyboard', tapAtEnd.open === '3,2' && tapAtEnd.rows === 0 && tapped.open === '3,2' && tapped.rows === 0 && tapped.hasFocus, { tapAtEnd, tapped });
							check('Own 79: with it off, holding Tab stops at the last cell and adds nothing', held.open === '3,2' && held.rows === 0, held);
							check('Own 79: with it off, Enter on the last row does nothing, tapped or held: no row, the cell still open', entered.open === '3,1' && entered.rows === 0 && entered.hasFocus && enterHeld.open === '3,1' && enterHeld.rows === 0, { entered, enterHeld });
							await leaveAll(view);
							await restore(view, reportText);
							await endsTab?.setControlValue('addsRows', true);
							({ tapAtEnd, tapped, held, entered, enterHeld } = await ends());
							check('Own 79: with it on, one more tap of Tab at the last cell adds a row and opens its first cell, with the keyboard', !!endsTab && tapAtEnd.open === '3,2' && tapAtEnd.rows === 0 && tapped.open === '4,0' && tapped.rows === 1 && tapped.hasFocus, { tapAtEnd, tapped });
							check('Own 79: with it on, holding Tab stops at the last cell and adds nothing', held.open === '3,2' && held.rows === 0, held);
							check('Own 79: with it on, Enter on the last row adds a row and opens the cell below, and holding it adds no more', entered.open === '4,1' && entered.rows === 1 && entered.hasFocus && enterHeld.open === '4,1' && enterHeld.rows === 1, { entered, enterHeld });
							await endsTab?.setControlValue('addsRows', endsWere ?? true);
							await leaveAll(view);
							await restore(view, reportText);
						});

						// Frozen tables: the table's settings stay in the header, so the table stays frozen as before.
						await part(async () => {
							view = await open('Frozen tables');
							await sleep(400);
							const frozenText = view.state.doc.toString();
							const headerOf = () => view.state.doc.lineAt(tableAt(view, 'Plants').from).text;
							const freezeBefore = tableMark(headerOf());
							await scrollTo(view, 'Plants');
							await openCellAt(view, true, 'Plants', 0, 1);
							app.commands.executeCommandById('selectable-tables:table-row-down');
							await sleep(400);
							const downHeader = headerOf();
							await leaveAll(view);
							await scrollTo(view, 'Plants');
							const markColumn = rowCells(headerOf()).findIndex((cell) => !!tableMark(cell));
							await openCellAt(view, true, 'Plants', 2, markColumn);
							app.commands.executeCommandById('selectable-tables:table-col-delete');
							await sleep(400);
							const deletedHeader = headerOf();
							const firstHas = (header) => rowCells(header)[0].startsWith(freezeBefore) && rowCells(header).filter((cell) => !!tableMark(cell)).length === 1;
							check('Own 80: Move row down on a frozen table\'s header keeps the mark in the new header\'s first cell, and the table frozen as before', !!freezeBefore && firstHas(downHeader) && tableAt(view, 'Plants').pins.freeze.rows > 0, { freezeBefore, downHeader: downHeader.slice(0, 60) });
							check('Own 80: Delete column on the mark\'s column moves the mark to the header\'s first cell', firstHas(deletedHeader), deletedHeader.slice(0, 60));
							await leaveAll(view);
							await restore(view, frozenText);
						});

						// The 2,000-row table: Delete row on row 1,500, Move row down on row 100 across a seam, Sort on column 2. Each
						// writes the right text, under 1 s, and the row at the pane's bottom stays where it was.
						await part(async () => {
							view = await open('Table 2000 by 12');
							await sleep(1500);
							const bigText = view.state.doc.toString();
							const big = models(view)[0];
							const headerLine = view.state.doc.lineAt(big.from).number;
							const bigLines = () => {
								const lines = [];
								for (let n = headerLine; n <= view.state.doc.lineAt(models(view)[0].to).number; n++) lines.push(view.state.doc.line(n).text);
								return lines;
							};
							// The table as Obsidian's table writes it: an edit writes it all again, so a table someone typed in by hand, as
							// this git-ignored note can be after a hand check, comes out tidied, its columns as wide as their longest text.
							const tidy = (lines) => {
								const rows = lines.filter((_, i) => i !== 1).map(rowCells);
								const aligns = rowCells(lines[1]).map((c) => (c.startsWith(':') ? (c.endsWith(':') ? 'center' : 'left') : c.endsWith(':') ? 'right' : null));
								const widths = aligns.map((_, c) => Math.max(5, ...rows.map((r) => (r[c] ?? '').length + 2)));
								const pad = (text, width, align) => {
									const space = width - text.length;
									const lead = align === 'right' ? space - 1 : align === 'center' ? Math.floor(space / 2) : 1;
									return ' '.repeat(lead) + text + ' '.repeat(space - lead);
								};
								const dashes = (width, align) => (align === 'left' ? ` :${'-'.repeat(width - 3)} ` : align === 'center' ? ` :${'-'.repeat(width - 4)}: ` : align === 'right' ? ` ${'-'.repeat(width - 3)}: ` : ` ${'-'.repeat(width - 2)} `);
								const out = rows.map((r) => `|${aligns.map((a, c) => pad(r[c] ?? '', widths[c], a)).join('|')}|`);
								out.splice(1, 0, `|${aligns.map((a, c) => dashes(widths[c], a)).join('|')}|`);
								return out;
							};
							// Timed on the table as Obsidian writes it, as the note is in git, so the first edit isn't the one that tidies it.
							const tidied = tidy(bigLines());
							const bigStart = view.state.doc.line(headerLine).from;
							view.dispatch({ changes: { from: bigStart, to: view.state.doc.lineAt(models(view)[0].to).to, insert: tidied.join('\n') } });
							await sleep(1500);
							await frames(3);
							const tidyText = view.state.doc.toString();
							const before = tidied;
							// The row at the pane's bottom, by its first cell, which counts the rows, and where it is; and the note's scroll.
							// A row on screen above the edit, by its first cell, which counts the rows, and where it is: no edit below it moves it.
							const bottomRow = () => {
								const pane = view.scrollDOM.getBoundingClientRect();
								const left = view.contentDOM.getBoundingClientRect().left;
								const hit = document.elementFromPoint(left + 40, pane.top + 100)?.closest('tr');
								return { text: hit?.cells[0]?.textContent.trim() ?? null, top: hit?.getBoundingClientRect().top ?? null, scroll: view.scrollDOM.scrollTop };
							};
							const timedEdit = async (row, column, id) => {
								await leaveAll(view);
								view.dispatch({ effects: view.constructor.scrollIntoView(view.state.doc.line(headerLine + 1 + row).from, { y: 'center' }) });
								await sleep(500);
								await frames(3);
								await openCellAt(view, true, null, row, column);
								const bottom = bottomRow();
								const start = performance.now();
								app.commands.executeCommandById(id);
								await frames(2);
								const ms = performance.now() - start;
								await sleep(500);
								await frames(3);
								const now = bottomRow();
								const lines = bigLines();
								await leaveAll(view);
								return { ms: Math.round(ms), lines, bottom, now };
							};
							const deleted = await timedEdit(1500, 1, 'selectable-tables:table-row-delete');
							const deletedRight = deleted.lines.length === before.length - 1 && deleted.lines.join('\n') === [...before.slice(0, 1501), ...before.slice(1502)].join('\n');
							await restore(view, tidyText);
							const moved = await timedEdit(100, 1, 'selectable-tables:table-row-down');
							const movedRight = moved.lines.join('\n') === [...before.slice(0, 101), before[102], before[101], ...before.slice(103)].join('\n');
							await restore(view, tidyText);
							// A column edit rewrites the header: the rows keep the heights they were drawn at, and stay where they are.
							const column = await timedEdit(1500, 1, 'selectable-tables:table-col-after');
							const columnRight = column.lines.length === before.length && rowCells(column.lines[1501]).length === rowCells(before[1501]).length + 1;
							await restore(view, tidyText);
							// The first edit of a table spaced by hand tidies every line, the header's too.
							const spacedLines = [...tidied];
							spacedLines[951] = spacedLines[951].replace(/ \|/g, '     |');
							view.dispatch({ changes: { from: bigStart, to: view.state.doc.lineAt(models(view)[0].to).to, insert: spacedLines.join('\n') } });
							await sleep(1500);
							await frames(3);
							const spaced = await timedEdit(1500, 1, 'selectable-tables:table-row-delete');
							const spacedRight = spaced.lines.join('\n') === [...before.slice(0, 1501), ...before.slice(1502)].join('\n');
							await restore(view, tidyText);
							// Sort through the menu, since it has no command.
							await leaveAll(view);
							view.dispatch({ effects: view.constructor.scrollIntoView(view.state.doc.line(headerLine + 400).from, { y: 'center' }) });
							await sleep(500);
							await frames(3);
							const sortBottom = bottomRow();
							const anyCell = Array.from(view.contentDOM.querySelectorAll('.selectable-tables-own tbody td')).find((td) => td.isConnected && td.cellIndex === 1 && td.getBoundingClientRect().top > view.scrollDOM.getBoundingClientRect().top + 80);
							await pointAt(middle(anyCell, 6), 'right');
							const sortItem = itemIn(menusShown()[0], 'Sort by column (A to Z)');
							const sortStart = performance.now();
							if (sortItem) await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', ...middle(sortItem, 10), button: 'left', clickCount: 1 });
							if (sortItem) await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', ...middle(sortItem, 10), button: 'left', clickCount: 1 });
							await frames(2);
							const sortMs = Math.round(performance.now() - sortStart);
							await sleep(600);
							await frames(3);
							const sortNow = bottomRow();
							const sortedLines = bigLines();
							const collator = new Intl.Collator(undefined, { usage: 'sort', sensitivity: 'base', numeric: true });
							const sortColumn = anyCell.cellIndex;
							const bodySorted = sortedLines.slice(2).every((line, i, all) => i === 0 || collator.compare(rowCells(all[i - 1])[sortColumn], rowCells(line)[sortColumn]) <= 0);
							const sameRows = [...sortedLines.slice(2)].sort().join('\n') === [...before.slice(2)].sort().join('\n') && sortedLines[0] === before[0];
							await leaveAll(view);
							await restore(view, bigText);
							// The note doesn't scroll, and below an edit that keeps the number of rows, the row at the bottom is the same one.
							const stays = (r) => !!r.bottom.text && r.bottom.text === r.now.text && Math.abs(r.bottom.top - r.now.top) <= 2;
							const firstOff = (got, want) => {
								const i = want.findIndex((line, n) => got[n] !== line);
								return i < 0 ? (got.length === want.length ? null : { lengths: [got.length, want.length] }) : { at: i, got: got[i]?.slice(0, 80), want: want[i]?.slice(0, 80), lengths: [got.length, want.length] };
							};
							check('Own 81: in Table 2000 by 12, Delete row on row 1,500, Move row down on row 100 across a seam, and Sort A to Z each write the right text', deletedRight && movedRight && columnRight && spacedRight && bodySorted && sameRows && !!sortItem, { deletedRight, movedRight, columnRight, spacedRight, bodySorted, sameRows, sortItem: !!sortItem, deleted: firstOff(deleted.lines, [...before.slice(0, 1501), ...before.slice(1502)]), moved: firstOff(moved.lines, [...before.slice(0, 101), before[102], before[101], ...before.slice(103)]), sortHeader: [sortedLines[0]?.slice(0, 60), before[0]?.slice(0, 60)], sortLengths: [sortedLines.length, before.length] });
							check('Own 81: each takes under 1 s', deleted.ms < 1000 && moved.ms < 1000 && column.ms < 1000 && spaced.ms < 1000 && sortMs < 1000, { deleted: deleted.ms, moved: moved.ms, column: column.ms, spaced: spaced.ms, sort: sortMs });
							check('Own 81: the rows on screen above the edit stay where they were, after Delete row, Move row down, Add column to the right, and Delete row on a copy spaced by hand, and Sort doesn\'t scroll the note', stays(deleted) && stays(moved) && stays(column) && stays(spaced) && Math.abs(sortBottom.scroll - sortNow.scroll) <= 2, { deleted: [deleted.bottom, deleted.now], moved: [moved.bottom, moved.now], column: [column.bottom, column.now], spaced: [spaced.bottom, spaced.now], sort: [sortBottom, sortNow] });
							results.push({ name: 'Own 81 timings (ms)', ok: true, detail: { deleteRow1500: deleted.ms, moveRow100: moved.ms, addColumn: column.ms, deleteRowSpaced: spaced.ms, sortColumn2: sortMs } });
							check('Own 81: nothing crashed, and the drawing matches the text', crashed(view) === 0 && rowsRight(view).length === 0, { crashed: crashed(view), rows: rowsRight(view).slice(0, 5) });
						});

						// Own 244 (BMT-192): Undo of a menu's edit selects the cell it ran from: Move row down on Basil, then Cmd+Z.
						await part(async () => {
							const menuUndo = {};
							{
								view = await open('Two report tables');
								await sleep(300);
								await leaveAll(view);
								const text = view.state.doc.toString();
								const selected = () => {
									const cells = preview.cells(view);
									return cells?.selected ? `${cells.selected.row},${cells.selected.column}${cells.anchor ? ` from ${cells.anchor.row},${cells.anchor.column}` : ''}` : '-';
								};
								await pointAt(middle(cellOf(view, true, null, 2, 0)), 'right');
								menuUndo.picked = await pick('Row', 'Move row down');
								await sleep(300);
								menuUndo.moved = /\| Cactus[^\n]*\n\| Basil/.test(view.state.doc.toString());
								menuUndo.afterMove = selected();
								await key('z', { meta: true });
								for (let i = 0; i < 40 && selected() !== '2,0'; i++) await sleep(50);
								menuUndo.undone = view.state.doc.toString() === text;
								menuUndo.afterUndo = selected();
								menuUndo.drawn = { crashed: crashed(view), rows: rowsRight(view).length };
								await closeMenus();
								await leaveAll(view);
								await restore(view, text);
							}
							check('Own 244: Move row down from Basil\'s menu puts its row below Cactus\'s, Basil selected, and Cmd+Z puts the row back with Basil selected, not Cactus', menuUndo.picked && menuUndo.moved && menuUndo.afterMove === '3,0' && menuUndo.undone && menuUndo.afterUndo === '2,0' && menuUndo.drawn.crashed === 0 && menuUndo.drawn.rows === 0, menuUndo);

							// Own 256 (BMT-201): a cell typed past a row's last one adds a column, and taken out again the column goes at once,
							// as Obsidian's own table draws it: by a small edit, by a change to the note from outside (the vault's own modify,
							// as Sync makes it), and by Undo. Then with that cell open, a change from outside takes it out.
							preview.use(true);
							await sleep(400);
						});
						await part(async () => {
							view = await open('Two report tables');
							await sleep(300);
							await leaveAll(view);
							const narrowText = view.state.doc.toString();
							const narrowFile = app.vault.getAbstractFileByPath('Two report tables.md');
							// A change from outside, as Sync writes one: the note saved first, so the vault sees the file change, and
							// the editor takes it in as small changes.
							const fromOutside = async (body) => {
								await app.workspace.getLeavesOfType('markdown').map((leaf) => leaf.view).find((each) => each.file === narrowFile)?.save?.();
								await sleep(200);
								await app.vault.modify(narrowFile, body);
								await sleep(800);
							};
							const fernLine = () => view.state.doc.line(view.state.doc.lineAt(models(view)[0].from).number + 2);
							const EXTRA = ' x |';
							// Each drawn row's cells, the header first, read once the table is drawn again.
							const drawnWidths = async () => {
								await sleep(300);
								await frames(3);
								const model = models(view)[0];
								const head = model?.cellElement({ row: 0, column: 0 })?.parentElement?.cells.length ?? 0;
								return [head, ...Array.from(model?.drawnRows() ?? []).filter(({ tr }) => tr.isConnected).map(({ tr }) => tr.cells.length)].join(',');
							};
							const widen = async () => {
								const line = fernLine();
								view.dispatch({ changes: { from: line.to, insert: EXTRA }, userEvent: 'input.type' });
								return drawnWidths();
							};
							const narrowSteps = {};
							narrowSteps.before = await drawnWidths();
							narrowSteps.widened = await widen();
							const wideLine = fernLine();
							view.dispatch({ changes: { from: wideLine.to - EXTRA.length, to: wideLine.to }, userEvent: 'delete' });
							narrowSteps.edit = await drawnWidths();
							await widen();
							await fromOutside(narrowText);
							narrowSteps.outside = await drawnWidths();
							narrowSteps.outsideText = view.state.doc.toString() === narrowText;
							await sleep(600);
							narrowSteps.again = await widen();
							await key('z', { meta: true });
							narrowSteps.undo = await drawnWidths();
							narrowSteps.undoText = view.state.doc.toString() === narrowText;
							await leaveAll(view);
							await restore(view, narrowText);
							// The extra cell open, and taken out by a change from outside.
							await widen();
							narrowSteps.opened = await openCellAt(view, true, null, 1, 3);
							await fromOutside(narrowText);
							narrowSteps.openOutside = await drawnWidths();
							narrowSteps.openAfter = openAtNow(view);
							narrowSteps.drawn = { crashed: crashed(view), rows: rowsRight(view).length };
							await leaveAll(view);
							await restore(view, narrowText);
							const three = narrowSteps.before;
							check('Own 256: a cell typed past Fern\'s last one draws the table a column wider, and taken out by a small edit, by a change from outside, or by Undo, the table is drawn a column narrower at once', /^3(,3)+$/.test(three) && /^4(,4)+$/.test(narrowSteps.widened) && narrowSteps.edit === three && narrowSteps.outside === three && narrowSteps.outsideText && /^4(,4)+$/.test(narrowSteps.again) && narrowSteps.undo === three && narrowSteps.undoText, narrowSteps);
							check('Own 256: with that cell open, taking it out from outside draws the table a column narrower, no cell is left open past the table\'s columns, and nothing crashed', narrowSteps.opened && narrowSteps.openOutside === three && (narrowSteps.openAfter === null || Number(narrowSteps.openAfter.split(',')[1]) < 3) && narrowSteps.drawn.crashed === 0 && narrowSteps.drawn.rows === 0, narrowSteps);
						});
					} finally {
						await closeMenus();
						if (hadNative) config.nativeMenus = nativeBefore;
						else delete config.nativeMenus;
						app.updateUseNativeMenu();
						view = await open('Watering schedule');
						await sleep(300);
						for (const name of touched) {
							const file = app.vault.getAbstractFileByPath(`${name}.md`);
							if ((await app.vault.read(file)) !== onDiskBefore[name]) await app.vault.modify(file, onDiskBefore[name]);
						}
						preview.use(false);
						await sleep(300);
					}
				}
				if ((!window.__checkCellsOnly || window.__checkDragsOnly) && !window.__checkEditsOnly && !window.__checkClicksOnly) {
					// --- Drag handles and + buttons on the plugin's table (STA-98): Obsidian's grips on each row and column and its
					// + buttons, rebuilt, each against Obsidian's own table with the switch off. Real presses and pointer moves
					// through the window's debugger. Run alone with window.__checkCellsOnly and __checkDragsOnly both true.
					const at = (p) => ({ x: Math.round(p.x), y: Math.round(p.y) });
					const mouse = (type, p, buttons = 1, button = 'left') => cdp.sendCommand('Input.dispatchMouseEvent', { type, ...at(p), button, buttons, clickCount: 1 });
					const hoverAt = async (p) => {
						await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at(p), button: 'none', buttons: 0 });
						await sleep(250);
					};
					const press = async (p, button = 'left') => {
						await hoverAt(p);
						await mouse('mousePressed', p, button === 'left' ? 1 : 2, button);
						await frames(2);
					};
					const release = async (p, button = 'left') => {
						await mouse('mouseReleased', p, 0, button);
						await sleep(450);
						await frames(3);
					};
					// A pressed pointer moved to `to` in steps, a frame each, as a hand moves it.
					const glide = async (from, to, steps = 10) => {
						for (let i = 1; i <= steps; i++) {
							await mouse('mouseMoved', { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps });
							await frames(1);
						}
					};
					const centre = (el) => {
						const r = el.getBoundingClientRect();
						return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
					};
					const codes = { Escape: 27 };
					const key = async (name, { meta, shift } = {}) => {
						const modifiers = (meta ? 4 : 0) | (shift ? 8 : 0);
						const event = { key: name, code: name.length === 1 ? `Key${name.toUpperCase()}` : name, windowsVirtualKeyCode: codes[name] ?? name.toUpperCase().charCodeAt(0), modifiers, unmodifiedText: macChar(name), text: '' };
						await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'rawKeyDown' });
						await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
						await sleep(300);
					};
					const leaveAll = async (view) => {
						for (let i = 0; i < 3; i++) await key('Escape');
						view.dispatch({ selection: { anchor: 0 } });
						await sleep(150);
					};
					const tableAt = (view, heading) => {
						const start = heading ? view.state.doc.toString().indexOf(`## ${heading}`) : 0;
						return models(view).find((model) => model.from > start);
					};
					// A drawn cell, the plugin's or Obsidian's, the header being row 0.
					const cellOf = (view, on, heading, row, column) => {
						if (on) return tableAt(view, heading)?.cellElement({ row, column }) ?? null;
						const start = heading ? view.state.doc.toString().indexOf(`## ${heading}`) : 0;
						const widget = Array.from(view.contentDOM.querySelectorAll(':scope > .cm-table-widget')).find((el) => view.posAtDOM(el) > start);
						return widget?.querySelector('table')?.rows[row]?.cells[column] ?? null;
					};
					const gripOf = (view, on, heading, kind, index) => (kind === 'row' ? cellOf(view, on, heading, index, 0) : cellOf(view, on, heading, 0, index))?.querySelector(`:scope > .table-${kind === 'row' ? 'row' : 'col'}-drag-handle`) ?? null;
					const widgetOf = (view, on, heading) => (on ? tableAt(view, heading)?.boxes.find((box) => box.isConnected) : cellOf(view, false, heading, 0, 0)?.closest('.cm-table-widget')) ?? null;
					const menusShown = () => Array.from(document.querySelectorAll('.menu'));
					const titlesOf = (menu) => Array.from(menu?.querySelectorAll('.menu-item') ?? []).map((item) => item.querySelector('.menu-item-title')?.textContent ?? '');
					const closeMenus = async () => {
						for (let i = 0; i < 3 && menusShown().length; i++) {
							menusShown().pop()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
							await sleep(200);
						}
					};
					const tableText = (view, heading) => {
						const model = tableAt(view, heading);
						return model ? view.state.doc.sliceString(model.from, model.to) : null;
					};
					const touched = ['Two report tables', 'Frozen tables', 'Table 2000 by 12', 'Frozen table 2000 by 12'];
					const onDiskBefore = {};
					for (const name of touched) onDiskBefore[name] = await app.vault.read(app.vault.getAbstractFileByPath(`${name}.md`));
					const config = app.vault.config;
					const hadNative = Object.hasOwn(config, 'nativeMenus');
					const nativeBefore = config.nativeMenus;
					let view;
					try {
						config.nativeMenus = false;
						app.updateUseNativeMenu();

						// Own 92: the grips and + buttons, where Obsidian's own table has them, showing on hover.
						const placesFor = async (on) => {
							preview.use(on);
							await sleep(400);
							view = await open('Two report tables');
							await sleep(300);
							await leaveAll(view);
							const widget = widgetOf(view, on, null);
							const table = widget.querySelector('table').getBoundingClientRect();
							const rel = (el) => {
								if (!el) return null;
								const r = el.getBoundingClientRect();
								return [r.left - table.left, r.top - table.top, r.width, r.height].map((v) => Math.round(v * 10) / 10);
							};
							const out = {};
							// A row's handle comes in with the pointer over its row (BMT-152): over Basil's first cell, not yet on the handle.
							const basilGrip = on ? await rowGripOf(tableAt(view, null), 2) : gripOf(view, false, null, 'row', 2);
							for (const [name, el] of [['basil', basilGrip], ['room', gripOf(view, on, null, 'column', 1)], ['below', widget.querySelector('.table-row-btn')], ['side', widget.querySelector('.table-col-btn')]]) {
								out[name] = { box: rel(el), resting: el && getComputedStyle(el).opacity };
								if (el) await hoverAt(centre(el));
								await sleep(200);
								out[name].hovered = el && getComputedStyle(el).opacity;
								out[name].hit = !!el && document.elementFromPoint(centre(el).x, centre(el).y)?.closest('.table-row-drag-handle, .table-col-drag-handle, .table-row-btn, .table-col-btn') === el;
								out[name].tip = el?.getAttribute('aria-label') ?? null;
							}
							await hoverAt({ x: 5, y: 5 });
							if (on) {
								// BMT-152: with the pointer away, no row has a handle; over Basil's row, that row alone; and with the pointer
								// brought straight from the margin to the space beside the next row, crossing no cell, that row's shows.
								const count = () => widget.querySelectorAll('.table-row-drag-handle').length;
								out.away = count();
								const basil = cellOf(view, true, null, 2, 0);
								const b = basil.getBoundingClientRect();
								await hoverAt({ x: b.left + 20, y: b.top + b.height / 2 });
								out.over = { count: count(), inBasil: !!basil.querySelector(':scope > .table-row-drag-handle') };
								await hoverAt({ x: 5, y: 5 });
								const next = cellOf(view, true, null, 3, 0);
								const n = next.getBoundingClientRect();
								const size = parseFloat(getComputedStyle(widget).getPropertyValue('--table-drag-handle-size')) || 16;
								await hoverAt({ x: n.left - size / 2, y: n.top + n.height / 2 });
								const grip = next.querySelector(':scope > .table-row-drag-handle');
								out.margin = { count: count(), opacity: grip && getComputedStyle(grip).opacity };
								await hoverAt({ x: 5, y: 5 });
								out.left = count();
							}
							return out;
						};
						const firstTable = (text) => text.slice(text.indexOf('| Plant'), text.indexOf('A short line between'));
						// The same past row 300 of Frozen table 2000 by 12, where the one header is what pins: Column 2's
						// grip dragged onto Column 3, and clicked, against the same with the header at the table's top.
						const deepGrip = async () => {
							preview.use(true);
							await sleep(400);
							view = await open('Frozen table 2000 by 12');
							await sleep(800);
							await leaveAll(view);
							const text = view.state.doc.toString();
							// Looked up each time: putting the text back can draw the table anew.
							const big = () => models(view)[0];
							const first = view.state.doc.lineAt(big().from).number;
							const pin = () => view.scrollDOM.getBoundingClientRect().top + view.scrollDOM.clientTop + (parseFloat(getComputedStyle(view.dom).getPropertyValue('--selectable-tables-band')) || 0);
							const toDeep = async () => {
								view.dispatch({ effects: view.constructor.scrollIntoView(view.state.doc.line(first + 2 + 320).from, { y: 'start' }) });
								await sleep(500);
								await frames(4);
							};
							// The block whose copy of the header shows where rows pin, and its copy's header cell.
							const copyHead = (column) => {
								return big().pins.headDom?.querySelector('.selectable-tables-copy-table table')?.rows[0]?.cells[column] ?? null;
							};
							const out = {};
							const drag = async (grip, onto) => {
								const from = centre(grip);
								const to = { x: onto.left + onto.width / 2, y: from.y };
								await press(from);
								await glide(from, to);
								await release(to);
								const after = view.state.doc.toString();
								await leaveAll(view);
								await restore(view, text);
								await sleep(400);
								return after;
							};
							const click = async (grip) => {
								const at = centre(grip);
								await press(at, 'right');
								await release(at, 'right');
								const titles = titlesOf(menusShown()[0]);
								await closeMenus();
								await leaveAll(view);
								return titles;
							};
							await toDeep();
							const head = copyHead(2);
							out.pinned = !!head && Math.abs(head.getBoundingClientRect().top - pin()) <= 2;
							const grip = head?.querySelector(':scope > .table-col-drag-handle');
							const gripAt = grip && centre(grip);
							out.reachable = !!grip && (document.elementFromPoint(gripAt.x, gripAt.y) === grip || grip.contains(document.elementFromPoint(gripAt.x, gripAt.y)));
							if (grip) out.afterDeep = await drag(grip, copyHead(3).getBoundingClientRect());
							await toDeep();
							const again = copyHead(2)?.querySelector(':scope > .table-col-drag-handle');
							out.deepPinnedAtClick = !!again && Math.abs(copyHead(2).getBoundingClientRect().top - pin()) <= 2;
							if (again) out.deepMenu = await click(again);
							const toTop = async () => {
								view.dispatch({ effects: view.constructor.scrollIntoView(big().from, { y: 'center' }) });
								await sleep(500);
								await frames(4);
							};
							await toTop();
							const placeGrip = gripOf(view, true, null, 'column', 2);
							if (placeGrip) out.afterPlace = await drag(placeGrip, cellOf(view, true, null, 0, 3).getBoundingClientRect());
							await toTop();
							const placeAgain = gripOf(view, true, null, 'column', 2);
							if (placeAgain) out.placeMenu = await click(placeAgain);
							await restore(view, text);
							out.text = text;
							return out;
						};
						await part(async () => {
							const placesOff = await placesFor(false);
							const placesOn = await placesFor(true);
							const within = (a, b) => !!a && !!b && a.every((v, i) => Math.abs(v - b[i]) <= 1);
							const named = ['basil', 'room', 'below', 'side'];
							check('Own 92: a row\'s grip, a column\'s grip, the + below and the + at the side sit where Obsidian\'s own table has them, within 1 px', named.every((n) => within(placesOn[n].box, placesOff[n].box)), { on: placesOn, off: placesOff });
							check('Own 92: each is hidden at rest and shows on hover, and a press there reaches it', named.every((n) => placesOn[n].resting === '0' && placesOn[n].hovered === '1' && placesOn[n].hit), placesOn);
							check('Own 92: a row\'s handle is in the page only while the pointer is over its row, and shows when the pointer comes straight from the margin to beside a row', placesOn.away === 0 && placesOn.over?.count === 1 && placesOn.over.inBasil && placesOn.margin?.count === 1 && placesOn.margin.opacity === '1' && placesOn.left === 0, { away: placesOn.away, over: placesOn.over, margin: placesOn.margin, left: placesOn.left });
							// BMT-152: deep in a long frozen table, where the box around its blocks holds the space beside the rows, a row's
							// handle shows too when the pointer comes straight from the margin, crossing no cell (Brian's hand check, 12/1).
							const longMargin = {};
							{
								preview.use(true);
								await sleep(400);
								view = await open('Frozen table 2000 by 12');
								await sleep(800);
								await leaveAll(view);
								const big = models(view)[0];
								const first = view.state.doc.lineAt(big.from).number;
								view.dispatch({ effects: view.constructor.scrollIntoView(view.state.doc.line(first + 2 + 300).from, { y: 'center' }) });
								await sleep(600);
								await frames(4);
								await hoverAt({ x: 5, y: 5 });
								const pane = view.scrollDOM.getBoundingClientRect();
								let row = -1;
								for (let r = 280; r <= 320 && row < 0; r++) {
									const c = big.cellElement({ row: r, column: 0 })?.getBoundingClientRect();
									if (c && Math.abs(c.top + c.height / 2 - (pane.top + pane.height / 2)) < 60) row = r;
								}
								const cell = row > 0 ? big.cellElement({ row, column: 0 }).getBoundingClientRect() : null;
								const box = big.boxes.find((b) => b.isConnected)?.parentElement;
								longMargin.row = row;
								if (cell && box) {
									const size = parseFloat(getComputedStyle(box).getPropertyValue('--table-drag-handle-size')) || 16;
									const at = { x: cell.left - size / 2, y: cell.top + cell.height / 2 };
									await hoverAt(at);
									const grip = Array.from(document.querySelectorAll('.selectable-tables-moving-grip')).find((g) => g.isConnected);
									longMargin.gripRow = grip ? big.cellAt(grip)?.row : null;
									longMargin.opacity = grip ? getComputedStyle(grip).opacity : null;
									longMargin.hit = !!grip && document.elementFromPoint(Math.round(at.x), Math.round(at.y))?.closest('.table-row-drag-handle') === grip;
								}
								await hoverAt({ x: 5, y: 5 });
							}
							check('Own 92: deep in a long frozen table, a row\'s handle shows when the pointer comes straight from the margin to beside the row', longMargin.row > 0 && longMargin.gripRow === longMargin.row && longMargin.opacity === '1' && longMargin.hit, longMargin);
							view = await open('Two report tables');
							await sleep(300);
							check('Own 92: the + buttons say what they do, as Obsidian\'s do', placesOn.below.tip === placesOff.below.tip && placesOn.side.tip === placesOff.side.tip && !!placesOn.below.tip, { on: [placesOn.below.tip, placesOn.side.tip], off: [placesOff.below.tip, placesOff.side.tip] });
						});

						// Own 93: dragging Cactus above Fern, then Room past Notes, against the same drags with the switch off.
						await part(async () => {
							const dragsFor = async (on) => {
								preview.use(on);
								await sleep(400);
								view = await open('Two report tables');
								await sleep(300);
								await leaveAll(view);
								const text = view.state.doc.toString();
								const out = {};
								const cactus = on ? await rowGripOf(tableAt(view, null), 3) : gripOf(view, false, null, 'row', 3);
								const from = centre(cactus);
								await press(from);
								const fern = cellOf(view, on, null, 1, 0).getBoundingClientRect();
								const to = { x: from.x, y: fern.top + fern.height / 2 };
								await glide(from, to);
								const line = view.scrollDOM.querySelector('.table-drag-target.mod-row');
								out.rowLine = line ? Math.round(line.getBoundingClientRect().top + line.getBoundingClientRect().height / 2 - fern.top) : null;
								out.dragging = !!view.contentDOM.querySelector('.cm-table-widget.is-dragging');
								await release(to);
								out.afterRow = view.state.doc.toString();
								out.cellAfterRow = on ? tableAt(view, null)?.cell ?? null : undefined;
								out.anchorAfterRow = on ? preview.cells(view)?.anchor ?? null : undefined;
								out.leftOver = view.scrollDOM.querySelectorAll('.table-drag-target, .selectable-tables-drag-layer, .selectable-tables-dragged, .selectable-tables-pressed-grip, .cm-table-widget.is-dragging').length;
								await key('z', { meta: true });
								out.undoneRow = view.state.doc.toString() === text;
								await leaveAll(view);
								const room = gripOf(view, on, null, 'column', 1);
								const start = centre(room);
								await press(start);
								const notes = cellOf(view, on, null, 0, 2).getBoundingClientRect();
								const end = { x: notes.left + notes.width / 2, y: start.y };
								await glide(start, end);
								const colLine = view.scrollDOM.querySelector('.table-drag-target.mod-col');
								out.colLine = colLine ? Math.round(colLine.getBoundingClientRect().left + colLine.getBoundingClientRect().width / 2 - notes.right) : null;
								await release(end);
								out.afterColumn = view.state.doc.toString();
								out.cellAfterColumn = on ? tableAt(view, null)?.cell ?? null : undefined;
								out.anchorAfterColumn = on ? preview.cells(view)?.anchor ?? null : undefined;
								out.rowsAfterColumn = on ? tableAt(view, null)?.grid.rows : undefined;
								await key('z', { meta: true });
								out.undoneColumn = view.state.doc.toString() === text;
								await leaveAll(view);
								await restore(view, text);
								out.text = text;
								return out;
							};
							const dragsOff = await dragsFor(false);
							const dragsOn = await dragsFor(true);
							check('Own 93: dragging Cactus\'s grip onto Fern puts Cactus above Fern, as Obsidian\'s own table does', dragsOn.afterRow === dragsOff.afterRow && dragsOn.afterRow !== dragsOn.text && /\| Cactus[^\n]*\n\| Fern/.test(dragsOn.afterRow), { on: firstTable(dragsOn.afterRow), off: firstTable(dragsOff.afterRow) });
							check('Own 93: dragging Room\'s grip onto Notes puts Room after Notes, as Obsidian\'s own table does', dragsOn.afterColumn === dragsOff.afterColumn && /\| Plant +\| Notes +\| Room/.test(dragsOn.afterColumn), { on: firstTable(dragsOn.afterColumn), off: firstTable(dragsOff.afterColumn) });
							check('Own 93: while dragging, Obsidian\'s blue line shows on the landing row\'s top and the landing column\'s far edge, as with the switch off', dragsOn.dragging && dragsOn.rowLine !== null && Math.abs(dragsOn.rowLine) <= 2 && dragsOn.colLine !== null && Math.abs(dragsOn.colLine) <= 2 && dragsOff.rowLine !== null && Math.abs(dragsOff.rowLine) <= 2, { on: [dragsOn.rowLine, dragsOn.colLine], off: [dragsOff.rowLine, dragsOff.colLine] });
							check('Own 93: let go, the moved row, or the moved column, is selected as a range from its first cell, and nothing of the drag is left', dragsOn.cellAfterRow?.row === 1 && dragsOn.cellAfterRow?.column === 0 && dragsOn.anchorAfterRow?.row === 1 && dragsOn.anchorAfterRow?.column === 2 && dragsOn.cellAfterColumn?.row === 0 && dragsOn.cellAfterColumn?.column === 2 && dragsOn.anchorAfterColumn?.column === 2 && dragsOn.anchorAfterColumn?.row === dragsOn.rowsAfterColumn - 1 && dragsOn.leftOver === 0, { row: [dragsOn.cellAfterRow, dragsOn.anchorAfterRow], column: [dragsOn.cellAfterColumn, dragsOn.anchorAfterColumn, dragsOn.rowsAfterColumn], leftOver: dragsOn.leftOver });
							check('Own 93: one Undo puts each back', dragsOn.undoneRow && dragsOn.undoneColumn, dragsOn);
						});

						// Own 94: the grips' menus, right-clicked, against Obsidian's grips' menus with the switch off; a click shows none
						// and selects the row or column as a range (STA-118).
						await part(async () => {
							const gripMenusFor = async (on) => {
								preview.use(on);
								await sleep(400);
								view = await open('Two report tables');
								await sleep(300);
								await leaveAll(view);
								const out = {};
								for (const [kind, index] of [['row', 2], ['column', 1]]) {
									const p = centre(on && kind === 'row' ? await rowGripOf(tableAt(view, null), index) : gripOf(view, on, null, kind, index));
									await press(p, 'right');
									await release(p, 'right');
									await sleep(200);
									out[`${kind} right-click`] = titlesOf(menusShown()[0]);
									out[`${kind} held after right-click`] = document.querySelectorAll('.selectable-tables-pressed-grip').length;
									await closeMenus();
									await leaveAll(view);
									if (!on) continue;
									const q = centre(on && kind === 'row' ? await rowGripOf(tableAt(view, null), index) : gripOf(view, on, null, kind, index));
									await press(q);
									await release(q);
									await sleep(200);
									out[`${kind} click`] = titlesOf(menusShown()[0]);
									out[`${kind} held after click`] = document.querySelectorAll('.selectable-tables-pressed-grip').length;
									out[`${kind} selected`] = tableAt(view, null)?.cell ?? null;
									out[`${kind} anchor`] = preview.cells(view)?.anchor ?? null;
									out[`${kind} rows`] = tableAt(view, null)?.grid.rows;
									await closeMenus();
									await leaveAll(view);
								}
								out.text = view.state.doc.toString();
								return out;
							};
							const gripMenusOff = await gripMenusFor(false);
							const gripMenusOn = await gripMenusFor(true);
							check('Own 94: a right-click on a row\'s grip shows that row\'s items, and on a column\'s grip Sort and its items, as Obsidian\'s grips do, Reset column alignment included', gripMenusOn['row right-click'].join() === gripMenusOff['row right-click'].join() && resetAside(gripMenusOn['column right-click'], gripMenusOff['column right-click']).join() === gripMenusOff['column right-click'].join() && gripMenusOn['column right-click'].includes(RESET) && !gripMenusOn['row right-click'].includes(RESET) && gripMenusOn['row right-click'].length >= 5 && gripMenusOn['column right-click'].length >= 8, { on: gripMenusOn, off: gripMenusOff });
							check('Own 94: a click on a grip without dragging shows no menu, and selects its row or its column as a range, from its first cell', gripMenusOn['row click'].length === 0 && gripMenusOn['column click'].length === 0 && gripMenusOn['row selected']?.row === 2 && gripMenusOn['row selected']?.column === 0 && gripMenusOn['row anchor']?.row === 2 && gripMenusOn['row anchor']?.column === 2 && gripMenusOn['column selected']?.column === 1 && gripMenusOn['column selected']?.row === 0 && gripMenusOn['column anchor']?.column === 1 && gripMenusOn['column anchor']?.row === gripMenusOn['column rows'] - 1, gripMenusOn);
							check('Own 238: no handle stays looking held after a click or a right-click on a handle', ['row', 'column'].every((kind) => gripMenusOn[`${kind} held after click`] === 0 && gripMenusOn[`${kind} held after right-click`] === 0), ['row', 'column'].map((kind) => [gripMenusOn[`${kind} held after click`], gripMenusOn[`${kind} held after right-click`]]));
						});

						// Own 95: the + buttons, against Obsidian's: a row at the end, its first cell open; a column at the end, its
						// header open.
						await part(async () => {
							const plusFor = async (on) => {
								preview.use(on);
								await sleep(400);
								view = await open('Two report tables');
								await sleep(300);
								await leaveAll(view);
								const text = view.state.doc.toString();
								const out = {};
								for (const which of ['row', 'col']) {
									const button = widgetOf(view, on, null).querySelector(`.table-${which}-btn`);
									const p = centre(button);
									await press(p);
									await release(p);
									await sleep(300);
									out[which] = view.state.doc.toString();
									out[`${which} open`] = on ? (preview.openCell(view) ? `${preview.openCell(view).cell.row},${preview.openCell(view).cell.column}` : null) : !!view.contentDOM.querySelector('.cm-table-widget.has-focus');
									await key('z', { meta: true });
									out[`${which} undone`] = view.state.doc.toString() === text;
									await leaveAll(view);
									await restore(view, text);
								}
								return out;
							};
							const plusOff = await plusFor(false);
							const plusOn = await plusFor(true);
							check('Own 95: the + below adds a row at the table\'s end and opens its first cell, the + at the side a column and opens its header, writing what Obsidian\'s own buttons write', plusOn.row === plusOff.row && plusOn.col === plusOff.col && plusOn.row !== notesAtStart.get('Two report tables.md') && plusOn['row open'] === '4,0' && plusOn['col open'] === '0,3', { on: { row: firstTable(plusOn.row), col: firstTable(plusOn.col), open: [plusOn['row open'], plusOn['col open']] }, off: { row: firstTable(plusOff.row), col: firstTable(plusOff.col) } });
							check('Own 95: one Undo takes each back', plusOn['row undone'] && plusOn['col undone'], plusOn);

							// Own 96: a phone's layout: the grips show only for the selected cell's row and column, and the + buttons only
							// while a cell is selected.
							preview.use(true);
							await sleep(400);
						});
						await part(async () => {
							view = await open('Two report tables');
							await sleep(300);
							await leaveAll(view);
							const body = document.body;
							const wasMobile = body.classList.contains('is-mobile');
							const phone = {};
							try {
								body.classList.add('is-mobile');
								const model = tableAt(view, null);
								const shows = (el) => !!el && getComputedStyle(el).display !== 'none' && getComputedStyle(el).opacity === '1';
								phone.before = { grip: shows(gripOf(view, true, null, 'row', 2)), plus: shows(widgetOf(view, true, null).querySelector('.table-row-btn')) };
								await press(centre(cellOf(view, true, null, 2, 1)));
								await release(centre(cellOf(view, true, null, 2, 1)));
								await key('Escape');
								phone.cell = model.cell ?? (preview.openCell(view)?.cell ?? null);
								phone.after = {
									rowGrip: shows(gripOf(view, true, null, 'row', 2)),
									otherRowGrip: shows(gripOf(view, true, null, 'row', 1)),
									columnGrip: shows(gripOf(view, true, null, 'column', 1)),
									otherColumnGrip: shows(gripOf(view, true, null, 'column', 0)),
									plus: shows(widgetOf(view, true, null).querySelector('.table-row-btn')),
								};
							} finally {
								if (!wasMobile) body.classList.remove('is-mobile');
								await leaveAll(view);
							}
							check('Own 96: on a phone, only the selected cell\'s row and column show their grips, and the + buttons show only while a cell is selected', !phone.before.grip && !phone.before.plus && phone.after.rowGrip && !phone.after.otherRowGrip && phone.after.columnGrip && !phone.after.otherColumnGrip && phone.after.plus, phone);
						});

						// Own 97: a drag cancelled by a change from a second pane on the same note: nothing moves, and nothing of the
						// drag is left.
						await part(async () => {
							view = await open('Two report tables');
							await sleep(300);
							{
								const text = view.state.doc.toString();
								const grip = await rowGripOf(tableAt(view, null), 3);
								const from = centre(grip);
								await press(from);
								const fern = cellOf(view, true, null, 1, 0).getBoundingClientRect();
								const to = { x: from.x, y: fern.top + fern.height / 2 };
								await glide(from, to, 5);
								const layoutBefore = app.workspace.getLayout();
								const second = app.workspace.getLeaf('split');
								await second.openFile(app.vault.getAbstractFileByPath('Two report tables.md'), { state: { mode: 'source', source: false } });
								await sleep(400);
								const other = second.view.editor.cm;
								other.dispatch({ changes: { from: other.state.doc.length, insert: '\nFrom the second pane.' } });
								await sleep(300);
								const during = view.scrollDOM.querySelectorAll('.table-drag-target, .selectable-tables-drag-layer, .selectable-tables-dragged, .selectable-tables-pressed-grip, .cm-table-widget.is-dragging').length;
								await release(to);
								const after = view.state.doc.toString();
								second.detach();
								await sleep(300);
								// The note's pane as wide as before: a pane left beside it narrows every check after.
								if (app.workspace.rootSplit.children.length > 1) {
									await app.workspace.changeLayout(layoutBefore);
									await sleep(800);
									view = await open('Two report tables');
									await sleep(300);
								}
								check('Own 97: a change from a second pane cancels a drag: the row stays, only the change is in the note, and nothing of the drag is left', after === `${text}\nFrom the second pane.` && during === 0, { during, tail: after.slice(-80), table: firstTable(after) });
								await restore(view, text);
								await leaveAll(view);
							}
						});

						// Own 98: in Table 2000 by 12, row 3 dragged to the pane's bottom and held: the note scrolls, and let go around
						// row 300, the row lands where the blue line was. Then column 2 dragged to the table's right side: the table
						// moves sideways, and let go on column 11, the column lands there. The plugin's work per frame, timed.
						await part(async () => {
							view = await open('Table 2000 by 12');
							await sleep(1500);
							await leaveAll(view);
							const big = models(view)[0];
							// The table's header at the pane's top: the note has lines of text above it.
							const toTable = async () => {
								view.dispatch({ effects: view.constructor.scrollIntoView(big.from, { y: 'start', yMargin: 40 }) });
								await sleep(500);
								await frames(4);
							};
							await toTable();
							const bigText = view.state.doc.toString();
							const header = view.state.doc.lineAt(big.from).number;
							const bigLines = () => {
								const out = [];
								for (let n = header; n <= view.state.doc.lineAt(models(view)[0].to).number; n++) out.push(view.state.doc.line(n).text);
								return out;
							};
							// The table as Obsidian's table writes it: an earlier section can leave it spaced by hand, which a move tidies.
							const tidy = (lines) => {
								const cells = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
								const rows = lines.filter((_, i) => i !== 1).map(cells);
								const aligns = cells(lines[1]).map((c) => (c.startsWith(':') ? (c.endsWith(':') ? 'center' : 'left') : c.endsWith(':') ? 'right' : null));
								const widths = aligns.map((_, c) => Math.max(5, ...rows.map((r) => (r[c] ?? '').length + 2)));
								const pad = (text, width, align) => {
									const space = width - text.length;
									const lead = align === 'right' ? space - 1 : align === 'center' ? Math.floor(space / 2) : 1;
									return ' '.repeat(lead) + text + ' '.repeat(space - lead);
								};
								const dashes = (width, align) => (align === 'left' ? ` :${'-'.repeat(width - 3)} ` : align === 'center' ? ` :${'-'.repeat(width - 4)}: ` : align === 'right' ? ` ${'-'.repeat(width - 3)}: ` : ` ${'-'.repeat(width - 2)} `);
								const out = rows.map((r) => `|${aligns.map((a, c) => pad(r[c] ?? '', widths[c], a)).join('|')}|`);
								out.splice(1, 0, `|${aligns.map((a, c) => dashes(widths[c], a)).join('|')}|`);
								return out;
							};
							const tidied = tidy(bigLines());
							view.dispatch({ changes: { from: view.state.doc.line(header).from, to: view.state.doc.lineAt(models(view)[0].to).to, insert: tidied.join('\n') } });
							await sleep(1500);
							await toTable();
							const tidyText = view.state.doc.toString();
							const linesBefore = bigLines();
							const pane = view.scrollDOM.getBoundingClientRect();
							const rowGrip = await rowGripOf(models(view)[0], 3);
							const rowFrom = centre(rowGrip);
							preview.profile.on = true;
							preview.profile.drag = 0;
							preview.profile.frames = 0;
							await press(rowFrom);
							const edge = { x: rowFrom.x, y: pane.bottom - 2 };
							await glide(rowFrom, edge);
							const landingAt = (y) => {
								const layout = big.rowLayout(y);
								return layout ? big.rowAtHeight(y - layout.top).index : -1;
							};
							const scrollStart = view.scrollDOM.scrollTop;
							for (let i = 0; i < 300 && landingAt(edge.y) < 300; i++) await sleep(100);
							const scrolled = view.scrollDOM.scrollTop - scrollStart;
							const still = { x: edge.x, y: pane.bottom - 120 };
							await glide(edge, still, 4);
							await frames(4);
							const landed = landingAt(still.y);
							const line = view.scrollDOM.querySelector('.table-drag-target.mod-row');
							const lineShown = !!line?.isConnected;
							await release(still);
							const rowMs = preview.profile.frames ? preview.profile.drag / preview.profile.frames : null;
							preview.profile.on = false;
							const movedRow = bigLines();
							const expectedRow = [...linesBefore];
							const [taken] = expectedRow.splice(1 + 3, 1);
							expectedRow.splice(1 + landed, 0, taken);
							check('Own 98: in Table 2000 by 12, row 3 held at the pane\'s bottom scrolls the note, and let go around row 300, it lands on the row the blue line was on', scrolled > 3000 && landed >= 250 && lineShown && movedRow.join('\n') === expectedRow.join('\n'), { scrolled, landed, lineShown, at: movedRow.findIndex((l, i) => l !== expectedRow[i]) });
							await key('z', { meta: true });
							await sleep(400);
							check('Own 98: one Undo puts row 3 back', view.state.doc.toString() === tidyText, { first: bigLines().findIndex((l, i) => l !== linesBefore[i]) });
							// Own 242 (BMT-192): that Undo selects row 3 again, as a row, in its place and in view.
							{
								const columns = models(view)[0].grid.columns(0);
								const rowThree = () => {
									const cell = models(view)[0]?.cell;
									const anchor = preview.cells(view)?.anchor;
									return cell?.row === 3 && cell.column === 0 && anchor?.row === 3 && anchor.column === columns - 1;
								};
								for (let i = 0; i < 40 && !rowThree(); i++) await sleep(50);
								await frames(4);
								const r = models(view)[0]?.cellElement({ row: 3, column: 0 })?.getBoundingClientRect();
								const paneNow = view.scrollDOM.getBoundingClientRect();
								const seen = { selected: rowThree(), cell: models(view)[0]?.cell, anchor: preview.cells(view)?.anchor, top: r && Math.round(r.top - paneNow.top), bottom: r && Math.round(paneNow.bottom - r.bottom) };
								check('Own 242: in Table 2000 by 12, Undo of row 3 dragged past row 250 selects row 3 again in its place, in view', seen.selected && !!r && r.top >= paneNow.top - 1 && r.bottom <= paneNow.bottom + 1, seen);
							}
							await leaveAll(view);
							await restore(view, tidyText);
							await toTable();
							const columnGrip = gripOf(view, true, null, 'column', 1);
							const columnFrom = centre(columnGrip);
							const box = big.sidewaysBox();
							preview.profile.on = true;
							preview.profile.drag = 0;
							preview.profile.frames = 0;
							await press(columnFrom);
							const side = { x: box.right - 2, y: columnFrom.y };
							await glide(columnFrom, side);
							for (let i = 0; i < 100 && big.sideways().scroll < big.sideways().slide - 1; i++) await sleep(100);
							const slid = big.sideways();
							const eleventh = cellOf(view, true, null, 0, 10).getBoundingClientRect();
							const onEleventh = { x: Math.min(eleventh.left + eleventh.width / 2, box.right - 60), y: columnFrom.y };
							await glide(side, onEleventh, 4);
							await frames(4);
							await release(onEleventh);
							const columnMs = preview.profile.frames ? preview.profile.drag / preview.profile.frames : null;
							preview.profile.on = false;
							const movedColumn = bigLines();
							const cellsOf = (line) => line.split('|').slice(1, -1).map((c) => c.trim());
							const expectedColumn = linesBefore.map((l) => {
								const cells = cellsOf(l);
								const [c] = cells.splice(1, 1);
								cells.splice(10, 0, c);
								return cells.join('|');
							});
							check('Own 98: column 2 held at the table\'s right side moves the table sideways, and let go on column 11, it lands there', slid.scroll >= slid.slide - 1 && slid.slide > 0 && movedColumn.map((l) => cellsOf(l).join('|')).join('\n') === expectedColumn.join('\n'), { slid, onEleventh, first: [cellsOf(movedColumn[0]).join('|').slice(0, 120), expectedColumn[0].slice(0, 120)] });
							results.push({ name: 'Own 98 drag work per frame (ms)', ok: true, detail: { row: rowMs, column: columnMs } });
							check('Own 98: a drag\'s own work stays within 1 ms a frame', rowMs !== null && rowMs <= 1 && columnMs !== null && columnMs <= 1, { rowMs, columnMs });
							await key('z', { meta: true });
							await leaveAll(view);
							await restore(view, bigText);

							// Own 98: scrolled to its end and moved sideways, the + below sits clear of the sideways scrollbar.
							// The table's end well inside the pane, so its bar is at rest under it. Putting the text back made the table anew.
							await sleep(600);
							const bigNow = models(view)[0];
							view.dispatch({ effects: view.constructor.scrollIntoView(bigNow.to, { y: 'end', yMargin: 150 }) });
							await sleep(600);
							await frames(4);
							bigNow.slideBy(100000);
							await sleep(300);
							const bar = bigNow.sideways().bar?.getBoundingClientRect() ?? null;
							const below = bigNow.boxes.filter((b) => b.isConnected).pop()?.querySelector('.table-row-btn')?.getBoundingClientRect() ?? null;
							// Aimed inside the table's box: the slide has moved the button's start out of it.
							const shownLeft = Math.max(below?.left ?? 0, bigNow.sidewaysBox()?.left ?? 0);
							const belowHit = below && document.elementFromPoint(shownLeft + 40, below.top + below.height / 2)?.closest('.table-row-btn');
							check('Own 98: in Table 2000 by 12, scrolled to its end and sideways, the + below sits clear of the scrollbar, and a press there reaches it', !!bar && !!below && below.bottom <= bar.top + 0.5 && !!belowHit, { bar: bar && [bar.top, bar.bottom], below: below && [below.top, below.bottom], hit: !!belowHit });
						});

						// Own 99: Frozen tables' Plants, scrolled so its header is pinned: a body row's grip moves the row, as with the
						// switch off. With the switch on, rows pin a grip's height below the pane's top (STA-116), so the pinned
						// header's column grips are in the pane: one dragged or clicked does what it does with the header at its place.
						// With the switch off, Obsidian's frozen table pins at the pane's top, its grips above it.
						await part(async () => {
							const frozenFor = async (on) => {
								preview.use(on);
								await sleep(400);
								view = await open('Frozen tables');
								await sleep(400);
								await leaveAll(view);
								const text = view.state.doc.toString();
								const start = text.indexOf('## Plants');
								view.dispatch({ effects: view.constructor.scrollIntoView(start, { y: 'start' }) });
								await sleep(400);
								const head = cellOf(view, on, 'Plants', 0, 0);
								view.scrollDOM.scrollTop += head.getBoundingClientRect().bottom - view.scrollDOM.getBoundingClientRect().top + 200;
								await sleep(500);
								await frames(4);
								const out = {};
								const pinnedTop = cellOf(view, on, 'Plants', 0, 1)?.getBoundingClientRect().top;
								out.band = on ? parseFloat(getComputedStyle(view.dom).getPropertyValue('--selectable-tables-band')) || 0 : 0;
								out.pinned = Math.abs(pinnedTop - (view.scrollDOM.getBoundingClientRect().top + out.band)) <= 2;
								// A body row a few rows below the pinned ones, dragged up one row.
								const pane = view.scrollDOM.getBoundingClientRect();
								const hit = document.elementFromPoint(pane.left + 100, pane.top + 260)?.closest('tr');
								const rowIndex = hit ? (on ? tableAt(view, 'Plants').cellAt(hit.cells[0])?.row : hit.rowIndex) : null;
								out.row = rowIndex;
								const rowGripEl = rowIndex ? (on ? await rowGripOf(tableAt(view, 'Plants'), rowIndex) : gripOf(view, false, 'Plants', 'row', rowIndex)) : null;
								if (rowGripEl) {
									const from = centre(rowGripEl);
									const above = cellOf(view, on, 'Plants', rowIndex - 1, 0).getBoundingClientRect();
									await press(from);
									await glide(from, { x: from.x, y: above.top + above.height / 2 });
									await release({ x: from.x, y: above.top + above.height / 2 });
									out.afterRow = view.state.doc.toString();
									await leaveAll(view);
									await restore(view, text);
									await sleep(300);
								}
								// The pinned header's grip for Bed, dragged onto Sown.
								const bed = gripOf(view, on, 'Plants', 'column', 1);
								const bedAt = bed && centre(bed);
								out.columnReachable = !!bed && document.elementFromPoint(bedAt.x, bedAt.y) === bed || !!bed?.contains(document.elementFromPoint(bedAt.x, bedAt.y));
								if (bed) {
									const sown = cellOf(view, on, 'Plants', 0, 2).getBoundingClientRect();
									await press(bedAt);
									await glide(bedAt, { x: sown.left + sown.width / 2, y: bedAt.y });
									await release({ x: sown.left + sown.width / 2, y: bedAt.y });
									out.afterColumn = view.state.doc.toString();
									await leaveAll(view);
									await restore(view, text);
									await sleep(300);
									// Right-clicked: its menu.
									const bedNow = gripOf(view, on, 'Plants', 'column', 1);
									if (on && bedNow) {
										// Still pinned, the grip in the band above the header.
										out.pinnedAtClick = Math.abs(cellOf(view, on, 'Plants', 0, 1).getBoundingClientRect().top - (view.scrollDOM.getBoundingClientRect().top + out.band)) <= 2;
										const at = centre(bedNow);
										await press(at, 'right');
										await release(at, 'right');
										out.pinnedMenu = titlesOf(menusShown()[0]);
										await closeMenus();
										await leaveAll(view);
									}
								}
								await restore(view, text);
								// The header at its place: Bed's grip dragged onto Sown.
								view.dispatch({ effects: view.constructor.scrollIntoView(start, { y: 'start' }) });
								await sleep(500);
								await frames(4);
								const bedHere = gripOf(view, on, 'Plants', 'column', 1);
								if (bedHere) {
									const from = centre(bedHere);
									out.placeReachable = document.elementFromPoint(from.x, from.y) === bedHere || bedHere.contains(document.elementFromPoint(from.x, from.y));
									const sown = cellOf(view, on, 'Plants', 0, 2).getBoundingClientRect();
									const to = { x: sown.left + sown.width / 2, y: from.y };
									await press(from);
									await glide(from, to);
									await release(to);
									out.afterPlaceColumn = view.state.doc.toString();
									await leaveAll(view);
									await restore(view, text);
									await sleep(300);
									const bedAgain = gripOf(view, on, 'Plants', 'column', 1);
									if (on && bedAgain) {
										const at = centre(bedAgain);
										await press(at, 'right');
										await release(at, 'right');
										out.placeMenu = titlesOf(menusShown()[0]);
										await closeMenus();
										await leaveAll(view);
									}
								}
								await restore(view, text);
								out.text = text;
								return out;
							};
							const frozenOff = await frozenFor(false);
							const frozenOn = await frozenFor(true);
							const plants = (text) => text?.slice(text.indexOf('## Plants'), text.indexOf('## Plants') + 900);
							check('Own 99: in Plants with its header pinned, a body row dragged up one row moves there, as with the switch off', frozenOn.pinned && frozenOn.row === frozenOff.row && frozenOn.afterRow === frozenOff.afterRow && frozenOn.afterRow !== frozenOn.text, { on: { pinned: frozenOn.pinned, row: frozenOn.row, text: plants(frozenOn.afterRow) }, off: { pinned: frozenOff.pinned, row: frozenOff.row, text: plants(frozenOff.afterRow) } });
							results.push({ name: 'Own 99 pinned header\'s column grip reachable (switch on, off)', ok: true, detail: [frozenOn.columnReachable, frozenOff.columnReachable] });
							check('Own 99: Plants\' rows pin a grip\'s height below the pane\'s top', frozenOn.pinned && frozenOn.band > 0, { on: { pinned: frozenOn.pinned, band: frozenOn.band }, off: { pinned: frozenOff.pinned } });
							check('Own 99: the pinned header\'s grip for Bed is in the pane, and dragged onto Sown it writes what the same drag writes with the header at its place', frozenOn.columnReachable && frozenOn.afterColumn === frozenOn.afterPlaceColumn, { on: { reachable: frozenOn.columnReachable, text: plants(frozenOn.afterColumn)?.slice(0, 300), place: plants(frozenOn.afterPlaceColumn)?.slice(0, 300) }, off: { reachable: frozenOff.columnReachable } });
							check('Own 99: a right-click on the pinned header\'s grip shows the same menu as at the header\'s place', frozenOn.pinnedAtClick && !!frozenOn.pinnedMenu?.length && frozenOn.pinnedMenu.join() === frozenOn.placeMenu?.join(), { pinnedAtClick: frozenOn.pinnedAtClick, pinned: frozenOn.pinnedMenu, place: frozenOn.placeMenu });
							check('Own 99: with the header at its place, Bed\'s grip dragged onto Sown puts Bed after Sown, as with the switch off', frozenOn.placeReachable && frozenOn.afterPlaceColumn === frozenOff.afterPlaceColumn && /\| Sown +\| Bed/.test(plants(frozenOn.afterPlaceColumn) ?? ''), { on: { reachable: frozenOn.placeReachable, text: plants(frozenOn.afterPlaceColumn)?.slice(0, 300) }, off: { reachable: frozenOff.placeReachable, text: plants(frozenOff.afterPlaceColumn)?.slice(0, 300) } });
						});
						await part(async () => {
							const deep = await deepGrip();
							const deepText = (text) => {
								const lines = (text ?? '').split('\n');
								const at = lines.findIndex((line) => !!tableMark(line));
								return lines.slice(at, at + 4).map((line) => line.slice(0, 160));
							};
							check('Own 99: past row 300 of Frozen table 2000 by 12, the pinned header\'s grip for Column 2 is in the pane, and dragged onto Column 3 it writes what the same drag writes at the table\'s top', deep.pinned && deep.reachable && !!deep.afterDeep && deep.afterDeep !== deep.text && deep.afterDeep === deep.afterPlace, { pinned: deep.pinned, reachable: deep.reachable, deep: deepText(deep.afterDeep), place: deepText(deep.afterPlace) });
							check('Own 99: there, a right-click on it shows the same menu as at the table\'s top', deep.deepPinnedAtClick && !!deep.deepMenu?.length && deep.deepMenu.join() === deep.placeMenu?.join(), { pinnedAtClick: deep.deepPinnedAtClick, deep: deep.deepMenu, place: deep.placeMenu });
							check('Own 99: nothing crashed, and the drawing matches the text', crashed(view) === 0 && rowsRight(view).length === 0, { crashed: crashed(view), rows: rowsRight(view).slice(0, 5) });
						});

						// Own 226 to Own 232 (BMT-180): in a frozen table moved sideways with its header pinned, a dragged row's
						// and column's blue line is drawn over what pins, in a layer of its own over the table: in Plants, a table
						// of one block, whose real header pins, and past row 300 of Frozen table 2000 by 12, where the one header
						// does. What's on top along the line is found by a hit test, with the line taking presses for that moment.
						await part(async () => {
							const linesFor = async (note, heading, deepRow, slide) => {
								view = await open(note);
								await sleep(800);
								await leaveAll(view);
								const text = view.state.doc.toString();
								const start = heading ? text.indexOf(`## ${heading}`) : 0;
								const model = () => models(view).find((m) => m.from > start);
								const pane = view.scrollDOM.getBoundingClientRect();
								const toPlace = async () => {
									if (heading) {
										view.dispatch({ effects: view.constructor.scrollIntoView(start, { y: 'start' }) });
										await sleep(500);
										await frames(4);
										view.scrollDOM.scrollTop += model().cellElement({ row: 0, column: 0 }).getBoundingClientRect().bottom - pane.top + 200;
									} else {
										const first = view.state.doc.lineAt(model().from).number;
										view.dispatch({ effects: view.constructor.scrollIntoView(view.state.doc.line(first + 2 + deepRow).from, { y: 'center' }) });
									}
									await sleep(800);
									await frames(4);
									const m = model();
									m.scrollSideways(-m.sideways().scroll);
									m.slideBy(slide);
									await sleep(400);
									await frames(4);
									return m;
								};
								const round = (n) => Math.round(n * 10) / 10;
								const lineCount = () => view.scrollDOM.querySelectorAll('.table-drag-target').length;
								const leftOver = () => view.scrollDOM.querySelectorAll('.table-drag-target, .selectable-tables-drag-layer, .selectable-tables-dragged, .selectable-tables-pressed-grip, .cm-table-widget.is-dragging').length;
								const layerLine = (kind) => view.scrollDOM.querySelector(`.selectable-tables-drag-layer .table-drag-target.mod-${kind}`);
								const onTop = (line, x, y) => {
									line.style.pointerEvents = 'auto';
									const el = document.elementFromPoint(x, y);
									line.style.pointerEvents = '';
									return el === line ? 'line' : `${el?.tagName ?? ''}.${el?.className?.toString().slice(0, 50) ?? ''}`;
								};
								// Its color, thickness and corners against a line in the table's own box, where a block's line was drawn.
								const look = (m, line) => {
									const before = createDiv(line.className);
									m.boxes.find((b) => b.isConnected).querySelector('.table-wrapper').appendChild(before);
									const was = getComputedStyle(before, '::after');
									const now = getComputedStyle(line, '::after');
									const size = line.classList.contains('mod-row') ? 'height' : 'width';
									const out = { same: now.backgroundColor === was.backgroundColor && now[size] === was[size] && now.borderRadius === was.borderRadius, color: now.backgroundColor, size: now[size] };
									before.remove();
									return out;
								};
								// How far a line lies from the nearest of the rows' or columns' edges drawn.
								const offEdge = (edges, at) => Math.min(...edges.map((e) => Math.abs(e - at)));
								const out = { note };
								let m = await toPlace();
								const area = m.dragArea(pane.top + pane.height / 2);
								out.setup = { pinned: m.pins.pinned, slid: m.sideways().scroll, rows: area.rows, strip: area.strip };
								if (!area.rows || area.strip === null) return out;
								const stripX = area.strip - 30;
								const freeX = area.strip + 60;
								// A row: the body row at the pane's middle, by its handle in the strip's copy, dragged two rows down.
								{
									const y = pane.top + pane.height * 0.45;
									const hit = document.elementFromPoint(freeX, y)?.closest('td');
									const row = hit ? m.cellAt(hit)?.row : null;
									await hoverAt({ x: stripX, y });
									const grip = Array.from(document.querySelectorAll('.selectable-tables-moving-grip')).find((g) => g.isConnected && m.cellAt(g)?.row === row);
									out.row = { row, grip: !!grip };
									if (grip) {
										const from = centre(grip);
										await press(from);
										const below = m.cellElement({ row: row + 2, column: 1 }).getBoundingClientRect();
										const to = { x: from.x, y: below.top + below.height / 2 + 2 };
										await glide(from, to);
										await frames(4);
										const line = layerLine('row');
										out.row.line = !!line;
										out.row.inBlocks = view.contentDOM.querySelectorAll('.table-drag-target').length;
										if (line) {
											const lr = line.getBoundingClientRect();
											const box = m.sidewaysBox();
											const strip = Array.from(view.contentDOM.querySelectorAll('.selectable-tables-strip')).find((s) => s.getBoundingClientRect().height > 0)?.getBoundingClientRect();
											const edges = [];
											for (let r = row - 1; r <= row + 4; r++) {
												const cell = m.cellElement({ row: r, column: 1 })?.getBoundingClientRect();
												if (cell) edges.push(cell.top, cell.bottom);
											}
											out.row.onTop = { frozen: onTop(line, stripX, lr.top), other: onTop(line, freeX + 100, lr.top), pastBox: onTop(line, box.right + 6, lr.top) };
											out.row.offEdge = round(offEdge(edges, lr.top));
											out.row.start = strip ? round(lr.left - strip.left) : null;
											out.row.look = look(m, line);
										}
										// Onto the pinned rows, clear of the band at the pane's top: no line, and the note scrolls up (BMT-183).
										const scrolled = view.scrollDOM.scrollTop;
										const pinnedY = Math.max(area.rows.top + (area.rows.bottom - area.rows.top) * 0.7, pane.top + 16 * devicePixelRatio + 4);
										await glide(to, { x: from.x, y: pinnedY }, 6);
										await frames(4);
										out.row.underPinned = { lines: lineCount(), scrolled: view.scrollDOM.scrollTop - scrolled };
										await glide({ x: from.x, y: pinnedY }, to, 4);
										await frames(3);
										out.row.back = lineCount();
										if (heading) {
											// A change from a second pane on the same note cancels the drag.
											const layoutBefore = app.workspace.getLayout();
											const second = app.workspace.getLeaf('split');
											await second.openFile(app.vault.getAbstractFileByPath(`${note}.md`), { state: { mode: 'source', source: false } });
											await sleep(400);
											const other = second.view.editor.cm;
											other.dispatch({ changes: { from: other.state.doc.length, insert: '\nFrom the second pane.' } });
											await sleep(300);
											out.row.afterCancel = leftOver();
											await release(to);
											out.row.afterRelease = leftOver();
											second.detach();
											await sleep(300);
											if (app.workspace.rootSplit.children.length > 1) {
												await app.workspace.changeLayout(layoutBefore);
												await sleep(800);
											}
											view = await open(note);
											await sleep(300);
										} else {
											await key('Escape');
											out.row.afterCancel = leftOver();
											await release(to);
											out.row.afterRelease = leftOver();
										}
									}
								}
								await leaveAll(view);
								await restore(view, text);
								m = await toPlace();
								// A column: the header cell drawn on top a little past the strip, by its handle above the pinned header,
								// dragged one column on; then over the frozen column; then held at the box's side, where the table moves.
								{
									const a = m.dragArea(pane.top + pane.height / 2);
									const headY = a.rows.top + 8;
									const head = document.elementFromPoint(a.strip + 150, headY)?.closest('th');
									const column = head ? m.cellAt(head)?.column : null;
									const body = document.elementFromPoint(freeX, pane.top + pane.height * 0.6)?.closest('tr');
									const edgesNow = () => Array.from(body?.cells ?? []).flatMap((cell) => {
										const r = cell.getBoundingClientRect();
										return [r.left, r.right];
									});
									if (head) await hoverAt({ x: a.strip + 150, y: headY });
									const grip = head?.querySelector(':scope > .table-col-drag-handle');
									out.column = { column, grip: !!grip, oneHeader: !!head?.closest('.selectable-tables-header') };
									const next = column !== null && column !== undefined ? body?.cells[column + 1]?.getBoundingClientRect() : null;
									if (grip && next) {
										const from = centre(grip);
										await press(from);
										const to = { x: next.left + next.width / 2 + 4, y: from.y };
										await glide(from, to);
										await frames(4);
										const line = layerLine('col');
										out.column.line = !!line;
										out.column.inBlocks = view.contentDOM.querySelectorAll('.table-drag-target').length;
										if (line) {
											const lr = line.getBoundingClientRect();
											const bar = m.sideways().bar?.getBoundingClientRect();
											out.column.onTop = { header: onTop(line, lr.left, headY), rows: onTop(line, lr.left, pane.top + pane.height * 0.5) };
											out.column.offEdge = round(offEdge(edgesNow(), lr.left));
											out.column.top = round(lr.top - a.rows.top);
											out.column.bottom = round(lr.bottom - Math.min(a.table.bottom, bar?.top ?? Infinity));
											out.column.look = look(m, line);
										}
										// Onto the frozen column: no line, and the table slides back toward its start (BMT-183), read on the first
										// frame there, before it's back.
										const over = { x: a.strip - 40, y: from.y };
										const slidOver = m.sideways().scroll;
										await glide(to, over, 6);
										await frames(1);
										out.column.underStrip = { lines: lineCount(), back: round(m.sideways().scroll - slidOver), slid: m.sideways().scroll };
										const side = { x: m.sidewaysBox().right - 3, y: from.y };
										await glide(over, side, 10);
										const slidFrom = m.sideways().scroll;
										preview.profile.on = true;
										preview.profile.drag = 0;
										preview.profile.frames = 0;
										let worst = 0;
										let seen = 0;
										for (let i = 0; i < 40; i++) {
											await frames(1);
											const l = layerLine('col');
											if (!l) continue;
											worst = Math.max(worst, offEdge(edgesNow(), l.getBoundingClientRect().left));
											seen++;
										}
										out.column.slid = { moved: round(m.sideways().scroll - slidFrom), frames: seen, worst: round(worst) };
										out.column.ms = preview.profile.frames ? preview.profile.drag / preview.profile.frames : null;
										preview.profile.on = false;
										await key('Escape');
										out.column.afterCancel = leftOver();
										await release(side);
										out.column.afterRelease = leftOver();
									}
								}
								// Deep in the long table, a row held at the pane's bottom as the note scrolls: its work a frame, timed.
								if (!heading) {
									await leaveAll(view);
									await restore(view, text);
									m = await toPlace();
									const y = pane.top + pane.height * 0.45;
									const hit = document.elementFromPoint(freeX, y)?.closest('td');
									const row = hit ? m.cellAt(hit)?.row : null;
									await hoverAt({ x: stripX, y });
									const grip = Array.from(document.querySelectorAll('.selectable-tables-moving-grip')).find((g) => g.isConnected && m.cellAt(g)?.row === row);
									if (grip) {
										const from = centre(grip);
										await press(from);
										preview.profile.on = true;
										preview.profile.drag = 0;
										preview.profile.frames = 0;
										const edge = { x: from.x, y: pane.bottom - 3 };
										await glide(from, edge);
										await sleep(1500);
										out.rowMs = preview.profile.frames ? preview.profile.drag / preview.profile.frames : null;
										preview.profile.on = false;
										await key('Escape');
										await release(edge);
									}
								}
								await leaveAll(view);
								await restore(view, text);
								out.kept = view.state.doc.toString() === text;
								out.crashed = crashed(view);
								return out;
							};
							const plantsLines = await linesFor('Frozen tables', 'Plants', null, 60);
							const deepLines = await linesFor('Frozen table 2000 by 12', null, 300, 80);
							const both = [plantsLines, deepLines];
							const setUp = (o) => o.setup.pinned.rows && o.setup.pinned.columns && o.setup.slid > 0 && !!o.setup.rows && o.setup.strip !== null;
							check('Own 226: in a frozen table moved sideways with its header pinned, a dragged row\'s line is drawn over the frozen column and the other columns, on a row\'s edge, from the frozen column\'s start, clipped at the table\'s box: in Plants and past row 300 of Frozen table 2000 by 12', both.every((o) => setUp(o) && o.row?.line && o.row.inBlocks === 0 && o.row.onTop?.frozen === 'line' && o.row.onTop.other === 'line' && o.row.onTop.pastBox !== 'line' && o.row.offEdge <= 1 && o.row.start !== null && Math.abs(o.row.start) <= 1), both.map((o) => ({ note: o.note, setup: o.setup, row: o.row })));
							check('Own 227: there, a dragged column\'s line is drawn over the pinned header and down the rows, on a column\'s edge, from the pinned header\'s top to the table\'s end or its scrollbar', both.every((o) => setUp(o) && o.column?.line && o.column.inBlocks === 0 && o.column.onTop?.header === 'line' && o.column.onTop.rows === 'line' && o.column.offEdge <= 1 && Math.abs(o.column.top) <= 1 && Math.abs(o.column.bottom) <= 1) && deepLines.column?.oneHeader === true, both.map((o) => ({ note: o.note, column: o.column })));
							check('Own 228: held at the table\'s side, the table moves, and the column\'s line lies on a column\'s edge in every frame', both.every((o) => o.column?.slid?.moved > 100 && o.column.slid.frames >= 30 && o.column.slid.worst <= 1), both.map((o) => ({ note: o.note, slid: o.column?.slid })));
							check('Own 229: on the pinned rows, or on the frozen column slid, no line shows, and the note scrolls up or the table slides back (BMT-183); back over the rows, it shows again', both.every((o) => o.row?.underPinned?.lines === 0 && o.row.underPinned.scrolled < 0 && o.row.back === 1 && o.column?.underStrip?.lines === 0 && o.column.underStrip.back < 0 && o.column.underStrip.slid > 0), both.map((o) => ({ note: o.note, underPinned: o.row?.underPinned, back: o.row?.back, underStrip: o.column?.underStrip })));
							check('Own 230: nothing of the drag is left after a change from a second pane, Escape, or letting go, and the note is as it was', both.every((o) => o.row?.afterCancel === 0 && o.row.afterRelease === 0 && o.column?.afterCancel === 0 && o.column.afterRelease === 0 && o.kept && o.crashed === 0), both.map((o) => ({ note: o.note, row: [o.row?.afterCancel, o.row?.afterRelease], column: [o.column?.afterCancel, o.column?.afterRelease], kept: o.kept, crashed: o.crashed })));
							check('Own 231: the line looks as a line in the table\'s own box does: its color, thickness and corners', both.every((o) => o.row?.look?.same && o.column?.look?.same), both.map((o) => ({ note: o.note, row: o.row?.look, column: o.column?.look })));
							results.push({ name: 'Own 232 drag work per frame in Frozen table 2000 by 12 (ms)', ok: true, detail: { row: deepLines.rowMs, column: deepLines.column?.ms } });
							check('Own 232: in Frozen table 2000 by 12, a drag\'s own work stays within 1 ms a frame, a row\'s as the note scrolls and a column\'s as the table moves', deepLines.rowMs != null && deepLines.rowMs <= 1 && deepLines.column?.ms != null && deepLines.column.ms <= 1, { row: deepLines.rowMs, column: deepLines.column?.ms });
						});

						// Own 233 to Own 238 (BMT-181): the first press on a row's handle after a drag that let go where it started
						// looked open, in a long frozen table: the release's click went to the block and selected the table whole, and
						// a press then has the editor take the box around the table's blocks out of the page and put it back, which
						// drops the browser's :active. The pressed handle now carries the plugin's own class for the whole press, and
						// the release's click is ignored. Judged by the class and the handle's computed cursor and colors, never by
						// :active, which the rebuild leaves false. Row 300 of both long notes, as Brian found it.
						await part(async () => {
							const PRESSED = '.selectable-tables-pressed-grip';
							// The pressed handle's look against Obsidian's held look, read from its variables in the same editor.
							const heldLook = (grip) => {
								const style = getComputedStyle(grip);
								const probe = view.dom.createDiv();
								probe.style.setProperty('background-color', 'var(--table-drag-handle-background-active)');
								probe.style.setProperty('color', 'var(--table-drag-handle-color-active)');
								const want = getComputedStyle(probe);
								const out = { cls: grip.matches(PRESSED), active: grip.matches(':active'), connected: grip.isConnected, cursor: style.cursor, opacity: style.opacity, background: style.backgroundColor, color: style.color, wantBackground: want.backgroundColor, wantColor: want.color };
								probe.remove();
								out.held = out.cls && out.connected && out.cursor === 'grabbing' && out.opacity === '1' && out.background === out.wantBackground && out.color === out.wantColor;
								return out;
							};
							const heldFor = async (note, row) => {
								view = await open(note);
								await sleep(1500);
								await leaveAll(view);
								const text = view.state.doc.toString();
								const model = () => models(view)[0];
								const first = view.state.doc.lineAt(model().from).number;
								// The row in the pane's middle, its place held for two frames: right after a long jump, the rows above it
								// are still taking their real heights. The table back at its start sideways, where an earlier check may have
								// slid it.
								const toRow = async () => {
									const sideways = model().sideways();
									if (sideways.scroll) model().scrollSideways(-sideways.scroll);
									for (let i = 0; i < 2; i++) {
										view.dispatch({ effects: view.constructor.scrollIntoView(view.state.doc.line(first + 1 + row).from, { y: 'center' }) });
										await sleep(600);
										let last = null;
										for (let j = 0; j < 30; j++) {
											await frames(2);
											const top = model()?.cellElement({ row, column: 0 })?.getBoundingClientRect().top ?? null;
											if (top !== null && last !== null && Math.abs(top - last) < 0.5) return;
											last = top;
										}
									}
								};
								// A row's handle, looked for again with the pointer away first, as a move inside the cell it was last over
								// finds nothing new.
								const gripFor = async (r) => {
									for (let i = 0; i < 3; i++) {
										const grip = await rowGripOf(model(), r);
										if (grip) return grip;
										await hoverAt({ x: 5, y: 5 });
									}
									throw new Error(`no handle for row ${r}`);
								};
								const columns = model().grid.columns(0);
								// A row selected as a range from its first cell to its last.
								const selected = (r) => {
									const cell = model()?.cell;
									const anchor = preview.cells(view)?.anchor;
									return cell?.row === r && cell.column === 0 && anchor?.row === r && anchor.column === columns - 1;
								};
								// The table selected whole: the note's selection on it, with none of its cells selected.
								const whole = () => tableSelected(view, model()) && !model()?.cell;
								const selection = () => ({ cell: model()?.cell ?? null, anchor: preview.cells(view)?.anchor ?? null, whole: whole() });
								const rowMiddle = (r) => {
									const rect = model().cellElement({ row: r, column: 0 }).getBoundingClientRect();
									return rect.top + rect.height / 2;
								};
								const out = { note };
								try {
									await toRow();
									// Steps 1 and 2: dragged two rows down and back without letting go, and let go where it started.
									const grip = await gripFor(row);
									const from = centre(grip);
									await press(from);
									out.firstPress = heldLook(grip);
									const down = { x: from.x, y: rowMiddle(row + 2) };
									await glide(from, down);
									out.dragging = !!view.contentDOM.querySelector('.cm-table-widget.is-dragging');
									await glide(down, from);
									await release(from);
									out.kept = view.state.doc.toString() === text;
									out.afterDrag = { row: selected(row), ...selection(), left: document.querySelectorAll(PRESSED).length };
									// Step 2: right after, row+3's handle pressed and held.
									const next = await gripFor(row + 3);
									const at = centre(next);
									await press(at);
									await sleep(400);
									out.secondPress = heldLook(next);
									// Step 3: still holding, moved down two rows and let go: the row lands there, selected, and Undo puts it back.
									const to = { x: at.x, y: rowMiddle(row + 5) };
									await glide(at, to);
									out.secondDragging = !!view.contentDOM.querySelector('.cm-table-widget.is-dragging');
									await release(to);
									out.landed = view.state.doc.line(first + 1 + row + 5).text.startsWith(`| Row ${row + 3} `);
									out.afterMove = { row: selected(row + 5), ...selection(), left: document.querySelectorAll(PRESSED).length };
									await key('z', { meta: true });
									out.undone = view.state.doc.toString() === text;
									await leaveAll(view);
									await restore(view, text);
									// Step 5: the table selected whole, as a press beside it selects it, then a row's handle pressed and held.
									await toRow();
									model().select(model());
									await sleep(300);
									out.whole = whole();
									const third = await gripFor(row + 3);
									const there = centre(third);
									await press(there);
									await sleep(400);
									out.wholePress = heldLook(third);
									await release(there);
									out.afterWholePress = { row: selected(row + 3), left: document.querySelectorAll(PRESSED).length };
								} catch (error) {
									out.error = String(error?.stack ?? error).slice(0, 300);
									await mouse('mouseReleased', { x: 5, y: 5 }, 0);
								}
								await leaveAll(view);
								await restore(view, text);
								out.crashed = crashed(view);
								out.rows = rowsRight(view).length;
								out.pressing = view.scrollDOM.matches('.selectable-tables-pressing');
								return out;
							};
							const held = [await heldFor('Frozen table 2000 by 12', 300), await heldFor('Table 2000 by 12', 300)];
							// Step 6: at the top of Table 2000 by 12, Column 2's handle dragged one column right and back, let go where it
							// started.
							const columnBack = {};
							{
								const text = view.state.doc.toString();
								const model = () => models(view)[0];
								const sideways = model().sideways();
								if (sideways.scroll) model().scrollSideways(-sideways.scroll);
								view.dispatch({ effects: view.constructor.scrollIntoView(model().from, { y: 'start', yMargin: 80 }) });
								await sleep(600);
								await frames(4);
								const grip = gripOf(view, true, null, 'column', 2);
								columnBack.grip = !!grip;
								if (grip) {
									const from = centre(grip);
									await press(from);
									const third = model().cellElement({ row: 0, column: 3 }).getBoundingClientRect();
									const right = { x: third.left + third.width / 2, y: from.y };
									await glide(from, right);
									columnBack.dragging = !!view.contentDOM.querySelector('.cm-table-widget.is-dragging');
									await glide(right, from);
									await release(from);
									const cell = model().cell;
									const anchor = preview.cells(view)?.anchor;
									columnBack.kept = view.state.doc.toString() === text;
									columnBack.selected = { cell, anchor, rows: model().grid.rows };
									columnBack.column = cell?.row === 0 && cell.column === 2 && anchor?.column === 2 && anchor.row === model().grid.rows - 1;
									columnBack.left = document.querySelectorAll(PRESSED).length;
								}
								await leaveAll(view);
								await restore(view, text);
							}
							check('Own 233: in both long notes, a row dragged two rows down and back, let go where it started, stays selected, with nothing moved and no handle left looking held', held.every((o) => o.dragging && o.kept && o.afterDrag.row && !o.afterDrag.whole && o.afterDrag.left === 0), held.map((o) => ({ note: o.note, error: o.error, dragging: o.dragging, kept: o.kept, afterDrag: o.afterDrag })));
							check('Own 234: right after, a press on the handle three rows down looks held for the whole press: the closed hand and Obsidian\'s held colors, as the first press does', held.every((o) => o.firstPress.held && o.secondPress.held), held.map((o) => ({ note: o.note, error: o.error, first: o.firstPress, second: o.secondPress })));
							check('Own 235: still holding, moved down two rows and let go, the row lands there and stays selected, and one Undo puts it back', held.every((o) => o.secondDragging && o.landed && o.afterMove.row && o.afterMove.left === 0 && o.undone), held.map((o) => ({ note: o.note, error: o.error, dragging: o.secondDragging, landed: o.landed, afterMove: o.afterMove, undone: o.undone })));
							check('Own 236: with the table selected whole, a press on a row\'s handle looks held, and let go, selects the row', held.every((o) => o.whole && o.wholePress.held && o.afterWholePress.row && o.afterWholePress.left === 0), held.map((o) => ({ note: o.note, error: o.error, whole: o.whole, press: o.wholePress, after: o.afterWholePress })));
							check('Own 237: at the top of Table 2000 by 12, Column 2 dragged one column right and back, let go where it started, stays selected as a column', columnBack.grip && columnBack.dragging && columnBack.kept && columnBack.column && columnBack.left === 0, columnBack);
							check('Own 238: the note\'s text can be selected again after a drag, and nothing crashed', held.every((o) => o.crashed === 0 && o.rows === 0 && !o.pressing), held.map(({ note, crashed, rows, pressing }) => ({ note, crashed, rows, pressing })));
						});

						// Own 239 to Own 243 (BMT-192): Undo of a drag selects the row or column the drag moved, back in its place, and
						// Redo selects it where the drag put it: the note's history puts back text and the note's selection, and the
						// plugin's selected cells aren't part of either, so they stayed where the drag left them. Row 300 of Frozen
						// table 2000 by 12, as Brian found it, then Room and Cactus in Two report tables.
						await part(async () => {
							const undoDrag = { note: 'Frozen table 2000 by 12' };
							{
								view = await open('Frozen table 2000 by 12');
								await sleep(1500);
								await leaveAll(view);
								const text = view.state.doc.toString();
								const model = () => models(view)[0];
								const first = view.state.doc.lineAt(model().from).number;
								const columns = model().grid.columns(0);
								const selection = () => ({ cell: model()?.cell ?? null, anchor: preview.cells(view)?.anchor ?? null });
								const rowSelected = (r) => {
									const { cell, anchor } = selection();
									return cell?.row === r && cell.column === 0 && anchor?.row === r && anchor.column === columns - 1;
								};
								// Undo and Redo select their cells once the rows are drawn from the text they put back: waited for, up to 2 s.
								const selects = async (want) => {
									for (let i = 0; i < 40 && !want(); i++) await sleep(50);
									await frames(3);
									return want();
								};
								const rowTop = (r) => model()?.cellElement({ row: r, column: 0 })?.getBoundingClientRect().top ?? null;
								const rowMiddle = (r) => {
									const rect = model().cellElement({ row: r, column: 0 }).getBoundingClientRect();
									return rect.top + rect.height / 2;
								};
								try {
									const sideways = model().sideways();
									if (sideways.scroll) model().scrollSideways(-sideways.scroll);
									for (let i = 0; i < 2; i++) {
										view.dispatch({ effects: view.constructor.scrollIntoView(view.state.doc.line(first + 1 + 300).from, { y: 'center' }) });
										await sleep(600);
										let last = null;
										for (let j = 0; j < 30; j++) {
											await frames(2);
											const top = rowTop(300);
											if (top !== null && last !== null && Math.abs(top - last) < 0.5) break;
											last = top;
										}
									}
									// Step 1: Row 300's handle dragged five rows down and let go, then Cmd+Z.
									let grip = null;
									for (let i = 0; i < 3 && !grip; i++) {
										grip = await rowGripOf(model(), 300);
										if (!grip) await hoverAt({ x: 5, y: 5 });
									}
									const from = centre(grip);
									await press(from);
									const to = { x: from.x, y: rowMiddle(305) };
									await glide(from, to);
									await release(to);
									undoDrag.landed = view.state.doc.line(first + 1 + 305).text.startsWith('| Row 300 ');
									undoDrag.afterDrag = rowSelected(305);
									await hoverAt({ x: 5, y: 5 });
									const top290 = rowTop(290);
									await key('z', { meta: true });
									undoDrag.undoSelects = await selects(() => rowSelected(300));
									undoDrag.undone = view.state.doc.toString() === text;
									undoDrag.afterUndo = { ...selection(), moved290: top290 === null || rowTop(290) === null ? null : Math.round((rowTop(290) - top290) * 10) / 10 };
									// The frozen Name column's copy of Row 300, drawn on top, shows the range too.
									const shown = model().drawnCell({ row: 300, column: 0 });
									undoDrag.copy = { pinned: !!shown && shown !== model().cellElement({ row: 300, column: 0 }), framed: !!shown?.classList.contains('is-selected') };
									// Step 2: Cmd+Shift+Z moves it again, selected there; Cmd+Z once more puts it back, selected.
									await key('z', { meta: true, shift: true });
									undoDrag.redoSelects = await selects(() => rowSelected(305));
									undoDrag.redone = view.state.doc.line(first + 1 + 305).text.startsWith('| Row 300 ');
									await key('z', { meta: true });
									undoDrag.againSelects = await selects(() => rowSelected(300));
									undoDrag.again = view.state.doc.toString() === text;
									// The keys go on from the row Undo selected: ↑ ends the range at its first cell, ↓ goes to the row below.
									await real('ArrowUp');
									const up = selection();
									await real('ArrowDown');
									const down = selection();
									undoDrag.keys = { up, down, ok: up.cell?.row === 300 && up.cell.column === 0 && !up.anchor && down.cell?.row === 301 && down.cell.column === 0 };
									undoDrag.drawn = { crashed: crashed(view), rows: rowsRight(view).length };
								} catch (error) {
									undoDrag.error = String(error?.stack ?? error).slice(0, 300);
									await mouse('mouseReleased', { x: 5, y: 5 }, 0);
								}
								await leaveAll(view);
								await restore(view, text);
							}
							check('Own 239: in Frozen table 2000 by 12, Row 300 dragged five rows down lands there selected, and Cmd+Z puts it back selected as a row, Row 305 not, with Row 290 staying put', undoDrag.landed && undoDrag.afterDrag && undoDrag.undone && undoDrag.undoSelects && undoDrag.afterUndo?.moved290 !== null && Math.abs(undoDrag.afterUndo.moved290) <= 1, undoDrag);
							check('Own 239: the frozen column\'s copy of Row 300 shows the range too', undoDrag.copy?.pinned && undoDrag.copy.framed, undoDrag.copy);
							check('Own 240: Cmd+Shift+Z moves Row 300 down five rows again, selected there, and Cmd+Z once more selects it back in its place', undoDrag.redone && undoDrag.redoSelects && undoDrag.again && undoDrag.againSelects, undoDrag);
							check('Own 240: after Undo, the keys go on from Row 300, and the drawing matches the text', undoDrag.keys?.ok && undoDrag.drawn?.crashed === 0 && undoDrag.drawn.rows === 0, { keys: undoDrag.keys, drawn: undoDrag.drawn });
						});
						await part(async () => {
							const undoColumn = {};
							{
								view = await open('Two report tables');
								await sleep(300);
								await leaveAll(view);
								const text = view.state.doc.toString();
								const model = () => tableAt(view, null);
								const selection = () => ({ cell: model()?.cell ?? null, anchor: preview.cells(view)?.anchor ?? null });
								const columnSelected = (c) => {
									const { cell, anchor } = selection();
									return cell?.row === 0 && cell.column === c && anchor?.row === model().grid.rows - 1 && anchor.column === c;
								};
								const rowSelected = (r) => {
									const { cell, anchor } = selection();
									return cell?.row === r && cell.column === 0 && anchor?.row === r && anchor.column === model().grid.columns(r) - 1;
								};
								const selects = async (want) => {
									for (let i = 0; i < 40 && !want(); i++) await sleep(50);
									await frames(2);
									return want();
								};
								try {
									// Step 3: Room's handle dragged one column right, then Cmd+Z and Cmd+Shift+Z.
									const room = gripOf(view, true, null, 'column', 1);
									const start = centre(room);
									await press(start);
									const notes = cellOf(view, true, null, 0, 2).getBoundingClientRect();
									const end = { x: notes.left + notes.width / 2, y: start.y };
									await glide(start, end);
									await release(end);
									undoColumn.moved = /\| Plant +\| Notes +\| Room/.test(view.state.doc.toString()) && columnSelected(2);
									await key('z', { meta: true });
									undoColumn.undoSelects = await selects(() => columnSelected(1));
									undoColumn.undone = view.state.doc.toString() === text;
									undoColumn.afterUndo = selection();
									await key('z', { meta: true, shift: true });
									undoColumn.redoSelects = await selects(() => columnSelected(2));
									undoColumn.redone = /\| Plant +\| Notes +\| Room/.test(view.state.doc.toString());
									undoColumn.afterRedo = selection();
									await key('z', { meta: true });
									await selects(() => columnSelected(1));
									undoColumn.back = view.state.doc.toString() === text;
									await leaveAll(view);
									// Step 7: Cactus dragged above Fern, a click in the text below the table, then Cmd+Z: Cactus goes back,
									// selected as a row.
									const cactus = await rowGripOf(model(), 3);
									const from = centre(cactus);
									await press(from);
									const fern = cellOf(view, true, null, 1, 0).getBoundingClientRect();
									const to = { x: from.x, y: fern.top + fern.height / 2 };
									await glide(from, to);
									await release(to);
									undoColumn.cactusMoved = /\| Cactus[^\n]*\n\| Fern/.test(view.state.doc.toString()) && rowSelected(1);
									const line = view.state.doc.toString().indexOf('A short line between');
									const coords = view.coordsAtPos(line + 3);
									const inText = { x: coords.left + 2, y: (coords.top + coords.bottom) / 2 };
									await press(inText);
									await release(inText);
									undoColumn.clickedAway = !model()?.cell && view.state.selection.main.head > model().to;
									await key('z', { meta: true });
									undoColumn.cactusSelects = await selects(() => rowSelected(3));
									undoColumn.cactusUndone = view.state.doc.toString() === text;
									undoColumn.afterCactus = selection();
									undoColumn.drawn = { crashed: crashed(view), rows: rowsRight(view).length };
								} catch (error) {
									undoColumn.error = String(error?.stack ?? error).slice(0, 300);
									await mouse('mouseReleased', { x: 5, y: 5 }, 0);
								}
								await leaveAll(view);
								await restore(view, text);
							}
							check('Own 241: in Two report tables, Room dragged one column right lands after Notes selected; Cmd+Z puts it back selected as a column, and Cmd+Shift+Z moves it again, selected', undoColumn.moved && undoColumn.undone && undoColumn.undoSelects && undoColumn.redone && undoColumn.redoSelects && undoColumn.back, undoColumn);
							check('Own 243: after a drag and a click in the text below the table, Cmd+Z puts the row back selected, and the drawing matches the text', undoColumn.cactusMoved && undoColumn.clickedAway && undoColumn.cactusUndone && undoColumn.cactusSelects && undoColumn.drawn?.crashed === 0 && undoColumn.drawn.rows === 0, undoColumn);
						});
						// Own 246 to Own 252 (BMT-183): on the pinned rows deep in a table, or on the frozen columns with the table moved
						// sideways, a dragged row or column lands nowhere: no line, its moving handle on top, and the note scrolls up, or
						// the table slides back, until they're in their own place at the table's top or start, where it lands as in
						// Obsidian's table. In Frozen table 2000 by 12 past row 300, Plants with its header pinned, and Tools, which
						// freezes only its header row, under Baseline and Minimal.
						await part(async () => {
							const pinnedDrops = async (note, heading) => {
								const out = { note, theme: app.customCss.theme };
								view = await open(note);
								await sleep(800);
								await leaveAll(view);
								const text = view.state.doc.toString();
								const start = heading ? text.indexOf(`## ${heading}`) : 0;
								const model = () => models(view).find((each) => each.from > start);
								const first = view.state.doc.lineAt(model().from).number;
								const pane = view.scrollDOM.getBoundingClientRect();
								const round = (n) => Math.round(n * 10) / 10;
								const lines = () => view.scrollDOM.querySelectorAll('.table-drag-target');
								// Deep in the table, or its header pinned 600 px in, so a hold near the pane's top can't reach the table's top
								// before it's measured, moved sideways by what `slide` gives.
								const toPlace = async (slide) => {
									if (heading) {
										view.dispatch({ effects: view.constructor.scrollIntoView(start, { y: 'start' }) });
										await sleep(500);
										await frames(4);
										view.scrollDOM.scrollTop += model().cellElement({ row: 0, column: 0 }).getBoundingClientRect().bottom - pane.top + 600;
									} else view.dispatch({ effects: view.constructor.scrollIntoView(view.state.doc.line(first + 1 + 300).from, { y: 'center' }) });
									await sleep(800);
									await frames(4);
									const m = model();
									m.scrollSideways(-m.sideways().scroll);
									if (slide) m.slideBy(slide(m));
									await sleep(400);
									await frames(4);
									return m;
								};
								// Whether the moving handle is what's on top at its ends and its middle, inside the pane and the table's box: held
								// near the pane's top, its upper half lies above the pane, which clips it as it clips the note.
								const onTop = (m, kind) => {
									const copy = document.querySelector('.selectable-tables-dragged');
									if (!copy) return false;
									const r = copy.getBoundingClientRect();
									const box = m.sidewaysBox();
									const points = kind === 'row' ? [r.top + 3, r.top + r.height / 2, r.bottom - 3].filter((y) => y > pane.top + 1 && y < pane.bottom - 1).map((y) => [r.left + r.width / 2, y]) : [r.left + 3, r.left + r.width / 2, r.right - 3].filter((x) => x > box.left + 1 && x < box.right - 1).map((x) => [x, r.top + r.height / 2]);
									return points.length > 0 && points.every(([x, y]) => {
										const hit = document.elementFromPoint(x, y);
										return !!hit && (hit === copy || copy.contains(hit));
									});
								};
								// Frames held at a place: how many showed a line or not the handle on top, and how far the note scrolled or
								// the table slid in each.
								const hold = async (m, kind, n, until) => {
									const seen = { frames: 0, lines: 0, hidden: 0, moves: [] };
									for (let i = 0; i < n; i++) {
										const was = kind === 'row' ? view.scrollDOM.scrollTop : m.sideways().scroll;
										if (until?.()) break;
										await frames(1);
										seen.frames++;
										if (until?.()) break;
										if (lines().length) seen.lines++;
										if (!onTop(m, kind)) seen.hidden++;
										seen.moves.push((kind === 'row' ? view.scrollDOM.scrollTop : m.sideways().scroll) - was);
									}
									seen.mean = seen.moves.length ? round(seen.moves.reduce((a, b) => a + b, 0) / seen.moves.length) : null;
									delete seen.moves;
									return seen;
								};
								let m = await toPlace(null);
								const area = m.lineArea(pane.top + pane.height / 2);
								out.setup = { rows: !!area?.rows, strip: area?.strip ?? null, frozen: area?.frozen ?? null };
								if (!area?.rows || area.strip === null) return out;
								// A row: the body row at the pane's middle, by its handle.
								const pressRow = async () => {
									const a = m.lineArea(pane.top + pane.height / 2);
									const row = m.cellAt(document.elementFromPoint(a.strip + 60, pane.top + pane.height * 0.5)?.closest('td'))?.row;
									const grip = row ? await rowGripOf(m, row) : null;
									if (!grip) return null;
									const from = centre(grip);
									await press(from);
									return { row, from, a };
								};
								out.row = {};
								try {
									let pressed = await pressRow();
									if (pressed) {
										const { from, a } = pressed;
										// Just below the pinned rows: the line on the edge of the row drawn there, kept to the pinned rows' bottom.
										const below = { x: from.x, y: a.rows.bottom + 6 };
										await glide(from, below, 8);
										await frames(3);
										const drawn = document.elementFromPoint(a.strip + 60, below.y)?.closest('tr')?.getBoundingClientRect();
										const line = lines()[0]?.getBoundingClientRect();
										out.row.below = { line: line ? round(line.top) : null, expected: drawn ? round(Math.max(drawn.top, a.rows.bottom)) : null };
										// On the pinned rows, low and then high: no line, the handle on top, the note scrolling up, faster high.
										const low = { x: from.x, y: a.rows.bottom - 8 };
										const high = { x: from.x, y: a.pane.top + 3 };
										await glide(below, low, 2);
										out.row.low = await hold(m, 'row', 10);
										await glide(low, high, 3);
										out.row.high = await hold(m, 'row', 10);
										// Let go there: nothing moves.
										await release(high);
										out.row.letGo = view.state.doc.toString() === text;
									}
									await leaveAll(view);
									await restore(view, text);
									// Held high until the table's top is back: the line shows again, and a drop on Row 1 puts the row under the
									// header; Cmd+Z puts it back.
									m = await toPlace(null);
									pressed = await pressRow();
									if (pressed) {
										const { row, from, a } = pressed;
										const high = { x: from.x, y: a.pane.top + 3 };
										await glide(from, high, 6);
										preview.profile.on = true;
										preview.profile.drag = 0;
										preview.profile.frames = 0;
										const began = performance.now();
										out.row.back = await hold(m, 'row', 4000, () => !m.lineArea(high.y)?.rows || performance.now() - began > 25000);
										out.row.ms = preview.profile.frames ? round((preview.profile.drag / preview.profile.frames) * 100) / 100 : null;
										preview.profile.on = false;
										out.row.backIn = Math.round(performance.now() - began);
										out.row.reached = !m.lineArea(high.y)?.rows;
										const clear = { x: from.x, y: a.pane.top + 60 };
										await glide(high, clear, 1);
										await frames(3);
										const one = m.cellElement({ row: 1, column: 1 })?.getBoundingClientRect();
										if (one) {
											const to = { x: from.x, y: one.top + one.height / 2 };
											await glide(clear, to, 3);
											await frames(3);
											const now = m.cellElement({ row: 1, column: 1 }).getBoundingClientRect();
											const line = lines()[0]?.getBoundingClientRect();
											out.row.onRow1 = { line: line ? round(line.top - now.top) : null };
											const moved = view.state.doc.line(first + 1 + row).text;
											await release(to);
											out.row.dropped = view.state.doc.line(first + 2).text === moved;
											await key('z', { meta: true });
											await sleep(300);
											out.row.undone = view.state.doc.toString() === text;
										} else await release(clear);
									}
								} catch (error) {
									out.row.error = String(error?.stack ?? error).slice(0, 300);
									await mouse('mouseReleased', { x: 5, y: 5 }, 0);
								}
								await leaveAll(view);
								await restore(view, text);
								// A column: the second after the frozen ones, moved sideways to just past the strip, by its handle onto the
								// frozen columns.
								const column = area.frozen.columns + 2;
								const slide = (mm) => {
									const layout = mm.columnLayout();
									return layout.left + layout.columns[column].start - mm.lineArea(pane.top + pane.height / 2).strip - 10;
								};
								const pressColumn = async () => {
									const a = m.lineArea(pane.top + pane.height / 2);
									const layout = m.columnLayout();
									const x = layout.left + (layout.columns[column].start + layout.columns[column].end) / 2;
									const y = a.rows ? a.rows.top + 8 : m.cellElement({ row: 0, column }).getBoundingClientRect().top + 8;
									await hoverAt({ x, y });
									const grip = document.elementFromPoint(x, y)?.closest('th')?.querySelector(':scope > .table-col-drag-handle');
									if (!grip) return null;
									const from = centre(grip);
									await press(from);
									return { from, a, over: { x: (a.inner.left + a.strip) / 2, y: from.y } };
								};
								out.column = { column };
								try {
									m = await toPlace(slide);
									let pressed = await pressColumn();
									if (pressed) {
										// Let go on the frozen column while still moved sideways: nothing moves.
										await glide(pressed.from, pressed.over, 8);
										out.column.on = await hold(m, 'column', 1);
										out.column.slidAtRelease = m.sideways().scroll;
										await release(pressed.over);
										out.column.letGo = view.state.doc.toString() === text;
									}
									await leaveAll(view);
									await restore(view, text);
									m = await toPlace(slide);
									pressed = await pressColumn();
									if (pressed) {
										// Held there until the table is at its start: no line while it's moved, the handle on top; then the line on
										// the frozen column's start edge, and a drop there makes the column the first, frozen; Cmd+Z puts it back.
										await glide(pressed.from, pressed.over, 8);
										preview.profile.on = true;
										preview.profile.drag = 0;
										preview.profile.frames = 0;
										const began = performance.now();
										out.column.back = await hold(m, 'column', 600, () => m.sideways().scroll === 0 || performance.now() - began > 5000);
										out.column.ms = preview.profile.frames ? round((preview.profile.drag / preview.profile.frames) * 100) / 100 : null;
										preview.profile.on = false;
										out.column.reached = m.sideways().scroll === 0;
										await frames(3);
										const name = m.drawnCell({ row: 0, column: 0 }).getBoundingClientRect();
										const to = { x: name.left + 10, y: pressed.from.y };
										await glide(pressed.over, to, 2);
										await frames(3);
										const line = lines()[0]?.getBoundingClientRect();
										out.column.atStart = { line: line ? round(line.left - name.left) : null, onTop: onTop(m, 'column') };
										const header = view.state.doc.line(first).text.split('|');
										await release(to);
										const after = view.state.doc.line(first).text.split('|');
										out.column.dropped = after[1]?.trim() === header[column + 1]?.trim() && after[2]?.trim() === header[1]?.trim();
										await frames(4);
										const now = model();
										out.column.frozen = now.pins.room.columns === area.frozen.columns && now.pins.stripEdge(now.rtl) !== null && (now.drawnCell({ row: 0, column: 0 })?.textContent ?? '').trim() === (now.cellElement({ row: 0, column: 0 })?.textContent ?? '-').trim();
										await key('z', { meta: true });
										await sleep(300);
										out.column.undone = view.state.doc.toString() === text;
									}
								} catch (error) {
									out.column.error = String(error?.stack ?? error).slice(0, 300);
									await mouse('mouseReleased', { x: 5, y: 5 }, 0);
								}
								await leaveAll(view);
								await restore(view, text);
								out.kept = view.state.doc.toString() === text;
								out.crashed = crashed(view);
								out.leftOver = view.scrollDOM.querySelectorAll('.table-drag-target, .selectable-tables-drag-layer, .selectable-tables-dragged, .selectable-tables-pressed-grip, .cm-table-widget.is-dragging').length;
								return out;
							};
							const themeBefore = app.customCss.theme;
							const drops = [];
							try {
								for (const theme of ['Baseline', 'Minimal']) {
									app.customCss.setTheme(theme);
									await sleep(1200);
									drops.push(await pinnedDrops('Frozen table 2000 by 12', null));
									drops.push(await pinnedDrops('Frozen tables', 'Plants'));
									drops.push(await pinnedDrops('Frozen tables', 'Tools'));
								}
							} finally {
								app.customCss.setTheme(themeBefore);
								await sleep(800);
							}
							const set = (o) => o.setup?.rows && o.setup.strip !== null;
							const rowsOf = (o) => ({ note: o.note, theme: o.theme, setup: o.setup, row: o.row });
							const columnsOf = (o) => ({ note: o.note, theme: o.theme, setup: o.setup, column: o.column });
							check('Own 246: on the pinned rows deep in a table, a dragged row shows no line, its handle stays on top at its ends and middle, and the note scrolls up, faster near the pane\'s top; let go there, nothing moves: Frozen table 2000 by 12, Plants and Tools, under Baseline and Minimal', drops.every((o) => set(o) && o.row.low?.frames >= 5 && o.row.low.lines === 0 && o.row.low.hidden === 0 && o.row.low.mean < 0 && o.row.high?.lines === 0 && o.row.high.hidden === 0 && o.row.high.mean < o.row.low.mean * 2 && o.row.letGo), drops.map(rowsOf));
							check('Own 247: just below the pinned rows, the line is on the edge of the row drawn there, kept to the pinned rows\' bottom', drops.every((o) => set(o) && o.row.below?.line !== null && o.row.below.expected !== null && Math.abs(o.row.below.line - o.row.below.expected) <= 1), drops.map(rowsOf));
							check('Own 248: held there, the note scrolls up until the table\'s top is back, with no line and the handle on top the whole way; dropped on Row 1, the row lands right under the header, and Cmd+Z puts it back', drops.every((o) => set(o) && o.row.reached && o.row.back?.lines === 0 && o.row.back.hidden === 0 && o.row.onRow1?.line !== null && Math.abs(o.row.onRow1.line) <= 1 && o.row.dropped && o.row.undone), drops.map(rowsOf));
							check('Own 249: on the frozen columns with the table moved sideways, a dragged column shows no line, its handle stays on top, and the table slides back; let go there, nothing moves', drops.every((o) => set(o) && o.column.on?.lines === 0 && o.column.on.hidden === 0 && o.column.on.mean < 0 && o.column.slidAtRelease > 0 && o.column.letGo && o.column.back?.lines === 0 && o.column.back.hidden === 0), drops.map(columnsOf));
							check('Own 250: once the table is at its start, the line shows on the first frozen column\'s start edge, with the handle on top; let go, the column is first and frozen, and Cmd+Z puts it back', drops.every((o) => set(o) && o.column.reached && o.column.atStart?.line !== null && Math.abs(o.column.atStart.line) <= 1 && o.column.atStart.onTop && o.column.dropped && o.column.frozen && o.column.undone), drops.map(columnsOf));
							const deepDrops = drops.filter((o) => o.note === 'Frozen table 2000 by 12');
							results.push({ name: 'Own 251 drag work per frame scrolling or sliding back in Frozen table 2000 by 12 (ms)', ok: true, detail: deepDrops.map((o) => ({ theme: o.theme, row: o.row?.ms, rowBackIn: o.row?.backIn, column: o.column?.ms })) });
							check('Own 251: in Frozen table 2000 by 12, a drag\'s own work stays within 1 ms a frame as the note scrolls up or the table slides back', deepDrops.length === 2 && deepDrops.every((o) => o.row?.ms != null && o.row.ms <= 1 && o.column?.ms != null && o.column.ms <= 1), deepDrops.map((o) => ({ theme: o.theme, row: o.row?.ms, column: o.column?.ms })));
							check('Own 252: nothing of the drags is left, the notes are as they were, and nothing crashed', drops.every((o) => o.kept && o.crashed === 0 && o.leftOver === 0), drops.map(({ note, theme, kept, crashed: c, leftOver }) => ({ note, theme, kept, crashed: c, leftOver })));
						});
					} finally {
						await closeMenus();
						preview.profile.on = false;
						if (hadNative) config.nativeMenus = nativeBefore;
						else delete config.nativeMenus;
						app.updateUseNativeMenu();
						view = await open('Watering schedule');
						await sleep(300);
						for (const name of touched) {
							const file = app.vault.getAbstractFileByPath(`${name}.md`);
							if ((await app.vault.read(file)) !== onDiskBefore[name]) await app.vault.modify(file, onDiskBefore[name]);
						}
						preview.use(false);
						await sleep(300);
					}
				}
				if ((!window.__checkCellsOnly || window.__checkShadesOnly) && !window.__checkEditsOnly && !window.__checkDragsOnly && !window.__checkClicksOnly) {
					// --- Shadows under the pinned rows and beside the frozen columns of the plugin's frozen tables (STA-41), on a
					// computer: each fades by an opacity animation on a timeline the scroll drives. Their opacities come from
					// computed styles, which follow the timelines, the joins from where the one header's shadow lies as each passes,
					// the look at rest and across joins from the window's own pictures. Run alone with
					// window.__checkCellsOnly and __checkShadesOnly both true.
					preview.use(true);
					await sleep(400);
					const touched = ['Frozen tables', 'Frozen table 2000 by 12'];
					const onDiskBefore = {};
					for (const name of touched) onDiskBefore[name] = await app.vault.read(app.vault.getAbstractFileByPath(`${name}.md`));
					const port = (view) => view.scrollDOM.getBoundingClientRect().top + view.scrollDOM.clientTop;
					// Where rows pin: a grip's height below the pane's top (STA-116).
					const pinAt = (view) => port(view) + (parseFloat(getComputedStyle(view.dom).getPropertyValue('--selectable-tables-band')) || 0);
					const opacity = (el, pseudo) => (el ? parseFloat(getComputedStyle(el, pseudo).opacity) : NaN);
					const near = (a, b, by = 0.08) => Math.abs(a - b) <= by;
					const round = (n) => Math.round(n * 100) / 100;
					const line = parseFloat(getComputedStyle(document.body).getPropertyValue('--table-border-width')) || 1;
					const named = (view, heading) => {
						const at = view.state.doc.toString().indexOf(`## ${heading}`);
						return models(view).find((model) => model.from > at);
					};
					const oc = (view) => preview.openCell(view);
					const pointAt = async ({ x, y }) => {
						await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
						await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
						await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
						await sleep(400);
						await frames(3);
					};
					const escape = async () => {
						for (let i = 0; i < 2; i++) {
							const event = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, unmodifiedText: macChar('Escape') };
							await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'rawKeyDown' });
							await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
							await sleep(200);
						}
					};
					// A table's row shadows in the page: how much of each shows, its fades multiplied, where it lies down from the
					// pane's top, and the part of it that nothing clips. A long table has one, under its one header, which no block
					// clips; a table of one block has its own, in its block.
					const rowShades = (view, model) => {
						const out = [];
						const head = model.pins.head;
						if (head) {
							const s = head.rail.shade.getBoundingClientRect();
							out.push({ block: 'header', shows: round(opacity(head.rail.fade) * opacity(head.rail.fade, '::after')), top: round(s.top - port(view)), from: round(s.top - port(view)), to: round(s.bottom - port(view)) });
						}
						for (const block of model.blocks) {
							const shade = block?.dom.isConnected ? model.pins.parts.get(block)?.shadeRail : null;
							if (!shade) continue;
							const s = shade.shade.getBoundingClientRect();
							const b = block.dom.getBoundingClientRect();
							out.push({ block: block.index, shows: round(opacity(shade.fade) * opacity(shade.fade, '::after')), top: round(s.top - port(view)), from: round(Math.max(s.top, b.top) - port(view)), to: round(Math.min(s.bottom, b.bottom) - port(view)) });
						}
						return out;
					};
					// The row shadow that shows.
					const rowShade = (view, model) => rowShades(view, model).find((shade) => shade.to > shade.from + 0.5) ?? { shows: 0, top: NaN };
					const strips = (model) => model.blocks.filter((block) => block?.dom.isConnected).map((block) => model.pins.parts.get(block)?.strip?.box).filter(Boolean);
					const columnShade = (model) => {
						const strip = strips(model)[0];
						if (!strip) return { shows: 0, gap: NaN };
						const r = strip.getBoundingClientRect();
						return { shows: round(opacity(strip, '::after')), gap: round(r.left + parseFloat(getComputedStyle(strip, '::after').left) - (r.right - line)) };
					};
					// Puts the table's top `down` px above where rows pin, aimed again until it's there: rows drawn take their real
					// heights.
					const aimTop = async (view, model, down) => {
						for (let i = 0; i < 8; i++) {
							const off = model.blocks[0].table.getBoundingClientRect().top - pinAt(view) + down;
							if (Math.abs(off) < 0.3) return;
							view.scrollDOM.scrollTop += off;
							await frames(3);
						}
					};
					// Puts the table's end `left` px below where the pinned rows start to leave with it.
					const aimEnd = async (view, model, left) => {
						for (let i = 0; i < 8; i++) {
							const off = model.blocks[0].table.getBoundingClientRect().bottom - port(view) - model.pins.room.height - left;
							if (Math.abs(off) < 0.3) return;
							view.scrollDOM.scrollTop += off;
							await frames(3);
						}
					};
					const slideTo = async (model, x) => {
						const bar = model.sideways().bar;
						if (bar) bar.scrollLeft = x;
						await frames(4);
					};
					// The window's picture of the pane's top 400 px.
					const picture = async (view) => {
						const p = view.scrollDOM.getBoundingClientRect();
						const shot = await window.electron.remote.getCurrentWebContents().capturePage({ x: Math.round(p.left), y: Math.round(p.top), width: Math.round(p.width) - 12, height: 400 });
						return shot.toBitmap();
					};
					const hidden = document.createElement('style');
					hidden.textContent = '.selectable-tables-shade-clip, .selectable-tables-strip::after, .selectable-tables-corner::after { display: none !important; }';
					let view = await open('Frozen tables');
					await sleep(400);
					try {
						// At rest, the shadows draw nothing.
						const rest = {};
						await part(async () => {
							for (const [note, heading] of [['Frozen tables', 'Plants'], ['Frozen tables', 'Tools'], ['Frozen table 2000 by 12', '']]) {
								if (app.workspace.getActiveFile()?.basename !== note) view = await open(note);
								await sleep(400);
								const model = heading ? named(view, heading) : models(view)[0];
								view.dispatch({ effects: view.constructor.scrollIntoView(model.from, { y: 'center' }) });
								await sleep(300);
								await aimTop(view, model, -30);
								await slideTo(model, 0);
								await sleep(200);
								const shown = await picture(view);
								document.head.append(hidden);
								await frames(4);
								const taken = await picture(view);
								hidden.remove();
								await frames(2);
								rest[heading || note] = { same: shown.equals(taken), row: rowShade(view, model).shows, column: columnShade(model).shows, pinned: model.pins.pinned };
							}
							check('Own 100: at rest, Plants, Tools and the 2,000-row table look the same with their shadows taken out', Object.values(rest).every((r) => r.pinned.rows && r.same && r.row === 0 && !(r.column > 0)), rest);
						});

						await part(async () => {
							view = await open('Frozen tables');
							await sleep(400);
							const plants = named(view, 'Plants');
							view.dispatch({ effects: view.constructor.scrollIntoView(plants.from, { y: 'center' }) });
							await sleep(300);
							await slideTo(plants, 0);
							const down = [];
							for (const at of [0, 8, 16, 100]) {
								await aimTop(view, plants, at);
								down.push([at, rowShade(view, plants)]);
							}
							const under = plants.pins.room.height - line;
							check('Own 101: in Plants, the shadow under the pinned rows fades in over the table\'s first 16 px past where rows pin, and lies right under them', down.every(([, s], i) => near(s.shows, [0, 0.5, 1, 1][i])) && Math.abs(down[3][1].top - under) <= 1.5, { down, under });
							const end = [];
							for (const left of [16, 8, 0]) {
								await aimEnd(view, plants, left);
								end.push([left, rowShade(view, plants)]);
							}
							check('Own 102: it fades out over the 16 px before the pinned rows leave with the table\'s end', end.every(([, s], i) => near(s.shows, [1, 0.5, 0][i])), end);
							await aimTop(view, plants, 100);
							const side = [];
							for (const x of [0, 12, 24, 200]) {
								await slideTo(plants, x);
								side.push([x, columnShade(plants)]);
							}
							check('Own 103: the shadow beside the frozen column fades in over the first 24 px the table moves sideways, beside the column\'s edge', side.every(([, s], i) => near(s.shows, [0, 0.5, 1, 1][i])) && Math.abs(side[3][1].gap) <= 0.5, side);

							// A press under each shadow opens the cell under it, the table moved sideways and rows passing under.
							const realCellAt = (model, x, y) => {
								for (const block of model.blocks) {
									if (!block?.dom.isConnected) continue;
									for (const cell of Array.from(block.table.querySelectorAll('td, th'))) {
										const r = cell.getBoundingClientRect();
										if (x >= r.left && x < r.right && y >= r.top && y < r.bottom) return cell;
									}
								}
								return null;
							};
							const presses = {};
							const pinBottom = port(view) + plants.pins.room.height;
							const water = plants.blocks[0].table.rows[0].cells[3].getBoundingClientRect();
							for (const [name, point] of [['row shadow', { x: Math.round(water.left + water.width / 2), y: Math.round(pinBottom + 4) }], ['column shadow', { x: Math.round(strips(plants)[0].getBoundingClientRect().right + 4), y: Math.round(pinBottom + 60) }]]) {
								const want = realCellAt(plants, point.x, point.y);
								await pointAt(point);
								const open = oc(view);
								presses[name] = { want: want && `${want.parentElement.getAttribute('aria-rowindex')},${want.cellIndex}`, opened: open?.view.dom.closest('td, th') === want, cell: open?.cell };
								await escape();
								await slideTo(plants, 200);
								await aimTop(view, plants, 100);
							}
							check('Own 104: a press under the row shadow and under the column shadow opens the cell under it', Object.values(presses).every((p) => p.want && p.opened), presses);

							// Nothing of the plugin's runs as the note scrolls or the table moves sideways: what pins isn't placed again.
							let placed = 0;
							const moved = { down: 0, up: 0, sideways: 0 };
							const measure = plants.pins.measure;
							plants.pins.measure = function () {
								placed++;
								return measure.call(this);
							};
							try {
								const box = plants.blocks[0].dom.getBoundingClientRect();
								const centre = { x: Math.round(box.left + 300), y: Math.round(port(view) + 250) };
								const gesture = async (xDistance, yDistance) => {
									await cdp.sendCommand('Input.synthesizeScrollGesture', { ...centre, xDistance, yDistance, speed: 1200, gestureSourceType: 'mouse', preventFling: true });
									await sleep(300);
								};
								let at = view.scrollDOM.scrollTop;
								await gesture(0, -300);
								moved.down = Math.round(view.scrollDOM.scrollTop - at);
								at = view.scrollDOM.scrollTop;
								await gesture(0, 300);
								moved.up = Math.round(at - view.scrollDOM.scrollTop);
								const slid = plants.sideways().scroll;
								await gesture(-250, 0);
								moved.sideways = Math.round(plants.sideways().scroll - slid);
							} finally {
								delete plants.pins.measure;
							}
							check('Own 105: as the note scrolls and the table moves sideways, what pins and its shadows aren\'t placed again', placed === 0 && moved.down > 100 && moved.up > 100 && moved.sideways !== 0, { placed, moved });

							// Sheds frozen 2 by 2 and moved sideways: a cell open in a pinned row and a frozen column keeps both shadows
							// at their edges, with the strip under the pinned rows.
							view.dispatch({ selection: { anchor: 0 } });
							// Sheds' header line is found in the text: after the swipes above, its table can lie outside what CodeMirror
							// draws, with no table of the plugin's yet, which threw here in 1 of 4 full runs on 11/27. So it's scrolled
							// to, and waited for, up to 3 s.
							const text = view.state.doc.toString();
							const shedsAt = view.state.doc.lineAt(text.indexOf('\n|', text.indexOf('## Sheds')) + 1);
							view.dispatch({ changes: { from: shedsAt.from + shedsAt.text.indexOf('Name'), insert: `${freezeMark(2, 2)} ` } });
							view.dispatch({ effects: view.constructor.scrollIntoView(shedsAt.from, { y: 'center' }) });
							let sheds = null;
							for (let i = 0; i < 30; i++) {
								await sleep(100);
								sheds = named(view, 'Sheds');
								if (sheds && view.state.doc.lineAt(sheds.from).number === shedsAt.number) break;
								sheds = null;
							}
							if (!sheds) throw new Error(`Own 106: Sheds' table wasn't drawn 3 s after scrolling to it (${models(view).length} tables drawn)`);
							await sleep(400);
							view.dispatch({ effects: view.constructor.scrollIntoView(sheds.from, { y: 'center' }) });
							await sleep(300);
							await aimTop(view, sheds, 100);
							await slideTo(sheds, 200);
							const shedOne = strips(sheds)[0]?.querySelector('tbody tr.selectable-tables-pinned-row')?.cells[0];
							if (shedOne) {
								const r = shedOne.getBoundingClientRect();
								await pointAt({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) });
							}
							const shedOpen = { cell: oc(view)?.cell, row: rowShade(view, sheds), column: columnShade(sheds), under: round(sheds.pins.room.height - line), inside: !!strips(sheds)[0]?.parentElement?.classList.contains('table-wrapper') };
							await escape();

							// Deep in the 2,000-row table, a press on the pinned header opens it there, and the shadow stays under the rows.
							view = await open('Frozen table 2000 by 12');
							await sleep(800);
							const big = models(view)[0];
							view.dispatch({ effects: view.constructor.scrollIntoView(view.state.doc.line(view.state.doc.lineAt(big.from).number + 2 + 520).from, { y: 'start' }) });
							await sleep(500);
							await frames(4);
							const headCopy = big.pins.headDom?.querySelector('.selectable-tables-copy-table table')?.rows[0]?.cells[2];
							if (headCopy) {
								const r = headCopy.getBoundingClientRect();
								await pointAt({ x: Math.round(r.right - 6), y: Math.round(r.top + r.height / 2) });
							}
							const deep = { cell: oc(view)?.cell, row: rowShade(view, big), under: round(big.pins.room.height - line) };
							await escape();
							check('Own 106: an open cell in a pinned row, in Sheds moved sideways and deep in the 2,000-row table, leaves the shadows whole at the pinned edges', shedOpen.cell?.row === 1 && shedOpen.cell.column === 0 && shedOpen.inside && near(shedOpen.row.shows, 1) && Math.abs(shedOpen.row.top - shedOpen.under) <= 1.5 && near(shedOpen.column.shows, 1) && Math.abs(shedOpen.column.gap) <= 0.5 && deep.cell?.row === 0 && near(deep.row.shows, 1) && Math.abs(deep.row.top - deep.under) <= 1.5, { shedOpen, deep });

							// The joins: with each of three seams put at points across the shadow, what shows of it is one band right under
							// the pinned rows, the one header's.
							const joins = [];
							for (const k of [0, 1, 4]) {
								for (const y of [-4, 0, 3, 6, 8, 12]) {
									const first = (k + 1) * 100;
									for (let i = 0; i < 10; i++) {
										const el = big.pins.host.rowElement(first)?.closest('.selectable-tables-own');
										if (!el?.isConnected) {
											view.dispatch({ effects: view.constructor.scrollIntoView(view.state.doc.line(view.state.doc.lineAt(big.from).number + 2 + first).from, { y: 'start' }) });
											await sleep(250);
											await frames(3);
											continue;
										}
										const off = el.getBoundingClientRect().top - port(view) - (big.pins.room.height + y);
										if (Math.abs(off) < 0.3) break;
										view.scrollDOM.scrollTop += off;
										await frames(3);
									}
									const parts = rowShades(view, big).filter((s) => s.to > s.from + 0.01 && s.shows > 0.01).sort((a, b) => a.from - b.from);
									const joined = parts.every((s, i) => i === 0 || Math.abs(s.from - parts[i - 1].to) <= 0.6);
									const span = parts.length ? round(parts[parts.length - 1].to - parts[0].from) : 0;
									joins.push({ k, y, ok: joined && parts.every((s) => near(s.shows, 1, 0.02)) && Math.abs(span - (8 + line)) <= 0.6 && Math.abs(parts[0].from - (big.pins.room.height - line)) <= 1.5, parts });
								}
							}
							check('Own 107: across the 2,000-row table\'s joins, the shadow under the pinned rows is one band, whole, with none at a block\'s top', joins.every((j) => j.ok), joins.filter((j) => !j.ok));

							// The same joins as the screen shows them, scrolled with real input: in every frame, the strip of pixels just
							// inside a cell's end, where no text is drawn, is darker right under the pinned rows than below, and nowhere
							// below that is there a dark band taller than a line.
							view.dispatch({ effects: view.constructor.scrollIntoView(view.state.doc.line(view.state.doc.lineAt(big.from).number + 2 + 195).from, { y: 'start' }) });
							await sleep(500);
							await frames(4);
							const frameShots = [];
							const onFrame = (_event, method, params) => {
								if (method !== 'Page.screencastFrame') return;
								frameShots.push(params.data);
								cdp.sendCommand('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {});
							};
							cdp.on('message', onFrame);
							const scrollAt = { x: Math.round(view.scrollDOM.getBoundingClientRect().left + 300), y: Math.round(port(view) + 300) };
							try {
								await cdp.sendCommand('Page.startScreencast', { format: 'png', everyNthFrame: 1, maxWidth: window.innerWidth, maxHeight: window.innerHeight });
								await cdp.sendCommand('Input.synthesizeScrollGesture', { ...scrollAt, xDistance: 0, yDistance: -5400, speed: 1500, gestureSourceType: 'mouse', preventFling: true });
								await sleep(400);
							} finally {
								await cdp.sendCommand('Page.stopScreencast').catch(() => {});
								cdp.removeListener('message', onFrame);
							}
							// The end of the first column past the frozen one that ends inside the table's box: a cell's padding is there.
							const shownBlock = big.blocks.find((b) => b?.dom.isConnected);
							const boxRight = shownBlock ? shownBlock.dom.getBoundingClientRect().right - 10 : 0;
							const drawnRow = Array.from(shownBlock?.table.rows ?? []).find((tr) => tr.cells.length > 1 && tr.getBoundingClientRect().height > 0);
							const column = Array.from(drawnRow?.cells ?? []).slice(1).map((cell) => cell.getBoundingClientRect()).find((r) => r.right < boxRight);
							const sampleX = column ? column.right - 4 : 0;
							const top = port(view) + big.pins.room.height;
							const bottom = view.scrollDOM.getBoundingClientRect().bottom - 40;
							const screens = { frames: frameShots.length, faint: 0, bands: 0 };
							for (const data of frameShots) {
								const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: 'image/png' }));
								const scale = bitmap.width / window.innerWidth;
								const canvas = new OffscreenCanvas(1, bitmap.height);
								const ctx = canvas.getContext('2d');
								ctx.drawImage(bitmap, Math.round(sampleX * scale), 0, 1, bitmap.height, 0, 0, 1, bitmap.height);
								const pixels = ctx.getImageData(0, 0, 1, bitmap.height).data;
								const luma = (y) => {
									const i = Math.round(y * scale) * 4;
									return (pixels[i] + pixels[i + 1] + pixels[i + 2]) / 3;
								};
								const below = [];
								for (let y = top + 24; y < top + 40; y += 1) below.push(luma(y));
								below.sort((a, b) => a - b);
								const background = below[below.length >> 1];
								if (!(luma(top + 2) < background - 4)) screens.faint++;
								let run = 0;
								for (let y = top + 12; y < bottom; y += 1 / scale) {
									run = luma(y) < background - 4 ? run + 1 : 0;
									if (run > 3 * scale) {
										screens.bands++;
										break;
									}
								}
							}
							check('Own 107: scrolled with real input across two joins, every frame the screen gets shows the shadow under the pinned rows and no band anywhere below', sampleX > 0 && screens.frames > 20 && screens.faint === 0 && screens.bands === 0, { ...screens, sampleX });
							results.push({ name: `Own 107 frames read: ${screens.frames}, at x ${Math.round(sampleX)}`, ok: true });
						});
						await part(async () => {
							// With the switch off, Obsidian's own frozen table has none of it.
							preview.use(false);
							await sleep(500);
							view = await open('Frozen tables');
							await sleep(500);
							check('Own 108: with the switch off, no shadow is drawn anywhere', !document.querySelector('.selectable-tables-shade-clip, .selectable-tables-shade-rail, .selectable-tables-strip'), document.querySelectorAll('.selectable-tables-shade-clip').length);
							preview.use(true);
							await sleep(500);
						});
						await part(async () => {
							view = await open('Frozen tables');
							await sleep(400);
							check('Own 109: nothing crashed, and the drawing matches the text', crashed(view) === 0 && rowsRight(view).length === 0, { crashed: crashed(view), rows: rowsRight(view).slice(0, 5) });
						});
					} finally {
						hidden.remove();
						view = await open('Watering schedule');
						await sleep(300);
						for (const name of touched) {
							const file = app.vault.getAbstractFileByPath(`${name}.md`);
							if ((await app.vault.read(file)) !== onDiskBefore[name]) await app.vault.modify(file, onDiskBefore[name]);
						}
						preview.use(false);
						await sleep(300);
					}
				}
				if ((!window.__checkCellsOnly || window.__checkRangesOnly) && !window.__checkEditsOnly && !window.__checkDragsOnly && !window.__checkShadesOnly && !window.__checkClicksOnly) {
					// --- A range of cells on the plugin's table (STA-14): Shift with an arrow or a jump grows it from the selected
					// cell, it's drawn with Obsidian's classes for its own range on the rows in the page and on the pinned copies, and
					// Copy puts it on the clipboard as Obsidian copies its own range. Real keys and presses through the window's
					// debugger. Copy is read from a copy event carrying its own DataTransfer, so the clipboard isn't touched. Run alone
					// with window.__checkCellsOnly and __checkRangesOnly both true.
					preview.use(true);
					await sleep(400);
					const touched = ['Cell moves', 'Frozen tables', 'Table 2000 by 12', 'Frozen table 2000 by 12'];
					const onDiskBefore = {};
					for (const name of touched) onDiskBefore[name] = await app.vault.read(app.vault.getAbstractFileByPath(`${name}.md`));
					const codes = { Escape: 27, Enter: 13, Tab: 9, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Backspace: 8, Delete: 46, Home: 36, End: 35, PageUp: 33, PageDown: 34 };
					const key = async (name, { alt, ctrl, meta, shift } = {}) => {
						const modifiers = (alt ? 1 : 0) | (ctrl ? 2 : 0) | (meta ? 4 : 0) | (shift ? 8 : 0);
						const code = codes[name] ?? name.toUpperCase().charCodeAt(0);
						const text = name.length === 1 && !(modifiers & 6) ? name : '';
						const event = { key: name, code: name.length === 1 ? `Key${name.toUpperCase()}` : name, windowsVirtualKeyCode: code, modifiers, unmodifiedText: macChar(name), text };
						await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: text ? 'keyDown' : 'rawKeyDown' });
						await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
						await settle();
					};
					const shift = { shift: true };
					const pointAt = async ({ x, y }) => {
						await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
						await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
						await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
						await sleep(400);
						await frames(3);
					};
					const middle = (el, dx = null) => {
						const r = el.getBoundingClientRect();
						return { x: dx === null ? r.left + r.width / 2 : r.left + dx, y: r.top + r.height / 2 };
					};
					const named = (view, heading) => {
						const at = heading ? view.state.doc.toString().indexOf(`## ${heading}`) : 0;
						return models(view).find((model) => model.from > at);
					};
					const scrollTo = async (view, heading) => {
						const at = heading ? view.state.doc.toString().indexOf(`## ${heading}`) : 0;
						view.dispatch({ effects: view.constructor.scrollIntoView(at, { y: 'start' }) });
						await sleep(400);
						await frames(3);
					};
					// Obsidian's own table with the switch off: its drawn cell by row and column, the header being row 0.
					const obsidianCell = (view, heading, row, column) => {
						const at = view.state.doc.toString().indexOf(`## ${heading}`);
						const widget = Array.from(view.contentDOM.querySelectorAll(':scope > .cm-table-widget')).find((el) => view.posAtDOM(el) > at);
						return widget?.querySelector('table')?.rows[row]?.cells[column] ?? null;
					};
					const selection = (view) => preview.cells(view) ?? { selected: null, anchor: null };
					const where = (view) => {
						const { selected, anchor } = selection(view);
						return `${selected ? `${selected.row},${selected.column}` : '-'}${anchor ? ` from ${anchor.row},${anchor.column}` : ''}`;
					};
					// Selects a cell of the plugin's table as a hand would: a press opens it, and Escape selects it.
					const selectCell = async (view, model, row, column) => {
						const td = model.cellElement({ row, column });
						if (!td) return false;
						await pointAt(middle(td, 6));
						await key('Escape');
						return where(view) === `${row},${column}`;
					};
					const leave = async (view) => {
						for (let i = 0; i < 3; i++) await key('Escape');
						view.dispatch({ selection: { anchor: 0 } });
						await sleep(150);
					};
					// Every cell drawn for a table, its pinned copies' included, carries the range's classes exactly when it's in the
					// range, and its edges' classes on the range's edges: Obsidian's `is-selected`, `start`, `end`, `top` and `bottom`.
					const rangeDrawn = (view, model) => {
						const { selected, anchor } = selection(view);
						const range = selected && anchor ? { top: Math.min(selected.row, anchor.row), bottom: Math.max(selected.row, anchor.row), left: Math.min(selected.column, anchor.column), right: Math.max(selected.column, anchor.column) } : null;
						const wrong = [];
						let inRange = 0;
						let outlined = 0;
						for (const box of model.boxes) {
							if (!box.isConnected) continue;
							for (const el of box.querySelectorAll('td, th')) {
								if (el.classList.contains('selectable-tables-filler')) continue;
								const cell = model.cellAt(el);
								if (!cell) continue;
								if (el.classList.contains('selectable-tables-cell')) outlined++;
								const inside = !!range && cell.row >= range.top && cell.row <= range.bottom && cell.column >= range.left && cell.column <= range.right;
								if (inside) inRange++;
								const want = inside ? [true, cell.column === range.left, cell.column === range.right, cell.row === range.top, cell.row === range.bottom] : [false, false, false, false, false];
								const has = ['is-selected', 'start', 'end', 'top', 'bottom'].map((name) => el.classList.contains(name));
								if (want.some((on, i) => on !== has[i]) && wrong.length < 6) wrong.push(`${cell.row},${cell.column} ${has.map(Number).join('')}`);
							}
						}
						// A range shows no outline: one selected cell shows its own.
						const outlineRight = range ? outlined === 0 : !selected || outlined >= 1;
						return { ok: wrong.length === 0 && outlineRight, wrong, inRange, outlined };
					};
					// Whether the cell moved to last shows in the pane, where it's drawn on top: its copy, or the real cell.
					const endInView = (view, model) => {
						const { selected } = selection(view);
						if (!selected) return false;
						const pane = view.scrollDOM.getBoundingClientRect();
						for (const box of model.boxes) {
							if (!box.isConnected) continue;
							for (const el of box.querySelectorAll('td, th')) {
								const cell = model.cellAt(el);
								if (!cell || cell.row !== selected.row || cell.column !== selected.column) continue;
								const r = el.getBoundingClientRect();
								if (r.height && r.bottom > pane.top && r.top < pane.bottom && r.right > pane.left && r.left < pane.right) return true;
							}
						}
						return false;
					};
					// Copy, as a copy event carrying its own DataTransfer leaves it: every type, by name.
					const copyFrom = (el) => {
						const data = new DataTransfer();
						el.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }));
						return { data, forms: Object.fromEntries(data.types.map((type) => [type, data.getData(type)])) };
					};
					const cellsIn = (html) => (html.match(/<t[dh][\s>]/g) ?? []).length;
					const withoutMarks = (text) => text.replace(/(<!--\s*table\s*:.*?-->|%%freeze[^%]*%%)\s*/g, '');
					const tableCells = (markdown) => markdown.split('\n').filter((line, i) => i !== 1).map((line) => line.replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((cell) => cell.trim()));
					// How many of a box's pixels are the accent color the range's frame is drawn in, from the window's own picture.
					const accent = (() => {
						const probe = document.body.createDiv();
						probe.style.color = 'var(--table-selection-border-color)';
						const [r, g, b] = getComputedStyle(probe).color.match(/\d+(\.\d+)?/g).map(Number);
						probe.remove();
						return { r, g, b };
					})();
					const framePixels = async (el) => {
						// The frame lies over the cell's border, just outside its box.
						const r = el.getBoundingClientRect();
						const shot = await window.electron.remote.getCurrentWebContents().capturePage({ x: Math.round(r.left) - 3, y: Math.round(r.top) - 3, width: Math.round(r.width) + 6, height: Math.round(r.height) + 6 });
						const bytes = shot.toBitmap();
						let count = 0;
						// The bitmap is BGRA.
						for (let i = 0; i < bytes.length; i += 4) if (Math.abs(bytes[i + 2] - accent.r) + Math.abs(bytes[i + 1] - accent.g) + Math.abs(bytes[i] - accent.b) < 60) count++;
						return { count, width: shot.getSize().width };
					};
					let view = await open('Cell moves');
					try {
						let model;
						const text = view.state.doc.toString();
						await part(async () => {
							view = await open('Cell moves');
							// Seed trays: grown and shrunk one cell at a time, as step 1 of the test plan.
							await scrollTo(view, 'Seed trays');
							model = named(view, 'Seed trays');
							let quiet = 0;
							const update = view.update;
							view.update = function (transactions) {
								if (transactions.length) quiet++;
								return update.call(this, transactions);
							};
							const picked = await selectCell(view, model, 1, 0);
							quiet = 0;
							await key('ArrowRight', shift);
							await key('ArrowRight', shift);
							const three = { at: where(view), drawn: rangeDrawn(view, model) };
							await key('ArrowDown', shift);
							const six = { at: where(view), drawn: rangeDrawn(view, model) };
							await key('ArrowLeft', shift);
							const four = { at: where(view), drawn: rangeDrawn(view, model) };
							const moves = quiet;
							delete view.update;
							await key('ArrowUp', shift);
							await key('ArrowLeft', shift);
							const back = { at: where(view), drawn: rangeDrawn(view, model) };
							check('Own 110: Shift with an arrow grows a range from the selected cell and shrinks it back, drawn with Obsidian\'s classes on exactly its cells, with no outline', picked && three.at === '1,2 from 1,0' && three.drawn.ok && three.drawn.inRange === 3 && six.at === '2,2 from 1,0' && six.drawn.ok && six.drawn.inRange === 6 && four.at === '2,1 from 1,0' && four.drawn.ok && four.drawn.inRange === 4 && back.at === '1,0' && back.drawn.ok && back.drawn.outlined === 1, { picked, three, six, four, back });
							check('Own 110: moving the range dispatches nothing to the note, and changes no text', moves === 0 && view.state.doc.toString() === text, { moves });
							// Obsidian's CSS draws the frame from the edges' classes: the range's top left cell carries its top and start
							// edges, a cell inside none, and the tint on both (the relied-on app.css rules).
							await key('ArrowDown', shift);
							await key('ArrowDown', shift);
							await key('ArrowRight', shift);
							await key('ArrowRight', shift);
							await frames(3);
							const corner = model.cellElement({ row: 1, column: 0 });
							const inner = model.cellElement({ row: 2, column: 1 });
							const after = (el) => getComputedStyle(el, '::after');
							const width = getComputedStyle(corner).getPropertyValue('--table-selection-border-width').trim();
							const css = { corner: [after(corner).borderTopWidth, after(corner).borderInlineStartWidth, after(corner).borderBottomWidth], inner: [after(inner).borderTopWidth, after(inner).borderInlineStartWidth], tint: [after(corner).backgroundColor, after(inner).backgroundColor], width };
							check('Own 111: app.css draws a range from Obsidian\'s classes: its edges framed, inside cells tinted only', where(view) === '3,2 from 1,0' && css.corner[0] === width && css.corner[1] === width && css.corner[2] === '0px' && css.inner.every((w) => w === '0px') && css.tint.every((c) => c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent'), css);
							const ink = { corner: await framePixels(corner), inner: await framePixels(inner) };
							check('Own 111: the window\'s picture shows the frame on the range\'s edge cell and none inside it', ink.corner.count > ink.corner.width && ink.inner.count < ink.inner.width / 4, ink);
							check('Own 111: the selected table\'s tint stays off while a range shows', !tint({ el: model.boxes[0] }), model.boxes[0].className);
							await leave(view);
						});
						await part(async () => {
							// Copy against Obsidian's own range copied with the switch off: Seed trays A1 to Basil, then Plants' header and
							// Plant 1 in Name and Bed, with its freeze mark.
							preview.use(false);
							await sleep(400);
							view = await open('Cell moves');
							await scrollTo(view, 'Seed trays');
							const obsidianCopy = async (heading, from, to) => {
								const td = obsidianCell(view, heading, from.row, from.column);
								if (!td) return null;
								await pointAt(middle(td, 6));
								// The caret goes to the end of the cell's text, where Shift with an arrow starts Obsidian's range: End would stop
								// at the end of a wrapped line, as in Plants' header cell with its mark.
								const editorEl = view.contentDOM.querySelector('.cm-table-widget .cm-editor');
								const cellEditorView = editorEl && view.constructor.findFromDOM(editorEl);
								if (!cellEditorView) return null;
								cellEditorView.dispatch({ selection: { anchor: cellEditorView.state.doc.length } });
								await settle();
								for (let i = from.column; i < to.column; i++) await key('ArrowRight', shift);
								for (let i = from.row; i < to.row; i++) await key('ArrowDown', shift);
								const editor = view.contentDOM.querySelector('.cm-table-widget .cm-editor .cm-content');
								const copied = editor ? copyFrom(editor).forms : null;
								await leave(view);
								return copied;
							};
							const stockTrays = await obsidianCopy('Seed trays', { row: 1, column: 0 }, { row: 2, column: 1 });
							view = await open('Frozen tables');
							await scrollTo(view, 'Plants');
							const stockPlants = await obsidianCopy('Plants', { row: 0, column: 0 }, { row: 1, column: 1 });
							preview.use(true);
							await sleep(400);
							view = await open('Cell moves');
							await scrollTo(view, 'Seed trays');
							model = named(view, 'Seed trays');
							await selectCell(view, model, 1, 0);
							await key('ArrowRight', shift);
							await key('ArrowDown', shift);
							const ownTrays = copyFrom(view.contentDOM);
							const trays = ownTrays.forms;
							check('Own 112: Copy of a range puts Obsidian\'s four forms on the clipboard, in its order', JSON.stringify(Object.keys(trays)) === JSON.stringify(['text/plain', 'text/markdown', 'text/html', 'obsidian/table']), Object.keys(trays));
							check('Own 112: the Markdown and Obsidian\'s table data are what Obsidian copies from the same range', !!stockTrays && trays['text/plain'] === stockTrays['text/plain'] && trays['text/markdown'] === stockTrays['text/markdown'] && trays['obsidian/table'] === stockTrays['obsidian/table'], { own: trays, stock: stockTrays });
							check('Own 112: the formatted table starts with Obsidian\'s marker and holds the same cells, bold and links kept', !!stockTrays && trays['text/html'].startsWith('<!-- obsidian -->') && cellsIn(trays['text/html']) === cellsIn(stockTrays['text/html']) && /<a[\s>]/.test(trays['text/html']) === /<a[\s>]/.test(stockTrays['text/html']) && /<code[\s>]/.test(trays['text/html']) === /<code[\s>]/.test(stockTrays['text/html']), { own: trays['text/html'], stock: stockTrays?.['text/html'] });
							await key('Escape');
							const single = copyFrom(view.contentDOM).forms;
							check('Own 112: Copy on one selected cell still copies just its text', where(view) === '2,1' && JSON.stringify(single) === JSON.stringify({ 'text/plain': '`Basil`' }), { at: where(view), single });
							// A paste into a note takes the Markdown, as Obsidian's own paste does with its marker on the HTML.
							await leave(view);
							const end = view.state.doc.length;
							view.dispatch({ changes: { from: end, insert: '\n\n' }, selection: { anchor: end + 2 } });
							view.focus();
							await settle();
							const pasted = new ClipboardEvent('paste', { clipboardData: ownTrays.data, bubbles: true, cancelable: true });
							view.contentDOM.dispatchEvent(pasted);
							await settle();
							const tail = view.state.doc.sliceString(end + 2);
							check('Own 112: pasting the copy into a note gives the Markdown table', tail.trim() === trays['text/plain'], tail);
							await restore(view, text);

							view = await open('Frozen tables');
							await scrollTo(view, 'Plants');
							model = named(view, 'Plants');
							await selectCell(view, model, 1, 1);
							await key('ArrowLeft', shift);
							await key('ArrowUp', shift);
							const plants = copyFrom(view.contentDOM).forms;
							const ownRows = plants['obsidian/table'] && JSON.parse(plants['obsidian/table']);
							const stockRows = stockPlants?.['obsidian/table'] && JSON.parse(stockPlants['obsidian/table']);
							check('Own 113: Copy leaves the freeze mark out: otherwise the same cells and data as Obsidian\'s copy', !!stockRows && where(view) === '0,0 from 1,1' && JSON.stringify(ownRows) === withoutMarks(JSON.stringify(stockRows)) && JSON.stringify(tableCells(plants['text/plain'])) === JSON.stringify(tableCells(withoutMarks(stockPlants['text/plain']))) && !/%%|<!-- table/.test(plants['text/plain']), { own: plants['text/plain'], stock: stockPlants?.['text/plain'] });
							await leave(view);
						});

						// Enter, Escape, Tab and the plain arrows on a range, as steps 3 and 4 of the test plan, on Seed trays.
						await part(async () => {
							view = await open('Cell moves');
							await scrollTo(view, 'Seed trays');
							model = named(view, 'Seed trays');
							const keysOn = [];
							await selectCell(view, model, 1, 0);
							await key('ArrowRight', shift);
							await key('ArrowDown', shift);
							await key('Escape');
							keysOn.push(where(view));
							await key('Escape');
							keysOn.push(where(view));
							await key('Enter');
							keysOn.push(where(view));
							await key('ArrowUp', shift);
							await key('ArrowLeft', shift);
							keysOn.push(where(view));
							await key('Enter');
							await sleep(200);
							const opened = preview.openCell(view);
							keysOn.push(opened ? `open ${opened.cell.row},${opened.cell.column}` : 'none open');
							await leave(view);
							await selectCell(view, model, 1, 0);
							await key('ArrowRight', shift);
							await key('ArrowDown', shift);
							await key('ArrowDown');
							keysOn.push(where(view));
							await key('ArrowUp', shift);
							await key('ArrowLeft', shift);
							await key('ArrowLeft');
							keysOn.push(where(view));
							await key('ArrowRight', shift);
							await key('ArrowDown', shift);
							await key('Tab');
							keysOn.push(where(view));
							check('Own 114: Escape goes to the cell moved to last, Enter opens that cell, a plain arrow ends the range on its corner that way, and Tab moves on from the cell moved to last', JSON.stringify(keysOn) === JSON.stringify(['2,1', '-', '2,1', '1,0 from 2,1', 'open 1,0', '2,1', '1,0', '2,2']), keysOn);
							await leave(view);

							// Typing replaces the cell moved to last, and ends the range; Bold acts on the range, which stays; a click ends it.
							// Delete, Cut and Paste act on a range: Own 136 on.
							await selectCell(view, model, 1, 0);
							await key('ArrowRight', shift);
							await key('ArrowDown', shift);
							await key('x');
							const typedOpen = preview.openCell(view);
							const typed = { open: typedOpen ? `${typedOpen.cell.row},${typedOpen.cell.column}` : null, cell: typedOpen?.view.state.doc.toString(), at: where(view), drawn: model.boxes.filter((box) => box.isConnected).reduce((n, box) => n + box.querySelectorAll('td.is-selected, th.is-selected').length, 0) };
							await key('z', { meta: true });
							await sleep(200);
							const undone = view.state.doc.toString() === text;
							await restore(view, text);
							await scrollTo(view, 'Seed trays');
							await selectCell(view, model, 1, 0);
							await key('ArrowRight', shift);
							await key('ArrowDown', shift);
							await key('b', { meta: true });
							const bolded = view.state.doc.toString();
							const still = { bolded: bolded !== text && bolded.split('**').length > text.split('**').length, at: where(view), drawn: rangeDrawn(view, model).ok };
							await key('z', { meta: true });
							await sleep(200);
							still.undone = view.state.doc.toString() === text;
							check('Own 115: typing on a range replaces the cell moved to last, opened, ends the range, and Undo takes it back', typed.open === '2,1' && typed.cell === 'x' && typed.at === '-' && typed.drawn === 0 && undone, { typed, undone });
							check('Own 115: Bold acts on a range\'s cells (checked in full from Own 146 on), Undo takes it back, and the range stays', still.bolded && still.at === '2,1 from 1,0' && still.drawn && still.undone && where(view) === '2,1 from 1,0', still);
							await realClick(model.cellElement({ row: 3, column: 1 }));
							await sleep(200);
							const clicked = { open: preview.openCell(view)?.cell, drawn: rangeDrawn(view, model) };
							check('Own 115: a click ends the range and opens the cell clicked', clicked.open?.row === 3 && clicked.open?.column === 1 && clicked.drawn.inRange === 0 && model.boxes[0].querySelectorAll('.is-selected').length === 0, clicked);
							// In an open cell, Shift with an arrow selects its text, and starts no range.
							await key('ArrowLeft', shift);
							const inCell = preview.openCell(view);
							const textRange = inCell ? inCell.view.state.selection.main : null;
							check('Own 116: in an open cell, Shift with an arrow selects text there and starts no range of cells', !!textRange && !textRange.empty && model.boxes[0].querySelectorAll('.is-selected').length === 0, { textRange, open: inCell?.cell });
							await leave(view);
							await restore(view, text);
						});

						// Table 2000 by 12, as step 5: Shift+Cmd+↓ to the last row, Shift+Cmd+→ to the last column, every row scrolled
						// through showing the range, then Shift+Cmd+↑ to the header.
						await part(async () => {
							view = await open('Table 2000 by 12');
							await sleep(600);
							model = models(view)[0];
							await scrollTo(view, null);
							view.scrollDOM.scrollTop = view.lineBlockAt(model.from).top;
							await sleep(400);
							const long = [];
							await selectCell(view, model, 1, 2);
							await key('ArrowDown', { shift: true, meta: true });
							await sleep(300);
							await frames(3);
							long.push({ at: where(view), drawn: rangeDrawn(view, model), seen: endInView(view, model) });
							await key('ArrowRight', { shift: true, meta: true });
							await sleep(300);
							await frames(3);
							long.push({ at: where(view), drawn: rangeDrawn(view, model), seen: endInView(view, model) });
							let scrolledRight = true;
							for (let i = 0; i < 12; i++) {
								view.scrollDOM.scrollTop -= view.scrollDOM.clientHeight * 1.5;
								await sleep(120);
								await frames(2);
								const drawn = rangeDrawn(view, model);
								if (!drawn.ok || drawn.inRange === 0) scrolledRight = false;
							}
							await key('ArrowUp', { shift: true, meta: true });
							await sleep(300);
							await frames(3);
							long.push({ at: where(view), drawn: rangeDrawn(view, model), seen: endInView(view, model) });
							const rows = model.count;
							const columns = model.grid.columns(0);
							check('Own 117: on Table 2000 by 12, Shift+Cmd+↓ and Shift+Cmd+→ stretch the range to the table\'s last row and column, in view, and Shift+Cmd+↑ back to the header', long[0].at === `${rows},2 from 1,2` && long[1].at === `${rows},${columns - 1} from 1,2` && long[2].at === `0,${columns - 1} from 1,2` && long.every((step) => step.drawn.ok && step.seen), long);
							check('Own 117: scrolling up through the table, every row drawn shows the range', scrolledRight);
							await leave(view);
						});

						// BMT-194: on Row 100, the first block's last row, with the table slid to its far end, a selected cell's outline
						// and the frame of a range ending there show their bottom edge. The next block's rows, which a theme such as
						// Baseline fills, covered it. Each edge is read from the window's picture, against the same spot with the
						// outline and the frame hidden: how much of a line 1 px past the cell, on that side, they change.
						await part(async () => {
							const edgesOf = async (cell) => {
								const r = cell.getBoundingClientRect();
								const at = { x: Math.round(r.left) - 4, y: Math.round(r.top) - 4, width: Math.round(r.width) + 8, height: Math.round(r.height) + 8 };
								const shot = async () => {
									await frames(3);
									const image = await window.electron.remote.getCurrentWebContents().capturePage(at);
									return { bytes: image.toBitmap(), width: image.getSize().width };
								};
								const shown = await shot();
								const hide = document.head.createEl('style', { text: '.cm-table-widget :is(th, td):is(.selectable-tables-cell, .is-selected)::after { visibility: hidden !important; }' });
								const bare = await shot();
								hide.remove();
								await frames(2);
								const scale = shown.width / at.width;
								// A point counts when the outline changes a pixel of the band from 1 px inside the edge to 3 px past it.
								const changed = (x, y) => {
									const i = (Math.round(y * scale) * shown.width + Math.round(x * scale)) * 4;
									return Math.max(...[0, 1, 2].map((k) => Math.abs(shown.bytes[i + k] - bare.bytes[i + k]))) > 30;
								};
								const along = (y) => {
									const xs = Array.from({ length: Math.max(1, Math.floor(r.width) - 16) }, (_, k) => r.left - at.x + 8 + k);
									return +(xs.filter((x) => [-1, -0.5, 0, 0.5, 1].some((d) => changed(x, y + d))).length / xs.length).toFixed(2);
								};
								return { top: along(r.top - at.y - 1), bottom: along(r.bottom - at.y + 1) };
							};
							view = await open('Table 2000 by 12');
							await sleep(600);
							await drawTable(view, () => models(view)[0]);
							model = models(view)[0];
							const columnsWide = model.grid.columns(0);
							// Row 100 brought into view, then to the pane's middle, so the picture holds the rows on both sides.
							model.showCell({ row: 100, column: columnsWide - 1 });
							await sleep(600);
							await frames(3);
							const shownRow = model.cellElement({ row: 100, column: columnsWide - 1 });
							if (shownRow) {
								const pane = view.scrollDOM.getBoundingClientRect();
								view.scrollDOM.scrollTop += shownRow.getBoundingClientRect().top - (pane.top + pane.height / 2);
								await sleep(400);
								await frames(3);
							}
							const barWide = model.sideways().bar;
							if (barWide) barWide.scrollLeft = barWide.scrollWidth;
							await sleep(300);
							const seamEdges = { drawn: !!shownRow, slide: model.sideways().scroll, theme: app.customCss.theme || 'default' };
							const row100 = model.cellElement({ row: 100, column: columnsWide - 1 });
							// A click selects the cell, as a user's does: opening it and pressing Escape deep in a long table drops the
							// selection in a minimized window (BMT-193).
							preview.setClickSelects(true);
							try {
								if (row100) await pointAt(middle(row100, 6));
							} finally {
								preview.setClickSelects(false);
							}
							seamEdges.picked = where(view) === `100,${columnsWide - 1}`;
							seamEdges.cell = row100 ? await edgesOf(row100) : null;
							seamEdges.steps = [where(view)];
							// Shift+↑ dispatched to the note: through the window's debugger, a key deep in a long table drops the selected
							// cell in a minimized window (BMT-179).
							for (let i = 0; i < 3; i++) {
								await press(view, 'ArrowUp', { shiftKey: true });
								seamEdges.steps.push(where(view));
							}
							seamEdges.range = { at: where(view), ...(row100 ? await edgesOf(row100) : {}) };
							const row97 = model.cellElement({ row: 97, column: columnsWide - 1 });
							seamEdges.rangeTop = row97 ? (await edgesOf(row97)).top : null;
							check('Own 253: on Table 2000 by 12 slid sideways, a selected cell on Row 100, the last row of its block, shows its whole outline, and so does a range from Row 97 to Row 100', seamEdges.slide > 0 && seamEdges.picked && seamEdges.cell?.top >= 0.9 && seamEdges.cell?.bottom >= 0.9 && seamEdges.range.at === `97,${columnsWide - 1} from 100,${columnsWide - 1}` && seamEdges.range.bottom >= 0.9 && seamEdges.rangeTop >= 0.9, seamEdges);
							await leave(view);

							// Seeded random steps on Plants (one block, rows and a column pinned) and Frozen table 2000 by 12 (blocks, pinned
							// rows copied in each), each step's range against its drawing, its copies' included, with the text unchanged.
							let seed = 14;
							const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
							const steps = [
								['ArrowDown', shift], ['ArrowUp', shift], ['ArrowLeft', shift], ['ArrowRight', shift], ['ArrowDown', shift], ['ArrowRight', shift],
								['ArrowDown'], ['ArrowUp'], ['ArrowLeft'], ['ArrowRight'],
								['ArrowDown', { shift: true, meta: true }], ['ArrowUp', { shift: true, meta: true }], ['ArrowRight', { shift: true, meta: true }], ['ArrowLeft', { shift: true, meta: true }],
								['PageDown', shift], ['Home', shift], ['Escape'], ['Tab'], ['Enter'],
							];
							const fuzz = [];
							for (const [note, heading, count] of [['Frozen tables', 'Plants', 30], ['Frozen table 2000 by 12', null, 30]]) {
								view = await open(note);
								await sleep(500);
								await scrollTo(view, heading);
								model = heading ? named(view, heading) : models(view)[0];
								if (!heading) {
									view.scrollDOM.scrollTop = view.lineBlockAt(model.from).top;
									await sleep(400);
									await frames(3);
								}
								const before = view.state.doc.toString();
								if (!(await selectCell(view, model, 3, 1))) {
									fuzz.push({ note, step: -1, at: where(view), why: 'the first cell could not be selected' });
									continue;
								}
								for (let i = 0; i < count; i++) {
									const [name, mods] = steps[Math.floor(random() * steps.length)];
									await key(name, mods);
									// Enter opens the cell moved to last: Escape selects it again.
									if (name === 'Enter') {
										await sleep(300);
										if (preview.openCell(view)) await key('Escape');
									}
									// Escape twice is the table: Enter selects the cell it left again.
									const { main } = view.state.selection;
									if (!selection(view).selected && main.from === model.from && main.to === model.to) await key('Enter');
									if (!selection(view).selected) {
										fuzz.push({ note, step: i, at: where(view), why: 'no cell or table selected' });
										break;
									}
									await sleep(100);
									await frames(2);
									const drawn = rangeDrawn(view, model);
									const ok = drawn.ok && endInView(view, model) && crashed(view) === 0 && view.state.doc.toString() === before && !preview.openCell(view);
									if (!ok) fuzz.push({ note, step: i, key: `${mods?.meta ? 'Cmd+' : ''}${mods?.shift ? 'Shift+' : ''}${name}`, at: where(view), drawn, seen: endInView(view, model) });
									if (fuzz.length > 4) break;
								}
								await leave(view);
							}
							check('Own 118: 60 seeded random steps on Plants and Frozen table 2000 by 12: each range drawn on exactly its cells, pinned copies included, the cell moved to last in view, and the text unchanged', fuzz.length === 0, fuzz);
						});

						// Another app and back with a range selected deep in a long table (BMT-229). It grows up from row 1,500, not down:
						// row 1,501 starts another block of rows, and there the browser can show the caret, so nothing was lost before.
						await part(async () => {
							view = await open('Table 2000 by 12');
							preview.forceParse(view);
							await sleep(200);
							const longOne = () => models(view)[0];
							const rangeKept = { drawn: await drawTable(view, longOne) };
							rangeKept.picked = await sent.select(view, longOne(), 1500, 1);
							await sent.key('Right', ['shift']);
							await sent.key('Up', ['shift']);
							rangeKept.before = where(view);
							rangeKept.went = await appSwitch();
							rangeKept.after = where(view);
							const keptDrawn = rangeDrawn(view, longOne());
							await sent.key('Up', ['shift']);
							rangeKept.grown = where(view);
							check('Own 263: a range of cells deep in a long table is still selected, and drawn, after a switch to another app and back, and Shift+↑ grows it', rangeKept.picked && rangeKept.went && rangeKept.before === '1499,2 from 1500,1' && rangeKept.after === rangeKept.before && keptDrawn.ok && rangeKept.grown === '1498,2 from 1500,1', { ...rangeKept, keptDrawn });
							view.dispatch({ selection: { anchor: 0 } });
							await sleep(150);
						});

						// Own 119 checked Shift with an arrow on Obsidian's selected cell, which has no selected cell since the relaunch.
						await part(async () => {
							view = await open('Frozen tables');
							await sleep(300);
							check('Own 120: nothing crashed, and the drawing matches the text', crashed(view) === 0 && rowsRight(view).length === 0, { crashed: crashed(view), rows: rowsRight(view).slice(0, 5) });
						});
					} finally {
						view = await open('Watering schedule');
						await sleep(300);
						for (const name of touched) {
							const file = app.vault.getAbstractFileByPath(`${name}.md`);
							if ((await app.vault.read(file)) !== onDiskBefore[name]) await app.vault.modify(file, onDiskBefore[name]);
						}
						preview.use(false);
						await sleep(300);
					}
				}
				if ((!window.__checkCellsOnly || window.__checkCellDragsOnly) && !window.__checkEditsOnly && !window.__checkDragsOnly && !window.__checkShadesOnly && !window.__checkRangesOnly && !window.__checkClicksOnly) {
					// --- Dragging across cells on the plugin's table (STA-35): a press that reaches another cell selects a range,
					// through frozen rows and columns and across blocks of rows, with the note scrolling at the pane's edges and the
					// table sliding at its sides; Shift with a press extends, and four clicks select every cell. Real presses, pointer
					// moves and keys through the window's debugger. Run alone with window.__checkCellsOnly and
					// __checkCellDragsOnly all true.
					preview.use(true);
					await sleep(400);
					const touched = ['Two report tables', 'Frozen tables', 'Table 50 by 8', 'Table 2000 by 12', 'Frozen table 2000 by 12'];
					const onDiskBefore = {};
					for (const name of touched) onDiskBefore[name] = await app.vault.read(app.vault.getAbstractFileByPath(`${name}.md`));
					const round = (p) => ({ x: Math.round(p.x), y: Math.round(p.y) });
					const modifiers = (o) => (o.meta ? 4 : 0) | (o.shift ? 8 : 0);
					// The pointer held down or not, with Shift or not; `count` is the click's count, for four quick clicks.
					const mouse = (type, p, o = {}) => cdp.sendCommand('Input.dispatchMouseEvent', { type, ...round(p), button: o.button ?? (type === 'mouseMoved' && !o.held ? 'none' : 'left'), buttons: type === 'mouseReleased' || (type === 'mouseMoved' && !o.held) ? 0 : o.button === 'right' ? 2 : 1, clickCount: type === 'mouseMoved' ? 0 : (o.count ?? 1), modifiers: modifiers(o) });
					const press = async (p, o = {}) => {
						await mouse('mouseMoved', p);
						await mouse('mousePressed', p, o);
						await frames(2);
					};
					const release = async (p, o = {}) => {
						await mouse('mouseReleased', p, o);
						await sleep(350);
						await frames(2);
					};
					const click = async (p, o = {}) => {
						await press(p, o);
						await release(p, o);
					};
					const glide = async (from, to, o = {}, steps = 6) => {
						for (let i = 1; i <= steps; i++) {
							await mouse('mouseMoved', { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }, { ...o, held: true });
							await frames(1);
						}
						await frames(2);
					};
					const codes = { Escape: 27, C: 67 };
					const key = async (name, o = {}) => {
						const event = { key: name, code: name.length === 1 ? `Key${name.toUpperCase()}` : name, windowsVirtualKeyCode: codes[name] ?? 0, modifiers: modifiers(o), unmodifiedText: macChar(name), text: '' };
						await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'rawKeyDown' });
						await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
						await sleep(200);
					};
					const leaveAll = async (view) => {
						for (let i = 0; i < 3; i++) await key('Escape');
						view.dispatch({ selection: { anchor: 0 } });
						await sleep(150);
					};
					const tableAt = (view, heading) => {
						const start = heading ? view.state.doc.toString().indexOf(`## ${heading}`) : 0;
						return models(view).find((model) => model.from > start);
					};
					// The middle of a drawn cell, read once its place holds still for two frames: the note can still be settling
					// after a scroll, as rows above take their real heights.
					const centreOf = async (el) => {
						let last = null;
						for (let i = 0; i < 20; i++) {
							const r = el.getBoundingClientRect();
							const p = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
							if (last && Math.abs(last.x - p.x) < 0.5 && Math.abs(last.y - p.y) < 0.5) return p;
							last = p;
							await frames(2);
						}
						return last;
					};
					const cellMiddle = async (model, row, column) => {
						const el = model.cellElement({ row, column });
						return el ? centreOf(el) : null;
					};
					// The middle of the last word a cell shows outside any link, on whichever line it wraps to, or null.
					const pastLinks = (td) => {
						if (!td) return null;
						const walker = document.createTreeWalker(td, NodeFilter.SHOW_TEXT);
						let word = null;
						for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.textContent.trim() && !node.parentElement.closest('a')) word = node;
						if (!word) return null;
						const range = document.createRange();
						range.selectNodeContents(word);
						const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0);
						const r = rects[rects.length - 1];
						return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
					};
					const where = (view) => {
						const cells = preview.cells(view) ?? {};
						return `${cells.selected ? `${cells.selected.row},${cells.selected.column}` : '-'}${cells.anchor ? ` from ${cells.anchor.row},${cells.anchor.column}` : ''}`;
					};
					const opened = (view) => {
						const open = preview.openCell(view);
						return open ? `${open.cell.row},${open.cell.column}` : null;
					};
					// Every cell drawn for a table, pinned copies included, carries Obsidian's range classes exactly when it's in the
					// range, its edges' classes on the range's edges.
					const rangeDrawn = (view, model) => {
						const { selected, anchor } = preview.cells(view) ?? {};
						const range = selected && anchor ? { top: Math.min(selected.row, anchor.row), bottom: Math.max(selected.row, anchor.row), left: Math.min(selected.column, anchor.column), right: Math.max(selected.column, anchor.column) } : null;
						const wrong = [];
						let inRange = 0;
						let copies = 0;
						// The blocks, and a long table's one header, which draws its pinned rows outside them (BMT-171), so its cells
						// are copies too.
						const head = model.pins.headDom;
						for (const box of [...model.boxes, head]) {
							if (!box?.isConnected) continue;
							for (const el of box.querySelectorAll('td, th')) {
								if (el.classList.contains('selectable-tables-filler')) continue;
								const cell = model.cellAt(el);
								if (!cell) continue;
								const inside = !!range && cell.row >= range.top && cell.row <= range.bottom && cell.column >= range.left && cell.column <= range.right;
								if (inside) {
									inRange++;
									if (box === head || el.closest('[data-selectable-tables-row], .selectable-tables-strip')) copies++;
								}
								const want = inside ? [true, cell.column === range.left, cell.column === range.right, cell.row === range.top, cell.row === range.bottom] : [false, false, false, false, false];
								const has = ['is-selected', 'start', 'end', 'top', 'bottom'].map((name) => el.classList.contains(name));
								if (want.some((on, i) => on !== has[i]) && wrong.length < 6) wrong.push(`${cell.row},${cell.column} ${has.map(Number).join('')}`);
							}
						}
						return { ok: wrong.length === 0, wrong, inRange, copies };
					};
					const copied = (view) => {
						const data = new DataTransfer();
						view.contentDOM.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }));
						return data.getData('text/plain');
					};
					// Obsidian's own table with the switch off: a drawn cell, and where its range's cells are.
					const obsidianCell = (view, row, column, nth = 0) => view.contentDOM.querySelectorAll(':scope > .cm-table-widget table')[nth]?.rows[row]?.cells[column] ?? null;
					const obsidianRange = (view) => Array.from(view.contentDOM.querySelectorAll(':scope > .cm-table-widget td.is-selected, :scope > .cm-table-widget th.is-selected')).map((el) => `${el.parentElement.rowIndex},${el.cellIndex}`).join(' ');
					const ownRange = (view, model) => Array.from(model.boxes[0].querySelectorAll('td.is-selected, th.is-selected')).map((el) => model.cellAt(el)).map((c) => `${c.row},${c.column}`).join(' ');
					const scrollToTable = async (view, model, offset = 0) => {
						view.scrollDOM.scrollTop = view.lineBlockAt(model.from).top + offset;
						await sleep(400);
						await frames(3);
						view.scrollDOM.scrollTop = view.lineBlockAt(model.from).top + offset;
						await sleep(400);
						await frames(3);
					};
					let view;
					try {

						// Read by more than one part, each of which sets its own.
						let model, area;
						const text = notesAtStart.get('Two report tables.md');
						// Own 121: Basil dragged to Leave dry: the six cells between, drawn as Obsidian draws its own range, against the
						// same drag on Obsidian's table with the switch off; no cell opens, and only the table's selection is dispatched.
						await part(async () => {
							view = await open('Two report tables');
							await sleep(300);
							model = tableAt(view, null);
							const basil = await cellMiddle(model, 2, 0);
							const leaveDry = await cellMiddle(model, 3, 2);
							let dispatched = 0;
							const update = view.update;
							view.update = function (transactions) {
								if (transactions.length) dispatched++;
								return update.call(this, transactions);
							};
							await press(basil);
							await glide(basil, leaveDry);
							const during = where(view);
							const movesDispatched = dispatched;
							await release(leaveDry);
							delete view.update;
							const dragged = { at: where(view), open: opened(view), drawn: rangeDrawn(view, model), cells: ownRange(view, model), during, dispatched: movesDispatched };
							preview.use(false);
							await sleep(400);
							view = await open('Two report tables');
							await sleep(300);
							const stockBasil = await centreOf(obsidianCell(view, 2, 0));
							const stockLeave = await centreOf(obsidianCell(view, 3, 2));
							await press(stockBasil);
							await glide(stockBasil, stockLeave);
							await release(stockLeave);
							const stockCells = obsidianRange(view);
							await leaveAll(view);
							preview.use(true);
							await sleep(400);
							view = await open('Two report tables');
							await sleep(300);
							model = tableAt(view, null);
							check('Own 121: a press on Basil dragged to Leave dry selects the six cells between, drawn with Obsidian\'s classes, the same cells Obsidian\'s own table selects, and opens no cell', dragged.at === '3,2 from 2,0' && dragged.during === '3,2 from 2,0' && dragged.drawn.ok && dragged.drawn.inRange === 6 && !dragged.open && dragged.cells === stockCells, { dragged, stockCells });
							check('Own 121: the drag dispatches only the table\'s selection, once, and changes no text', dragged.dispatched === 1 && view.state.doc.toString() === text, { dispatched: dragged.dispatched });

							// Own 122: the range is still there after the switch: a click on Kitchen ends it and opens Kitchen. Then a press
							// on Fern that moves a little inside it opens Fern, as before.
							await press(basil);
							await glide(basil, leaveDry);
							await release(leaveDry);
							await click(await cellMiddle(model, 1, 1));
							const kitchen = { open: opened(view), inRange: model.boxes[0].querySelectorAll('.is-selected').length };
							const fern = await cellMiddle(model, 1, 0);
							await press(fern);
							await glide(fern, { x: fern.x + 5, y: fern.y + 2 }, {}, 2);
							await release({ x: fern.x + 5, y: fern.y + 2 });
							check('Own 122: a click ends the range and opens the cell clicked; a press that wobbles inside a cell still opens it', kitchen.open === '1,1' && kitchen.inRange === 0 && opened(view) === '1,0', { kitchen, fern: opened(view) });

							// Own 123: Escape selects Fern; Shift+click on Office runs the range from Fern; Shift held while dragging back
							// to Balcony shrinks it.
							await key('Escape');
							const fromFern = where(view);
							const office = await cellMiddle(model, 3, 1);
							await click(office, { shift: true });
							const toOffice = { at: where(view), open: opened(view), drawn: rangeDrawn(view, model) };
							const balcony = await cellMiddle(model, 2, 1);
							await press(office, { shift: true });
							await glide(office, balcony, { shift: true });
							await release(balcony, { shift: true });
							const toBalcony = { at: where(view), drawn: rangeDrawn(view, model) };
							check('Own 123: Shift+click extends from the selected cell, and Shift held while dragging moves the range\'s far corner from the same first cell', fromFern === '1,0' && toOffice.at === '3,1 from 1,0' && !toOffice.open && toOffice.drawn.ok && toOffice.drawn.inRange === 6 && toBalcony.at === '2,1 from 1,0' && toBalcony.drawn.ok && toBalcony.drawn.inRange === 4, { fromFern, toOffice, toBalcony });

							// Own 124: Copy gives the Markdown table of the dragged range, as Obsidian copies a range.
							const copy = copied(view);
							check('Own 124: Copy of a dragged range gives its Markdown table', copy === '| Fern   | Kitchen |\n| ------ | ------- |\n| Basil  | Balcony |', copy);

							// Own 125: from Needs sun's open text, a drag selects text first, then carried onto Leave dry it closes the cell and
							// selects the range. Four quick clicks on Park loop select every cell of the second table.
							await click(await cellMiddle(model, 2, 2));
							const needsOpen = opened(view);
							const editor = preview.openCell(view)?.view;
							const line = editor.contentDOM.querySelector('.cm-line').getBoundingClientRect();
							const inText = { x: line.left + 2, y: line.top + line.height / 2 };
							await press(inText);
							await glide(inText, { x: line.left + 34, y: inText.y }, {}, 3);
							const textPicked = { open: opened(view), text: editor.state.selection.main.empty ? '' : editor.state.sliceDoc(editor.state.selection.main.from, editor.state.selection.main.to) };
							const leaveAgain = await cellMiddle(model, 3, 2);
							await glide({ x: line.left + 34, y: inText.y }, leaveAgain);
							await release(leaveAgain);
							const fromOpen = { at: where(view), open: opened(view), drawn: rangeDrawn(view, model) };
							const second = models(view)[1];
							const park = await cellMiddle(second, 1, 1);
							for (let count = 1; count <= 4; count++) {
								await mouse('mouseMoved', park);
								await mouse('mousePressed', park, { count });
								await mouse('mouseReleased', park, { count });
								await sleep(60);
							}
							await sleep(400);
							const every = { at: where(view), open: opened(view), drawn: rangeDrawn(view, second), focused: view.hasFocus };
							check('Own 125: a drag in an open cell\'s text selects text, and carried onto another cell closes it and selects the range from it', needsOpen === '2,2' && textPicked.open === '2,2' && textPicked.text.length > 0 && fromOpen.at === '3,2 from 2,2' && !fromOpen.open && fromOpen.drawn.ok && fromOpen.drawn.inRange === 2, { needsOpen, textPicked, fromOpen });
							check('Own 125: four quick clicks on a cell select every cell of its table, with the keyboard in the note', every.at === '2,2 from 0,0' && !every.open && every.drawn.ok && every.drawn.inRange === 9 && every.focused, every);
							await leaveAll(view);

							// Own 126: left alone: a press on a link, the + below, or with the right button, moved onto other cells, starts no
							// range. A row's grip dragged onto another row moves its row and selects only that row, as Obsidian's grip does
							// (STA-118): never a range from the grip's cell to where the pointer let go.
							const noRange = () => !(preview.cells(view)?.anchor) && model.boxes[0].querySelectorAll('.is-selected').length === 0;
							const alone = {};
							// A link's press goes to the link, which the browser could drag: its events are sent from the page, so no drag of
							// the link starts.
							const link = model.cellElement({ row: 1, column: 2 }).querySelector('a');
							const linkAt = await centreOf(link);
							const pointer = (type, target, p, buttons) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, buttons, clientX: p.x, clientY: p.y }));
							pointer('pointerdown', link, linkAt, 1);
							for (let i = 1; i <= 4; i++) {
								pointer('pointermove', window, { x: linkAt.x + ((leaveDry.x - linkAt.x) * i) / 4, y: linkAt.y + ((leaveDry.y - linkAt.y) * i) / 4 }, 1);
								await frames(2);
							}
							pointer('pointerup', window, leaveDry, 0);
							await sleep(200);
							alone.link = noRange();
							await leaveAll(view);
							await press(basil, { button: 'right' });
							await glide(basil, leaveDry, { button: 'right' }, 4);
							await release(leaveDry, { button: 'right' });
							alone.right = noRange();
							for (let i = 0; i < 3 && document.querySelector('.menu'); i++) {
								document.querySelector('.menu').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
								await sleep(200);
							}
							await leaveAll(view);
							const plus = model.boxes[0].querySelector('.table-row-btn');
							const plusAt = await centreOf(plus);
							await press(plusAt);
							await glide(plusAt, leaveDry, {}, 4);
							await release(leaveDry);
							alone.plus = noRange();
							await leaveAll(view);
							const grip = await rowGripOf(model, 3);
							const gripAt = await centreOf(grip);
							await press(gripAt);
							await glide(gripAt, { x: gripAt.x, y: basil.y }, {}, 4);
							await release({ x: gripAt.x, y: basil.y });
							const gripCells = preview.cells(view) ?? {};
							// The table's three columns, Plant, Room and Notes, from 0 to 2.
							alone.grip = !!gripCells.anchor && !!gripCells.selected && gripCells.anchor.row === gripCells.selected.row && Math.min(gripCells.anchor.column, gripCells.selected.column) === 0 && Math.max(gripCells.anchor.column, gripCells.selected.column) === 2;
							const gripRange = where(view);
							const moved = view.state.doc.toString() !== text;
							await restore(view, text);
							await leaveAll(view);
							check('Own 126: a press on a link, with the right button or on the + below starts no range of cells, and a row\'s grip dragged onto another row moves it and selects only that row', Object.values(alone).every(Boolean) && moved && view.state.doc.toString() === text, { alone, gripRange, gripMoved: moved });
						});

						// Own 127: in Table 2000 by 12, a press on row 3 held at the pane's bottom scrolls the note and grows the range
						// as rows pass; let go past row 200 and Copy gives every row from 3 to there. Held just under the pane's top, it
						// scrolls back up and shrinks. Then column 2 held at the table's right side slides it, and the range reaches the
						// last column; held at its left side, it slides back. The plugin's work per frame while scrolling, timed.
						await part(async () => {
							view = await open('Table 2000 by 12');
							await sleep(1500);
							let big = models(view)[0];
							await scrollToTable(view, big, -20);
							const pane = view.scrollDOM.getBoundingClientRect();
							const row3 = await cellMiddle(big, 3, 1);
							await press(row3);
							await glide(row3, { x: row3.x, y: row3.y + 60 }, {}, 3);
							const scrollBefore = view.scrollDOM.scrollTop;
							preview.profile.on = true;
							preview.profile.drag = 0;
							preview.profile.frames = 0;
							await mouse('mouseMoved', { x: row3.x, y: pane.bottom - 8 }, { held: true });
							const grew = [];
							for (let i = 0; i < 40; i++) {
								await sleep(250);
								grew.push(preview.cells(view)?.selected?.row ?? -1);
								if (grew[grew.length - 1] > 215) break;
							}
							preview.profile.on = false;
							const scrollMs = preview.profile.frames ? preview.profile.drag / preview.profile.frames : null;
							const scrolledDown = view.scrollDOM.scrollTop - scrollBefore;
							const paneMiddle = { x: row3.x, y: (pane.top + pane.bottom) / 2 };
							await glide({ x: row3.x, y: pane.bottom - 8 }, paneMiddle, {}, 3);
							const atMiddle = preview.cells(view)?.selected?.row ?? -1;
							await release(paneMiddle);
							const lastRow = preview.cells(view)?.selected?.row ?? -1;
							const copiedRows = copied(view).split('\n');
							const bigLines = view.state.doc.sliceString(big.from, big.to).split('\n');
							// Row r of the table is line r + 1, past the delimiter line; the copy holds column 1 alone.
							const copyRight = copiedRows.length === lastRow - 3 + 2 && copiedRows[0].split('|')[1]?.trim() === bigLines[4].split('|')[2]?.trim() && copiedRows[copiedRows.length - 1].split('|')[1]?.trim() === bigLines[lastRow + 1].split('|')[2]?.trim();
							const growing = grew.every((row, i) => i === 0 || row >= grew[i - 1]);
							// Back up: pressed again with Shift from the range's first cell, held under the pane's top.
							const nearTop = { x: row3.x, y: pane.top + 4 };
							const nowAt = await cellMiddle(big, lastRow, 1);
							await press(nowAt, { shift: true });
							await glide(nowAt, nearTop, { shift: true }, 3);
							const upBefore = view.scrollDOM.scrollTop;
							await sleep(1500);
							const scrolledUp = upBefore - view.scrollDOM.scrollTop;
							const shrunk = preview.cells(view)?.selected?.row ?? -1;
							await release(nearTop, { shift: true });
							check('Own 127: in Table 2000 by 12, a press on row 3 held at the pane\'s bottom scrolls the note, the range growing as rows pass, past row 200', scrolledDown > 3000 && grew[grew.length - 1] > 200 && growing && atMiddle > 150 && !opened(view), { scrolledDown, grew, atMiddle });
							check('Own 127: let go, Copy gives every row from row 3 to the one let go on', lastRow > 150 && copyRight, { lastRow, rows: copiedRows.length, first: copiedRows[0]?.slice(0, 60), last: copiedRows[copiedRows.length - 1]?.slice(0, 60) });
							check('Own 127: held just under the pane\'s top, the note scrolls back up and the range shrinks with it', scrolledUp > 500 && shrunk < lastRow - 10 && preview.cells(view)?.anchor?.row === 3, { scrolledUp, shrunk, lastRow });
							results.push({ name: 'Own 127 a drag\'s own work per frame while the note scrolls (ms)', ok: true, detail: scrollMs });
							check('Own 127: a drag\'s own work stays within 1 ms a frame while the note scrolls', scrollMs !== null && scrollMs <= 1, { scrollMs, frames: preview.profile.frames });
							await leaveAll(view);
							await scrollToTable(view, big, -20);
							big = models(view)[0];
							const box = big.sidewaysBox();
							const column2 = await cellMiddle(big, 2, 2);
							await press(column2);
							await glide(column2, { x: column2.x + 150, y: column2.y }, {}, 3);
							await mouse('mouseMoved', { x: box.right - 4, y: column2.y }, { held: true });
							await sleep(2500);
							const right = { at: where(view), ...big.sideways() };
							await mouse('mouseMoved', { x: box.left + 4, y: column2.y }, { held: true });
							await sleep(2500);
							const left = { at: where(view), ...big.sideways() };
							await release({ x: box.left + 4, y: column2.y });
							check('Own 127: column 2 held at the table\'s right side slides the table to its end and the range to the last column; held at its left side, it slides back', right.slide > 0 && right.scroll >= right.slide - 1 && right.at === `2,${big.grid.columns(0) - 1} from 2,2` && left.scroll <= 1 && left.at === '2,0 from 2,2', { right, left });
							await leaveAll(view);
						});

						// Own 128: Frozen tables' Plants, its header rows pinned and the table slid so cells pass under Name: a drag from a
						// body cell held just under the pinned rows scrolls the note up; onto the pinned rows the range reaches them, every
						// row between included, and their copies show it; onto Name, it takes the frozen column in.
						await part(async () => {
							view = await open('Frozen tables');
							await sleep(500);
							let plants = tableAt(view, 'Plants');
							await scrollToTable(view, plants, 300);
							plants.scrollSideways(150);
							await sleep(300);
							await frames(3);
							area = plants.dragArea(400);
							const wordY = area.rows ? (area.rows.bottom + area.pane.bottom) / 2 : 400;
							const columns = plants.columnLayout();
							const waterX = columns.left + (columns.columns[3].start + columns.columns[3].end) / 2;
							// On the cell's own word, past its [[Watering schedule]] link: a press on a link starts no range, and under
							// Baseline's widths the cell's middle lands on the link (BMT-193).
							const word = pastLinks(plants.cellElement(plants.cellAtPoint(waterX, wordY)));
							const startX = word?.x ?? waterX;
							const startY = word?.y ?? wordY;
							const pressed = plants.cellAtPoint(startX, startY);
							await press({ x: startX, y: startY });
							await glide({ x: startX, y: startY }, { x: startX, y: startY - 50 }, {}, 3);
							const upFrom = view.scrollDOM.scrollTop;
							await mouse('mouseMoved', { x: startX, y: area.rows.bottom + 3 }, { held: true });
							await sleep(250);
							const underRows = { scrolled: upFrom - view.scrollDOM.scrollTop };
							await mouse('mouseMoved', { x: startX, y: (area.pane.top + area.pane.bottom) / 2 }, { held: true });
							await frames(3);
							// Pinned again, a little lower, then onto the pinned rows.
							await scrollToTable(view, plants, 300);
							area = plants.dragArea(400);
							await mouse('mouseMoved', { x: startX, y: area.rows.bottom - 6 }, { held: true });
							await frames(4);
							const scrollOnRows = view.scrollDOM.scrollTop;
							await sleep(300);
							const onRows = { at: where(view), still: view.scrollDOM.scrollTop === scrollOnRows };
							await mouse('mouseMoved', { x: startX, y: area.rows.top + 4 }, { held: true });
							await frames(4);
							const onHeader = { at: where(view), drawn: rangeDrawn(view, plants) };
							await mouse('mouseMoved', { x: area.strip - 20, y: area.rows.top + 4 }, { held: true });
							await frames(4);
							const onName = { at: where(view), drawn: rangeDrawn(view, plants), pinned: plants.dragArea(400)?.rows !== null };
							await release({ x: area.strip - 20, y: area.rows.top + 4 });
							check('Own 128: in Plants with its header rows pinned, a drag held just under them scrolls the note up', !!area.rows && area.strip !== null && pressed?.row > 2 && underRows.scrolled > 30, { pressed, underRows, rows: area.rows, strip: area.strip });
							check('Own 128: onto the pinned rows, the range reaches the row under the pointer at once, every row between included, without scrolling, and the pinned rows show it', onRows.at.startsWith('1,3 from ') && onRows.still && onHeader.at.startsWith('0,3 from ') && onHeader.drawn.ok, { onRows, onHeader });
							check('Own 128: onto the frozen Name column, the range takes it in, its copies in the strip included, and the rows stay pinned', onName.at.startsWith('0,0 from ') && onName.drawn.ok && onName.drawn.copies > 0 && onName.pinned, onName);
							await leaveAll(view);
						});

						// Own 129: deep in Frozen table 2000 by 12, a drag from a body cell onto the pinned header, across a seam
						// between blocks of rows; then a drag held at the pane's bottom, past two more seams.
						await part(async () => {
							view = await open('Frozen table 2000 by 12');
							await sleep(1500);
							let deep = models(view)[0];
							await scrollToTable(view, deep, 16000);
							area = deep.dragArea(400);
							const deepY = area.rows ? area.rows.bottom + 120 : 400;
							const deepX = (area.box.left + area.box.right) / 2;
							const deepStart = deep.cellAtPoint(deepX, deepY);
							await press({ x: deepX, y: deepY });
							await glide({ x: deepX, y: deepY }, { x: deepX, y: area.rows ? area.rows.top + 4 : 100 }, {}, 5);
							const deepHeader = { at: where(view), drawn: rangeDrawn(view, deep) };
							await glide({ x: deepX, y: area.rows ? area.rows.top + 4 : 100 }, { x: deepX, y: deepY + 60 }, {}, 4);
							await mouse('mouseMoved', { x: deepX, y: area.pane.bottom - 6 }, { held: true });
							for (let i = 0; i < 40 && (preview.cells(view)?.selected?.row ?? 0) < (deepStart?.row ?? 0) + 230; i++) await sleep(250);
							await glide({ x: deepX, y: area.pane.bottom - 6 }, { x: deepX, y: (area.pane.top + area.pane.bottom) / 2 }, {}, 3);
							const deepDown = { at: where(view), drawn: rangeDrawn(view, deep) };
							await release({ x: deepX, y: (area.pane.top + area.pane.bottom) / 2 });
							const blockOf = (row) => Math.floor(Math.max(0, row - 1) / 100);
							const deepEnd = preview.cells(view)?.selected?.row ?? 0;
							check('Own 129: deep in Frozen table 2000 by 12, a drag from a body cell onto the pinned header, across a seam, takes the header and every row between', !!deepStart && blockOf(deepStart.row) >= 2 && deepHeader.at === `0,${deepStart.column} from ${deepStart.row},${deepStart.column}` && deepHeader.drawn.ok && deepHeader.drawn.copies > 0, { deepStart, deepHeader });
							check('Own 129: held at the pane\'s bottom, the range grows past two more seams, drawn on exactly its cells', !!deepStart && blockOf(deepEnd) >= blockOf(deepStart.row) + 2 && deepDown.drawn.ok && !opened(view), { deepStart, deepEnd, deepDown });
							await leaveAll(view);
						});

						// Own 130: a change from a second pane during a drag ends it: the range stays as it was, later moves don't change it,
						// and letting go opens no cell.
						await part(async () => {
							view = await open('Two report tables');
							await sleep(300);
							model = tableAt(view, null);
							const fern2 = await cellMiddle(model, 1, 0);
							const balcony2 = await cellMiddle(model, 2, 1);
							const office2 = await cellMiddle(model, 3, 1);
							await press(fern2);
							await glide(fern2, balcony2);
							const layoutBefore = app.workspace.getLayout();
							const secondPane = app.workspace.getLeaf('split');
							await secondPane.openFile(app.vault.getAbstractFileByPath('Two report tables.md'), { state: { mode: 'source', source: false } });
							await sleep(400);
							const other = secondPane.view.editor.cm;
							other.dispatch({ changes: { from: other.state.doc.length, insert: '\nFrom the second pane.' } });
							await sleep(300);
							const afterChange = where(view);
							await glide(balcony2, office2, {}, 3);
							const afterMove = where(view);
							await release(office2);
							const remote = { afterChange, afterMove, released: where(view), open: opened(view), drawn: rangeDrawn(view, model) };
							secondPane.detach();
							await sleep(300);
							if (app.workspace.rootSplit.children.length > 1) {
								await app.workspace.changeLayout(layoutBefore);
								await sleep(800);
							}
							view = await open('Two report tables');
							await sleep(300);
							check('Own 130: a change from a second pane during a drag ends it: the range stays, later moves leave it, and letting go opens no cell', remote.afterChange === '2,1 from 1,0' && remote.afterMove === '2,1 from 1,0' && remote.released === '2,1 from 1,0' && !remote.open && remote.drawn.ok, remote);
							await restore(view, text);
							await leaveAll(view);
						});

						// Own 131: a pointer move's work during a drag across cells, without scrolling, on Table 50 by 8 and Table 2000 by 12.
						await part(async () => {
							const perMove = {};
							for (const name of ['Table 50 by 8', 'Table 2000 by 12']) {
								view = await open(name);
								await sleep(name === 'Table 50 by 8' ? 500 : 1500);
								const table = models(view)[0];
								await scrollToTable(view, table, -20);
								const from = await cellMiddle(table, 2, 1);
								const to = await cellMiddle(table, 9, 4);
								await press(from);
								preview.profile.on = true;
								preview.profile.drag = 0;
								preview.profile.frames = 0;
								for (let i = 0; i < 3; i++) {
									await glide(from, to, {}, 20);
									await glide(to, from, {}, 20);
								}
								preview.profile.on = false;
								perMove[name] = preview.profile.frames ? preview.profile.drag / preview.profile.frames : null;
								await release(from);
								await leaveAll(view);
							}
							results.push({ name: 'Own 131 a drag\'s own work per pointer move (ms)', ok: true, detail: perMove });
							check('Own 131: a pointer move during a drag across cells costs at most 1 ms of the plugin\'s work, on Table 50 by 8 and Table 2000 by 12', Object.values(perMove).every((ms) => ms !== null && ms <= 1), perMove);
						});

						// Own 133: a click on a cell cut off at the pane's bottom, beside a status bar floating over the bottom of the
						// table's box: the cell clicked opens, and no range starts. The point a drag looks at is kept above the bar, a row
						// higher here. The bar is narrowed for the check, so it covers only the table's right end.
						await part(async () => {
							view = await open('Table 2000 by 12');
							await sleep(1500);
							const low = models(view)[0];
							await scrollToTable(view, low, 200);
							// Back to the table's start sideways: the drags before may have slid it.
							low.scrollSideways(-low.sideways().scroll);
							await sleep(300);
							await frames(3);
							const statusBar = document.querySelector('.status-bar');
							const statusStyle = statusBar?.getAttribute('style') ?? null;
							let beside = null;
							try {
								const lowBox = low.sidewaysBox();
								if (statusBar && lowBox) {
									statusBar.style.width = '160px';
									statusBar.style.right = `${Math.max(0, window.innerWidth - lowBox.right + 20)}px`;
									await frames(2);
									const barTop = statusBar.getBoundingClientRect().top;
									// The first drawn row starting at the bar's top or below it, moved to 6 px under the bar's top, pressed in its
									// first column, whose text holds no link.
									const rowNear = () => {
										for (let r = 1; r < low.grid.rows; r++) {
											const el = low.cellElement({ row: r, column: 0 });
											if (el?.isConnected && el.getBoundingClientRect().top >= barTop - 40) return { r, el };
										}
										return null;
									};
									for (let i = 0; i < 3; i++) {
										const near = rowNear();
										if (!near) break;
										view.scrollDOM.scrollTop += near.el.getBoundingClientRect().top - (barTop + 6);
										await sleep(300);
										await frames(3);
									}
									const near = rowNear();
									const r = near?.el.getBoundingClientRect();
									const paneBottom = view.scrollDOM.getBoundingClientRect().bottom;
									const point = r && { x: r.left + r.width / 2, y: Math.min(r.top + 8, paneBottom - 2) };
									const ok = !!point && point.y > barTop && point.x > lowBox.left && point.x < statusBar.getBoundingClientRect().left;
									const hits = [];
									const hit = (event) => hits.push(`${event.type} ${event.target?.tagName}.${String(event.target?.className).slice(0, 30)}`);
									for (const type of ['pointerdown', 'click']) window.addEventListener(type, hit, true);
									const under = document.elementFromPoint(point?.x ?? 0, point?.y ?? 0);
									if (ok) await click(point);
									for (const type of ['pointerdown', 'click']) window.removeEventListener(type, hit, true);
									beside = { ok, row: near?.r, rowTop: r?.top, barTop, paneBottom, point, under: under && `${under.tagName}.${under.className}`, hits, popovers: document.querySelectorAll('.popover').length, at: where(view), open: opened(view), drawn: rangeDrawn(view, low) };
								}
							} finally {
								if (statusStyle === null) statusBar?.removeAttribute('style');
								else statusBar?.setAttribute('style', statusStyle);
							}
							check('Own 133: a click on a cell cut off at the pane\'s bottom, beside a status bar over the table\'s box, opens that cell and starts no range', !!beside?.ok && beside.open === `${beside.row},0` && !beside.at.includes('from') && beside.drawn.inRange === 0, beside);
							await leaveAll(view);
						});

						await part(async () => {
							view = await open('Frozen tables');
							await sleep(300);
							check('Own 132: nothing crashed, and the drawing matches the text', crashed(view) === 0 && rowsRight(view).length === 0, { crashed: crashed(view), rows: rowsRight(view).slice(0, 5) });
						});
					} finally {
						delete view?.update;
						view = await open('Watering schedule');
						await sleep(300);
						for (const name of touched) {
							const file = app.vault.getAbstractFileByPath(`${name}.md`);
							if ((await app.vault.read(file)) !== onDiskBefore[name]) await app.vault.modify(file, onDiskBefore[name]);
						}
						preview.use(false);
						await sleep(300);
					}
				}
				if ((!window.__checkCellsOnly || window.__checkCellEditsOnly) && !window.__checkEditsOnly && !window.__checkDragsOnly && !window.__checkShadesOnly && !window.__checkRangesOnly && !window.__checkCellDragsOnly && !window.__checkClicksOnly) {
					// --- Clearing, cutting and pasting a selected cell or a range of cells on the plugin's table (STA-117): Backspace
					// and Delete empty it, or delete a range's rows or columns, Cut copies then does the same, and Paste writes text into
					// a cell or cells copied from a table over the cells there, each against Obsidian's own range doing the same with
					// the switch off. Real keys, presses and drags through the window's debugger; the clipboard is read and written
					// through copy, cut and paste events carrying their own DataTransfer, so it isn't touched. Run alone with
					// window.__checkCellsOnly and __checkCellEditsOnly both true.
					preview.use(true);
					await sleep(400);
					const touched = ['Cell moves', 'Two report tables', 'Frozen tables', 'Table controls', 'Table 2000 by 12'];
					const onDiskBefore = {};
					for (const name of touched) onDiskBefore[name] = await app.vault.read(app.vault.getAbstractFileByPath(`${name}.md`));
					const codes = { Escape: 27, Enter: 13, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Backspace: 8, Delete: 46 };
					const modifiers = (o) => (o.meta ? 4 : 0) | (o.shift ? 8 : 0);
					const key = async (name, o = {}) => {
						const text = name.length === 1 && !o.meta ? name : '';
						const event = { key: name, code: name.length === 1 ? `Key${name.toUpperCase()}` : name, windowsVirtualKeyCode: codes[name] ?? name.toUpperCase().charCodeAt(0), modifiers: modifiers(o), unmodifiedText: macChar(name), text };
						await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: text ? 'keyDown' : 'rawKeyDown' });
						await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
						await sleep(o.wait ?? 160);
					};
					const shift = { shift: true };
					const meta = { meta: true };
					const round = (p) => ({ x: Math.round(p.x), y: Math.round(p.y) });
					const mouse = (type, p, o = {}) => cdp.sendCommand('Input.dispatchMouseEvent', { type, ...round(p), button: type === 'mouseMoved' && !o.held ? 'none' : 'left', buttons: type === 'mouseReleased' || (type === 'mouseMoved' && !o.held) ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1, modifiers: 0 });
					const press = async (p) => {
						await mouse('mouseMoved', p);
						await mouse('mousePressed', p);
						await frames(2);
					};
					const release = async (p) => {
						await mouse('mouseReleased', p);
						await sleep(350);
						await frames(2);
					};
					const glide = async (from, to) => {
						for (let i = 1; i <= 6; i++) {
							await mouse('mouseMoved', { x: from.x + ((to.x - from.x) * i) / 6, y: from.y + ((to.y - from.y) * i) / 6 }, { held: true });
							await frames(1);
						}
						await frames(2);
					};
					const click = async (p) => {
						await press(p);
						await release(p);
					};
					// A point in a cell clear of its text, so a link there isn't followed: its padding, at its left.
					const inCell = (el) => {
						const r = el.getBoundingClientRect();
						return { x: r.left + 5, y: r.top + r.height / 2 };
					};
					const where = (view) => {
						const cells = preview.cells(view) ?? {};
						return `${cells.selected ? `${cells.selected.row},${cells.selected.column}` : '-'}${cells.anchor ? ` from ${cells.anchor.row},${cells.anchor.column}` : ''}`;
					};
					const opened = (view) => {
						const open = preview.openCell(view);
						return open ? `${open.cell.row},${open.cell.column}` : null;
					};
					// The plugin's table under a heading, and none past the next heading: a table taken away leaves none.
					const under = (view, heading, nth = 0) => {
						const text = view.state.doc.toString();
						const start = heading ? text.indexOf(`## ${heading}`) : 0;
						const next = heading ? text.indexOf('\n## ', start + 1) : -1;
						return models(view).filter((model) => model.from > start && (next < 0 || model.from < next))[nth] ?? null;
					};
					// A table's cells as its text reads, the header first, the delimiter left out.
					const cellsOf = (markdown) => markdown.split('\n').filter((line, i) => i !== 1).map((line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((cell) => cell.trim()));
					const tableText = (view, heading, nth = 0) => {
						const model = under(view, heading, nth);
						return model ? view.state.doc.sliceString(model.from, model.to) : null;
					};
					const scrollTo = async (view, heading) => {
						const at = heading ? view.state.doc.toString().indexOf(`## ${heading}`) : 0;
						view.dispatch({ effects: view.constructor.scrollIntoView(at, { y: 'start' }) });
						await sleep(400);
						await frames(3);
					};
					// Selects a cell of the plugin's table as a hand would: a press opens it, and Escape selects it.
					const selectCell = async (view, model, row, column) => {
						const td = model.cellElement({ row, column });
						if (!td) return false;
						await click(inCell(td));
						await key('Escape');
						return where(view) === `${row},${column}`;
					};
					// A cell once it's drawn in the pane and its place holds still for two frames, or null after about 3 s: a cell shown
					// far down is drawn a frame or more after the jump, and rows above it can still be taking their real heights.
					const steadyCell = async (view, model, row, column) => {
						let last = null;
						for (let i = 0; i < 90; i++) {
							const el = model.cellElement({ row, column });
							const pane = view.scrollDOM.getBoundingClientRect();
							const r = el?.isConnected ? el.getBoundingClientRect() : null;
							const shown = !!r && r.height > 0 && r.top >= pane.top && r.bottom <= pane.bottom;
							if (shown && last && Math.abs(last.top - r.top) < 0.5 && Math.abs(last.left - r.left) < 0.5) return el;
							last = shown ? r : null;
							await frames(2);
						}
						return null;
					};
					const leave = async (view) => {
						for (let i = 0; i < 3; i++) await key('Escape');
						view.dispatch({ selection: { anchor: 0 } });
						await sleep(150);
					};
					const undo = () => key('z', meta);
					// A clipboard event on the element with the keys, carrying its own DataTransfer, filled with `data` for a paste.
					const clip = (type, data = {}) => {
						const transfer = new DataTransfer();
						for (const [kind, value] of Object.entries(data)) transfer.setData(kind, value);
						const target = document.activeElement;
						const event = new ClipboardEvent(type, { clipboardData: transfer, bubbles: true, cancelable: true });
						target.dispatchEvent(event);
						return { taken: event.defaultPrevented, data: Object.fromEntries(transfer.types.map((kind) => [kind, transfer.getData(kind)])) };
					};
					// Obsidian's own table with the switch off: a drawn cell of the nth table after a heading.
					const obsidianCell = (view, heading, row, column, nth = 0) => {
						const at = heading ? view.state.doc.toString().indexOf(`## ${heading}`) : 0;
						const widgets = Array.from(view.contentDOM.querySelectorAll(':scope > .cm-table-widget')).filter((el) => view.posAtDOM(el) > at);
						return widgets[nth]?.querySelector('table')?.rows[row]?.cells[column] ?? null;
					};
					// A range on Obsidian's table, dragged from one cell to another, as a hand makes one there.
					const obsidianRange = async (view, heading, from, to, nth = 0) => {
						const a = obsidianCell(view, heading, from[0], from[1], nth);
						const b = obsidianCell(view, heading, to[0], to[1], nth);
						if (!a || !b) return false;
						const p = inCell(a);
						const q = inCell(b);
						await press(p);
						await glide(p, q);
						await release(q);
						return view.contentDOM.querySelectorAll('.cm-table-widget .is-selected').length > 0;
					};
					let view;
					try {
						// Own 134: one cell. Backspace empties Tomato, which stays selected, and Undo brings it back; Delete the same.
						await part(async () => {
							view = await open('Cell moves');
							await scrollTo(view, 'Seed trays');
							const text = view.state.doc.toString();
							const trays = tableText(view, 'Seed trays');
							const one = {};
							for (const name of ['Backspace', 'Delete']) {
								await selectCell(view, under(view, 'Seed trays'), 3, 1);
								await key(name);
								const after = cellsOf(tableText(view, 'Seed trays'));
								const others = after.every((row, r) => row.every((cell, c) => (r === 3 && c === 1 ? cell === '' : cell === cellsOf(trays)[r][c])));
								const at = where(view);
								await undo();
								one[name] = { others, at, undone: view.state.doc.toString() === text, still: where(view) };
							}
							check('Own 134: Backspace and Delete empty a selected cell, which stays selected, leave the rest of the table as it was, and Undo brings it back', Object.values(one).every((step) => step.others && step.at === '3,1' && step.undone && step.still === '3,1'), one);

							// Own 135: Cut on Tomato copies it and empties it; Paste on the cell beside Basil writes it there. A pipe pasted stays
							// in its cell, and two lines show one above the other. Undo takes each back.
							await leave(view);
							await scrollTo(view, 'Seed trays');
							await selectCell(view, under(view, 'Seed trays'), 3, 1);
							const cut = clip('cut');
							const cutEmpty = cellsOf(tableText(view, 'Seed trays'))[3][1] === '';
							await selectCell(view, under(view, 'Seed trays'), 2, 2);
							const pasted = clip('paste', { 'text/plain': cut.data['text/plain'] ?? '' });
							const pastedCell = cellsOf(tableText(view, 'Seed trays'))[2][2];
							const pasteAt = where(view);
							await undo();
							await undo();
							const cutUndone = view.state.doc.toString() === text;
							await selectCell(view, under(view, 'Seed trays'), 3, 2);
							const pipe = clip('copy').data['text/plain'];
							await selectCell(view, under(view, 'Seed trays'), 4, 2);
							clip('paste', { 'text/plain': pipe });
							const piped = { cell: cellsOf(tableText(view, 'Seed trays'))[4][2], lines: tableText(view, 'Seed trays').split('\n').length };
							clip('paste', { 'text/plain': 'Water once\nWater twice' });
							const twoLines = cellsOf(tableText(view, 'Seed trays'))[4][2];
							await sleep(200);
							await frames(3);
							const drawnLines = under(view, 'Seed trays').cellElement({ row: 4, column: 2 })?.querySelectorAll('br').length ?? 0;
							await undo();
							await undo();
							const pipeUndone = view.state.doc.toString() === text;
							check('Own 135: Cut on a selected cell copies its text and empties it, and Paste on another writes the text there', cut.taken && cut.data['text/plain'] === 'Tomato' && cutEmpty && pasted.taken && pastedCell === 'Tomato' && pasteAt === '2,2' && cutUndone, { cut, cutEmpty, pastedCell, pasteAt, cutUndone });
							check('Own 135: a pipe pasted stays in its cell, two lines pasted show one above the other, and Undo takes each back', pipe === 'a | b' && piped.cell === 'a \\| b' && piped.lines === trays.split('\n').length && twoLines === 'Water once<br>Water twice' && drawnLines >= 1 && pipeUndone, { pipe, piped, twoLines, drawnLines, pipeUndone });

							// Own 136 and 137: ranges. Each one's text afterwards is kept, to compare with Obsidian's own range below.
							const ours = {};
							const ranges = {};
							const rangeOn = async (heading, start, moves) => {
								await leave(view);
								await scrollTo(view, heading);
								await selectCell(view, under(view, heading), start[0], start[1]);
								for (const [name, o] of moves) await key(name, o);
								return where(view);
							};
							for (const [name, keyName] of [['clear back', 'Backspace'], ['clear forward', 'Delete']]) {
								const made = await rangeOn('Seed trays', [1, 1], [['ArrowRight', shift], ['ArrowDown', shift]]);
								await key(keyName);
								ours[name] = view.state.doc.toString();
								ranges[name] = { made, at: where(view), cells: cellsOf(tableText(view, 'Seed trays')), drawn: under(view, 'Seed trays').boxes[0].querySelectorAll('.is-selected').length };
								await undo();
								ranges[name].undone = view.state.doc.toString() === text;
							}
							const cleared = (step) => [step.cells[1][1], step.cells[1][2], step.cells[2][1], step.cells[2][2]].every((cell) => cell === '') && step.cells[3][1] === 'Tomato';
							check('Own 136: Backspace on a range empties its cells, ends the range and selects its first cell; Delete selects its last; Undo brings all of them back at once', ranges['clear back'].made === '2,2 from 1,1' && cleared(ranges['clear back']) && ranges['clear back'].at === '1,1' && ranges['clear back'].drawn === 0 && ranges['clear back'].undone && cleared(ranges['clear forward']) && ranges['clear forward'].at === '2,2' && ranges['clear forward'].undone, ranges);
							const deletes = {};
							for (const [name, start, moves, keyName] of [
								['row', [2, 0], [['ArrowRight', shift], ['ArrowRight', shift]], 'Backspace'],
								['column', [0, 1], [['ArrowDown', shift], ['ArrowDown', shift], ['ArrowDown', shift], ['ArrowDown', shift]], 'Delete'],
								['table', [0, 0], [['ArrowRight', { shift: true, meta: true }], ['ArrowDown', { shift: true, meta: true }]], 'Backspace'],
							]) {
								const made = await rangeOn('Seed trays', start, moves);
								await key(keyName);
								ours[name] = view.state.doc.toString();
								const after = tableText(view, 'Seed trays');
								deletes[name] = { made, at: where(view), cells: after && cellsOf(after) };
								await undo();
								deletes[name].undone = view.state.doc.toString() === text;
							}
							check('Own 137: a range across every column deletes its rows, across every row its columns, and across both the table; the cell beside them is selected; Undo brings each back', deletes.row.made === '2,2 from 2,0' && deletes.row.cells.length === 4 && deletes.row.cells[2][0] === 'B1' && deletes.row.at === '1,2' && deletes.column.made === '4,1 from 0,1' && deletes.column.cells[0].length === 2 && deletes.column.cells[4][1] === 'Water twice' && deletes.column.at === '4,1' && deletes.table.made === '4,2 from 0,0' && deletes.table.cells === null && Object.values(deletes).every((step) => step.undone), deletes);

							// Own 245 (BMT-192): Undo of Backspace on a range selects the range again. In Two report tables, Fern, Kitchen,
							// Basil and Balcony.
							const rangeUndo = {};
							{
								await leave(view);
								view = await open('Two report tables');
								await sleep(300);
								const reportsText = view.state.doc.toString();
								rangeUndo.selected = await selectCell(view, under(view, null), 1, 0);
								await key('ArrowRight', shift);
								await key('ArrowDown', shift);
								rangeUndo.made = where(view);
								await key('Backspace');
								const cells = cellsOf(tableText(view, null));
								rangeUndo.emptied = [cells[1][0], cells[1][1], cells[2][0], cells[2][1]].every((cell) => cell === '') && cells[3][0] === 'Cactus';
								rangeUndo.after = where(view);
								await undo();
								for (let i = 0; i < 40 && where(view) !== '2,1 from 1,0'; i++) await sleep(50);
								await frames(2);
								rangeUndo.undone = view.state.doc.toString() === reportsText;
								rangeUndo.back = where(view);
								rangeUndo.drawn = under(view, null)?.boxes[0]?.querySelectorAll('.is-selected').length ?? 0;
								rangeUndo.open = opened(view);
								await leave(view);
								await restore(view, reportsText);
								view = await open('Cell moves');
								await sleep(300);
							}
							check('Own 245: in Two report tables, Backspace on Fern to Balcony empties the four cells, and Cmd+Z brings their text back with all four selected again, none open', rangeUndo.selected && rangeUndo.made === '2,1 from 1,0' && rangeUndo.emptied && rangeUndo.after === '1,0' && rangeUndo.undone && rangeUndo.back === '2,1 from 1,0' && rangeUndo.drawn === 4 && !rangeUndo.open, rangeUndo);

							// Own 138: in Two report tables, Cut of Fern to Balcony, pasted on 7400: the second table grows a column and a row.
							await leave(view);
							view = await open('Two report tables');
							await sleep(300);
							const reports = view.state.doc.toString();
							const made = await rangeOn(null, [1, 0], [['ArrowRight', shift], ['ArrowDown', shift]]);
							const cutRange = clip('cut');
							await sleep(200);
							await frames(2);
							const emptied = cellsOf(tableText(view, null, 0));
							const afterCut = where(view);
							await selectCell(view, under(view, null, 1), 2, 2);
							clip('paste', cutRange.data);
							await sleep(200);
							await frames(2);
							ours['cut and paste'] = view.state.doc.toString();
							const grown = cellsOf(tableText(view, null, 1));
							const grownAt = where(view);
							await undo();
							await undo();
							const reportsUndone = view.state.doc.toString() === reports;
							check('Own 138: Cut of a range gives Copy\'s four forms and empties its cells; pasted on 7400, the cells write over the second table, which grows a column and a row, and the last one pasted is selected; Undo twice brings both tables back', made === '2,1 from 1,0' && JSON.stringify(Object.keys(cutRange.data)) === JSON.stringify(['text/plain', 'text/markdown', 'text/html', 'obsidian/table']) && emptied[1][0] === '' && emptied[2][1] === '' && emptied[3][0] === 'Cactus' && afterCut === '1,0' && JSON.stringify(grown[2]) === JSON.stringify(['Tue', 'River path', 'Fern', 'Kitchen']) && JSON.stringify(grown[3]) === JSON.stringify(['', '', 'Basil', 'Balcony']) && grown[0].length === 4 && grownAt === '3,3' && reportsUndone, { made, cut: Object.keys(cutRange.data), emptied, afterCut, grown, grownAt, reportsUndone });

							// Own 139: cells both ways between Obsidian's table and the plugin's. Obsidian's range copied with the switch off
							// pastes on Park loop with it on; the plugin's copy pastes into Obsidian's open Park loop the same way.
							await leave(view);
							preview.use(false);
							await sleep(400);
							view = await open('Two report tables');
							await sleep(300);
							const stockRange = await obsidianRange(view, null, [1, 0], [2, 1]);
							const stockCopy = clip('copy').data;
							await leave(view);
							preview.use(true);
							await sleep(400);
							view = await open('Two report tables');
							await sleep(300);
							await selectCell(view, under(view, null, 1), 1, 1);
							clip('paste', stockCopy);
							const fromStock = view.state.doc.toString();
							await undo();
							const ownRange = await rangeOn(null, [1, 0], [['ArrowRight', shift], ['ArrowDown', shift]]);
							const ownCopy = clip('copy').data;
							await leave(view);
							preview.use(false);
							await sleep(400);
							view = await open('Two report tables');
							await sleep(300);
							const park = obsidianCell(view, null, 1, 1, 1);
							if (park) await click(inCell(park));
							clip('paste', ownCopy);
							await sleep(300);
							const intoStock = view.state.doc.toString();
							await leave(view);
							await undo();
							const stockUndone = view.state.doc.toString() === reports;
							preview.use(true);
							await sleep(400);
							view = await open('Two report tables');
							await sleep(300);
							const parkCells = cellsOf(fromStock.slice(fromStock.indexOf('| Day'), fromStock.indexOf('\n\nA short line after')));
							check('Own 139: cells copied from Obsidian\'s range paste as cells on the plugin\'s table, and the plugin\'s copy pastes into Obsidian\'s open cell, the same cells either way', stockRange && ownRange === '2,1 from 1,0' && JSON.stringify(parkCells[1].slice(1)) === JSON.stringify(['Fern', 'Kitchen']) && JSON.stringify(parkCells[2].slice(1)) === JSON.stringify(['Basil', 'Balcony']) && fromStock === intoStock && stockUndone && view.state.doc.toString() === reports, { stockRange, ownRange, parkCells, same: fromStock === intoStock, stockUndone });

							// Own 140: Plants, its rows and a column pinned: Plant 1 to CloverFernOrchard copied, pasted into the open Name.
							await leave(view);
							view = await open('Frozen tables');
							await sleep(300);
							const plantsText = view.state.doc.toString();
							const plantsMade = await rangeOn('Plants', [1, 0], [['ArrowRight', shift], ['ArrowDown', shift]]);
							const plantsCopy = clip('copy').data;
							await leave(view);
							await scrollTo(view, 'Plants');
							const name = under(view, 'Plants').cellElement({ row: 0, column: 0 });
							if (name) await click(inCell(name));
							const nameOpen = opened(view);
							const pasteInto = clip('paste', plantsCopy);
							await sleep(300);
							const plants = cellsOf(tableText(view, 'Plants'));
							const plantsOpen = opened(view);
							const header = view.state.doc.lineAt(under(view, 'Plants').from).text;
							await key('Escape');
							await undo();
							const plantsUndone = view.state.doc.toString() === plantsText;
							check('Own 140: cells pasted into an open header cell of a frozen table write over the header and the row below, keep the freeze mark, and leave the last cell pasted open', plantsMade === '2,1 from 1,0' && nameOpen === '0,0' && pasteInto.taken && plants[0][0] === `${freezeMark(2, 1)} Plant 1` && plants[0][1] === '**OrchardCloverMoss**' && plants[1][0] === 'Plant 2' && plants[1][1] === '**CloverFernOrchard**' && plantsOpen === '1,1' && frozenAs(header) === '2 1' && plantsUndone, { plantsMade, nameOpen, plants: plants.slice(0, 2).map((row) => row.slice(0, 2)), plantsOpen, plantsUndone });

							// Own 141: plain text pasted on a range does nothing, and the range stays.
							await leave(view);
							view = await open('Cell moves');
							await sleep(300);
							const rangeKept = await rangeOn('Seed trays', [1, 1], [['ArrowRight', shift], ['ArrowDown', shift]]);
							const textOnRange = clip('paste', { 'text/plain': 'pasted' });
							check('Own 141: plain text pasted on a range changes nothing, and the range stays', rangeKept === '2,2 from 1,1' && textOnRange.taken && view.state.doc.toString() === text && where(view) === '2,2 from 1,1', { rangeKept, after: where(view) });

							// A table spaced by hand: a range cleared comes out tidied.
							await leave(view);
							view = await open('Table controls');
							await sleep(300);
							const controls = view.state.doc.toString();
							await rangeOn('Spaced by hand', [1, 0], [['ArrowDown', shift]]);
							await key('Backspace');
							ours['spaced by hand'] = view.state.doc.toString();
							await undo();
							const controlsUndone = view.state.doc.toString() === controls;

							// Own 142: each of those against Obsidian's own range doing the same with the switch off: the same text.
							await leave(view);
							preview.use(false);
							await sleep(400);
							const stock = {};
							const onStock = async (note, heading, from, to, act, nth = 0) => {
								view = await open(note);
								await sleep(300);
								if (heading) {
									const at = view.state.doc.toString().indexOf(`## ${heading}`);
									view.dispatch({ effects: view.constructor.scrollIntoView(at, { y: 'start' }) });
									await sleep(400);
								}
								const before = view.state.doc.toString();
								const ranged = await obsidianRange(view, heading, from, to, nth);
								await act();
								await sleep(300);
								const after = view.state.doc.toString();
								await leave(view);
								await undo();
								return { ranged, after, undone: view.state.doc.toString() === before };
							};
							stock['clear back'] = await onStock('Cell moves', 'Seed trays', [1, 1], [2, 2], () => key('Backspace'));
							stock['clear forward'] = await onStock('Cell moves', 'Seed trays', [1, 1], [2, 2], () => key('Delete'));
							stock.row = await onStock('Cell moves', 'Seed trays', [2, 0], [2, 2], () => key('Backspace'));
							stock.column = await onStock('Cell moves', 'Seed trays', [0, 1], [4, 1], () => key('Delete'));
							stock.table = await onStock('Cell moves', 'Seed trays', [0, 0], [4, 2], () => key('Backspace'));
							stock['cut and paste'] = await onStock('Two report tables', null, [1, 0], [2, 1], async () => {
								const data = clip('cut').data;
								await sleep(300);
								const target = obsidianCell(view, null, 2, 2, 1);
								if (target) await click(inCell(target));
								clip('paste', data);
							});
							// The cut and the paste are two steps in Obsidian too.
							await undo();
							stock['spaced by hand'] = await onStock('Table controls', 'Spaced by hand', [1, 0], [2, 0], () => key('Backspace'));
							preview.use(true);
							await sleep(400);
							const differ = Object.keys(ours).filter((name) => ours[name] !== stock[name]?.after);
							check('Own 142: Backspace, Delete and Cut on a range, and Paste of cells, leave the same text as Obsidian\'s own range doing the same, a table spaced by hand tidied the same way', differ.length === 0 && Object.values(stock).every((step) => step.ranged) && controlsUndone, { differ, first: differ[0] && { ours: ours[differ[0]].slice(0, 600), stock: stock[differ[0]]?.after.slice(0, 600) }, ranged: Object.fromEntries(Object.entries(stock).map(([k, v]) => [k, v.ranged])) });
							for (const name of touched) {
								const file = app.vault.getAbstractFileByPath(`${name}.md`);
								if ((await app.vault.read(file)) !== onDiskBefore[name]) await app.vault.modify(file, onDiskBefore[name]);
							}
						});

						// Own 143: 60 seeded random steps on Seed trays (moves, Shift+arrows, Backspace, Delete, Cut, Paste of cells or
						// text, Undo), each against a model of Obsidian's range: the table reads back to the cells expected, the cell
						// expected is selected, the drawing matches the text, and Undo takes back exactly one step.
						await part(async () => {
							view = await open('Cell moves');
							await sleep(300);
							await scrollTo(view, 'Seed trays');
							let seed = 117;
							const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
							const pick = (list) => list[Math.floor(random() * list.length)];
							const fuzz = [];
							let model = { cells: cellsOf(tableText(view, 'Seed trays')), selected: { row: 1, column: 0 }, anchor: null };
							await selectCell(view, under(view, 'Seed trays'), 1, 0);
							let clipboard = { 'text/plain': 'Seed' };
							const history = [];
							const escape = (text) => text.replace(/\r?\n/g, '<br>').replace(/(\\*)\|/g, (all, slashes) => (slashes.length % 2 ? all : `${slashes}\\|`));
							const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
							const bounds = () => {
								const { selected: s, anchor: a } = model;
								const b = a ?? s;
								return { top: Math.min(s.row, b.row), bottom: Math.max(s.row, b.row), left: Math.min(s.column, b.column), right: Math.max(s.column, b.column) };
							};
							const step = {
								move(direction) {
									const { selected: s } = model;
									if (model.anchor) {
										const b = bounds();
										model.selected = direction === 'ArrowUp' || direction === 'ArrowLeft' ? { row: b.top, column: b.left } : { row: b.bottom, column: b.right };
									} else {
										const rows = model.cells.length;
										const columns = model.cells[0].length;
										model.selected = { row: clamp(s.row + (direction === 'ArrowDown') - (direction === 'ArrowUp'), 0, rows - 1), column: clamp(s.column + (direction === 'ArrowRight') - (direction === 'ArrowLeft'), 0, columns - 1) };
									}
									model.anchor = null;
								},
								extend(direction) {
									const anchor = model.anchor ?? model.selected;
									const s = model.selected;
									const head = { row: clamp(s.row + (direction === 'ArrowDown') - (direction === 'ArrowUp'), 0, model.cells.length - 1), column: clamp(s.column + (direction === 'ArrowRight') - (direction === 'ArrowLeft'), 0, model.cells[0].length - 1) };
									model.selected = head;
									model.anchor = anchor.row === head.row && anchor.column === head.column ? null : anchor;
								},
								clear(forward) {
									const { cells } = model;
									if (!model.anchor) {
										cells[model.selected.row][model.selected.column] = '';
										return;
									}
									const b = bounds();
									const head = model.selected;
									const columns = cells[0].length;
									const rows = cells.length;
									model.anchor = null;
									if (b.left === 0 && b.right === columns - 1) {
										if (b.top === 0 && b.bottom === rows - 1) {
											model.cells = null;
											model.selected = null;
											return;
										}
										cells.splice(b.top, b.bottom - b.top + 1);
										const row = b.top === 0 ? 0 : b.bottom === rows - 1 ? b.top - 1 : forward ? b.top : b.top - 1;
										model.selected = { row, column: head.column };
									} else if (b.top === 0 && b.bottom === rows - 1) {
										for (const row of cells) row.splice(b.left, b.right - b.left + 1);
										model.selected = { row: head.row, column: clamp(forward ? b.left : b.left - 1, 0, cells[0].length - 1) };
									} else {
										for (let r = b.top; r <= b.bottom; r++) for (let c = b.left; c <= b.right; c++) cells[r][c] = '';
										model.selected = forward ? { row: b.bottom, column: b.right } : { row: b.top, column: b.left };
									}
								},
								paste(data) {
									const table = data['obsidian/table'] && JSON.parse(data['obsidian/table']);
									if (!table) {
										if (!model.anchor) model.cells[model.selected.row][model.selected.column] = escape(data['text/plain'].trim());
										return;
									}
									const b = bounds();
									const { cells } = model;
									const right = b.left + table.alignment.length - 1;
									const bottom = b.top + table.rows.length - 1;
									const width = Math.max(cells[0].length, right + 1);
									for (let r = 0; r < Math.max(bottom + 1, cells.length); r++) {
										cells[r] ??= [];
										while (cells[r].length < width) cells[r].push('');
										if (r < b.top || r > bottom) continue;
										for (let c = b.left; c <= right; c++) cells[r][c] = escape(table.rows[r - b.top][c - b.left] ?? '');
									}
									model.selected = { row: bottom, column: right };
									model.anchor = null;
								},
							};
							const arrows = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
							const texts = ['Mint', 'x | y', 'one\ntwo', '**Sage**'];
							const kinds = {};
							for (let i = 0; i < 60; i++) {
								if (!model.cells) {
									// The table went: Undo brings it back with what was selected before, the range that took it (BMT-192).
									kinds['Undo of the table'] = (kinds['Undo of the table'] ?? 0) + 1;
									await undo();
									await frames(2);
									const back = history.pop();
									model = back.model;
									if (view.state.doc.toString() !== back.text) fuzz.push({ step: i, what: 'undo of the table', text: false });
									const want = `${model.selected.row},${model.selected.column}${model.anchor ? ` from ${model.anchor.row},${model.anchor.column}` : ''}`;
									if (where(view) !== want) {
										fuzz.push({ step: i, what: 'undo of the table', at: where(view), want });
										break;
									}
									continue;
								}
								const roll = random();
								let what;
								const tally = (kind) => (kinds[kind] = (kinds[kind] ?? 0) + 1);
								const before = { text: view.state.doc.toString(), model: JSON.parse(JSON.stringify(model)) };
								let edits = false;
								if (roll < 0.15) {
									what = pick(arrows);
									step.move(what);
									await key(what);
								} else if (roll < 0.4) {
									what = `shift ${pick(arrows)}`;
									step.extend(what.slice(6));
									await key(what.slice(6), shift);
								} else if (roll < 0.52) {
									what = 'Backspace';
									step.clear(false);
									await key('Backspace');
									edits = true;
								} else if (roll < 0.62) {
									what = 'Delete';
									step.clear(true);
									await key('Delete');
									edits = true;
								} else if (roll < 0.72) {
									what = 'Cut';
									const { data } = clip('cut');
									clipboard = data;
									step.clear(false);
									edits = true;
								} else if (roll < 0.82) {
									what = 'Copy';
									clipboard = clip('copy').data;
								} else if (roll < 0.92) {
									const text = random() < 0.5 ? null : pick(texts);
									const data = text === null ? clipboard : { 'text/plain': text };
									what = `Paste ${text === null ? (data['obsidian/table'] ? 'cells' : 'copied text') : JSON.stringify(text)}`;
									step.paste(data);
									clip('paste', data);
									await sleep(160);
									edits = true;
								} else {
									what = 'Undo';
									const back = history.pop();
									await undo();
									await frames(2);
									if (back) {
										// Undo selects again what was selected before the step, a range as a range (BMT-192).
										model = back.model;
										if (view.state.doc.toString() !== back.text) fuzz.push({ step: i, what, undo: 'not one step' });
									}
								}
								tally(what.split(' ')[0]);
								if (edits && view.state.doc.toString() !== before.text) history.push(before);
								await frames(2);
								const read = tableText(view, 'Seed trays');
								const cellsNow = read && cellsOf(read);
								const expect = model.cells && JSON.stringify(model.cells);
								const at = where(view);
								const want = model.selected ? `${model.selected.row},${model.selected.column}${model.anchor ? ` from ${model.anchor.row},${model.anchor.column}` : ''}` : '-';
								const drawnOk = crashed(view) === 0 && rowsRight(view).length === 0;
								if ((cellsNow ? JSON.stringify(cellsNow) : null) !== expect || (model.cells && at !== want) || !drawnOk) {
									fuzz.push({ step: i, what, cells: cellsNow, expect: model.cells, at, want, drawnOk });
									break;
								}
							}
							results.push({ name: 'Own 143 the random steps taken, by kind', ok: true, detail: kinds });
							check('Own 143: 60 seeded random steps: after each, the table reads back to the cells expected, the cell expected is selected, the drawing matches the text, and one Undo takes back one step', fuzz.length === 0, fuzz.slice(0, 3));
							await leave(view);
							for (const name of touched) {
								const file = app.vault.getAbstractFileByPath(`${name}.md`);
								if ((await app.vault.read(file)) !== onDiskBefore[name]) await app.vault.modify(file, onDiskBefore[name]);
							}
						});

						// Own 144: on Table 2000 by 12, Backspace on 1,000 whole rows, Cut over the whole table, and Paste of 2,000 rows'
						// cells, timed from the key or the event to the note's new text; and Backspace on a cell 1,500 rows down keeps the
						// row at the pane's top where it was.
						await part(async () => {
							view = await open('Table 2000 by 12');
							await sleep(1500);
							const big = () => models(view)[0];
							const bigText = view.state.doc.toString();
							const changedAfter = async (act) => {
								let at = null;
								const update = view.update;
								view.update = function (transactions) {
									const result = update.call(this, transactions);
									if (at === null && transactions.some((tr) => tr.docChanged)) at = performance.now();
									return result;
								};
								const start = performance.now();
								await act();
								for (let i = 0; i < 50 && at === null; i++) await sleep(20);
								delete view.update;
								await frames(2);
								return at === null ? null : Math.round(at - start);
							};
							const timed = {};
							// A cell down the table: shown first, then pressed in its first column, whose text holds no link, once it's drawn
							// in the pane and holds still for two frames, as the note settles after the jump. If it isn't selected the run
							// stops here, before any key: Cmd+Shift+arrows and Backspace on the note would take its text instead. It's
							// selected as a hand selects it, by a click that selects it (BMT-137). Opened and closed with Escape, as
							// `selectCell` does, the keyboard came back to the note, and in the minimized test window the browser then put the
							// page's selection at the note's top, deep in a long table, so the next key acted from the note's start (BMT-193).
							const selectFar = async (row) => {
								if (!(await drawTable(view, big))) throw new Error(`Own 144: Table 2000 by 12 wasn't drawn after its start was brought into the pane`);
								// Back to the table's start sideways: earlier checks may have slid it.
								big().scrollSideways(-big().sideways().scroll);
								big().showCell({ row, column: 0 });
								const td = await steadyCell(view, big(), row, 0);
								if (!td) throw new Error(`Own 144: row ${row} of Table 2000 by 12 wasn't drawn in the pane after 3 s (${where(view)})`);
								preview.setClickSelects(true);
								try {
									await click(inCell(td));
								} finally {
									preview.setClickSelects(false);
								}
								if (where(view) !== `${row},0`) throw new Error(`Own 144: row ${row}'s first cell wasn't selected (${where(view)})`);
								return true;
							};
							// Backspace runs only on what it's meant for: with nothing selected it takes the note's text instead, and once
							// emptied the note (BMT-193).
							const holds = (want, what) => {
								if (where(view) !== want) throw new Error(`Own 144: ${what} wasn't selected before Backspace (${where(view)})`);
							};
							// The table's last row: the note's table may not end at row 2,000.
							const last = big().count;
							await selectFar(last - 999);
							await key('ArrowRight', { shift: true, meta: true });
							await key('ArrowDown', { shift: true, meta: true });
							const thousand = where(view);
							holds(`${last},11 from ${last - 999},0`, '1,000 rows');
							timed.backspace = await changedAfter(() => key('Backspace', { wait: 0 }));
							const rowsLeft = big().count;
							await undo();
							const thousandBack = view.state.doc.toString() === bigText;
							await leave(view);
							await selectFar(1);
							await key('ArrowUp', meta);
							await key('ArrowRight', { shift: true, meta: true });
							await key('ArrowDown', { shift: true, meta: true });
							const whole = where(view);
							let cutAll = null;
							timed.cut = await changedAfter(async () => {
								cutAll = clip('cut');
							});
							const gone = !view.state.doc.toString().includes('| Row 1 ');
							await undo();
							const allBack = view.state.doc.toString() === bigText;
							await leave(view);
							// The same without the copy: Backspace over the whole table.
							await selectFar(1);
							await key('ArrowUp', meta);
							await key('ArrowRight', { shift: true, meta: true });
							await key('ArrowDown', { shift: true, meta: true });
							holds(`${last},11 from 0,0`, 'the whole table');
							timed['backspace on the whole table'] = await changedAfter(() => key('Backspace', { wait: 0 }));
							await undo();
							const allBackAgain = view.state.doc.toString() === bigText;
							await leave(view);
							// 2,000 rows' first six columns, pasted over their last six: every line changes.
							await selectFar(1);
							await key('ArrowDown', { shift: true, meta: true });
							for (let i = 0; i < 5; i++) await key('ArrowRight', shift);
							const six = clip('copy').data;
							await leave(view);
							await selectFar(1);
							for (let i = 0; i < 6; i++) await key('ArrowRight');
							timed.paste = await changedAfter(async () => {
								clip('paste', six);
							});
							const pastedRows = JSON.parse(six['obsidian/table'] ?? '{"rows":[]}').rows.length;
							const lastLine = view.state.doc.lineAt(big().to).text;
							await undo();
							const pasteBack = view.state.doc.toString() === bigText;
							await leave(view);
							// Backspace on row 1,500: the row at the pane's top stays put.
							await selectFar(1500);
							const pane = view.scrollDOM.getBoundingClientRect();
							let topRow = null;
							for (let r = 1400; r <= 1600 && !topRow; r++) {
								const el = big().cellElement({ row: r, column: 0 });
								if (el?.isConnected && el.getBoundingClientRect().top >= pane.top && r !== 1500) topRow = { r, el };
							}
							const topBefore = topRow?.el.getBoundingClientRect().top;
							holds('1500,0', 'row 1,500\'s cell');
							await key('Backspace');
							await frames(4);
							const topAfter = topRow && big().cellElement({ row: topRow.r, column: 0 })?.getBoundingClientRect().top;
							const emptied1500 = cellsOf(view.state.doc.sliceString(big().from, big().to))[1500][0] === '';
							await undo();
							const back1500 = view.state.doc.toString() === bigText;
							results.push({ name: 'Own 144 Table 2000 by 12: key or event to new text (ms)', ok: true, detail: timed });
							check('Own 144: on Table 2000 by 12, Backspace on 1,000 whole rows, Cut over the whole table and Paste of every row\'s cells each write the right text, and Undo takes each back', thousand === `${last},11 from ${last - 999},0` && rowsLeft === last - 1000 && thousandBack && whole === `${last},11 from 0,0` && gone && !!cutAll?.data['obsidian/table'] && allBack && allBackAgain && pastedRows === last && cellsOf(lastLine)[0][6] === `Row ${last}` && pasteBack, { last, thousand, rowsLeft, thousandBack, whole, gone, allBack, allBackAgain, pastedRows, lastLine: lastLine.slice(0, 120), pasteBack });
							check('Own 144: each of those takes at most 1 s', Object.values(timed).every((ms) => ms !== null && ms <= 1000), timed);
							check('Own 144: Backspace on a cell 1,500 rows down empties it and leaves the row at the pane\'s top where it was', emptied1500 && !!topRow && Math.abs(topAfter - topBefore) <= 1 && back1500, { emptied1500, topRow: topRow?.r, topBefore, topAfter, back1500 });
							await leave(view);
						});

						await part(async () => {
							view = await open('Frozen tables');
							await sleep(300);
							check('Own 145: nothing crashed, and the drawing matches the text', crashed(view) === 0 && rowsRight(view).length === 0, { crashed: crashed(view), rows: rowsRight(view).slice(0, 5) });
						});
					} finally {
						delete view?.update;
						view = await open('Watering schedule');
						await sleep(300);
						for (const name of touched) {
							const file = app.vault.getAbstractFileByPath(`${name}.md`);
							if ((await app.vault.read(file)) !== onDiskBefore[name]) await app.vault.modify(file, onDiskBefore[name]);
						}
						preview.use(false);
						await sleep(300);
					}
				}
				if ((!window.__checkCellsOnly || window.__checkFormattingOnly) && !window.__checkEditsOnly && !window.__checkDragsOnly && !window.__checkShadesOnly && !window.__checkRangesOnly && !window.__checkCellDragsOnly && !window.__checkCellEditsOnly && !window.__checkClicksOnly) {
					// --- Formatting on a selected cell or a range of cells of the plugin's table, and in its open cell (STA-16): Bold,
					// Italic and the rest act on the cells' text, add and take off as Obsidian's own range does, keep a table Obsidian
					// wrote lined up and a freeze mark where it is, and the line commands still leave a selected cell alone. Each is
					// compared with Obsidian's own range doing the same with the switch off. Real keys and presses through the window's
					// debugger, and the palette's commands through `executeCommandById`. Run alone with
					// window.__checkCellsOnly and __checkFormattingOnly both true.
					preview.use(true);
					await sleep(400);
					const touched = ['Table controls', 'Frozen tables', 'Table 2000 by 12'];
					const onDiskBefore = {};
					for (const name of touched) onDiskBefore[name] = await app.vault.read(app.vault.getAbstractFileByPath(`${name}.md`));
					const putBack = async () => {
						// Obsidian saves a note 2 s after its last change: a short sequence's would come after this, and stay in the note.
						await app.workspace.getLeaf(false).view.save?.();
						for (const name of touched) {
							const file = app.vault.getAbstractFileByPath(`${name}.md`);
							if ((await app.vault.read(file)) !== onDiskBefore[name]) await app.vault.modify(file, onDiskBefore[name]);
						}
					};
					const codes = { Escape: 27, Enter: 13, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Backspace: 8, Delete: 46 };
					const modifiers = (o) => (o.meta ? 4 : 0) | (o.shift ? 8 : 0);
					const key = async (name, o = {}) => {
						const text = name.length === 1 && !o.meta ? name : '';
						const event = { key: name, code: name.length === 1 ? `Key${name.toUpperCase()}` : name, windowsVirtualKeyCode: codes[name] ?? name.toUpperCase().charCodeAt(0), modifiers: modifiers(o), unmodifiedText: macChar(name), text };
						await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: text ? 'keyDown' : 'rawKeyDown' });
						await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
						await sleep(o.wait ?? 160);
					};
					const shift = { shift: true };
					const meta = { meta: true };
					const round = (p) => ({ x: Math.round(p.x), y: Math.round(p.y) });
					const mouse = (type, p, o = {}) => cdp.sendCommand('Input.dispatchMouseEvent', { type, ...round(p), button: type === 'mouseMoved' && !o.held ? 'none' : 'left', buttons: type === 'mouseReleased' || (type === 'mouseMoved' && !o.held) ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1, modifiers: 0 });
					const press = async (p) => {
						await mouse('mouseMoved', p);
						await mouse('mousePressed', p);
						await frames(2);
					};
					const release = async (p) => {
						await mouse('mouseReleased', p);
						await sleep(350);
						await frames(2);
					};
					const glide = async (from, to) => {
						for (let i = 1; i <= 6; i++) {
							await mouse('mouseMoved', { x: from.x + ((to.x - from.x) * i) / 6, y: from.y + ((to.y - from.y) * i) / 6 }, { held: true });
							await frames(1);
						}
						await frames(2);
					};
					const click = async (p) => {
						await press(p);
						await release(p);
					};
					const inCell = (el) => {
						const r = el.getBoundingClientRect();
						return { x: r.left + 5, y: r.top + r.height / 2 };
					};
					const where = (view) => {
						const cells = preview.cells(view) ?? {};
						return `${cells.selected ? `${cells.selected.row},${cells.selected.column}` : '-'}${cells.anchor ? ` from ${cells.anchor.row},${cells.anchor.column}` : ''}`;
					};
					const opened = (view) => {
						const open = preview.openCell(view);
						return open ? `${open.cell.row},${open.cell.column}` : null;
					};
					const under = (view, heading, nth = 0) => {
						const text = view.state.doc.toString();
						const start = heading ? text.indexOf(`## ${heading}`) : 0;
						const next = heading ? text.indexOf('\n## ', start + 1) : -1;
						return models(view).filter((model) => model.from > start && (next < 0 || model.from < next))[nth] ?? null;
					};
					const cellsOf = (markdown) => markdown.split('\n').filter((line, i) => i !== 1).map((line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((cell) => cell.trim()));
					// A table's text under a heading, the plugin's or Obsidian's: from the heading's table to the line before a blank.
					const tableAt = (view, heading) => {
						const text = view.state.doc.toString();
						const start = text.indexOf('\n|', heading ? text.indexOf(`## ${heading}`) : 0) + 1;
						const end = text.indexOf('\n\n', start);
						return text.slice(start, end < 0 ? text.length : end);
					};
					const cellsAt = (view, heading) => cellsOf(tableAt(view, heading));
					const column = (view, heading, at, from, to) => cellsAt(view, heading).slice(from, to + 1).map((row) => row[at]);
					const scrollTo = async (view, heading) => {
						const at = heading ? view.state.doc.toString().indexOf(`## ${heading}`) : 0;
						view.dispatch({ effects: view.constructor.scrollIntoView(at, { y: 'start' }) });
						await sleep(400);
						await frames(3);
					};
					const selectCell = async (view, model, row, col) => {
						const td = model.cellElement({ row, column: col });
						if (!td) return false;
						await click(inCell(td));
						await key('Escape');
						return where(view) === `${row},${col}`;
					};
					const leave = async (view) => {
						for (let i = 0; i < 3; i++) await key('Escape');
						view.dispatch({ selection: { anchor: 0 } });
						await sleep(150);
					};
					const undo = () => key('z', meta);
					const redo = () => key('z', { meta: true, shift: true });
					const run = async (id) => {
						app.commands.executeCommandById(`editor:${id}`);
						await sleep(250);
						await frames(2);
					};
					const obsidianCell = (view, heading, row, col, nth = 0) => {
						const at = heading ? view.state.doc.toString().indexOf(`## ${heading}`) : 0;
						const widgets = Array.from(view.contentDOM.querySelectorAll(':scope > .cm-table-widget')).filter((el) => view.posAtDOM(el) > at);
						return widgets[nth]?.querySelector('table')?.rows[row]?.cells[col] ?? null;
					};
					const obsidianRange = async (view, heading, from, to, nth = 0) => {
						const a = obsidianCell(view, heading, from[0], from[1], nth);
						const b = obsidianCell(view, heading, to[0], to[1], nth);
						if (!a || !b) return false;
						const p = inCell(a);
						const q = inCell(b);
						await press(p);
						await glide(p, q);
						await release(q);
						return view.contentDOM.querySelectorAll('.cm-table-widget .is-selected').length > 0;
					};
					// The time from a key or a command to the note's new text.
					const changedAfter = async (view, act) => {
						let at = null;
						const update = view.update;
						view.update = function (transactions) {
							const result = update.call(this, transactions);
							if (at === null && transactions.some((tr) => tr.docChanged)) at = performance.now();
							return result;
						};
						const start = performance.now();
						await act();
						for (let i = 0; i < 50 && at === null; i++) await sleep(20);
						delete view.update;
						await frames(2);
						return at === null ? null : Math.round(at - start);
					};
					const timed = {};
					// Each sequence of commands on a range, ours then Obsidian's, for Own 149.
					const sequences = [
						{ name: 'Seed, italic then bold twice', heading: 'Seeds', from: [1, 0], to: [3, 0], ids: ['toggle-italics', 'toggle-bold', 'toggle-bold'] },
						{ name: 'Notes, every kind', heading: 'Seeds', from: [1, 2], to: [6, 2], ids: ['toggle-strikethrough', 'toggle-highlight', 'toggle-code', 'toggle-inline-math', 'toggle-comments', 'clear-formatting'] },
						{ name: 'Seed and Count, bold on bold', heading: 'Seeds', from: [1, 0], to: [6, 1], ids: ['toggle-bold', 'toggle-bold', 'toggle-highlight', 'toggle-comments', 'toggle-comments'] },
						{ name: 'Seed, only the first cell bold', heading: 'Seeds', from: [2, 0], to: [4, 0], ids: ['toggle-bold', 'toggle-bold'] },
					];
					const ours = {};
					let view;
					try {
						// Own 146: what it relies on in Obsidian: the note's Editor has the four formatting methods, its own instance's
						// handing them over, its editorComponent names the view with the caret, the note's while no cell is open, and the
						// borrowed cell's base editor has its own Editor with them.
						await part(async () => {
							view = await open('Table controls');
							await sleep(300);
							await scrollTo(view, 'Seeds');
							const editor = app.workspace.activeEditor?.editor;
							const names = ['toggleMarkdownFormatting', 'toggleHighlight', 'toggleComment', 'clearMarkdownFormatting'];
							const proto = editor && Object.getPrototypeOf(editor);
							const relies = {
								methods: names.every((name) => typeof proto?.[name] === 'function'),
								ranges: typeof proto?.getFormattingRanges === 'function' && typeof proto?.getTableSelection === 'function',
								handed: names.every((name) => Object.prototype.hasOwnProperty.call(editor ?? {}, name)),
								sameCm: editor?.cm === view,
								activeCm: editor?.editorComponent?.activeCM === view,
							};
							const seeds = under(view, 'Seeds');
							const apricot = seeds?.cellElement({ row: 1, column: 0 });
							if (apricot) await click(inCell(apricot));
							const borrowed = preview.openCell(view);
							const formatter = borrowed && preview.cellFormatter(borrowed.view);
							relies.cellEditor = !!formatter && names.every((name) => typeof formatter[name] === 'function');
							await leave(view);
							check('Own 146: Obsidian\'s Editor has the four formatting methods and getFormattingRanges, the note\'s editor hands them over, its editorComponent\'s activeCM is the note\'s view, and an open cell\'s borrowed editor has its own Editor', Object.values(relies).every(Boolean), relies);

							// Own 147: Bold on a selected cell, then off, with Undo and Redo, the cell selected the whole time (step 1).
							const text = view.state.doc.toString();
							const one = {};
							one.selected = await selectCell(view, under(view, 'Seeds'), 1, 0);
							timed['Bold on a cell'] = await changedAfter(view, () => key('b', meta));
							one.on = [cellsAt(view, 'Seeds')[1][0], where(view)];
							await key('b', meta);
							one.off = [cellsAt(view, 'Seeds')[1][0], where(view)];
							await undo();
							one.undo1 = [cellsAt(view, 'Seeds')[1][0], where(view)];
							await undo();
							one.undo2 = [view.state.doc.toString() === text, where(view)];
							await redo();
							one.redo = [cellsAt(view, 'Seeds')[1][0], where(view)];
							await undo();
							one.back = view.state.doc.toString() === text;
							check('Own 147: Cmd+B on a selected cell bolds its text and again takes it off, each Cmd+Z takes one back and Redo puts it again, the cell selected throughout', one.selected && one.on.join() === '**Apricot**,1,0' && one.off.join() === 'Apricot,1,0' && one.undo1.join() === '**Apricot**,1,0' && one.undo2.join() === 'true,1,0' && one.redo.join() === '**Apricot**,1,0' && one.back, one);

							// Own 148: Italic and Bold on a range, then Bold off, the range kept, and three Undos back (step 2).
							const range = {};
							range.selected = await selectCell(view, under(view, 'Seeds'), 1, 0);
							await key('ArrowDown', shift);
							await key('ArrowDown', shift);
							range.made = where(view);
							timed['Italic on 3 cells'] = await changedAfter(view, () => key('i', meta));
							range.italic = column(view, 'Seeds', 0, 1, 3);
							await key('b', meta);
							range.bold = column(view, 'Seeds', 0, 1, 3);
							await key('b', meta);
							range.off = column(view, 'Seeds', 0, 1, 3);
							range.kept = where(view);
							for (let i = 0; i < 3; i++) await undo();
							range.back = view.state.doc.toString() === text;
							range.after = where(view);
							check('Own 148: Italic then Bold on a range act on every cell, Bold again takes it off every cell, Pear\'s included, leaving them italic, the range kept, and three Undos bring the cells back', range.made === '3,0 from 1,0' && range.italic.join() === '*Apricot*,***Pear***,*apple*' && range.bold.every((cell) => /^\*\*\*.+\*\*\*$/.test(cell)) && range.off.join() === '*Apricot*,*Pear*,*apple*' && range.kept === '3,0 from 1,0' && range.back && range.after === '3,0 from 1,0', range);
							ours[sequences[0].name] = [range.italic, range.bold, range.off];
							await leave(view);

							// Own 149: in an open cell, Cmd+B takes bold off the whole cell, which stays open, and Undo puts it back (step 3).
							const carrot = under(view, 'Seeds')?.cellElement({ row: 6, column: 0 });
							const strong = carrot?.querySelector('strong');
							const middle = strong && strong.getBoundingClientRect();
							if (middle) await click({ x: middle.left + middle.width / 2, y: middle.top + middle.height / 2 });
							const inOpen = { opened: opened(view) };
							await key('b', meta);
							await sleep(300);
							inOpen.off = cellsAt(view, 'Seeds')[6][0];
							inOpen.still = opened(view);
							await undo();
							await sleep(300);
							inOpen.back = cellsAt(view, 'Seeds')[6][0];
							await leave(view);
							inOpen.text = view.state.doc.toString() === text;
							check('Own 149: Cmd+B in an open cell holding bold text takes the bold off the whole cell, the cell stays open, and Undo brings it back', inOpen.opened === '6,0' && inOpen.off === 'Carrot top' && inOpen.still === '6,0' && inOpen.back === '**Carrot top**' && inOpen.text, inOpen);

							// Own 150: every formatting command on ranges, from the palette, each against Obsidian's own range doing the same
							// with the switch off (step 4): the same cells' text after each command.
							const timedRanges = [];
							for (const sequence of sequences.slice(1)) {
								await scrollTo(view, sequence.heading);
								const steps = [];
								if (!(await selectCell(view, under(view, sequence.heading), ...sequence.from))) continue;
								for (let r = sequence.from[0]; r < sequence.to[0]; r++) await key('ArrowDown', shift);
								for (let c = sequence.from[1]; c < sequence.to[1]; c++) await key('ArrowRight', shift);
								const made = where(view);
								for (const id of sequence.ids) {
									timedRanges.push(await changedAfter(view, () => run(id)));
									steps.push(cellsAt(view, sequence.heading).slice(sequence.from[0], sequence.to[0] + 1).map((row) => row.slice(sequence.from[1], sequence.to[1] + 1)));
								}
								steps.made = made;
								steps.kept = where(view);
								ours[sequence.name] = steps;
								await leave(view);
								await putBack();
								view = await open('Table controls');
								await sleep(300);
							}
							ours[sequences[0].name] = ours[sequences[0].name].map((cells) => cells.map((cell) => [cell]));
							timed['palette commands on a range, slowest'] = Math.max(...timedRanges.filter((ms) => ms !== null));
							await leave(view);
							preview.use(false);
							await sleep(400);
							const stock = {};
							for (const sequence of sequences) {
								view = await open('Table controls');
								await sleep(300);
								await scrollTo(view, sequence.heading);
								const steps = [];
								for (const id of sequence.ids) {
									const ranged = await obsidianRange(view, sequence.heading, sequence.from, sequence.to);
									await run(id);
									steps.push(ranged ? cellsAt(view, sequence.heading).slice(sequence.from[0], sequence.to[0] + 1).map((row) => row.slice(sequence.from[1], sequence.to[1] + 1)) : null);
								}
								stock[sequence.name] = steps;
								await leave(view);
								await putBack();
							}
							preview.use(true);
							await sleep(400);
							const differ = sequences.filter(({ name }) => JSON.stringify(ours[name]?.slice(0)) !== JSON.stringify(stock[name]));
							check('Own 150: every formatting command on a range leaves each cell\'s text as Obsidian\'s own range leaves it, step by step, and the range stays selected', differ.length === 0 && sequences.slice(1).every(({ name }) => ours[name] && ours[name].kept === ours[name].made), { differ: differ.map(({ name }) => ({ name, ours: ours[name], stock: stock[name] })), made: sequences.map(({ name }) => [ours[name]?.made, ours[name]?.kept]) });

							// Own 151: a frozen table stays frozen: Bold, Comment and Clear formatting on Plants' Name, which holds the mark (step 5).
							view = await open('Frozen tables');
							await sleep(400);
							await scrollTo(view, 'Plants');
							const plantsText = view.state.doc.toString();
							const frozen = { selected: await selectCell(view, under(view, 'Plants'), 0, 0), header: [] };
							for (const id of ['toggle-bold', 'toggle-comments', 'clear-formatting']) {
								await run(id);
								const plants = under(view, 'Plants');
								frozen.header.push([cellsAt(view, 'Plants')[0][0], plants?.pins.room.rows, plants?.pins.room.columns, where(view)]);
							}
							await leave(view);
							for (let i = 0; i < 3; i++) await undo();
							frozen.back = view.state.doc.toString() === plantsText;
							const [boldName, commented, cleared] = frozen.header;
							check('Own 151: Bold, Comment and Clear formatting on a header cell holding the freeze mark change only its text after the mark, and the table stays frozen', frozen.selected && boldName[0] === `${freezeMark(2, 1)} **Name**` && commented[0] === `${freezeMark(2, 1)} %%**Name**%%` && [`${freezeMark(2, 1)} Name`, `${freezeMark(2, 1)} **Name**`].includes(cleared[0]) && frozen.header.every(([, rows, columns, at]) => rows === 2 && columns === 1 && at === '0,0') && frozen.back, frozen);

							// Own 152: only the formatted cells' rows change (BMT-204, step 6). Bold on Pear's 100 runs its line two characters
							// past the Count column and changes no other line, and Bold again gives the table back exactly; Clear formatting on
							// Carrot top, the Seed column's longest text, changes only its line, the column keeping its width; Bold on Count
							// from Apricot to apple changes only those three lines, apple's 9 fitting its column, and one Undo takes it back with
							// the range kept. Bold on Hoe in Spaced by hand changes only its cell.
							view = await open('Table controls');
							await sleep(300);
							await scrollTo(view, 'Seeds');
							const seedsBefore = tableAt(view, 'Seeds');
							const seedLines = seedsBefore.split('\n');
							// The indexes of a table's lines that differ, the header being 0 and the delimiter 1.
							const changedLines = (before, after) => {
								const was = before.split('\n');
								const now = after.split('\n');
								return was.length === now.length ? was.flatMap((line, index) => (line === now[index] ? [] : [index])) : null;
							};
							const tidy = { pear: await selectCell(view, under(view, 'Seeds'), 2, 1) };
							await key('b', meta);
							const pearBold = tableAt(view, 'Seeds');
							tidy.pearLines = changedLines(seedsBefore, pearBold);
							tidy.pearLine = pearBold.split('\n')[3];
							tidy.pearLonger = tidy.pearLine.length - seedLines[3].length;
							await key('b', meta);
							tidy.pearBack = tableAt(view, 'Seeds') === seedsBefore;
							tidy.pearKept = where(view);
							await leave(view);
							tidy.carrot = await selectCell(view, under(view, 'Seeds'), 6, 0);
							await run('clear-formatting');
							const carrotCleared = tableAt(view, 'Seeds');
							tidy.carrotText = cellsAt(view, 'Seeds')[6][0];
							tidy.carrotLines = changedLines(seedsBefore, carrotCleared);
							tidy.seedWidths = carrotCleared.split('\n').map((line) => line.split('|')[1]?.length);
							tidy.seedWidth = seedLines[0].split('|')[1].length;
							await undo();
							tidy.carrotBack = tableAt(view, 'Seeds') === seedsBefore;
							await leave(view);
							tidy.range = await selectCell(view, under(view, 'Seeds'), 1, 1);
							await key('ArrowDown', shift);
							await key('ArrowDown', shift);
							tidy.rangeMade = where(view);
							await key('b', meta);
							const rangeBold = tableAt(view, 'Seeds');
							tidy.rangeLines = changedLines(seedsBefore, rangeBold);
							tidy.rangeCells = column(view, 'Seeds', 1, 1, 3);
							tidy.rangeLonger = [2, 3, 4].map((index) => rangeBold.split('\n')[index].length - seedLines[index].length);
							await undo();
							tidy.rangeBack = tableAt(view, 'Seeds') === seedsBefore;
							tidy.rangeAfter = where(view);
							await leave(view);
							await scrollTo(view, 'Spaced by hand');
							const handBefore = tableAt(view, 'Spaced by hand');
							tidy.hoe = await selectCell(view, under(view, 'Spaced by hand'), 2, 0);
							await key('b', meta);
							tidy.hand = tableAt(view, 'Spaced by hand');
							await leave(view);
							await undo();
							tidy.back = view.state.doc.toString() === text;
							check('Own 152: Bold on one cell, a range and a column\'s longest text change only those cells\' rows, Bold again gives the table back exactly, and the column never narrows', tidy.pear && tidy.pearLines?.join() === '3' && tidy.pearLonger === 2 && tidy.pearLine.includes('| **100** |') && tidy.pearBack && tidy.pearKept === '2,1', tidy);
							check('Own 152: Clear formatting on Carrot top changes only its line, and the Seed column keeps its width on every line', tidy.carrot && tidy.carrotText === 'Carrot top' && tidy.carrotLines?.join() === '7' && tidy.seedWidths.every((width) => width === tidy.seedWidth) && tidy.carrotBack, tidy);
							check('Own 152: Bold on Count from Apricot to apple changes only those three lines, apple\'s pipes staying in line, and one Undo takes it back with the range kept', tidy.range && tidy.rangeMade === '3,1 from 1,1' && tidy.rangeLines?.join() === '2,3,4' && tidy.rangeCells.join() === '**10**,**100**,**9**' && tidy.rangeLonger.join() === '1,2,0' && tidy.rangeBack && tidy.rangeAfter === '3,1 from 1,1', tidy);
							check('Own 152: Bold on Hoe in a table spaced by hand changes only its cell', tidy.hoe && tidy.hand === handBefore.replace('|Hoe|', '|**Hoe**|') && tidy.back, tidy);

							// Own 153: commands that would change the whole table still do nothing on a selected cell or a range (step 7).
							const quiet = {};
							await scrollTo(view, 'Seeds');
							for (const [label, ranged] of [['cell', false], ['range', true]]) {
								await selectCell(view, under(view, 'Seeds'), 2, 1);
								if (ranged) await key('ArrowDown', shift);
								for (const id of ['toggle-checklist-status', 'toggle-bullet-list', 'insert-horizontal-rule']) await run(id);
								await key('l', meta);
								quiet[label] = [view.state.doc.toString() === text, where(view)];
								await leave(view);
							}
							check('Own 153: Toggle checkbox, Cmd+L, Toggle bullet list and Insert horizontal rule leave the table\'s text alone on a selected cell and on a range', quiet.cell[0] && quiet.range[0], quiet);
						});

						// Own 154: Table 2000 by 12: Bold on the second column's 1,999 body cells, timed, and one Undo (step 8); only the body
						// rows' lines change, the header's and the delimiter's staying (BMT-204). Then Bold on one cell of the second
						// column near the end, timed, changes only its line.
						await part(async () => {
							view = await open('Table 2000 by 12');
							await sleep(1500);
							const bigText = view.state.doc.toString();
							const big = () => models(view)[0];
							const last = big()?.count ?? 0;
							if (!(await drawTable(view, big))) throw new Error(`Own 154: Table 2000 by 12 wasn't drawn after its start was brought into the pane`);
							// Pressed in its first column, whose text holds no link, once it's drawn in the pane and holds still for two
							// frames, or not at all after about 3 s.
							const steadyCell = async (row) => {
								big().showCell({ row, column: 0 });
								let steady = null;
								for (let i = 0, last = null; i < 90 && !steady; i++) {
									const el = big().cellElement({ row, column: 0 });
									const pane = view.scrollDOM.getBoundingClientRect();
									const r = el?.isConnected ? el.getBoundingClientRect() : null;
									const shown = !!r && r.height > 0 && r.top >= pane.top && r.bottom <= pane.bottom;
									if (shown && last && Math.abs(last.top - r.top) < 0.5 && Math.abs(last.left - r.left) < 0.5) steady = el;
									last = shown ? r : null;
									if (!steady) await frames(2);
								}
								if (!steady) throw new Error(`Own 154: row ${row} of Table 2000 by 12 wasn't drawn in the pane after 3 s (${where(view)})`);
							};
							// Shown first, back at its start sideways.
							big().scrollSideways(-big().sideways().scroll);
							await steadyCell(1);
							const long = { selected: await selectCell(view, big(), 1, 0) };
							await key('ArrowRight');
							long.selected = long.selected && where(view) === '1,1';
							// Nothing more runs on a cell not selected: Cmd+B would format the note's text.
							if (!long.selected) throw new Error(`Own 154: the second column's first cell wasn't selected (${where(view)})`);
							await key('ArrowDown', { meta: true, shift: true, wait: 600 });
							long.made = where(view);
							const bigLines = () => view.state.doc.sliceString(big().from, big().to);
							const bigBefore = bigLines();
							const linesChanged = (after) => {
								const was = bigBefore.split('\n');
								const now = after.split('\n');
								return was.length === now.length ? was.flatMap((line, index) => (line === now[index] ? [] : [index])) : null;
							};
							timed['Bold on 1,999 cells'] = await changedAfter(view, () => key('b', { meta: true, wait: 400 }));
							const boldText = bigLines();
							const bolded = cellsOf(boldText).slice(1).map((row) => row[1]);
							long.bolded = bolded.filter((cell) => /^\*\*.*\*\*$/.test(cell)).length;
							const changedRows = linesChanged(boldText);
							long.lines = changedRows ? { changed: changedRows.length, header: changedRows.includes(0), delimiter: changedRows.includes(1) } : null;
							long.kept = where(view);
							long.rows = rowsRight(view).length;
							await undo();
							await sleep(400);
							long.back = view.state.doc.toString() === bigText;
							long.after = where(view);
							await leave(view);
							const near = last - 9;
							await steadyCell(near);
							const single = { selected: await selectCell(view, big(), near, 0) };
							await key('ArrowRight');
							single.selected = single.selected && where(view) === `${near},1`;
							if (!single.selected) throw new Error(`Own 154: row ${near}'s second cell wasn't selected (${where(view)})`);
							timed['Bold on one cell near the end'] = await changedAfter(view, () => key('b', { meta: true, wait: 200 }));
							const singleText = bigLines();
							single.lines = linesChanged(singleText);
							single.cell = cellsOf(singleText)[near]?.[1];
							single.kept = where(view);
							await undo();
							await sleep(300);
							single.back = view.state.doc.toString() === bigText;
							await leave(view);
							results.push({ name: 'Own 154 times: key or command to new text (ms)', ok: true, detail: timed });
							check('Own 154: on Table 2000 by 12, Cmd+B on a range over the second column bolds every cell, changing only the body rows\' lines, one Undo takes it back, and the range stays', long.selected && long.made === `${last},1 from 1,1` && long.bolded === last && long.lines?.changed === last && !long.lines.header && !long.lines.delimiter && long.kept === long.made && long.rows === 0 && long.back && long.after === long.made, long);
							check('Own 154: Bold on one cell near the end of Table 2000 by 12 changes only its line, and Undo takes it back', single.selected && single.lines?.join() === String(near + 1) && /^\*\*.*\*\*$/.test(single.cell ?? '') && single.kept === `${near},1` && single.back, single);
							check('Own 154: Bold on 1,999 cells takes at most 1 s, and the other commands at most 100 ms', timed['Bold on 1,999 cells'] !== null && timed['Bold on 1,999 cells'] <= 1000 && Object.entries(timed).filter(([name]) => name !== 'Bold on 1,999 cells').every(([, ms]) => ms !== null && ms <= 100), timed);
						});

						// Own 155: 40 seeded random steps on Seeds and Plants: a range moved by Shift+arrows, a formatting command, Undo or
						// Redo. After each, nothing crashed, the drawing matches the text, the table keeps its shape and its freeze, the
						// range stays, and an Undo right after a command takes back exactly that command.
						await part(async () => {
							let seed = 160;
							const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
							const pick = (list) => list[Math.floor(random() * list.length)];
							const ids = ['toggle-bold', 'toggle-italics', 'toggle-strikethrough', 'toggle-highlight', 'toggle-code', 'toggle-inline-math', 'toggle-comments', 'clear-formatting'];
							const fuzz = [];
							const kinds = {};
							// The first math a window draws loads Obsidian's math, and a key pressed meanwhile can be lost: loaded before the steps.
							view = await open('Table controls');
							await sleep(400);
							await scrollTo(view, 'Seeds');
							await selectCell(view, under(view, 'Seeds'), 1, 0);
							await run('toggle-inline-math');
							await sleep(2000);
							await leave(view);
							await putBack();
							for (const [note, heading] of [['Table controls', 'Seeds'], ['Frozen tables', 'Plants']]) {
								view = await open(note);
								await sleep(400);
								await scrollTo(view, heading);
								const shape = () => cellsAt(view, heading).map((row) => row.length).join();
								const startShape = shape();
								const header = () => tableMark(tableAt(view, heading).split('\n')[0]);
								const mark = header();
								await selectCell(view, under(view, heading), 1, 0);
								// Commands this run can still undo: an Undo never reaches past them into what the run put back.
								let undoable = 0;
								for (let step = 0; step < 20; step++) {
									const before = view.state.doc.toString();
									const kind = pick(['move', 'command', 'command', 'command', ...(undoable ? ['undo'] : [])]);
									kinds[kind] = (kinds[kind] ?? 0) + 1;
									let label = kind;
									if (kind === 'move') {
										label = pick(['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight']);
										await key(label, shift);
									} else if (kind === 'command') {
										label = pick(ids);
										const at = where(view);
										await run(label);
										const after = view.state.doc.toString();
										if (after !== before) {
											undoable++;
											await undo();
											const undone = view.state.doc.toString() === before;
											await redo();
											const redone = view.state.doc.toString() === after;
											if (!undone || !redone || where(view) !== at) fuzz.push({ note, step, label, undone, redone, at, now: where(view) });
										}
									} else {
										undoable--;
										await undo();
									}
									const problems = [];
									if (crashed(view)) problems.push('crashed');
									if (rowsRight(view).length) problems.push('rows');
									if (shape() !== startShape) problems.push('shape');
									if (header() !== mark) problems.push('mark');
									if (where(view) === '-') problems.push('selection lost');
									if (problems.length) fuzz.push({ note, step, label, problems });
								}
								await leave(view);
								await putBack();
							}
							results.push({ name: 'Own 155 the random steps taken, by kind', ok: true, detail: kinds });
							check('Own 155: 40 seeded random steps: after each, nothing crashed, the drawing matches the text, the table keeps its shape and freeze, the range or cell stays, and one Undo takes back one command', fuzz.length === 0, fuzz.slice(0, 4));
						});

						// Own 156: Obsidian's table has no selected cell since the relaunch, so only the plugin's is checked here.
						await part(async () => {
							view = await open('Frozen tables');
							await sleep(300);
							check('Own 156: nothing crashed, and the drawing matches the text', crashed(view) === 0 && rowsRight(view).length === 0, { crashed: crashed(view), rows: rowsRight(view).slice(0, 5) });
						});
					} finally {
						delete view?.update;
						view = await open('Watering schedule');
						await sleep(300);
						await putBack();
						preview.use(false);
						await sleep(300);
					}
				}
				if ((!window.__checkCellsOnly || window.__checkClicksOnly) && !window.__checkEditsOnly && !window.__checkDragsOnly && !window.__checkShadesOnly && !window.__checkRangesOnly && !window.__checkCellDragsOnly && !window.__checkCellEditsOnly && !window.__checkFormattingOnly) {
					// --- Clicks on the plugin's table (STA-112): a click selects a cell and a double-click opens it, a click on the
					// cell already selected opens it, and a drag in an open cell selects only its text. With the plugin's own switch
					// off, which only the checks use (BMT-137), a click opens a cell, as before. Real presses, releases and keys through
					// the window's debugger, and taps under a phone's layout. The sections before this one run with the switch off. Run
					// alone with window.__checkCellsOnly and __checkClicksOnly both true.
					preview.use(true);
					preview.setClickSelects(true);
					await sleep(400);
					const touched = ['Two report tables', 'Frozen tables', 'Table 50 by 8', 'Table 2000 by 12', 'Frozen table 2000 by 12'];
					const onDiskBefore = {};
					for (const name of touched) onDiskBefore[name] = await app.vault.read(app.vault.getAbstractFileByPath(`${name}.md`));
					const plugin = app.plugins.plugins['selectable-tables'];
					const config = app.vault.config;
					const hadNative = Object.hasOwn(config, 'nativeMenus');
					const nativeBefore = config.nativeMenus;
					const round = (p) => ({ x: Math.round(p.x), y: Math.round(p.y) });
					const modifiers = (o) => (o.meta ? 4 : 0) | (o.shift ? 8 : 0);
					const mouse = (type, p, o = {}) => cdp.sendCommand('Input.dispatchMouseEvent', { type, ...round(p), button: o.button ?? (type === 'mouseMoved' && !o.held ? 'none' : 'left'), buttons: type === 'mouseReleased' || (type === 'mouseMoved' && !o.held) ? 0 : o.button === 'right' ? 2 : 1, clickCount: type === 'mouseMoved' ? 0 : (o.count ?? 1), modifiers: modifiers(o) });
					const press = async (p, o = {}) => {
						await mouse('mouseMoved', p);
						await mouse('mousePressed', p, o);
						await frames(2);
					};
					const release = async (p, o = {}) => {
						await mouse('mouseReleased', p, o);
						await sleep(350);
						await frames(2);
					};
					const click = async (p, o = {}) => {
						await press(p, o);
						await release(p, o);
					};
					// A real double-click: two presses and releases at one place, the second with a click count of 2.
					const doubleClick = async (p) => {
						await mouse('mouseMoved', p);
						await mouse('mousePressed', p, { count: 1 });
						await mouse('mouseReleased', p, { count: 1 });
						await sleep(60);
						await mouse('mousePressed', p, { count: 2 });
						await mouse('mouseReleased', p, { count: 2 });
						await sleep(400);
						await frames(2);
					};
					const glide = async (from, to, o = {}, steps = 6) => {
						for (let i = 1; i <= steps; i++) {
							await mouse('mouseMoved', { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }, { ...o, held: true });
							await frames(1);
						}
						await frames(2);
					};
					const codes = { Escape: 27, ArrowRight: 39 };
					const key = async (name, o = {}) => {
						const event = { key: name, code: name, windowsVirtualKeyCode: codes[name] ?? 0, modifiers: modifiers(o), unmodifiedText: macChar(name), text: '' };
						await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'rawKeyDown' });
						await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
						await sleep(200);
					};
					const leaveAll = async (view) => {
						for (let i = 0; i < 3; i++) await key('Escape');
						view.dispatch({ selection: { anchor: 0 } });
						await sleep(150);
					};
					const tableAt = (view, heading) => {
						const start = heading ? view.state.doc.toString().indexOf(`## ${heading}`) : 0;
						return models(view).find((model) => model.from > start);
					};
					const centreOf = async (el) => {
						let last = null;
						for (let i = 0; i < 20; i++) {
							const r = el.getBoundingClientRect();
							const p = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
							if (last && Math.abs(last.x - p.x) < 0.5 && Math.abs(last.y - p.y) < 0.5) return p;
							last = p;
							await frames(2);
						}
						return last;
					};
					const cellMiddle = async (model, row, column) => {
						const el = model.cellElement({ row, column });
						return el ? centreOf(el) : null;
					};
					// A point in a cell's drawn text, `fraction` of the way along its first word, and how many characters come before it.
					const inText = (model, row, column, fraction) => {
						const el = model.cellElement({ row, column });
						const node = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.textContent.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) }).nextNode();
						if (!node) return null;
						const range = document.createRange();
						range.selectNodeContents(node);
						const r = range.getBoundingClientRect();
						const p = { x: r.left + r.width * fraction, y: r.top + r.height / 2 };
						const at = document.caretRangeFromPoint(p.x, p.y);
						return { ...p, offset: at && at.startContainer === node ? at.startOffset : null };
					};
					const where = (view) => {
						const cells = preview.cells(view) ?? {};
						return `${cells.selected ? `${cells.selected.row},${cells.selected.column}` : '-'}${cells.anchor ? ` from ${cells.anchor.row},${cells.anchor.column}` : ''}`;
					};
					const opened = (view) => {
						const open = preview.openCell(view);
						return open ? `${open.cell.row},${open.cell.column}` : null;
					};
					const ranged = (model) => model.boxes.filter((box) => box.isConnected).reduce((n, box) => n + box.querySelectorAll('td.is-selected, th.is-selected').length, 0);
					const scrollToTable = async (view, model, offset = 0) => {
						for (let i = 0; i < 2; i++) {
							view.scrollDOM.scrollTop = view.lineBlockAt(model.from).top + offset;
							await sleep(400);
							await frames(3);
						}
					};
					const menusShown = () => Array.from(document.querySelectorAll('.menu'));
					const titlesOf = (menu) => Array.from(menu?.querySelectorAll('.menu-item') ?? []).map((item) => item.querySelector('.menu-item-title')?.textContent ?? '');
					const closeMenus = async () => {
						for (let i = 0; i < 3 && menusShown().length; i++) {
							menusShown().pop()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
							await sleep(200);
						}
					};
					let view;
					try {
						config.nativeMenus = false;
						app.updateUseNativeMenu();

						// Read by more than one part, each of which sets its own.
						let model;
						// Own 157 (step 1): a click on Basil selects it, with no caret in it, and the arrows move from it.
						await part(async () => {
							view = await open('Two report tables');
							await sleep(300);
							model = tableAt(view, null);
							const text = view.state.doc.toString();
							await leaveAll(view);
							await click(await cellMiddle(model, 2, 0));
							const basil = { at: where(view), open: opened(view), editors: model.boxes[0].querySelectorAll('.cm-editor').length, focused: view.hasFocus, outlined: model.cellElement({ row: 2, column: 0 })?.classList.contains('selectable-tables-cell'), pointer: getComputedStyle(model.cellElement({ row: 1, column: 1 })).cursor };
							await key('ArrowRight');
							await key('ArrowRight');
							basil.after = where(view);
							check('Own 157: a click on Basil selects it, outlined, with no cell open and the keyboard in the note, and → twice selects Needs sun', basil.at === '2,0' && !basil.open && basil.editors === 0 && basil.focused && basil.outlined && basil.after === '2,2' && view.state.doc.toString() === text, basil);
							check('Own 157: the pointer is an arrow over the cells, not a text cursor', basil.pointer !== 'text' && basil.pointer !== 'auto', basil.pointer);

							// Own 158 (step 2): a double-click on Balcony opens it with the caret where it landed; Escape selects it again; a
							// click on Kitchen selects it, and a second click a moment later opens it.
							const balconyAt = inText(model, 2, 1, 0.6);
							await doubleClick(balconyAt);
							const balcony = { open: opened(view), caret: preview.openCell(view)?.view.state.selection.main.head, offset: balconyAt?.offset };
							await key('Escape');
							balcony.escaped = { at: where(view), open: opened(view) };
							const kitchenAt = await cellMiddle(model, 1, 1);
							await click(kitchenAt);
							const kitchen = { first: { at: where(view), open: opened(view) } };
							await sleep(700);
							await click(kitchenAt);
							kitchen.second = { open: opened(view) };
							check('Own 158: a double-click on Balcony opens it with the caret where it landed, and Escape selects it again', balcony.open === '2,1' && typeof balcony.offset === 'number' && balcony.offset > 0 && balcony.caret === balcony.offset && balcony.escaped.at === '2,1' && !balcony.escaped.open, balcony);
							check('Own 158: a click on Kitchen selects it, and a second click a moment later opens it', kitchen.first.at === '1,1' && !kitchen.first.open && kitchen.second.open === '1,1', kitchen);
							await leaveAll(view);

							// Own 159 (step 3): in the open Needs sun, a drag across "sun", on onto Leave dry and past the table's bottom,
							// selects only text in Needs sun: no range, and the cell stays open.
							await doubleClick(await cellMiddle(model, 2, 2));
							const needsOpen = opened(view);
							const editor = preview.openCell(view)?.view;
							let drag = { needsOpen };
							if (editor) {
								const line = editor.contentDOM.querySelector('.cm-line');
								const range = document.createRange();
								const node = document.createTreeWalker(line, NodeFilter.SHOW_TEXT).nextNode();
								const sun = node.textContent.indexOf('sun');
								range.setStart(node, sun);
								range.setEnd(node, sun + 1);
								const r = range.getBoundingClientRect();
								const from = { x: r.left + 1, y: r.top + r.height / 2 };
								const leaveDry = await cellMiddle(model, 3, 2);
								const below = { x: leaveDry.x, y: model.boxes[0].getBoundingClientRect().bottom + 30 };
								await press(from);
								await glide(from, { x: from.x + 24, y: from.y }, {}, 3);
								await glide({ x: from.x + 24, y: from.y }, leaveDry, {}, 4);
								drag.onLeaveDry = { at: where(view), open: opened(view), ranged: ranged(model) };
								await glide(leaveDry, below, {}, 3);
								await release(below);
								const sel = editor.state.selection.main;
								drag = { ...drag, at: where(view), open: opened(view), ranged: ranged(model), text: editor.state.sliceDoc(sel.from, sel.to), same: preview.openCell(view)?.view === editor, pointer: getComputedStyle(editor.contentDOM).cursor };
								// Let go over another cell, Leave dry: its click goes to their row, which must not select the table (Brian's hand
								// check, 11/24).
								await press(from);
								await glide(from, { x: from.x + 24, y: from.y }, {}, 3);
								await glide({ x: from.x + 24, y: from.y }, leaveDry, {}, 4);
								await release(leaveDry);
								const over = editor.state.selection.main;
								drag.overCell = { at: where(view), open: opened(view), ranged: ranged(model), text: editor.state.sliceDoc(over.from, over.to), same: preview.openCell(view)?.view === editor, whole: view.state.selection.main.from === model.from && view.state.selection.main.to === model.to };
							}
							check('Own 159: in the open Needs sun, a drag across sun, onto Leave dry and past the table\'s bottom selects only its text, makes no range, and the cell stays open', drag.needsOpen === '2,2' && drag.onLeaveDry?.open === '2,2' && drag.onLeaveDry.ranged === 0 && drag.open === '2,2' && drag.same && drag.ranged === 0 && drag.at === '-' && drag.text?.startsWith('sun'), drag);
							check('Own 159: let go over Leave dry, the drag keeps its text selected, the cell stays open, and the table isn\'t selected', drag.overCell?.open === '2,2' && drag.overCell.same && drag.overCell.ranged === 0 && drag.overCell.at === '-' && drag.overCell.text?.startsWith('sun') && !drag.overCell.whole, drag.overCell);
							check('Own 159: the pointer is a text cursor in the open cell', drag.pointer === 'text', drag.pointer);

							// Own 160 (step 4): with Needs sun open, a click on Office closes it and selects Office; a click on the line between
							// the tables takes the outline off and puts the caret on that line.
							await click(await cellMiddle(model, 3, 1));
							const office = { at: where(view), open: opened(view) };
							const between = view.state.doc.toString().indexOf('A short line between the tables.');
							const betweenNode = view.domAtPos(between + 5).node;
							const lineEl = (betweenNode.nodeType === Node.TEXT_NODE ? betweenNode.parentElement : betweenNode).closest('.cm-line');
							const lineRect = lineEl.getBoundingClientRect();
							await click({ x: lineRect.left + 40, y: lineRect.top + lineRect.height / 2 });
							const out = { at: where(view), outlined: model.boxes[0].querySelectorAll('.selectable-tables-cell').length, line: view.state.doc.lineAt(view.state.selection.main.head).text, empty: view.state.selection.main.empty };
							check('Own 160: with Needs sun open, a click on Office closes it and selects Office, not open', office.at === '3,1' && !office.open, office);
							check('Own 160: a click on the line between the tables takes the outline off, with the caret on that line', out.at === '-' && out.outlined === 0 && out.empty && out.line === 'A short line between the tables.', out);

							// Own 161 (step 5): as before: a drag from Fern to Office is a range of six; a click on Fern selects it alone; Shift
							// +click on Balcony runs the range from Fern; a right-click on Mon selects it and shows Row, Column and Sort; four
							// quick clicks on Park loop select every cell; a click on the link in Fern's row opens that note.
							const fern = await cellMiddle(model, 1, 0);
							const officeAt = await cellMiddle(model, 3, 1);
							await press(fern);
							await glide(fern, officeAt);
							await release(officeAt);
							const kept = { dragged: where(view), ranged: ranged(model) };
							await click(fern);
							kept.clicked = { at: where(view), open: opened(view), ranged: ranged(model) };
							await click(await cellMiddle(model, 2, 1), { shift: true });
							kept.shifted = { at: where(view), ranged: ranged(model) };
							const second = models(view)[1];
							const mon = await cellMiddle(second, 1, 0);
							await press(mon, { button: 'right' });
							await mouse('mouseReleased', mon, { button: 'right' });
							await sleep(400);
							kept.menu = { at: where(view), second: !!second.cell && !model.cell, items: titlesOf(menusShown()[0]) };
							await closeMenus();
							const park = await cellMiddle(second, 1, 1);
							for (let count = 1; count <= 4; count++) {
								await mouse('mouseMoved', park);
								await mouse('mousePressed', park, { count });
								await mouse('mouseReleased', park, { count });
								await sleep(60);
							}
							await sleep(400);
							kept.every = { at: where(view), open: opened(view), ranged: ranged(second) };
							await leaveAll(view);
							const link = model.cellElement({ row: 1, column: 2 })?.querySelector('a');
							if (link) await click(await centreOf(link));
							await sleep(600);
							kept.link = app.workspace.getActiveFile()?.basename;
							check('Own 161: a drag from Fern to Office still makes a range of six', kept.dragged === '3,1 from 1,0' && kept.ranged === 6, kept);
							check('Own 161: a click on Fern, in the range, selects it alone, and Shift+click on Balcony runs the range from Fern', kept.clicked.at === '1,0' && !kept.clicked.open && kept.clicked.ranged === 0 && kept.shifted.at === '2,1 from 1,0' && kept.shifted.ranged === 4, kept);
							check('Own 161: a right-click on Mon selects it and shows Row, Column and Sort', kept.menu.at === '1,0' && kept.menu.second && ['Row', 'Column'].every((title) => kept.menu.items.includes(title)) && kept.menu.items.some((title) => /^Sort/.test(title)), kept.menu);
							check('Own 161: four quick clicks on Park loop select every cell of the second table, and a click on the link in Fern\'s row opens that note', kept.every.at === '2,2 from 0,0' && !kept.every.open && kept.every.ranged === 9 && kept.link === 'Watering schedule', { every: kept.every, link: kept.link });
						});

						// Own 162 (step 6): deep in Frozen table 2000 by 12, a click on a pinned header cell selects it where it's pinned
						// without moving the note, and a double-click opens it there; in Plants slid sideways, a double-click on Plant 4,
						// in the frozen Name column, opens it where it shows.
						await part(async () => {
							view = await open('Frozen table 2000 by 12');
							await sleep(1500);
							const deep = models(view)[0];
							await scrollToTable(view, deep, 16000);
							const area = deep.dragArea(400);
							const columns = deep.columnLayout();
							const headerAt = area?.rows && columns ? { x: columns.left + (columns.columns[3].start + columns.columns[3].end) / 2, y: area.rows.top + 6 } : null;
							const pinned = { cell: headerAt ? deep.cellAtPoint(headerAt.x, headerAt.y) : null };
							if (headerAt) {
								const top = view.scrollDOM.scrollTop;
								await click(headerAt);
								pinned.selected = { at: where(view), open: opened(view), moved: view.scrollDOM.scrollTop - top };
								// Back to the table selected, so the double-click's first click selects the cell again.
								await key('Escape');
								await doubleClick(headerAt);
								await sleep(400);
								await frames(4);
								const editorEl = preview.openCell(view)?.view.dom;
								const r = editorEl?.getBoundingClientRect();
								pinned.opened = { open: opened(view), moved: view.scrollDOM.scrollTop - top, there: !!r && r.top >= area.rows.top - 4 && r.top <= area.rows.bottom };
							}
							await leaveAll(view);
							view = await open('Frozen tables');
							await sleep(500);
							const plants = tableAt(view, 'Plants');
							await scrollToTable(view, plants, -60);
							plants.scrollSideways(150);
							await sleep(300);
							await frames(3);
							const plantsArea = plants.dragArea(400);
							const plant4 = plants.cellElement({ row: 4, column: 1 });
							const plant4At = plant4 && plantsArea?.strip !== null ? { x: plantsArea.strip - 20, y: (await centreOf(plant4)).y } : null;
							const strip = { cell: plant4At ? plants.cellAtPoint(plant4At.x, plant4At.y) : null };
							if (plant4At) {
								await doubleClick(plant4At);
								await frames(3);
								const hit = document.elementFromPoint(plant4At.x, plant4At.y);
								strip.open = opened(view);
								strip.there = !!hit?.closest('.cm-editor') && hit.closest('.cm-editor') === preview.openCell(view)?.view.dom;
							}
							await leaveAll(view);
							check('Own 162: deep in Frozen table 2000 by 12, a click on a pinned header cell selects it without moving the note', !!headerAt && pinned.cell?.row === 0 && pinned.selected?.at === `0,${pinned.cell.column}` && !pinned.selected.open && Math.abs(pinned.selected.moved) < 1, pinned);
							check('Own 162: a double-click on it opens it where it\'s pinned, with the note where it was', !!headerAt && pinned.opened?.open === `0,${pinned.cell?.column}` && pinned.opened.there && Math.abs(pinned.opened.moved) < 2, pinned);
							check('Own 162: in Plants slid sideways, a double-click on Plant 4 in the frozen Name column opens it where it shows', strip.cell?.row === 4 && strip.cell.column === 0 && strip.open === '4,0' && strip.there, strip);
						});

						// Own 225 (BMT-159): a double-click on a cell around row 1,000 of Table 2000 by 12 and Frozen table 2000 by 12
						// opens it with no box put in around the table's blocks: the note's selection stays by the cell's row, so
						// CodeMirror brings no other block into the page, where a selection over the whole table brought in its first
						// and last, and its open took them out again.
						await part(async () => {
							const deepOpens = [];
							for (const name of ['Table 2000 by 12', 'Frozen table 2000 by 12']) {
								view = await open(name);
								await sleep(1500);
								const long = models(view)[0];
								const { doc } = view.state;
								const row1000 = doc.line(doc.lineAt(long.from).number + 1001);
								await scrollToTable(view, long, view.lineBlockAt(row1000.from).top - view.lineBlockAt(long.from).top + 300);
								const layout = long.columnLayout();
								const pane = view.scrollDOM.getBoundingClientRect();
								// Column 0, Row N, is plain text: the other columns start with a link, a tag or code, which a press leaves alone.
								const at = layout ? { x: layout.left + (layout.columns[0].start + layout.columns[0].end) / 2, y: pane.top + pane.height / 2 } : null;
								const found = { name, cell: at ? long.cellAtPoint(at.x, at.y) : null };
								if (at && found.cell) {
									let boxesIn = 0;
									const watch = new MutationObserver((records) => {
										for (const record of records) for (const node of record.addedNodes) if (node.classList?.contains('selectable-tables-blocks')) boxesIn++;
									});
									watch.observe(view.contentDOM, { childList: true });
									await doubleClick(at);
									await sleep(400);
									await frames(4);
									watch.disconnect();
									Object.assign(found, { open: opened(view), boxesIn });
								}
								await leaveAll(view);
								deepOpens.push(found);
							}
							check('Own 225: a double-click on a cell around row 1,000 of Table 2000 by 12 and Frozen table 2000 by 12 opens it, and puts in no box around the table\'s blocks', deepOpens.every((each) => each.cell?.row > 900 && each.open === `${each.cell.row},${each.cell.column}` && each.boxesIn === 0), deepOpens);
						});

						// Own 163: a click selects a cell, always, with no setting for it (BMT-137, Brian 11/26): the settings tab has no
						// switch for clicks, and its first is Tab and Enter add a row, on by default (BMT-138); Freeze tables and its rows
						// and columns come after it (BMT-140, checked by Own 202). Obsidian 1.15 opens Settings in a popout window, which
						// would show on the screen, so the tab's own definitions are read instead. The check
						// script still has a click open a cell, through the plugin's own switch, for every section but this one: then a
						// click on Fern opens it at once, and a drag from its text onto Kitchen makes a range, as before.
						await part(async () => {
							const tab = app.setting.pluginTabs.find((each) => each.id === 'selectable-tables');
							view = await open('Two report tables');
							await sleep(300);
							model = tableAt(view, null);
							await leaveAll(view);
							const definitions = tab?.getSettingDefinitions?.() ?? [];
							const setting = { names: definitions.map((each) => each.name), type: definitions[0]?.control?.type, on: tab?.getControlValue?.('addsRows'), selects: preview.clickSelects(), cursor: getComputedStyle(model.cellElement({ row: 1, column: 0 })).cursor };
							preview.setClickSelects(false);
							app.workspace.updateOptions();
							await sleep(200);
							const fernAgain = await cellMiddle(model, 1, 0);
							const offPointer = getComputedStyle(model.cellElement({ row: 1, column: 0 })).cursor;
							await click(fernAgain);
							const off = { click: opened(view), pointer: offPointer };
							const fernText = preview.openCell(view)?.view.contentDOM.querySelector('.cm-line');
							if (fernText) {
								const r = fernText.getBoundingClientRect();
								const from = { x: r.left + 2, y: r.top + r.height / 2 };
								const kitchenAgain = await cellMiddle(model, 1, 1);
								await press(from);
								await glide(from, kitchenAgain);
								await release(kitchenAgain);
							}
							off.drag = { at: where(view), open: opened(view), ranged: ranged(model) };
							await leaveAll(view);
							preview.setClickSelects(true);
							app.workspace.updateOptions();
							check('Own 163: the settings tab has no switch for clicks, its first is Tab and Enter add a row, a toggle, on, and a click selects a cell, with the arrow pointer', setting.names[0] === 'Tab and Enter add a row' && !setting.names.some((name) => /click/i.test(name)) && setting.type === 'toggle' && setting.on === true && setting.selects && setting.cursor === 'default', setting);
							check('Own 163: with it off, a click on Fern opens it at once, and a drag from its text onto Kitchen makes a range, as before', off.click === '1,0' && off.drag.at === '1,1 from 1,0' && !off.drag.open && off.drag.ranged === 2, off);
							check('Own 163: with it off, the pointer over a cell is Obsidian\'s text cursor again', off.pointer === 'text', off.pointer);

							// Own 164 (step 8): a phone's layout: a tap on Basil selects it, its row's and column's handles show, and the note
							// doesn't take the keyboard; a second tap opens it, with the keyboard in the cell.
							const body = document.body;
							const wasMobile = body.classList.contains('is-mobile');
							const tap = {};
							try {
								body.classList.add('is-mobile');
								await cdp.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
								await leaveAll(view);
								view.contentDOM.blur();
								await sleep(150);
								const basilAt = round(await cellMiddle(model, 2, 0));
								const tapAt = async (p) => {
									await cdp.sendCommand('Input.synthesizeTapGesture', { ...p, gestureSourceType: 'touch' });
									await sleep(500);
									await frames(2);
								};
								await tapAt(basilAt);
								const shows = (el) => !!el && getComputedStyle(el).display !== 'none';
								tap.first = { at: where(view), open: opened(view), focused: view.hasFocus, rowHandle: shows(model.cellElement({ row: 2, column: 0 })?.querySelector('.table-row-drag-handle')), columnHandle: shows(model.cellElement({ row: 0, column: 0 })?.querySelector('.table-col-drag-handle')), otherRow: shows(model.cellElement({ row: 1, column: 0 })?.querySelector('.table-row-drag-handle')) };
								await sleep(600);
								await tapAt(basilAt);
								tap.second = { open: opened(view), focused: !!preview.openCell(view)?.view.hasFocus };
							} finally {
								await cdp.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: false });
								if (!wasMobile) body.classList.remove('is-mobile');
								await leaveAll(view);
							}
							check('Own 164: on a phone, a tap on Basil selects it, with its row\'s and column\'s handles, and gives the note no keyboard; a second tap opens it, with the keyboard in the cell', tap.first?.at === '2,0' && !tap.first.open && !tap.first.focused && tap.first.rowHandle && tap.first.columnHandle && !tap.first.otherRow && tap.second?.open === '2,0' && tap.second.focused, tap);
						});

						// Own 165: a click's own work, selecting a cell against opening it with the setting off, on Table 50 by 8 and
						// Table 2000 by 12: the press's and the click's handlers, timed from window listeners around them.
						await part(async () => {
							const timedClick = {};
							for (const name of ['Table 50 by 8', 'Table 2000 by 12']) {
								view = await open(name);
								await sleep(name === 'Table 50 by 8' ? 500 : 1500);
								const table = models(view)[0];
								await scrollToTable(view, table, -20);
								for (const on of [true, false]) {
									preview.setClickSelects(on);
									const spans = [];
									let started = 0;
									let work = 0;
									const t = {
										downStart: () => (started = performance.now()),
										downEnd: () => (work = performance.now() - started),
										clickStart: () => (started = performance.now()),
										clickEnd: () => spans.push(work + performance.now() - started),
									};
									window.addEventListener('pointerdown', t.downStart, true);
									window.addEventListener('pointerdown', t.downEnd);
									window.addEventListener('click', t.clickStart, true);
									window.addEventListener('click', t.clickEnd);
									try {
										for (let i = 0; i < 8; i++) {
											// The caret out of the table, which closes an open cell: Escape on a long selected table scrolls to its end.
											view.dispatch({ selection: { anchor: 0 } });
											await sleep(200);
											await frames(2);
											const at = await cellMiddle(table, 2 + i, 1 + (i % 3));
											if (!at) throw new Error(`Own 165: row ${2 + i} of ${name} isn't drawn (${opened(view)}, ${where(view)})`);
											await click(at);
										}
									} finally {
										window.removeEventListener('pointerdown', t.downStart, true);
										window.removeEventListener('pointerdown', t.downEnd);
										window.removeEventListener('click', t.clickStart, true);
										window.removeEventListener('click', t.clickEnd);
									}
									spans.sort((a, b) => a - b);
									timedClick[`${name}, ${on ? 'selects' : 'opens'}`] = spans.length ? Math.round(spans[Math.floor(spans.length / 2)] * 100) / 100 : null;
								}
								preview.setClickSelects(true);
								view.dispatch({ selection: { anchor: 0 } });
								await sleep(200);
							}
							results.push({ name: 'Own 165 a click\'s own work, the median of 8 (ms)', ok: true, detail: timedClick });
							// Within a fifth of opening's, or 3 ms, whichever is more. On Table 50 by 8, selecting ran about 2.3 ms above
							// opening in each of four runs on 11/27 (about 28 against 26 ms), well inside a command's budget; a click that
							// selects doing much more work than one that opens would show as far more.
							check('Own 165: selecting a cell with a click costs no more than opening one did, within timing noise', ['Table 50 by 8', 'Table 2000 by 12'].every((name) => {
								const opens = timedClick[`${name}, opens`] ?? 0;
								return timedClick[`${name}, selects`] !== null && timedClick[`${name}, selects`] <= Math.max(opens * 1.2, opens + 3, 5);
							}), timedClick);
						});

						// --- Another app and back (BMT-229): the browser, which can't show a caret between a long table's blocks of rows,
						// moves the page's selection to the note's top as the window gets the keyboard back, and the cell used to go.
						await part(async () => {
							const switched = {};
							for (const [name, rows] of [['Table 2000 by 12', [1500, 5]], ['Table 50 by 8', [20]]]) {
								view = await open(name);
								preview.forceParse(view);
								await sleep(200);
								const table = () => models(view)[0];
								if (!(await drawTable(view, table))) throw new Error(`Own 260: ${name} wasn't drawn`);
								for (const row of rows) {
									const picked = await sent.select(view, table(), row, 1);
									let went = true;
									let kept = `${row},1`;
									// Several times over a long table: the pointer leaving a row as the window comes back lost the cell only sometimes.
									for (let i = 0; i < (row > 100 ? 6 : 1) && went && kept === `${row},1`; i++) {
										const r = table().cellElement({ row, column: 2 }).getBoundingClientRect();
										sent.move({ x: r.left + 5, y: r.top + r.height / 2 });
										await sleep(100);
										went = await appSwitch();
										kept = where(view);
									}
									await sent.key('Down');
									switched[`${name}, row ${row}`] = { picked, went, kept, down: where(view), ok: picked && went && kept === `${row},1` && where(view) === `${row + 1},1` };
								}
							}
							check('Own 260: a cell deep in a long table, near its top and in a short table is still selected after a switch to another app and back, and ↓ selects the cell below', Object.values(switched).every((each) => each.ok), switched);
						});

						await part(async () => {
							view = await open('Table 2000 by 12');
							preview.forceParse(view);
							await sleep(200);
							const far = () => models(view)[0];
							if (!(await drawTable(view, far))) throw new Error('Own 261: Table 2000 by 12 wasn\'t drawn');
							const farText = view.state.doc.toString();
							const farRow = () => view.state.doc.sliceString(far().from, far().to).split('\n')[1501].split('|')[2].trim();
							const edits = {};
							for (const [what, want, act] of [
								['Backspace', '', () => sent.key('Backspace')],
								['Paste', 'pasted', async () => {
									const data = new DataTransfer();
									data.setData('text/plain', 'pasted');
									document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
									await sleep(300);
								}],
								['a letter', 'q', async () => {
									await sent.key('q');
									await sent.key('Escape');
									await sleep(300);
								}],
							]) {
								const ready = (await sent.select(view, far(), 1500, 1)) && (await appSwitch()) && where(view) === '1500,1';
								if (ready) await act();
								const got = farRow();
								const above = view.state.doc.sliceString(0, far().from) === farText.slice(0, far().from);
								if (ready) await sent.key('z', ['meta']);
								const back = view.state.doc.toString() === farText;
								edits[what] = { ready, got, above, back, ok: ready && got === want && above && back };
								if (!back) view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: farText } });
							}
							check('Own 261: after the switch, Backspace, Paste and a typed letter change the selected cell and nothing above the table, and Cmd+Z takes each back', Object.values(edits).every((each) => each.ok), edits);

							// Back by a press, which reaches the page right after the keyboard: on another cell, and on the note's first line.
							const returns = {};
							preview.setClickSelects(true);
							await sent.select(view, far(), 1500, 1);
							const other = far().cellElement({ row: 1498, column: 0 })?.getBoundingClientRect();
							const pressBack = (p) => async () => {
								const moved = cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(p.x), y: Math.round(p.y) });
								sent.press(p);
								await moved;
							};
							returns.wentCell = !!other && (await appSwitch(pressBack({ x: other.left + 5, y: other.top + other.height / 2 })));
							returns.cell = where(view);
							view.dispatch({ effects: view.constructor.scrollIntoView(0, { y: 'start' }) });
							await sleep(400);
							await sent.select(view, far(), 5, 1);
							view.scrollDOM.scrollTop = 0;
							await sleep(300);
							const first = view.coordsAtPos(0, 1);
							returns.wentTop = !!first && (await appSwitch(pressBack({ x: first.left + 1, y: (first.top + first.bottom) / 2 })));
							// The first line is a heading, whose hidden mark ends at 2: the browser's own move would leave the caret at 0.
							returns.top = `${where(view)} at ${view.state.selection.main.head}`;
							check('Own 262: coming back by a press on another cell selects that cell, and at the start of the note\'s first line puts the caret there', returns.wentCell && returns.cell === '1498,0' && returns.wentTop && returns.top === '- at 2', returns);
						});

						await part(async () => {
							view = await open('Frozen tables');
							await sleep(300);
							check('Own 166: nothing crashed, and the drawing matches the text', crashed(view) === 0 && rowsRight(view).length === 0, { crashed: crashed(view), rows: rowsRight(view).slice(0, 5) });
						});
					} finally {
						if (hadNative) config.nativeMenus = nativeBefore;
						else delete config.nativeMenus;
						app.updateUseNativeMenu();
						view = await open('Watering schedule');
						await sleep(300);
						for (const name of touched) {
							const file = app.vault.getAbstractFileByPath(`${name}.md`);
							if ((await app.vault.read(file)) !== onDiskBefore[name]) await app.vault.modify(file, onDiskBefore[name]);
						}
						preview.setClickSelects(false);
						preview.use(false);
						await sleep(300);
					}
				}
				if ((!window.__checkCellsOnly || window.__checkRangeMenusOnly) && !window.__checkEditsOnly && !window.__checkDragsOnly && !window.__checkShadesOnly && !window.__checkRangesOnly && !window.__checkCellDragsOnly && !window.__checkCellEditsOnly && !window.__checkFormattingOnly && !window.__checkClicksOnly) {
					// --- A range of cells' right-click menu, and a grip's click selecting its row or column, on the plugin's table
					// (STA-118): the range's menu against Obsidian's own range's with the switch off, item by item, the Format
					// submenu's checkmarks included, then the grips. Real presses, right-clicks, drags and keys through the window's
					// debugger, with Obsidian drawing its menus. The menu's Cut, Copy and Paste reach the system clipboard, so it's
					// saved first and put back after. Run alone with window.__checkCellsOnly and
					// __checkRangeMenusOnly all true.
					preview.use(true);
					preview.setClickSelects(true);
					await sleep(400);
					const touched = ['Cell moves', 'Two report tables', 'Table 2000 by 12', 'Frozen table 2000 by 12'];
					const onDiskBefore = {};
					for (const name of touched) onDiskBefore[name] = await app.vault.read(app.vault.getAbstractFileByPath(`${name}.md`));
					const plugin = app.plugins.plugins['selectable-tables'];
					const config = app.vault.config;
					const hadNative = Object.hasOwn(config, 'nativeMenus');
					const nativeBefore = config.nativeMenus;
					const board = window.electron?.clipboard ?? window.electron?.remote?.clipboard;
					const boardBefore = board && { text: board.readText(), html: board.readHTML(), rtf: board.readRTF(), image: board.readImage() };
					const codes = { Escape: 27, Enter: 13, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Backspace: 8, Delete: 46 };
					const modifiers = (o) => (o.meta ? 4 : 0) | (o.shift ? 8 : 0);
					const key = async (name, o = {}) => {
						const event = { key: name, code: name.length === 1 ? `Key${name.toUpperCase()}` : name, windowsVirtualKeyCode: codes[name] ?? name.toUpperCase().charCodeAt(0), modifiers: modifiers(o), unmodifiedText: macChar(name), text: '' };
						await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'rawKeyDown' });
						await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
						await sleep(o.wait ?? 200);
					};
					const shift = { shift: true };
					const round = (p) => ({ x: Math.round(p.x), y: Math.round(p.y) });
					const mouse = (type, p, o = {}) => cdp.sendCommand('Input.dispatchMouseEvent', { type, ...round(p), button: type === 'mouseMoved' && !o.held ? 'none' : (o.button ?? 'left'), buttons: type === 'mouseReleased' || (type === 'mouseMoved' && !o.held) ? 0 : o.button === 'right' ? 2 : 1, clickCount: type === 'mouseMoved' ? 0 : 1, modifiers: 0 });
					const press = async (p, o = {}) => {
						await mouse('mouseMoved', p);
						await sleep(120);
						await mouse('mousePressed', p, o);
						await frames(2);
					};
					const release = async (p, o = {}) => {
						await mouse('mouseReleased', p, o);
						await sleep(400);
						await frames(2);
					};
					const click = async (p) => {
						await press(p);
						await release(p);
					};
					const rightClick = async (p) => {
						await press(p, { button: 'right' });
						await release(p, { button: 'right' });
						await sleep(200);
					};
					const glide = async (from, to, steps = 8) => {
						for (let i = 1; i <= steps; i++) {
							await mouse('mouseMoved', { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }, { held: true });
							await frames(1);
						}
						await frames(2);
					};
					const centre = (el) => {
						const r = el.getBoundingClientRect();
						return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
					};
					// A point in a cell clear of its text, so a link there isn't followed: its padding, at its left.
					const inCell = (el) => {
						const r = el.getBoundingClientRect();
						return { x: r.left + 5, y: r.top + r.height / 2 };
					};
					const where = (view) => {
						const cells = preview.cells(view) ?? {};
						return `${cells.selected ? `${cells.selected.row},${cells.selected.column}` : '-'}${cells.anchor ? ` from ${cells.anchor.row},${cells.anchor.column}` : ''}`;
					};
					const under = (view, heading, nth = 0) => {
						const text = view.state.doc.toString();
						const start = heading ? text.indexOf(`## ${heading}`) : 0;
						const next = heading ? text.indexOf('\n## ', start + 1) : -1;
						return models(view).filter((model) => model.from > start && (next < 0 || model.from < next))[nth] ?? null;
					};
					const obsidianCell = (view, heading, row, column, nth = 0) => {
						const at = heading ? view.state.doc.toString().indexOf(`## ${heading}`) : 0;
						const widgets = Array.from(view.contentDOM.querySelectorAll(':scope > .cm-table-widget')).filter((el) => view.posAtDOM(el) > at);
						return widgets[nth]?.querySelector('table')?.rows[row]?.cells[column] ?? null;
					};
					// The text of the table under a heading, from its header to the next blank line.
					const tableText = (view, heading) => {
						const text = view.state.doc.toString();
						const start = text.indexOf('\n|', heading ? text.indexOf(`## ${heading}`) : 0) + 1;
						const end = text.indexOf('\n\n', start);
						return text.slice(start, end < 0 ? text.length : end);
					};
					// A table's cells as its text reads, the header first, the delimiter left out: formatting pads a table Obsidian
					// wrote again, where Obsidian's range leaves its padding, so cells are what compare.
					const cellsOf = (markdown) => JSON.stringify(markdown.split('\n').filter((line, i) => i !== 1).map((line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((cell) => cell.trim())));
					const scrollTo = async (view, heading) => {
						const at = heading ? view.state.doc.toString().indexOf(`## ${heading}`) : 0;
						view.dispatch({ effects: view.constructor.scrollIntoView(at, { y: 'start' }) });
						await sleep(400);
						await frames(3);
					};
					const leave = async (view) => {
						for (let i = 0; i < 3; i++) await key('Escape');
						view.dispatch({ selection: { anchor: 0 } });
						await sleep(150);
					};
					const undo = () => key('z', { meta: true, wait: 400 });
					const menusShown = () => Array.from(document.querySelectorAll('.menu'));
					const closeMenus = async () => {
						for (let i = 0; i < 4 && menusShown().length; i++) {
							menusShown().pop()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
							await sleep(200);
						}
					};
					const itemsOf = (menu) => Array.from(menu?.querySelectorAll('.menu-item, .menu-separator') ?? []);
					// A menu as it reads: each item's section, title, checkmark and submenu, and a line where Obsidian separates
					// sections. Icons apart: `iconsOf`.
					const shapeOf = (menu) =>
						itemsOf(menu).map((el) => (el.classList.contains('menu-separator') ? '|' : `${el.dataset.section ?? ''}: ${el.querySelector('.menu-item-title')?.textContent ?? ''}${el.classList.contains('mod-checked') ? ' ✓' : ''}${el.classList.contains('has-submenu') ? ' ›' : ''}`));
					const iconsOf = (menu) =>
						itemsOf(menu)
							.filter((el) => el.classList.contains('menu-item'))
							.map((el) => Array.from(el.querySelector('.menu-item-icon:not(.mod-checked):not(.mod-submenu) svg')?.classList ?? []).find((name) => name.startsWith('lucide-')) ?? '');
					const itemNamed = (menu, title) => itemsOf(menu).find((el) => el.querySelector('.menu-item-title')?.textContent === title) ?? null;
					// A submenu, opened as a hand opens it: the pointer resting on its item.
					const openSub = async (title) => {
						const item = itemNamed(menusShown().at(-1), title);
						if (!item) return null;
						const count = menusShown().length;
						await mouse('mouseMoved', centre(item));
						for (let i = 0; i < 20 && menusShown().length === count; i++) await sleep(100);
						await sleep(150);
						return menusShown().length > count ? menusShown().at(-1) : null;
					};
					// An item chosen with a real click, down a path of submenus.
					const choose = async (path) => {
						for (const title of path.slice(0, -1)) if (!(await openSub(title))) return false;
						const item = itemNamed(menusShown().at(-1), path.at(-1));
						if (!item) return false;
						await click(centre(item));
						await sleep(300);
						return true;
					};
					// A range, on the plugin's table (a click on its first cell, then Shift and the arrows) or on Obsidian's own (a
					// drag across it), in Cell moves' Seed trays.
					const rangeIn = async (view, on, from, moves, to) => {
						if (on) {
							await click(inCell(under(view, 'Seed trays').cellElement({ row: from[0], column: from[1] })));
							for (const move of moves) await key(move, shift);
							return where(view);
						}
						const a = obsidianCell(view, 'Seed trays', from[0], from[1]);
						const b = obsidianCell(view, 'Seed trays', to[0], to[1]);
						const p = inCell(a);
						const q = inCell(b);
						await press(p);
						await glide(p, q);
						await release(q);
						return view.contentDOM.querySelectorAll('.cm-table-widget .is-selected').length;
					};
					const cellIn = (view, on, row, column) => (on ? under(view, 'Seed trays').cellElement({ row, column }) : obsidianCell(view, 'Seed trays', row, column));
					// Fern to the empty cell beside Basil, as the test plan has it, and A2's row.
					const FERN = { from: [1, 1], moves: ['ArrowRight', 'ArrowDown'], to: [2, 2] };
					const A2 = { from: [2, 0], moves: ['ArrowRight', 'ArrowRight'], to: [2, 2] };
					// Opens Cell moves at Seed trays, with the switch on or off, the table as it was.
					const seedTrays = async (on, text) => {
						preview.use(on);
						await sleep(400);
						const view = await open('Cell moves');
						await sleep(300);
						if (text !== undefined && view.state.doc.toString() !== text) {
							view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
							await sleep(400);
						}
						await scrollTo(view, 'Seed trays');
						await leave(view);
						await scrollTo(view, 'Seed trays');
						return view;
					};
					// A menu item chosen on a range, with the switch on or off: the table's text after it, the selection after it
					// (switch on), and whether Undo took it back.
					const runItem = async (on, range, path, text, after) => {
						const view = await seedTrays(on, text);
						await rangeIn(view, on, range.from, range.moves, range.to);
						await rightClick(inCell(cellIn(view, on, range.to[0], range.to[1])));
						const chosen = await choose(path);
						await closeMenus();
						const out = { chosen, table: tableText(view, 'Seed trays'), at: on ? where(view) : null };
						if (after) out.after = await after(view);
						await undo();
						out.undone = view.state.doc.toString() === text;
						if (!out.undone) {
							view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
							await sleep(300);
						}
						await leave(view);
						return out;
					};
					let view;
					try {
						config.nativeMenus = false;
						app.updateUseNativeMenu();
						const text = notesAtStart.get('Cell moves.md');
						const CELL_TOP = ['Cut', 'Copy', 'Paste', 'Format', 'Row', 'Column', 'Sort by column (A to Z)', 'Sort by column (Z to A)'];
						// Own 257 (BMT-202): a selected cell's menu starts with Cut, Copy, Paste and Format, then Row, Column, the sorts and
						// the freeze items, and the cell stays selected. Each Format item writes what its command writes on the same cell,
						// the cell still selected, its checkmark shows once it's on, and Undo takes it back. Copy, then Paste on Tomato,
						// writes Fern there; Cut empties Fern.
						const titlesOf = (menu) => itemsOf(menu).filter((el) => el.classList.contains('menu-item')).map((el) => el.querySelector('.menu-item-title')?.textContent ?? '');
						const selectCell = async (view, row, column) => {
							await click(inCell(under(view, 'Seed trays').cellElement({ row, column })));
							await sleep(200);
						};
						await part(async () => {
							view = await open('Cell moves');
							await sleep(300);
							const trays = tableText(view, 'Seed trays');

							// Own 167 (step 1): the range's menu, its Format submenu and its Highlight colors, against Obsidian's own range's
							// with the switch off, in Seed trays; then Format › Italic on both.
							const menuFor = async (on) => {
								view = await seedTrays(on, text);
								const range = await rangeIn(view, on, FERN.from, FERN.moves, FERN.to);
								await rightClick(inCell(cellIn(view, on, 1, 2)));
								const top = menusShown()[0];
								const out = { range, at: on ? where(view) : null, top: shapeOf(top), topIcons: iconsOf(top) };
								const format = await openSub('Format');
								out.format = shapeOf(format);
								out.formatIcons = iconsOf(format);
								out.highlight = shapeOf(await openSub('Highlight'));
								await closeMenus();
								await leave(view);
								return out;
							};
							const menuOff = await menuFor(false);
							const menuOn = await menuFor(true);
							const italicOff = await runItem(false, FERN, ['Format', 'Italic'], text);
							const italicOn = await runItem(true, FERN, ['Format', 'Italic'], text);
							// Reset column alignment is Obsidian 1.16's: on 1.15 the plugin's range menu has it, and Obsidian's hasn't.
							const iconsOn = menuOff.topIcons.includes('lucide-align-justify') ? menuOn.topIcons : menuOn.topIcons.filter((icon) => icon !== 'lucide-align-justify');
							const resetAt = menuOn.top.indexOf(`table-align: ${RESET}`);
							check('Own 167: inside a range, the right-click menu has Obsidian\'s range items, in its order and sections, as on Obsidian\'s own range, with Reset column alignment under Align right', menuOn.at === '2,2 from 1,1' && resetAside(menuOn.top, menuOff.top).join('\n') === menuOff.top.join('\n') && menuOn.top.length >= 10 && resetAt > 0 && menuOn.top[resetAt - 1] === 'table-align: Align right' && iconsOn.join() === menuOff.topIcons.join(), { on: menuOn.top, off: menuOff.top, icons: [menuOn.topIcons, menuOff.topIcons], at: menuOn.at, range: menuOff.range });
							check('Own 167: its Format submenu and Highlight colors are Obsidian\'s', menuOn.format.join('\n') === menuOff.format.join('\n') && menuOn.format.length >= 8 && menuOn.formatIcons.join() === menuOff.formatIcons.join() && menuOn.highlight.join('\n') === menuOff.highlight.join('\n') && menuOn.highlight.length === 7, { on: [menuOn.format, menuOn.highlight, menuOn.formatIcons], off: [menuOff.format, menuOff.highlight, menuOff.formatIcons] });
							check('Own 167: Format › Italic puts every cell of the range in italics, as on Obsidian\'s range, the range still selected, and Undo takes it back', italicOn.chosen && cellsOf(italicOn.table) === cellsOf(italicOff.table) && italicOn.table !== trays && italicOn.at === '2,2 from 1,1' && italicOn.undone, { on: italicOn, off: italicOff });

							// Own 168 (step 2): Clear cells, the Align items, Delete cells, Cut, Copy and Paste, each against Obsidian's range.
							const items = {};
							// How the Seed column is drawn afterwards, its header and Tomato's cell: a cell's own alignment, as the browser
							// lays it out (Brian's hand check, 11/25: the text took the alignment, and the plugin's table didn't draw it).
							const drawnAlign = (on) => async (view) => {
								await sleep(300);
								await frames(3);
								return [0, 3].map((row) => {
									const el = cellIn(view, on, row, 1);
									return el ? getComputedStyle(el).textAlign : null;
								});
							};
							for (const [name, range, path] of [
								['clear', FERN, ['Clear cells']],
								['left', FERN, ['Align left']],
								['center', FERN, ['Align center']],
								['right', FERN, ['Align right']],
								['delete', A2, ['Delete cells']],
							]) {
								const align = path[0].startsWith('Align');
								items[name] = { off: await runItem(false, range, path, text, align ? drawnAlign(false) : undefined), on: await runItem(true, range, path, text, align ? drawnAlign(true) : undefined) };
							}
							// Only the plugin's Undo is checked: with the switch off, Undo after Obsidian's own Align or Clear formatting on a
							// range doesn't take it back (the note is put back by hand after each).
							const same = (name) => items[name].on.chosen && items[name].on.table === items[name].off.table && items[name].on.table !== trays && items[name].on.undone;
							check('Own 168: Clear cells empties the range\'s cells, as on Obsidian\'s range, and the range goes, its first cell selected', same('clear') && items.clear.on.at === '1,1', items.clear);
							check('Own 168: Align left, center and right align the range\'s columns, as on Obsidian\'s range, the range still selected', ['left', 'center', 'right'].every(same) && items.center.on.at === '2,2 from 1,1', { left: items.left, center: items.center, right: items.right });
							check('Own 168: the plugin\'s table draws each alignment at once, the header and the body, as Obsidian\'s table draws it', ['left', 'center', 'right'].every((name) => items[name].on.after?.join() === items[name].off.after?.join()) && items.center.on.after?.every((align) => align === 'center') && items.right.on.after?.every((align) => align === 'end' || align === 'right'), { left: [items.left.on.after, items.left.off.after], center: [items.center.on.after, items.center.off.after], right: [items.right.on.after, items.right.off.after] });
							check('Own 168: on A2\'s row, Delete cells deletes the row, as on Obsidian\'s range', same('delete') && !items.delete.on.table.includes('| A2 '), items.delete);
							// Reset column alignment on the two columns, centered first: both go back to no alignment, as on Obsidian 1.16's
							// range, and one Undo takes it back (BMT-200).
							const centered = text.replace(trays, items.center.on.table);
							const resetOn = await runItem(true, FERN, [RESET], centered, drawnAlign(true));
							const resetOff = menuOff.top.includes(`table-align: ${RESET}`) ? await runItem(false, FERN, [RESET], centered) : null;
							check('Own 168: Reset column alignment on a range across two centered columns takes both back to none, drawn so at once, as on Obsidian 1.16\'s range, and one Undo puts them back', items.center.on.table !== trays && resetOn.chosen && resetOn.table === trays && resetOn.at === '2,2 from 1,1' && resetOn.undone && resetOn.after?.every((align) => align !== 'center') && (!resetOff || resetOff.table === resetOn.table), { on: resetOn, off: resetOff });
							// The clipboard: what Copy and Cut put there, and what Paste writes from it, onto Tomato's two rows.
							const clipboardFor = async (on) => {
								const out = {};
								board?.clear();
								out.copy = await runItem(on, FERN, ['Copy'], text, async () => board?.readText() ?? null);
								board?.clear();
								out.cut = await runItem(on, FERN, ['Cut'], text, async () => board?.readText() ?? null);
								view = await seedTrays(on, text);
								await rangeIn(view, on, FERN.from, FERN.moves, FERN.to);
								await rightClick(inCell(cellIn(view, on, 1, 2)));
								await choose(['Copy']);
								await closeMenus();
								await leave(view);
								out.paste = await runItem(on, { from: [3, 1], moves: ['ArrowRight', 'ArrowDown'], to: [4, 2] }, ['Paste'], text);
								return out;
							};
							const clipOff = await clipboardFor(false);
							const clipOn = await clipboardFor(true);
							check('Own 168: the menu\'s Copy puts the range on the clipboard, as Obsidian\'s does, and changes nothing', !!board && clipOn.copy.chosen && clipOn.copy.after === clipOff.copy.after && !!clipOn.copy.after && clipOn.copy.table === trays, { on: clipOn.copy, off: clipOff.copy });
							check('Own 168: the menu\'s Cut copies the same and clears the cells, as Obsidian\'s does', clipOn.cut.chosen && clipOn.cut.after === clipOff.cut.after && !!clipOn.cut.after && clipOn.cut.table === clipOff.cut.table && clipOn.cut.table !== trays && clipOn.cut.undone, { on: clipOn.cut, off: clipOff.cut });
							check('Own 168: the menu\'s Paste writes the copied cells over Tomato\'s two rows, as Obsidian\'s does', clipOn.paste.chosen && clipOn.paste.table === clipOff.paste.table && clipOn.paste.table !== trays && clipOn.paste.undone, { on: clipOn.paste, off: clipOff.paste });

							// Own 169 (step 3): each Format item on the range, against Obsidian's range: the cells afterwards, and the
							// submenu's checkmarks once it's on, read from a second right-click.
							const formats = {};
							const reopened = async (view, on) => {
								await rightClick(inCell(cellIn(view, on, 1, 2)));
								const format = shapeOf(await openSub('Format'));
								const highlight = shapeOf(await openSub('Highlight'));
								await closeMenus();
								return { format, highlight };
							};
							for (const path of [['Format', 'Bold'], ['Format', 'Italic'], ['Format', 'Strikethrough'], ['Format', 'Highlight', 'Default'], ['Format', 'Highlight', 'Red'], ['Format', 'Code'], ['Format', 'Math'], ['Format', 'Comment']]) {
								const name = path.slice(1).join(' › ');
								formats[name] = { off: await runItem(false, FERN, path, text, (view) => reopened(view, false)), on: await runItem(true, FERN, path, text, (view) => reopened(view, true)) };
							}
							// Clear formatting, on cells formatted first.
							const formattedText = text.replace('| A1   | [[Watering schedule\\|Fern]] |', '| A1   | **[[Watering schedule\\|Fern]]** |');
							formats['Clear formatting'] = { off: await runItem(false, FERN, ['Format', 'Clear formatting'], formattedText), on: await runItem(true, FERN, ['Format', 'Clear formatting'], formattedText) };
							const formatMisses = Object.entries(formats).filter(([, { on, off }]) => !on.chosen || cellsOf(on.table) !== cellsOf(off.table) || on.table === trays || !on.undone).map(([name]) => name);
							const checkMisses = Object.entries(formats).filter(([name, { on, off }]) => on.after && (on.after.format.join() !== off.after?.format.join() || on.after.highlight.join() !== off.after?.highlight.join())).map(([name]) => name);
							const checkedOn = (name, title) => formats[name].on.after?.format.some((line) => line.endsWith(`: ${title} ✓`) || line.endsWith(`: ${title} ✓ ›`));
							check('Own 169: each Format item acts on every cell of the range as on Obsidian\'s range, and Undo takes it back', formatMisses.length === 0 && formattedText !== text, { misses: formatMisses, formats: Object.fromEntries(formatMisses.map((name) => [name, formats[name]])) });
							check('Own 169: once on, each shows its checkmark as on Obsidian\'s range, which shows none for Comment there (it reads the commented code cell as code)', checkMisses.length === 0 && checkedOn('Bold', 'Bold') && checkedOn('Italic', 'Italic') && checkedOn('Code', 'Code') && !checkedOn('Comment', 'Comment') && formats['Highlight › Red'].on.after?.highlight.some((line) => line.endsWith(': Red ✓')), { misses: checkMisses, bold: formats.Bold.on.after, comment: [formats.Comment.on.after?.format, formats.Comment.off.after?.format], red: formats['Highlight › Red'].on.after, redOff: formats['Highlight › Red'].off.after });
							// Own 259 (BMT-200): a format is checked only when every cell with text has it, as Obsidian 1.16 reads a range.
							// With Fern made bold, the range's first cell and Keep damp are bold and Basil isn't: no checkmark, where 1.15
							// read the first cell only. Every cell with text bold, the blank one aside: checked.
							const fernBold = formattedText;
							const checksOf = async (on, body) => {
								const view = await seedTrays(on, body);
								await rangeIn(view, on, FERN.from, FERN.moves, FERN.to);
								const { format } = await reopened(view, on);
								await leave(view);
								return format;
							};
							const allBold = fernBold.replace('| A2   | `Basil`  ', '| A2   | **Basil**');
							const someOn = await checksOf(true, fernBold);
							const someOff = await checksOf(false, fernBold);
							const allOn = await checksOf(true, allBold);
							view = await seedTrays(true, text);
							const ticked = (format) => format.some((line) => /: Bold ✓$/.test(line));
							const obsidianVersion = window.electron.ipcRenderer.sendSync('version');
							check('Own 259: on a range whose first cell is bold and Basil isn\'t, Format › Bold has no checkmark, as on Obsidian 1.16\'s range; with every cell with text bold it has one', fernBold !== text && allBold !== fernBold && !ticked(someOn) && ticked(allOn) && (obsidianVersion.startsWith('1.15') || !ticked(someOff)), { someOn, someOff, allOn, obsidianVersion });

							// Own 170 (step 4): a right-click outside the range, on Tomato, ends it and shows Tomato's menu, as now.
							view = await seedTrays(true, text);
							await rangeIn(view, true, FERN.from, FERN.moves, FERN.to);
							await rightClick(inCell(cellIn(view, true, 3, 1)));
							const outside = { at: where(view), menu: shapeOf(menusShown()[0]), outlined: !!under(view, 'Seed trays').cellElement({ row: 3, column: 1 })?.classList.contains('selectable-tables-cell') };
							await closeMenus();
							await leave(view);
							const titled = (title) => outside.menu.some((line) => line.includes(`: ${title}`));
							check('Own 170: a right-click on Tomato, outside the range, ends it, selects Tomato, and shows its menu: Row, Column, Sort and the freeze items', outside.at === '3,1' && outside.outlined && titled('Row') && titled('Column') && titled('Sort by column (A to Z)') && titled('Freeze rows up to here') && !titled('Clear cells'), outside);
							const putBack = async (view) => {
								if (view.state.doc.toString() === text) return true;
								view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
								await sleep(300);
								return false;
							};
							view = await seedTrays(true, text);
							await selectCell(view, 1, 1);
							await rightClick(inCell(cellIn(view, true, 1, 1)));
							const cellMenu = { at: where(view), titles: titlesOf(menusShown()[0]), shape: shapeOf(menusShown()[0]) };
							await closeMenus();
							cellMenu.after = where(view);
							await leave(view);
							check('Own 257: a right-click on a selected cell shows Cut, Copy, Paste and Format, then Row, Column, the sorts and the freeze items, and the cell stays selected', cellMenu.titles.slice(0, CELL_TOP.length).join() === CELL_TOP.join() && cellMenu.titles.slice(CELL_TOP.length).length > 0 && cellMenu.titles.slice(CELL_TOP.length).every((title) => /freeze/i.test(title)) && cellMenu.at === '1,1' && cellMenu.after === '1,1', cellMenu);
							const FORMAT_COMMANDS = [
								[['Format', 'Bold'], 'editor:toggle-bold'],
								[['Format', 'Italic'], 'editor:toggle-italics'],
								[['Format', 'Strikethrough'], 'editor:toggle-strikethrough'],
								[['Format', 'Highlight', 'Default'], 'editor:toggle-highlight'],
								[['Format', 'Code'], 'editor:toggle-code'],
								[['Format', 'Math'], 'editor:toggle-inline-math'],
								[['Format', 'Comment'], 'editor:toggle-comments'],
							];
							// On Tomato, plain text: Obsidian reads a link wrapped in $ as not math, so Fern's Math would show no checkmark,
							// as Obsidian's own reading has it.
							const cellFormats = {};
							for (const [path, command] of FORMAT_COMMANDS) {
								const name = path.slice(1).join(' › ');
								const out = { command: !!app.commands.commands[command] };
								view = await seedTrays(true, text);
								await selectCell(view, 3, 1);
								await rightClick(inCell(cellIn(view, true, 3, 1)));
								out.chosen = await choose(path);
								await closeMenus();
								await sleep(300);
								out.menu = tableText(view, 'Seed trays');
								out.at = where(view);
								await rightClick(inCell(cellIn(view, true, 3, 1)));
								const format = await openSub('Format');
								out.checked = path.length > 2 ? shapeOf(await openSub(path[1])).some((line) => line.endsWith(`: ${path[2]} ✓`)) : shapeOf(format).some((line) => line.endsWith(`: ${path[1]} ✓`));
								await closeMenus();
								await undo();
								out.undone = await putBack(view);
								await leave(view);
								view = await seedTrays(true, text);
								await selectCell(view, 3, 1);
								app.commands.executeCommandById(command);
								await sleep(400);
								out.key = tableText(view, 'Seed trays');
								await putBack(view);
								await leave(view);
								cellFormats[name] = out;
							}
							const cellMisses = Object.entries(cellFormats).filter(([, out]) => !out.command || !out.chosen || out.menu !== out.key || out.menu === trays || out.at !== '3,1' || !out.checked || !out.undone).map(([name]) => name);
							check('Own 257: each Format item on Tomato, selected, writes what its command writes, the cell still selected, shows its checkmark once on, and Undo takes it back', cellMisses.length === 0, Object.fromEntries(cellMisses.map((name) => [name, cellFormats[name]])));
							// Copy on Fern, then Paste on Tomato; then Cut on Fern.
							const cellClip = {};
							board?.clear();
							view = await seedTrays(true, text);
							await selectCell(view, 1, 1);
							await rightClick(inCell(cellIn(view, true, 1, 1)));
							cellClip.copied = await choose(['Copy']);
							await closeMenus();
							cellClip.board = board?.readText() ?? null;
							await selectCell(view, 3, 1);
							await rightClick(inCell(cellIn(view, true, 3, 1)));
							cellClip.pasted = await choose(['Paste']);
							await closeMenus();
							await sleep(300);
							cellClip.tomato = tableText(view, 'Seed trays').split('\n')[4] ?? '';
							await undo();
							cellClip.pasteUndone = await putBack(view);
							await selectCell(view, 1, 1);
							await rightClick(inCell(cellIn(view, true, 1, 1)));
							cellClip.cut = await choose(['Cut']);
							await closeMenus();
							await sleep(300);
							cellClip.fern = tableText(view, 'Seed trays').split('\n')[2] ?? '';
							await undo();
							cellClip.cutUndone = await putBack(view);
							await leave(view);
							check('Own 257: a selected cell\'s Copy, then Paste on Tomato, writes Fern there, and its Cut empties Fern; Undo takes each back', !!board && cellClip.copied && cellClip.pasted && cellClip.cut && /Fern/.test(cellClip.board ?? '') && /^\| B1 +\| \[\[Watering schedule\\\|Fern\]\]/.test(cellClip.tomato) && /^\| A1 +\| +\|/.test(cellClip.fern) && cellClip.pasteUndone && cellClip.cutUndone, cellClip);
						});

						// Own 264 (BMT-211): on a link, Copy shows once, the plugin's, which copies the cell and not the link's words: on
						// Fern's link, selected, and inside a range from A1 to it, which stays.
						await part(async () => {
							const linkCopy = {};
							const fernLink = (view) => under(view, 'Seed trays').cellElement({ row: 1, column: 1 })?.querySelector('a.internal-link');
							view = await seedTrays(true, text);
							board?.clear();
							await rightClick(centre(fernLink(view)));
							linkCopy.cell = { at: where(view), titles: titlesOf(menusShown()[0]) };
							linkCopy.chosen = await choose(['Copy']);
							await closeMenus();
							linkCopy.board = board?.readText() ?? null;
							await leave(view);
							// The same with Fern's cell selected first: a press on a link would give the link the keyboard.
							view = await seedTrays(true, text);
							board?.clear();
							await selectCell(view, 1, 1);
							await rightClick(centre(fernLink(view)));
							linkCopy.selected = { at: where(view), titles: titlesOf(menusShown()[0]) };
							await choose(['Copy']);
							await closeMenus();
							linkCopy.selected.board = board?.readText() ?? null;
							await leave(view);
							view = await seedTrays(true, text);
							await click(inCell(under(view, 'Seed trays').cellElement({ row: 1, column: 0 })));
							await key('ArrowRight', shift);
							linkCopy.rangeBefore = where(view);
							await rightClick(centre(fernLink(view)));
							linkCopy.range = { at: where(view), titles: titlesOf(menusShown()[0]) };
							await closeMenus();
							await leave(view);
							const copiesIn = ({ titles }) => titles.filter((title) => title === 'Copy').length;
							const linkItems = ({ titles }) => titles.includes('Open in new tab') && titles.includes('Rename...');
							check('Own 264: a right-click on Fern\'s link shows Copy once, with the link\'s own items, and Copy puts the cell\'s Markdown on the clipboard', !!board && linkCopy.cell.at === '1,1' && copiesIn(linkCopy.cell) === 1 && linkItems(linkCopy.cell) && linkCopy.chosen && linkCopy.board.includes('[[Watering schedule'), linkCopy);
							check('Own 264: with Fern\'s cell selected first, a right-click on its link keeps it selected, and Copy puts the same on the clipboard', linkCopy.selected.at === '1,1' && copiesIn(linkCopy.selected) === 1 && linkCopy.selected.board === linkCopy.board, linkCopy);
							check('Own 264: a right-click on a link inside a range shows Copy once, with the link\'s own items, and the range stays', linkCopy.rangeBefore === '1,1 from 1,0' && linkCopy.range.at === linkCopy.rangeBefore && copiesIn(linkCopy.range) === 1 && linkItems(linkCopy.range) && linkCopy.range.titles.includes('Clear cells'), linkCopy);

							// With Freeze tables on, a frozen cell's menu has the same items, and the cell stays selected (BMT-202).
							const tab = app.setting.pluginTabs.find((each) => each.id === 'selectable-tables');
							const freezeBefore = ['freezeTables', 'freezeRows', 'freezeColumns'].map((key) => [key, tab?.getControlValue?.(key)]);
							for (const [key, value] of [['freezeRows', '1'], ['freezeColumns', '1'], ['freezeTables', true]]) await tab?.setControlValue?.(key, value);
							await sleep(400);
							view = await open('Two report tables');
							await sleep(300);
							await leave(view);
							const frozenCell = () => models(view)[0]?.cellElement({ row: 2, column: 0 });
							await click(inCell(frozenCell()));
							await sleep(200);
							await rightClick(inCell(frozenCell()));
							const frozenMenu = { frozen: `${models(view)[0]?.pins.frozen.rows} ${models(view)[0]?.pins.frozen.columns}`, at: where(view), titles: titlesOf(menusShown()[0]) };
							await closeMenus();
							frozenMenu.after = where(view);
							await leave(view);
							for (const [key, value] of freezeBefore) await tab?.setControlValue?.(key, value);
							await sleep(400);
							check('Own 257: with Freeze tables on, a frozen cell\'s menu has the same items, and the cell stays selected', !!tab && frozenMenu.frozen === '1 1' && frozenMenu.titles.slice(0, CELL_TOP.length).join() === CELL_TOP.join() && frozenMenu.at === '2,0' && frozenMenu.after === '2,0', frozenMenu);
						});

						// Own 171 (step 5): Two report tables' grips. A click on Basil's row grip selects the row, with no menu, and
						// Backspace deletes it; a click on Room's column grip selects the column, and Escape leaves its header; Cactus's
						// grip dragged above Fern selects its row from the press, through the drag, and after; a click elsewhere ends it.
						await part(async () => {
							view = await open('Two report tables');
							await sleep(300);
							await leave(view);
							const reportText = view.state.doc.toString();
							const first = () => models(view)[0];
							const gripOf = (kind, index) => (kind === 'row' ? first().cellElement({ row: index, column: 0 }) : first().cellElement({ row: 0, column: index }))?.querySelector(`:scope > .table-${kind === 'row' ? 'row' : 'col'}-drag-handle`) ?? null;
							const grips = {};
							let at = centre(await rowGripOf(first(), 2));
							await click(at);
							grips.basil = { at: where(view), menus: menusShown().length };
							await key('Backspace');
							grips.basil.gone = !view.state.doc.toString().includes('| Basil') && view.state.doc.toString() !== reportText;
							await undo();
							grips.basil.back = view.state.doc.toString() === reportText;
							await leave(view);
							const rows = first().grid.rows;
							at = centre(gripOf('column', 1));
							await click(at);
							grips.room = { at: where(view), menus: menusShown().length };
							await key('Escape');
							grips.room.escaped = where(view);
							await leave(view);
							const cactus = centre(await rowGripOf(first(), 3));
							await press(cactus);
							grips.cactus = { pressed: where(view) };
							const fern = first().cellElement({ row: 1, column: 0 }).getBoundingClientRect();
							const onto = { x: cactus.x, y: fern.top + fern.height / 2 };
							await glide(cactus, onto);
							grips.cactus.during = where(view);
							await release(onto);
							grips.cactus.after = where(view);
							grips.cactus.moved = /\| Cactus[^\n]*\n\| Fern/.test(view.state.doc.toString());
							await click(inCell(first().cellElement({ row: 3, column: 1 })));
							grips.cactus.elsewhere = where(view);
							await undo();
							grips.cactus.back = view.state.doc.toString() === reportText;
							await leave(view);
							check('Own 171: a click on Basil\'s row grip selects its row as a range and shows no menu, and Backspace deletes the row; Undo brings it back', grips.basil.at === '2,0 from 2,2' && grips.basil.menus === 0 && grips.basil.gone && grips.basil.back, grips.basil);
							check('Own 171: a click on Room\'s column grip selects the column as a range, and Escape leaves its header cell selected', grips.room.at === `0,1 from ${rows - 1},1` && grips.room.menus === 0 && grips.room.escaped === '0,1', grips.room);
							check('Own 171: Cactus\'s grip dragged above Fern selects its row from the press and through the drag, lands there still selected, and a click elsewhere ends it', grips.cactus.pressed === '3,0 from 3,2' && grips.cactus.during === '3,0 from 3,2' && grips.cactus.moved && grips.cactus.after === '1,0 from 1,2' && grips.cactus.elsewhere === '3,1' && grips.cactus.back, grips.cactus);
						});

						// Own 172 (step 6): in Table 2000 by 12, a click on row 3's grip, then Delete, timed from the key to the new text;
						// a right-click on a row's grip and on a column's still shows its menu; on a phone, a tap on a grip still does.
						await part(async () => {
							view = await open('Table 2000 by 12');
							await sleep(1500);
							await leave(view);
							const bigText = view.state.doc.toString();
							const big = () => models(view)[0];
							// Escape on a long selected table scrolls to its end, so the table's top is brought back before each press.
							// A margin above it, so the header's column grips, which sit above the header, are in the pane.
							const toTop = async () => {
								big().scrollSideways(-big().sideways().scroll);
								view.dispatch({ effects: view.constructor.scrollIntoView(big().from, { y: 'start', yMargin: 80 }) });
								await sleep(500);
								await frames(3);
							};
							await toTop();
							const bigGrip = (kind, index) => (kind === 'row' ? big().cellElement({ row: index, column: 0 }) : big().cellElement({ row: 0, column: index }))?.querySelector(`:scope > .table-${kind === 'row' ? 'row' : 'col'}-drag-handle`) ?? null;
							const far = {};
							await click(centre(await rowGripOf(big(), 3)));
							far.at = where(view);
							// Row 3's line: the header, the delimiter, then rows 1, 2 and 3.
							const rowLine = view.state.doc.lineAt(big().from).number + 4;
							const rowThree = view.state.doc.line(rowLine).text;
							const linesBefore = view.state.doc.lines;
							let changedAt = null;
							const update = view.update;
							view.update = function (transactions) {
								const result = update.call(this, transactions);
								if (changedAt === null && transactions.some((tr) => tr.docChanged)) changedAt = performance.now();
								return result;
							};
							const started = performance.now();
							await key('Delete', { wait: 0 });
							for (let i = 0; i < 50 && changedAt === null; i++) await sleep(20);
							delete view.update;
							far.ms = changedAt === null ? null : Math.round(changedAt - started);
							far.gone = view.state.doc.lines === linesBefore - 1 && view.state.doc.line(rowLine).text !== rowThree;
							await undo();
							far.back = view.state.doc.toString() === bigText;
							await leave(view);
							for (const [kind, index] of [['row', 5], ['column', 2]]) {
								await toTop();
								const grip = kind === 'row' ? await rowGripOf(big(), index) : bigGrip(kind, index);
								if (!grip) continue;
								await rightClick(centre(grip));
								far[`${kind} menu`] = shapeOf(menusShown()[0]).length;
								far[`${kind} at`] = where(view);
								far[`${kind} rows`] = big().grid.rows;
								await closeMenus();
								await leave(view);
							}
							const body = document.body;
							const wasMobile = body.classList.contains('is-mobile');
							try {
								body.classList.add('is-mobile');
								await cdp.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
								await sleep(300);
								await toTop();
								await click(inCell(big().cellElement({ row: 4, column: 0 })));
								await sleep(300);
								const grip = bigGrip('row', 4);
								if (grip) {
									await cdp.sendCommand('Input.synthesizeTapGesture', { ...round(centre(grip)), gestureSourceType: 'touch' });
									await sleep(600);
									far.tap = { menu: shapeOf(menusShown()[0]).length, at: where(view) };
								}
								await closeMenus();
							} finally {
								await cdp.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: false });
								if (!wasMobile) body.classList.remove('is-mobile');
								await leave(view);
							}
							results.push({ name: 'Own 172 a click on row 3\'s grip, then Delete, in Table 2000 by 12 (ms)', ok: true, detail: far.ms });
							check('Own 172: in Table 2000 by 12, a click on row 3\'s grip selects the row, and Delete deletes it in under 100 ms; Undo brings it back', far.at === '3,0 from 3,11' && far.gone && far.ms !== null && far.ms < 100 && far.back, far);
							check('Own 172: a right-click on a row\'s grip and on a column\'s still shows its menu, and on a phone a tap on a grip does too', far['row menu'] >= 5 && far['column menu'] >= 8 && far.tap?.menu >= 5, far);
							check('Own 172: a right-click on a grip selects its row or column as a range first, as a click does', far['row at'] === '5,0 from 5,11' && far['column at'] === `0,2 from ${far['column rows'] - 1},2`, far);
						});

						// Own 173: past row 300 of Frozen table 2000 by 12, where the one header pins, Column 2 centered by a
						// change to the delimiter row alone, as Align or a second pane writes it: the copy draws it, and so do the rows.
						await part(async () => {
							view = await open('Frozen table 2000 by 12');
							await sleep(1500);
							await leave(view);
							const frozenText = view.state.doc.toString();
							const frozen = () => models(view)[0];
							const firstLine = view.state.doc.lineAt(frozen().from).number;
							const pinAt = () => view.scrollDOM.getBoundingClientRect().top + view.scrollDOM.clientTop + (parseFloat(getComputedStyle(view.dom).getPropertyValue('--selectable-tables-band')) || 0);
							const copyCell = (column) => {
								return frozen().pins.headDom?.querySelector('.selectable-tables-copy-table table')?.rows[0]?.cells[column] ?? null;
							};
							const deepRow = view.state.doc.line(firstLine + 2 + 320);
							view.dispatch({ effects: view.constructor.scrollIntoView(deepRow.from, { y: 'start' }) });
							await sleep(500);
							await frames(4);
							const copied = { before: copyCell(2) && getComputedStyle(copyCell(2)).textAlign };
							const delimiter = view.state.doc.line(firstLine + 1);
							const cells = delimiter.text.split('|');
							cells[3] = cells[3].replace(/^ ?-/, ':').replace(/- ?$/, ':');
							view.dispatch({ changes: { from: delimiter.from, to: delimiter.to, insert: cells.join('|') } });
							await sleep(600);
							await frames(4);
							const bodyCell = frozen().cellElement({ row: 321, column: 2 });
							Object.assign(copied, { delimiter: view.state.doc.line(firstLine + 1).text.slice(0, 60), copy: copyCell(2) && getComputedStyle(copyCell(2)).textAlign, body: bodyCell && getComputedStyle(bodyCell).textAlign });
							view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: frozenText } });
							await sleep(400);
							await leave(view);
							check('Own 173: a column centered deep in Frozen table 2000 by 12 is drawn centered in the pinned copy of its header and in its rows', !!copied.before && copied.before !== 'center' && copied.copy === 'center' && copied.body === 'center', copied);
						});

						await part(async () => {
							view = await open('Cell moves');
							await sleep(300);
							check('Own 174: nothing crashed, and the drawing matches the text', crashed(view) === 0 && rowsRight(view).length === 0, { crashed: crashed(view), rows: rowsRight(view).slice(0, 5) });
						});
					} finally {
						if (hadNative) config.nativeMenus = nativeBefore;
						else delete config.nativeMenus;
						app.updateUseNativeMenu();
						if (board && boardBefore) {
							board.clear();
							const data = {};
							if (boardBefore.text) data.text = boardBefore.text;
							if (boardBefore.html) data.html = boardBefore.html;
							if (boardBefore.rtf) data.rtf = boardBefore.rtf;
							if (boardBefore.image && !boardBefore.image.isEmpty()) data.image = boardBefore.image;
							if (Object.keys(data).length) board.write(data);
						}
						view = await open('Watering schedule');
						await sleep(300);
						for (const name of touched) {
							const file = app.vault.getAbstractFileByPath(`${name}.md`);
							if ((await app.vault.read(file)) !== onDiskBefore[name]) await app.vault.modify(file, onDiskBefore[name]);
						}
						preview.setClickSelects(false);
						preview.use(false);
						await sleep(300);
					}
				}
				if ((!window.__checkCellsOnly || window.__checkTypingOnly) && !window.__checkEditsOnly && !window.__checkDragsOnly && !window.__checkShadesOnly && !window.__checkRangesOnly && !window.__checkCellDragsOnly && !window.__checkCellEditsOnly && !window.__checkFormattingOnly && !window.__checkClicksOnly && !window.__checkRangeMenusOnly) {
					// --- Typing on a selected cell of the plugin's table (STA-13): it replaces the cell's text, as a spreadsheet does.
					// The cell opens emptied inside the key's own event and the key types there, a dead key's and an input method's
					// composition included, and one Undo puts the old text back. A table selected whole still types below it. Real
					// presses and keys through the window's debugger, a simulated composition always finished with Input.insertText.
					// Run alone with window.__checkCellsOnly and __checkTypingOnly both true.
					preview.use(true);
					preview.setClickSelects(true);
					await sleep(400);
					const touched = ['Two report tables', 'Frozen tables', 'Table 2000 by 12', 'Frozen table 2000 by 12'];
					const onDiskBefore = {};
					for (const name of touched) onDiskBefore[name] = await app.vault.read(app.vault.getAbstractFileByPath(`${name}.md`));
					const plugin = app.plugins.plugins['selectable-tables'];
					const round = (p) => ({ x: Math.round(p.x), y: Math.round(p.y) });
					const mouse = (type, p, o = {}) => cdp.sendCommand('Input.dispatchMouseEvent', { type, ...round(p), button: type === 'mouseMoved' && !o.held ? 'none' : 'left', buttons: type === 'mouseReleased' || (type === 'mouseMoved' && !o.held) ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1, modifiers: 0 });
					const press = async (p) => {
						await mouse('mouseMoved', p);
						await mouse('mousePressed', p);
						await frames(2);
					};
					const release = async (p) => {
						await mouse('mouseReleased', p);
						await sleep(350);
						await frames(2);
					};
					const click = async (p) => {
						await press(p);
						await release(p);
					};
					const glide = async (from, to, steps = 6) => {
						for (let i = 1; i <= steps; i++) {
							await mouse('mouseMoved', { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }, { held: true });
							await frames(1);
						}
						await frames(2);
					};
					const codes = { Escape: 27, Enter: 13 };
					const key = async (name, { meta } = {}) => {
						const event = { key: name, code: name.length === 1 ? `Key${name.toUpperCase()}` : name, windowsVirtualKeyCode: codes[name] ?? name.toUpperCase().charCodeAt(0), modifiers: meta ? 4 : 0, unmodifiedText: macChar(name), text: '' };
						await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'rawKeyDown' });
						await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
						await sleep(250);
					};
					const where = (view) => {
						const cells = preview.cells(view) ?? {};
						return `${cells.selected ? `${cells.selected.row},${cells.selected.column}` : '-'}${cells.anchor ? ` from ${cells.anchor.row},${cells.anchor.column}` : ''}`;
					};
					const opened = (view) => {
						const open = preview.openCell(view);
						return open ? `${open.cell.row},${open.cell.column}` : null;
					};
					// The open cell's text, the note's text of that cell, its caret, and whether it has the keyboard, and whether either
					// editor is still composing.
					const state = (view) => {
						const open = preview.openCell(view);
						const editor = open?.view;
						return { at: where(view), open: opened(view), cell: editor?.state.doc.toString() ?? null, note: open?.texts().source ?? null, caret: editor?.state.selection.main.head ?? null, focused: !!editor?.hasFocus, composing: view.composing || view.compositionStarted || !!editor?.composing };
					};
					const centreOf = async (el) => {
						let last = null;
						for (let i = 0; i < 20; i++) {
							const r = el.getBoundingClientRect();
							const p = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
							if (last && Math.abs(last.x - p.x) < 0.5 && Math.abs(last.y - p.y) < 0.5) return p;
							last = p;
							await frames(2);
						}
						return last;
					};
					const cellMiddle = async (model, row, column) => {
						const el = model.cellElement({ row, column });
						return el ? centreOf(el) : null;
					};
					const tableAt = (view, heading, nth = 0) => {
						const start = heading ? view.state.doc.toString().indexOf(`## ${heading}`) : 0;
						return models(view).filter((model) => model.from > start)[nth];
					};
					const scrollToTable = async (view, model, offset = 0) => {
						for (let i = 0; i < 2; i++) {
							view.scrollDOM.scrollTop = view.lineBlockAt(model.from).top + offset;
							await sleep(400);
							await frames(3);
						}
					};
					const leaveAll = async (view) => {
						for (let i = 0; i < 3; i++) await key('Escape');
						view.dispatch({ selection: { anchor: 0 } });
						await sleep(150);
					};
					// The note as it was, with the caret out of the table first: on a selected table the edit guard stops a write.
					const putBack = async (view, text) => {
						await leaveAll(view);
						if (view.state.doc.toString() !== text) view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
						await sleep(300);
					};
					const lineOf = (view, start) => view.state.doc.toString().split('\n').find((line) => line.startsWith(start)) ?? null;
					let view;
					try {

						// Read by more than one part, each of which sets its own.
						let big;
						const bigText = notesAtStart.get('Table 2000 by 12.md');
						// Own 175 (step 1): a click on Basil and Mint typed: the cell opens reading Mint, the caret after it. Escape
						// selects it, and one Cmd+Z puts Basil back, selected.
						await part(async () => {
							view = await open('Two report tables');
							await sleep(300);
							let model = tableAt(view, null);
							const text = view.state.doc.toString();
							await leaveAll(view);
							await click(await cellMiddle(model, 2, 0));
							const mint = { before: where(view) };
							await realType('Mint');
							await sleep(200);
							Object.assign(mint, state(view), { row: lineOf(view, '| Mint ') });
							await key('Escape');
							mint.escaped = { at: where(view), open: opened(view) };
							await key('z', { meta: true });
							await sleep(300);
							mint.undone = { same: view.state.doc.toString() === text, at: where(view), open: opened(view) };
							check('Own 175: a click on Basil, then Mint typed: the cell opens reading Mint, with the caret after it and the keyboard, and the note\'s row reads Mint', mint.before === '2,0' && mint.open === '2,0' && mint.cell === 'Mint' && mint.note === 'Mint' && mint.caret === 4 && mint.focused && mint.row === '| Mint   | Balcony | Needs sun                 |', mint);
							check('Own 175: Escape selects Mint, not open, and one Cmd+Z puts Basil back, selected', mint.escaped.at === '2,0' && !mint.escaped.open && mint.undone.same && mint.undone.at === '2,0' && !mint.undone.open, mint);
							await putBack(view, text);

							// Own 176 (step 2): an accent key's or an input method's first key on a selected cell opens it emptied and is lost:
							// moved during that key, macOS drops the accent half made, and the cell's editor goes on composing, so Escape stops
							// working (Brian's hand check, 11/25). The cell takes the keyboard once the key is up, and an accent or a
							// composition in it then works, and so does Escape.
							await click(await cellMiddle(model, 3, 0));
							await realCompose({ key: 'Dead', code: 'KeyE', altKey: true }, ['´'], 'é');
							await sleep(300);
							const accent = state(view);
							await realCompose({ key: 'Dead', code: 'KeyE', altKey: true }, ['´'], 'é');
							await sleep(200);
							accent.then = state(view);
							await key('Escape');
							accent.escaped = { at: where(view), open: opened(view), note: lineOf(view, '| é ') !== null };
							await putBack(view, text);
							model = tableAt(view, null);
							await click(await cellMiddle(model, 1, 0));
							await realCompose({ key: 'n', code: 'KeyN' }, ['n', 'に', 'にh', 'にほ', 'にほn', 'にほん', '日本'], '日本');
							await sleep(300);
							const japanese = state(view);
							await realCompose({ key: 'n', code: 'KeyN' }, ['n', 'に', 'にh', 'にほ', 'にほn', 'にほん', '日本'], '日本');
							await realType('x');
							japanese.then = state(view);
							await key('Escape');
							japanese.escaped = { at: where(view), open: opened(view) };
							japanese.table = view.state.doc.toString().slice(model.from, model.to).split('\n').length;
							await putBack(view, text);
							check('Own 176: Option+E on Cactus opens it emptied, the accent lost, with the keyboard and no composition left', accent.open === '3,0' && accent.cell === '' && accent.focused && !accent.composing, accent);
							check('Own 176: Option+E then E in the open cell gives é, and Escape closes it, selected', accent.then.cell === 'é' && accent.then.note === 'é' && !accent.then.composing && accent.escaped.at === '3,0' && !accent.escaped.open && accent.escaped.note, accent);
							check('Own 176: Japanese input\'s first key on Fern opens it emptied, with the keyboard and no composition left; composing 日本 in it then works, the next key types after it, and Escape closes it', japanese.open === '1,0' && japanese.cell === '' && japanese.focused && !japanese.composing && japanese.then.cell === '日本x' && !japanese.then.composing && japanese.escaped.at === '1,0' && !japanese.escaped.open && japanese.table === 5, japanese);

							// Own 177 (step 3): [[Wat typed on Office starts a link, with its suggestions; Enter puts the link alone in the cell.
							model = tableAt(view, null);
							await click(await cellMiddle(model, 3, 1));
							await realType('[[Wat');
							await sleep(400);
							const link = { suggesting: app.workspace.editorSuggest?.isShowingSuggestion?.() ?? null, typed: preview.openCell(view)?.view.state.doc.toString() ?? null };
							await key('Enter');
							await sleep(300);
							Object.assign(link, state(view));
							await putBack(view, text);
							check('Own 177: [[Wat typed on Office starts a link with its suggestions, and Enter leaves the link alone in the cell, with no Office', link.suggesting === true && link.typed?.startsWith('[[Wat') && link.note === '[[Watering schedule]]', link);

							// Own 178 (step 4): Enter on Balcony opens it with the caret after its text, as before, and typing adds to it.
							model = tableAt(view, null);
							await click(await cellMiddle(model, 2, 1));
							await key('Enter');
							const entered = state(view);
							await realType(' east');
							entered.then = state(view);
							await putBack(view, text);
							check('Own 178: Enter on Balcony opens it with the caret after Balcony, and typing east adds to it', entered.open === '2,1' && entered.caret === 7 && entered.cell === 'Balcony' && entered.then.cell === 'Balcony east' && entered.then.note === 'Balcony east', entered);

							// Own 179 (step 5): text with no keydown, as the emoji picker sends it, replaces Kitchen.
							model = tableAt(view, null);
							await click(await cellMiddle(model, 1, 1));
							await cdp.sendCommand('Input.insertText', { text: '🌵' });
							await sleep(300);
							const emoji = state(view);
							await putBack(view, text);
							check('Own 179: text with no keydown, as the emoji picker sends it, replaces Kitchen and opens it', emoji.open === '1,1' && emoji.cell === '🌵' && emoji.note === '🌵' && emoji.focused, emoji);

							// Own 181 (step 7): a range from Fern to Office, then Z: Office, the cell moved to last, reads Z, and the range ends.
							model = tableAt(view, null);
							const fern = await cellMiddle(model, 1, 0);
							const office = await cellMiddle(model, 3, 1);
							await press(fern);
							await glide(fern, office);
							await release(office);
							const range = { dragged: where(view) };
							await realType('Z');
							await sleep(200);
							Object.assign(range, state(view), { ranged: model.boxes.filter((box) => box.isConnected).reduce((n, box) => n + box.querySelectorAll('td.is-selected, th.is-selected').length, 0), fern: lineOf(view, '| Fern ') !== null });
							await putBack(view, text);
							check('Own 181: typing Z on a range from Fern to Office replaces Office, the cell moved to last, and ends the range', range.dragged === '3,1 from 1,0' && range.open === '3,1' && range.cell === 'Z' && range.note === 'Z' && range.ranged === 0 && range.fern, range);

							// Own 182 (step 8): the second table selected whole by a press beside its cells: x starts a paragraph below it.
							// With a click opening a cell, Mon opened by a click, then Escape, then Wed typed: Mon reads Wed.
							const days = tableAt(view, null, 1);
							const daysTable = days.boxes[0].querySelector('table').getBoundingClientRect();
							// Beside its cells, on the box around them, where nothing else is: a cell, a + button or a handle would take the
							// click. Under Baseline the table fills the line and its + buttons fill the box's side and bottom, so 30 px past
							// it is the note's margin, where a click reaches no table (BMT-193): then it's the box's corner above the button.
							const daysBox = days.boxes[0].getBoundingClientRect();
							const onBox = (p) => {
								const hit = document.elementFromPoint(p.x, p.y);
								return !!hit && days.boxes[0].contains(hit) && !hit.closest('td, th, .table-col-btn, .table-row-btn, .table-col-drag-handle, .table-row-drag-handle');
							};
							const beside = [{ x: daysTable.right + 30, y: daysTable.top + daysTable.height / 2 }, { x: daysBox.right - 4, y: daysBox.top + 4 }].find(onBox) ?? { x: daysTable.right + 30, y: daysTable.top + daysTable.height / 2 };
							await click(beside);
							const whole = { selected: view.state.selection.main.from === days.from && view.state.selection.main.to === days.to, at: where(view) };
							await realType('x');
							await sleep(200);
							const after = view.state.doc.toString();
							whole.below = after.slice(0, days.to) === text.slice(0, days.to) && after.slice(days.to).startsWith('\n\nx\n');
							whole.open = opened(view);
							await putBack(view, text);
							check('Own 182: on the second table selected whole, x starts a paragraph below it, as before', whole.selected && whole.at === '-' && whole.below && !whole.open, whole);
							preview.setClickSelects(false);
							app.workspace.updateOptions();
							await sleep(200);
							model = tableAt(view, null, 1);
							await click(await cellMiddle(model, 1, 0));
							const off = { clicked: opened(view) };
							await key('Escape');
							off.escaped = { at: where(view), open: opened(view) };
							await realType('Wed');
							await sleep(200);
							Object.assign(off, state(view));
							await putBack(view, text);
							preview.setClickSelects(true);
							app.workspace.updateOptions();
							await sleep(200);
							off.back = { setting: preview.clickSelects() };
							check('Own 182: with a click opening a cell, Mon opened by a click, Escape, then Wed typed: Mon reads Wed', off.clicked === '1,0' && off.escaped.at === '1,0' && !off.escaped.open && off.open === '1,0' && off.cell === 'Wed' && off.note === 'Wed', off);
							check('Own 182: a click selects a cell again', off.back.setting === true, off.back);
						});

						// Own 180 (step 6): in Plants, Kind typed on the header cell Name keeps the freeze mark, and the rows still pin.
						await part(async () => {
							view = await open('Frozen tables');
							await sleep(500);
							const frozenText = view.state.doc.toString();
							let plants = tableAt(view, 'Plants');
							await scrollToTable(view, plants, -60);
							await leaveAll(view);
							await scrollToTable(view, plants, -60);
							const pinnedBefore = plants.pins.room.rows;
							await click(await cellMiddle(plants, 0, 0));
							const kind = { before: where(view) };
							await realType('Kind');
							await sleep(200);
							Object.assign(kind, state(view));
							await leaveAll(view);
							plants = tableAt(view, 'Plants');
							await scrollToTable(view, plants, 300);
							kind.header = view.state.doc.lineAt(plants.from).text.split('|')[1]?.trim();
							kind.pinned = [pinnedBefore, plants.pins.room.rows];
							await putBack(view, frozenText);
							check('Own 180: Kind typed on the Plants header cell Name keeps the freeze mark before it, and the header and Plant 1 still pin', kind.before === '0,0' && kind.open === '0,0' && kind.note === `${freezeMark(2, 1)} Kind` && kind.header === `${freezeMark(2, 1)} Kind` && kind.pinned[0] > 0 && kind.pinned[1] === kind.pinned[0], kind);
						});

						// Deep in Frozen table 2000 by 12, x typed on a cell of the second pinned row opens it where it's pinned, reading x,
						// and the rows on screen stay where they were.
						await part(async () => {
							view = await open('Frozen table 2000 by 12');
							await sleep(1500);
							const bigFrozenText = view.state.doc.toString();
							const deep = models(view)[0];
							await leaveAll(view);
							await scrollToTable(view, deep, 16000);
							const area = deep.dragArea(400);
							const columns = deep.columnLayout();
							const x = columns ? columns.left + (columns.columns[2].start + columns.columns[2].end) / 2 : null;
							let rowOne = null;
							if (area?.rows && x !== null) {
								const ys = [];
								for (let y = area.rows.top + 1; y < area.rows.bottom; y += 2) if (deep.cellAtPoint(x, y)?.row === 1) ys.push(y);
								if (ys.length) rowOne = { x, y: ys[Math.floor(ys.length / 2)] };
							}
							const pinnedCell = { found: !!rowOne };
							if (rowOne) {
								await click(rowOne);
								pinnedCell.selected = where(view);
								const paneMiddle = view.scrollDOM.getBoundingClientRect().top + view.scrollDOM.clientHeight * 0.7;
								const watched = document.elementFromPoint(x, paneMiddle)?.closest('tr');
								const watchedTop = watched?.getBoundingClientRect().top;
								const top = view.scrollDOM.scrollTop;
								await realType('x');
								await sleep(300);
								await frames(3);
								Object.assign(pinnedCell, state(view));
								const r = preview.openCell(view)?.view.dom.getBoundingClientRect();
								pinnedCell.there = !!r && r.top >= area.rows.top - 4 && r.top <= area.rows.bottom;
								pinnedCell.moved = view.scrollDOM.scrollTop - top;
								pinnedCell.rowMoved = watched?.isConnected ? watched.getBoundingClientRect().top - watchedTop : null;
							}
							await putBack(view, bigFrozenText);
							check('Own 180: deep in Frozen table 2000 by 12, x typed on a cell of the second pinned row opens it where it\'s pinned, reading x, and the note doesn\'t move', pinnedCell.selected === '1,2' && pinnedCell.open === '1,2' && pinnedCell.cell === 'x' && pinnedCell.focused && pinnedCell.there && Math.abs(pinnedCell.moved) < 2 && pinnedCell.rowMoved !== null && Math.abs(pinnedCell.rowMoved) < 2, pinnedCell);
						});

						// Own 183: far from the selected cell, a key opens it emptied, and nothing is typed over the table or composed in the
						// note; an input method's first key there likewise. CodeMirror can keep the cell's block in the page a while, and
						// draws it again as the cell opens, which takes the keyboard from its editor in that same task: the key is lost
						// then, and the cell takes the keyboard back once its block is drawn (`drawn` says which it was).
						await part(async () => {
							view = await open('Table 2000 by 12');
							await sleep(1500);
							big = models(view)[0];
							await leaveAll(view);
							const header = view.state.doc.lineAt(big.from).number;
							const farAway = async () => {
								view.dispatch({ effects: view.constructor.scrollIntoView(view.state.doc.line(header + 2 + 249).from, { y: 'center' }) });
								await sleep(500);
								await frames(3);
								big = models(view)[0];
								const at = await cellMiddle(big, 250, 2);
								if (at) await click(at);
								const selected = where(view);
								view.scrollDOM.scrollTop += 60000;
								await sleep(600);
								await frames(4);
								return { selected, drawn: !!big.cellElement({ row: 250, column: 2 })?.isConnected };
							};
							const rowText = (doc) => doc.split('\n')[header + 250];
							const outside = (doc) => {
								const lines = doc.split('\n');
								lines.splice(header + 250, 1);
								return lines.join('\n');
							};
							const far = { key: await farAway() };
							await realType('q');
							await sleep(800);
							await frames(3);
							Object.assign(far.key, state(view), { rest: outside(view.state.doc.toString()) === outside(bigText), row: rowText(view.state.doc.toString()) });
							await putBack(view, bigText);
							far.compose = await farAway();
							await realCompose({ key: 'k', code: 'KeyK' }, ['k'], 'か');
							await sleep(800);
							await frames(3);
							Object.assign(far.compose, state(view), { rest: outside(view.state.doc.toString()) === outside(bigText) });
							await realType('z');
							far.compose.then = preview.openCell(view)?.view.state.doc.toString() ?? null;
							await putBack(view, bigText);
							check('Own 183: far from the selected cell, a key opens the cell emptied, the key in it or lost, with the keyboard, and nothing else in the note changes', far.key.selected === '250,2' && far.key.open === '250,2' && (far.key.cell === '' || far.key.cell === 'q') && far.key.focused && far.key.rest && !far.key.composing, far.key);
							check('Own 183: an input method\'s first key there composes nothing in the note, and the cell then takes typing', far.compose.selected === '250,2' && far.compose.open === '250,2' && !far.compose.composing && far.compose.rest && typeof far.compose.then === 'string' && far.compose.then.endsWith('z'), far.compose);
						});

						// Own 184: a key on a selected cell of Table 2000 by 12 against Enter there: each key's round trip through the
						// window's debugger, and the handlers' own work, from the keydown's capture on the window to its end there, and for
						// the typed key on to its input's end.
						await part(async () => {
							view = await open('Table 2000 by 12');
							await sleep(1000);
							big = models(view)[0];
							await leaveAll(view);
							await scrollToTable(view, big, -20);
							const timed = { type: [], enter: [], typeWork: [], enterWork: [] };
							let workStart = 0;
							let workEnd = 0;
							const startWork = () => (workStart = performance.now());
							const endWork = () => (workEnd = performance.now());
							window.addEventListener('keydown', startWork, true);
							window.addEventListener('keydown', endWork);
							window.addEventListener('input', endWork);
							const typeKey = { key: 'q', code: 'KeyQ', text: 'q', unmodifiedText: 'q', windowsVirtualKeyCode: 81 };
							const enterKey = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, unmodifiedText: '\r', text: '' };
							for (let i = 0; i < 6; i++) {
								for (const kind of ['type', 'enter']) {
									view.dispatch({ selection: { anchor: 0 } });
									await sleep(200);
									// Undo can scroll a long table to its end.
									await scrollToTable(view, big, -20);
									const at = await cellMiddle(big, 2 + i, 2);
									if (!at) continue;
									await click(at);
									const event = kind === 'type' ? typeKey : enterKey;
									const started = performance.now();
									workStart = workEnd = 0;
									await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: kind === 'type' ? 'keyDown' : 'rawKeyDown' });
									timed[kind].push(performance.now() - started);
									if (workEnd > workStart && workStart) timed[`${kind}Work`].push(workEnd - workStart);
									await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
									await sleep(300);
									await key('Escape');
									if (kind === 'type') await key('z', { meta: true });
									await sleep(200);
								}
							}
							window.removeEventListener('keydown', startWork, true);
							window.removeEventListener('keydown', endWork);
							window.removeEventListener('input', endWork);
							const median = (list) => (list.length ? Math.round([...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] * 100) / 100 : null);
							const speed = { type: median(timed.type), enter: median(timed.enter), typeWork: median(timed.typeWork), enterWork: median(timed.enterWork), samples: [timed.type.length, timed.enter.length, timed.typeWork.length, timed.enterWork.length] };
							const unchanged = view.state.doc.toString() === bigText;
							await putBack(view, bigText);
							results.push({ name: 'Own 184 a key on a selected cell of Table 2000 by 12, against Enter, the median of 6 (ms)', ok: true, detail: speed });
							check('Own 184: typing on a selected cell of Table 2000 by 12 costs at most 50 ms more than Enter there, well under a second, and Undo put each back', speed.type !== null && speed.enter !== null && speed.type <= speed.enter + 50 && speed.type < 1000 && unchanged, { speed, unchanged });
						});

						await part(async () => {
							view = await open('Two report tables');
							await sleep(300);
							check('Own 185: nothing crashed, and the drawing matches the text', crashed(view) === 0 && rowsRight(view).length === 0, { crashed: crashed(view), rows: rowsRight(view).slice(0, 5) });
						});
					} finally {
						view = await open('Watering schedule');
						await sleep(300);
						for (const name of touched) {
							const file = app.vault.getAbstractFileByPath(`${name}.md`);
							if ((await app.vault.read(file)) !== onDiskBefore[name]) await app.vault.modify(file, onDiskBefore[name]);
						}
						preview.setClickSelects(false);
						preview.use(false);
						await sleep(300);
					}
				}
				if ((!window.__checkCellsOnly || window.__checkLinksOnly) && !window.__checkEditsOnly && !window.__checkDragsOnly && !window.__checkShadesOnly && !window.__checkRangesOnly && !window.__checkCellDragsOnly && !window.__checkCellEditsOnly && !window.__checkFormattingOnly && !window.__checkClicksOnly && !window.__checkRangeMenusOnly && !window.__checkTypingOnly) {
					// --- Following links (BMT-59): Obsidian's four link commands on a selected cell of the plugin's table, and in an
					// open one, through their default hotkeys as real keys through the window's debugger, in Links in cells. Every
					// open is recorded by spies on app.workspace.openLinkText and window.open, so no tab, split, window or browser
					// opens. Obsidian draws its menus. Run alone with window.__checkCellsOnly and __checkLinksOnly both true.
					preview.use(true);
					preview.setClickSelects(true);
					await sleep(400);
					const codes = { Escape: 27, Enter: 13, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36 };
					const key = async (name, { alt, ctrl, meta, shift } = {}) => {
						const modifiers = (alt ? 1 : 0) | (ctrl ? 2 : 0) | (meta ? 4 : 0) | (shift ? 8 : 0);
						const code = codes[name] ?? name.toUpperCase().charCodeAt(0);
						const event = { key: name, code: name, windowsVirtualKeyCode: code, modifiers, unmodifiedText: macChar(name), text: '' };
						await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'rawKeyDown' });
						await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
						await settle();
					};
					const pointAt = async ({ x, y }) => {
						await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
						await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
						await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
						await sleep(350);
					};
					const middle = (el, dx = null) => {
						const r = el.getBoundingClientRect();
						return { x: dx === null ? r.left + r.width / 2 : dx < 0 ? r.right + dx : r.left + dx, y: r.top + r.height / 2 };
					};
					// The four commands, by their default hotkeys: Obsidian's, since the runner sets custom hotkeys aside.
					const follow = { same: { alt: true }, tab: { meta: true }, split: { meta: true, alt: true }, window: { meta: true, alt: true, shift: true } };
					const keysOf = (id) => (app.hotkeyManager.getHotkeys(id) ?? app.hotkeyManager.getDefaultHotkeys(id) ?? []).map((h) => [...h.modifiers].sort().concat(h.key).join('+')).join(' ');
					const defaults = ['editor:follow-link', 'editor:open-link-in-new-leaf', 'editor:open-link-in-new-split', 'editor:open-link-in-new-window'].map(keysOf);
					check('Own 186: the four link commands are on their default keys: Option+Enter, Cmd+Enter, Cmd+Option+Enter and Cmd+Option+Shift+Enter', defaults.join() === 'Alt+Enter,Mod+Enter,Alt+Mod+Enter,Alt+Mod+Shift+Enter', defaults);
					const tableAt = (view, heading) => {
						const at = heading ? view.state.doc.toString().indexOf(`## ${heading}`) : 0;
						return models(view).find((model) => model.from > at);
					};
					const selectedNow = (view) => {
						const c = preview.cells(view);
						return c?.selected ? `${c.selected.row},${c.selected.column}${c.anchor ? ` from ${c.anchor.row},${c.anchor.column}` : ''}` : null;
					};
					const menusShown = () => Array.from(document.querySelectorAll('.menu'));
					const titlesOf = (menu) => Array.from(menu?.querySelectorAll('.menu-item') ?? []).map((item) => item.querySelector('.menu-item-title')?.textContent ?? '');
					const closeMenus = async () => {
						for (let i = 0; i < 3 && menusShown().length; i++) {
							await key('Escape');
							await sleep(150);
						}
					};
					// Every open, recorded instead of made, and every open-link event the commands send.
					const opened = [];
					const realOpenLink = app.workspace.openLinkText;
					const realWindowOpen = window.open;
					const sent = [];
					const hearEvent = (event) => sent.push({ target: event.target, pane: event.detail?.paneType, at: performance.now() });
					let openedAt = null;
					app.workspace.openLinkText = async (link, path, pane) => {
						opened.push(['note', link, path, pane ?? false]);
						openedAt = performance.now();
					};
					window.open = (url) => {
						opened.push(['web', url]);
						openedAt = performance.now();
						return null;
					};
					document.addEventListener('open-link', hearEvent, true);
					const textBefore = { links: notesAtStart.get('Links in cells.md') };
					try {

						// Read by more than one part, each of which sets its own.
						let view;
						const garden = () => tableAt(view, 'Garden');
						// Selects a Garden cell from the cell beside it, as the test plan does: a press on Where, then ←.
						const selectPlant = async (row) => {
							await key('Escape');
							await key('Escape');
							view.dispatch({ selection: { anchor: 0 } });
							await sleep(150);
							garden().showCell({ row, column: 1 });
							await sleep(300);
							await frames(2);
							const where = garden().cellElement({ row, column: 1 });
							if (!where) return null;
							await pointAt(middle(where, -6));
							await key('ArrowLeft');
							return selectedNow(view);
						};
						await part(async () => {
							view = await open('Links in cells');
							await sleep(400);
							const after = (label) => ({ label, opened: opened.splice(0), menus: menusShown().map(titlesOf), open: !!preview.openCell(view), selected: selectedNow(view), text: view.state.doc.toString() === textBefore.links });

							// Step 1 and 2: one link, in this tab and a new tab, with the event the command sends.
							const fern = await selectPlant(1);
							sent.length = 0;
							await key('Enter', follow.same);
							const firstEvent = sent[0] ?? null;
							const same = after('Option+Enter on Fern');
							check('Own 187: Option+Enter sends open-link to the note\'s content, in this tab, and the plugin answers it', firstEvent?.target === view.contentDOM && firstEvent?.pane === false, { target: firstEvent?.target?.className, pane: firstEvent?.pane });
							await key('Enter', follow.tab);
							const tab = after('Cmd+Enter on Fern');
							check('Own 188: Option+Enter on Fern, a link with an alias, opens Watering schedule in this tab, and Cmd+Enter in a new tab; Fern stays selected, no cell opens, and the text is as it was', fern === '1,0' && JSON.stringify(same.opened) === JSON.stringify([['note', 'Watering schedule', 'Links in cells.md', false]]) && JSON.stringify(tab.opened) === JSON.stringify([['note', 'Watering schedule', 'Links in cells.md', 'tab']]) && [same, tab].every((s) => !s.open && s.selected === '1,0' && s.text && !s.menus.length), { fern, same, tab });

							// Step 5's other panes on Fern.
							await key('Enter', follow.split);
							const split = after('Cmd+Option+Enter');
							await key('Enter', follow.window);
							const win = after('Cmd+Option+Shift+Enter');
							check('Own 189: Cmd+Option+Enter opens Fern\'s link to the right, and Cmd+Option+Shift+Enter in a new window', split.opened[0]?.[3] === 'split' && win.opened[0]?.[3] === 'window' && split.opened.length === 1 && win.opened.length === 1, { split, win });

							// Step 3 and 7: several links show a menu right below the cell; Escape closes it; a pick opens.
							const balcony = await selectPlant(3);
							await key('Enter', follow.same);
							const menu = menusShown()[0];
							const cellRect = garden().drawnCell({ row: 3, column: 0 })?.getBoundingClientRect();
							const menuRect = menu?.getBoundingClientRect();
							const shown = { balcony, titles: titlesOf(menu), under: !!cellRect && !!menuRect && Math.abs(menuRect.top - cellRect.bottom) <= 4 && Math.abs(menuRect.left - cellRect.left) <= 4, opened: opened.splice(0) };
							check('Own 190: two links show a menu right below the cell, listing Watering schedule and Cell moves, and open nothing yet', balcony === '3,0' && shown.titles.join() === 'Watering schedule,Cell moves' && shown.under && !shown.opened.length, { ...shown, cell: cellRect && [cellRect.left, cellRect.bottom], menu: menuRect && [menuRect.left, menuRect.top] });
							await key('Escape');
							const closed = { menus: menusShown().length, selected: selectedNow(view) };
							await key('ArrowDown');
							closed.down = selectedNow(view);
							check('Own 191: Escape closes the menu, the cell stays selected, and ↓ then selects the cell below', closed.menus === 0 && closed.selected === '3,0' && closed.down === '4,0', closed);
							await selectPlant(3);
							await key('Enter', follow.same);
							await key('ArrowDown');
							await key('ArrowDown');
							await key('Enter');
							await sleep(200);
							const picked = after('picked Cell moves');
							check('Own 192: picking Cell moves from the menu with the arrows and Enter opens it, and nothing else: no cell opens, and Balcony\'s link cell stays selected', JSON.stringify(picked.opened) === JSON.stringify([['note', 'Cell moves', 'Links in cells.md', false]]) && !picked.menus.length && picked.text && !picked.open && picked.selected === '3,0', picked);

							// Step 5: a web link, and a menu with a note and a web address.
							await selectPlant(2);
							await key('Enter', follow.same);
							const mint = after('Mint');
							await selectPlant(4);
							await key('Enter', follow.same);
							const porchTitles = titlesOf(menusShown()[0]);
							await key('ArrowDown');
							await key('ArrowDown');
							await key('Enter');
							await sleep(200);
							const porch = after('Porch');
							check('Own 193: Mint\'s web link opens in the browser, and Porch\'s menu lists Watering schedule and the web address, whose pick opens the browser', JSON.stringify(mint.opened) === JSON.stringify([['web', 'https://example.com']]) && porchTitles.join() === 'Watering schedule,https://example.com' && JSON.stringify(porch.opened) === JSON.stringify([['web', 'https://example.com']]), { mint, porchTitles, porch });

							// Step 6: nothing on a cell with no link, a tag, a picture, a table selected whole or a range; a picture beside a
							// link isn't counted.
							const quiet = [];
							for (const [row, label] of [[5, 'Basil'], [6, '#seed/late'], [7, 'Hall\'s picture']]) {
								const at = await selectPlant(row);
								await key('Enter', follow.same);
								quiet.push({ ...after(label), at, want: `${row},0` });
							}
							await selectPlant(1);
							await key('Escape');
							const whole = selectedNow(view);
							await key('Enter', follow.same);
							quiet.push({ ...after('the table selected whole'), at: whole, want: null });
							await selectPlant(1);
							await key('ArrowDown', { shift: true });
							const range = selectedNow(view);
							await key('Enter', follow.same);
							quiet.push({ ...after('a range of two cells'), at: range, want: '2,0 from 1,0' });
							check('Own 194: Option+Enter does nothing, and shows no menu, on Basil, a tag, a picture, the table selected whole and a range of two cells, each still selected, with no cell open and the text as it was', quiet.every((q) => !q.opened.length && !q.menus.length && !q.open && q.text && q.at === q.want && q.selected === q.want), quiet);
							await selectPlant(8);
							await key('Enter', follow.same);
							const yard = after('Yard');
							check('Own 195: on Yard\'s cell, a picture and a link, Option+Enter opens Cell moves straight away: the picture isn\'t counted', JSON.stringify(yard.opened) === JSON.stringify([['note', 'Cell moves', 'Links in cells.md', false]]) && !yard.menus.length, yard);

							// Step 4: in an open cell, the link at the caret.
							await selectPlant(1);
							await key('Enter');
							await sleep(300);
							const openFern = preview.openCell(view) ? `${preview.openCell(view).cell.row},${preview.openCell(view).cell.column}` : null;
							await key('Enter', follow.same);
							await sleep(200);
							const inCell = { open: openFern, opened: opened.splice(0), text: view.state.doc.toString() === textBefore.links };
							check('Own 196: in Fern\'s open cell, with the caret at its end, Option+Enter opens Watering schedule, as in Obsidian\'s own cell', openFern === '1,0' && JSON.stringify(inCell.opened) === JSON.stringify([['note', 'Watering schedule', 'Links in cells.md', false]]) && inCell.text, inCell);
							await key('Escape');
							await key('Escape');

							// Step 7: under the pinned header of Beds, the menu sits where the cell is pinned.
							const beds = () => tableAt(view, 'Beds');
							const bedsLine = view.state.doc.lineAt(beds().from).number;
							view.dispatch({ effects: view.constructor.scrollIntoView(view.state.doc.line(bedsLine + 20).from, { y: 'start' }) });
							await sleep(600);
							await frames(4);
							const pinnedHeader = beds().drawnCell({ row: 0, column: 0 });
							const realHeader = beds().cellElement({ row: 0, column: 0 });
							const pinRect = pinnedHeader?.getBoundingClientRect();
							const pinned = !!pinnedHeader && !!realHeader && (pinnedHeader !== realHeader || Math.abs(pinRect.top - (view.scrollDOM.getBoundingClientRect().top + view.scrollDOM.clientTop)) < 60);
							if (pinnedHeader) await pointAt(middle(pinnedHeader, -6));
							const headerSelected = selectedNow(view);
							await key('Enter', follow.same);
							const bedsMenu = menusShown()[0];
							const bedsRect = bedsMenu?.getBoundingClientRect();
							const pinRectNow = beds().drawnCell({ row: 0, column: 0 })?.getBoundingClientRect();
							const pinnedMenu = { pinned, headerSelected, titles: titlesOf(bedsMenu), under: !!bedsRect && !!pinRectNow && Math.abs(bedsRect.top - pinRectNow.bottom) <= 4, opened: opened.splice(0) };
							check('Own 197: on Beds\' pinned header cell, Option+Enter shows the menu right below the cell where it\'s pinned', pinned && headerSelected === '0,0' && pinnedMenu.titles.join() === 'Watering schedule,Cell moves' && pinnedMenu.under && !pinnedMenu.opened.length, { ...pinnedMenu, cell: pinRectNow && pinRectNow.bottom, menu: bedsRect && bedsRect.top });
							await closeMenus();
							await key('Escape');
							await key('Escape');
						});

						// Step 7: deep in Frozen table 2000 by 12, a pinned cell's link, and the work it takes.
						await part(async () => {
							view = await open('Frozen table 2000 by 12');
							await sleep(800);
							await drawTable(view, () => models(view)[0]);
							const frozen = models(view)[0];
							// Back at its start sideways: earlier checks may have slid it.
							frozen.scrollSideways(-frozen.sideways().scroll);
							frozen.showCell({ row: 1000, column: 0 });
							await sleep(800);
							await frames(4);
							const pinnedRow1 = frozen.drawnCell({ row: 1, column: 1 });
							// Past the cell's link, on its plain word, and inside the pane: the column runs wider than the pane.
							if (pinnedRow1) {
								const r = pinnedRow1.getBoundingClientRect();
								const paneRight = view.scrollDOM.getBoundingClientRect().right - 20;
								await pointAt({ x: Math.min(r.right - 6, paneRight, r.left + 260), y: r.top + r.height / 2 });
							}
							const deepSelected = selectedNow(view);
							opened.length = 0;
							const start = performance.now();
							openedAt = null;
							await key('Enter', follow.same);
							const deep = { deepSelected, opened: opened.splice(0), ms: openedAt === null ? null : Math.round((openedAt - start) * 10) / 10, menus: menusShown().map(titlesOf) };
							results.push({ name: 'Own 198 Option+Enter on Row 1\'s pinned link, deep in Frozen table 2000 by 12, from the key to the open (ms)', ok: true, detail: deep.ms });
							check('Own 198: deep in Frozen table 2000 by 12, Option+Enter on Row 1\'s pinned cell in Column 1 opens Table 50 by 8, within 100 ms', deepSelected === '1,1' && JSON.stringify(deep.opened) === JSON.stringify([['note', 'Table 50 by 8', 'Frozen table 2000 by 12.md', false]]) && deep.ms !== null && deep.ms < 100, deep);
							await closeMenus();
							await key('Escape');
							await key('Escape');
						});

						// --- Hovering a link (BMT-143): the pointer resting on a link in a cell of the plugin's table shows its preview only
						// with Cmd held, as a link in the note's text does, or as Page preview's Editing view switch says, and never with
						// Page preview off in Core plugins. Real pointer moves and keys through the window's debugger, in Links in cells.
						// The switch is set in memory, and the core plugin turned off and on through app.internalPlugins, not Settings,
						// which opens a window of its own; both are put back.
						await part(async () => {
							{
								view = await open('Links in cells');
								await sleep(400);
								await key('Escape');
								await key('Escape');
								const heard = [];
								const hoverRef = app.workspace.on('hover-link', (info) => heard.push({ source: info.source, linktext: info.linktext, sourcePath: info.sourcePath }));
								const pagePreview = app.internalPlugins.getPluginById('page-preview');
								const options = () => pagePreview?.instance?.options ?? {};
								const hadEditor = Object.hasOwn(options(), 'editor');
								const wasEditor = options().editor;
								const previewsShown = () => Array.from(document.querySelectorAll('.popover.hover-popover')).filter((p) => p.isConnected);
								// The middle of a link's first line: a link that wraps, as Cell moves does in an open cell, has a box whose middle is
								// off it.
								const onLink = (el) => {
									const r = el.getClientRects()[0] ?? el.getBoundingClientRect();
									return { x: r.left + Math.min(r.width / 2, 20), y: r.top + r.height / 2 };
								};
								const moveTo = async ({ x, y }, meta = false) => {
									await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(x), y: Math.round(y), modifiers: meta ? 4 : 0 });
									await sleep(30);
								};
								const pressMeta = async () => {
									const event = { key: 'Meta', code: 'MetaLeft', windowsVirtualKeyCode: 91 };
									await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'rawKeyDown', modifiers: 4 });
									await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'keyUp', modifiers: 0 });
								};
								const shownWithin = async (ms) => {
									const end = performance.now() + ms;
									while (performance.now() < end) {
										if (previewsShown().length) return true;
										await sleep(100);
									}
									return previewsShown().length > 0;
								};
								const fernLink = () => garden()?.drawnCell({ row: 1, column: 0 })?.querySelector('a.internal-link') ?? null;
								// Off every link: Kitchen, the cell beside Fern.
								const leave = async () => {
									const kitchen = garden()?.drawnCell({ row: 1, column: 1 });
									if (kitchen) await moveTo(middle(kitchen));
									for (let i = 0; i < 30 && previewsShown().length; i++) await sleep(100);
									// A preview the pointer left closes after a moment; one still open is closed here.
									for (const leaf of app.workspace.getLeavesOfType('markdown')) leaf.view.hoverPopover?.hide();
									await sleep(100);
								};
								// Rests the pointer on a link, from off it, and says whether a preview opened and what Page preview heard.
								const hover = async (link, { meta = false, thenMeta = false, wait = 1500 } = {}) => {
									await leave();
									heard.length = 0;
									if (!link) return { link: false };
									const at = onLink(link);
									const hit = document.elementFromPoint(at.x, at.y)?.closest('a') === link;
									await moveTo(at, meta);
									if (thenMeta) {
										await sleep(300);
										await pressMeta();
									}
									const shown = await shownWithin(wait);
									return { hit, shown, sources: heard.map((h) => h.source), first: heard[0] ?? null };
								};
								try {
									garden().showCell({ row: 1, column: 0 });
									await sleep(300);
									await frames(2);
									// Step 1 to 3: no key, Cmd held, and Cmd pressed while resting.
									const plain = await hover(fernLink());
									check('Own 210: resting the pointer on Fern with no key held opens no preview, and Page preview hears the link as the editor\'s, Watering schedule from Links in cells', plain.hit && !plain.shown && plain.sources.length >= 1 && plain.sources.every((s) => s === 'editor') && plain.first?.linktext === 'Watering schedule' && plain.first?.sourcePath === 'Links in cells.md', plain);
									// What the block's listener costs a pointer moving inside a link, where it stops the event and sends nothing:
									// 500 mouseovers on Fern from Fern itself, for the speed budget.
									{
										const link = fernLink();
										const start = performance.now();
										for (let i = 0; i < 500; i++) link?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: link }));
										const each = (performance.now() - start) / 500;
										results.push({ name: 'Own 219 a mouseover inside a link of the plugin\'s table, the block\'s listener stopping it (ms each, of 500)', ok: true, detail: Math.round(each * 10000) / 10000 });
									}
									const held = await hover(fernLink(), { meta: true });
									check('Own 211: resting on Fern with Cmd held opens its preview', held.hit && held.shown && held.sources.every((s) => s === 'editor'), held);
									const pressed = await hover(fernLink(), { thenMeta: true });
									check('Own 212: resting on Fern with no key, then pressing Cmd, opens its preview', pressed.hit && pressed.shown, pressed);

									// Step 4: the Editing view switch off, then Page preview off in Core plugins.
									options().editor = false;
									const switchOff = await hover(fernLink());
									if (hadEditor) options().editor = wasEditor;
									else delete options().editor;
									check('Own 213: with Page preview\'s Editing view switch off, resting on Fern with no key opens its preview', switchOff.hit && switchOff.shown, switchOff);
									pagePreview.disable();
									await sleep(200);
									const pluginOff = await hover(fernLink(), { meta: true });
									await pagePreview.enable();
									await sleep(200);
									check('Own 214: with Page preview off in Core plugins, resting on Fern with Cmd held opens no preview; it\'s back on after', pluginOff.hit && !pluginOff.shown && pagePreview.enabled, { ...pluginOff, enabled: pagePreview.enabled });

									// Step 6: a click and a right-click on the link work as before.
									await leave();
									opened.length = 0;
									const fernAt = onLink(fernLink());
									await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x: Math.round(fernAt.x), y: Math.round(fernAt.y), button: 'left', clickCount: 1 });
									await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(fernAt.x), y: Math.round(fernAt.y), button: 'left', clickCount: 1 });
									await sleep(300);
									const clicked = opened.splice(0);
									await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x: Math.round(fernAt.x), y: Math.round(fernAt.y), button: 'right', clickCount: 1 });
									await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(fernAt.x), y: Math.round(fernAt.y), button: 'right', clickCount: 1 });
									await sleep(300);
									const rightTitles = menusShown().flatMap(titlesOf);
									await closeMenus();
									check('Own 215: a click on Fern still opens Watering schedule, and a right-click still shows the link\'s items', JSON.stringify(clicked) === JSON.stringify([['note', 'Watering schedule', 'Links in cells.md', false]]) && rightTitles.includes('Open in new tab'), { clicked, rightTitles });
									await key('Escape');
									await key('Escape');

									// Step 5: a link in Beds' pinned header.
									const beds = () => tableAt(view, 'Beds');
									const bedsLine = view.state.doc.lineAt(beds().from).number;
									view.dispatch({ effects: view.constructor.scrollIntoView(view.state.doc.line(bedsLine + 20).from, { y: 'start' }) });
									await sleep(600);
									await frames(4);
									const pinnedHeader = () => beds().drawnCell({ row: 0, column: 0 });
									const pinnedLink = () => pinnedHeader()?.querySelectorAll('a.internal-link')[1] ?? null;
									// A short table pins its own header row: then the cell drawn is its own, at the pane's top.
									const pinnedNow = !!pinnedHeader() && (pinnedHeader() !== beds().cellElement({ row: 0, column: 0 }) || Math.abs(pinnedHeader().getBoundingClientRect().top - (view.scrollDOM.getBoundingClientRect().top + view.scrollDOM.clientTop)) < 60);
									const leaveBeds = async () => {
										const water = beds().drawnCell({ row: 0, column: 1 });
										if (water) await moveTo(middle(water));
										for (let i = 0; i < 30 && previewsShown().length; i++) await sleep(100);
										for (const leaf of app.workspace.getLeavesOfType('markdown')) leaf.view.hoverPopover?.hide();
										await sleep(100);
									};
									await leaveBeds();
									heard.length = 0;
									const pinAt = pinnedLink() && onLink(pinnedLink());
									const pinHit = !!pinAt && document.elementFromPoint(pinAt.x, pinAt.y)?.closest('a') === pinnedLink();
									if (pinAt) await moveTo(pinAt);
									const pinPlain = { hit: pinHit, shown: await shownWithin(1500), sources: heard.map((h) => h.source), linktext: heard[0]?.linktext };
									await leaveBeds();
									heard.length = 0;
									if (pinAt) await moveTo(pinAt, true);
									const pinHeld = { shown: await shownWithin(1500), sources: heard.map((h) => h.source) };
									await leaveBeds();
									check('Own 216: on Cell moves in Beds\' pinned header, no preview opens with no key, and its preview opens with Cmd held', pinnedNow && pinPlain.hit && !pinPlain.shown && pinPlain.linktext === 'Cell moves' && pinHeld.shown && [...pinPlain.sources, ...pinHeld.sources].every((s) => s === 'editor'), { pinnedNow, pinPlain, pinHeld });

									// Step 7: an open cell's links, the editor's already.
									view.dispatch({ selection: { anchor: 0 }, effects: view.constructor.scrollIntoView(0, { y: 'start' }) });
									await sleep(400);
									await selectPlant(3);
									await key('Enter');
									await sleep(300);
									const cellView = preview.openCell(view)?.view;
									const inCell = cellView ? Array.from(cellView.dom.querySelectorAll('.cm-hmd-internal-link')).find((span) => span.textContent.includes('Cell moves')) : null;
									await leave();
									heard.length = 0;
									const cellAt = inCell && onLink(inCell);
									const cellHit = !!cellAt && document.elementFromPoint(cellAt.x, cellAt.y)?.closest('.cm-hmd-internal-link') === inCell;
									if (cellAt) await moveTo(cellAt, true);
									const cellHeld = { open: !!cellView, span: !!inCell, hit: cellHit, shown: await shownWithin(1500), sources: heard.map((h) => h.source) };
									await leave();
									await key('Escape');
									await key('Escape');
									check('Own 217: in Balcony\'s open link cell, resting on Cell moves with Cmd held opens its preview, as before', cellHeld.open && cellHeld.span && cellHeld.hit && cellHeld.shown && cellHeld.sources.includes('editor'), cellHeld);

									// For reference, not a pass: Obsidian's own table, which reports its links as Reading view's.
									preview.use(false);
									await sleep(500);
									view = await open('Links in cells');
									await sleep(500);
									const stockFern = view.contentDOM.querySelector(':scope > .cm-table-widget')?.querySelector('table')?.rows[1]?.cells[0]?.querySelector('a.internal-link') ?? null;
									const stockKitchen = view.contentDOM.querySelector(':scope > .cm-table-widget')?.querySelector('table')?.rows[1]?.cells[1];
									if (stockKitchen) await moveTo(middle(stockKitchen));
									await sleep(300);
									heard.length = 0;
									if (stockFern) await moveTo(onLink(stockFern));
									const stock = { link: !!stockFern, shown: await shownWithin(1500), sources: heard.map((h) => h.source) };
									if (stockKitchen) await moveTo(middle(stockKitchen));
									for (let i = 0; i < 30 && previewsShown().length; i++) await sleep(100);
									for (const leaf of app.workspace.getLeavesOfType('markdown')) leaf.view.hoverPopover?.hide();
									// And in Obsidian's own open cell, Cell moves in Balcony's link cell with Cmd held: a press at the cell's end opens it.
									const stockBalcony = view.contentDOM.querySelector(':scope > .cm-table-widget')?.querySelector('table')?.rows[3]?.cells[0];
									if (stockBalcony) await pointAt(middle(stockBalcony, -6));
									await sleep(300);
									const stockSpan = Array.from(view.contentDOM.querySelectorAll(':scope > .cm-table-widget .cm-editor .cm-hmd-internal-link')).find((span) => span.textContent.includes('Cell moves')) ?? null;
									if (stockKitchen) await moveTo(middle(stockKitchen));
									await sleep(300);
									heard.length = 0;
									if (stockSpan) await moveTo(onLink(stockSpan), true);
									stock.openCell = { span: !!stockSpan, shown: await shownWithin(1500), sources: heard.map((h) => h.source) };
									if (stockKitchen) await moveTo(middle(stockKitchen));
									for (let i = 0; i < 30 && previewsShown().length; i++) await sleep(100);
									for (const leaf of app.workspace.getLeavesOfType('markdown')) leaf.view.hoverPopover?.hide();
									await key('Escape');
									await key('Escape');
									results.push({ name: 'Own 218 Obsidian\'s own table, for reference: resting on Fern with no key, and on Cell moves in its open cell with Cmd held, whether a preview opened and the sources Page preview heard', ok: true, detail: stock });
									preview.use(true);
									await sleep(400);
								} finally {
									app.workspace.offref(hoverRef);
									if (hadEditor) options().editor = wasEditor;
									else delete options().editor;
									if (pagePreview && !pagePreview.enabled) await pagePreview.enable();
									for (const leaf of app.workspace.getLeavesOfType('markdown')) leaf.view.hoverPopover?.hide();
								}
							}
						});
						await part(async () => {
							// Step 8: Obsidian's own table keeps Obsidian's commands: its open cell opens the link at the caret.
							preview.use(false);
							await sleep(500);
							view = await open('Links in cells');
							await sleep(500);
							const widget = view.contentDOM.querySelector(':scope > .cm-table-widget');
							// Fern's cell is wide: a press at its end, past the link, opens it with the caret there.
							const fernTd = widget?.querySelector('table')?.rows[1]?.cells[0];
							if (fernTd) await pointAt(middle(fernTd, -6));
							await key('Home');
							await key('ArrowRight');
							await key('ArrowRight');
							await key('ArrowRight');
							const obsidianOpen = !!view.contentDOM.querySelector('.cm-table-widget.has-focus');
							await key('Enter', follow.same);
							await sleep(200);
							const stock = { obsidianOpen, opened: opened.splice(0) };
							check('Own 199: with its tables left to Obsidian, Option+Enter in Obsidian\'s open cell opens the link at the caret, as without the plugin', obsidianOpen && stock.opened[0]?.[1] === 'Watering schedule', stock);
							await key('Escape');
							await key('Escape');
							preview.use(true);
							await sleep(400);
						});
						await part(async () => {
							view = await open('Links in cells');
							check('Own 200: nothing crashed, the drawing matches the text, and Links in cells is as it was', crashed(view) === 0 && rowsRight(view).length === 0 && view.state.doc.toString() === textBefore.links, { crashed: crashed(view), rows: rowsRight(view).slice(0, 5) });
						});
					} finally {
						app.workspace.openLinkText = realOpenLink;
						window.open = realWindowOpen;
						document.removeEventListener('open-link', hearEvent, true);
						await closeMenus();
						preview.setClickSelects(false);
						preview.use(false);
						await sleep(300);
					}
				}
				// --- A long table's frozen rows as one header (BMT-168), in Frozen table 2000 by 12: no block holds a copy of
				// them. The header is checked against the table: its cells over the table's own columns, where rows pin, showing
				// the frozen rows as they're rendered now. Alone with window.__checkCellsOnly and __checkOneHeaderOnly both true.
				if (!window.__checkCellsOnly || window.__checkOneHeaderOnly) {
					preview.use(true);
					await sleep(400);
					const note = 'Frozen table 2000 by 12';
					const textBefore = await app.vault.read(app.vault.getAbstractFileByPath(`${note}.md`));
					let view = await open(note);
					await sleep(600);
					let model = models(view)[0];
					const port = () => view.scrollDOM.getBoundingClientRect().top + view.scrollDOM.clientTop;
					const pinAt = () => port() + (parseFloat(getComputedStyle(view.dom).getPropertyValue('--selectable-tables-band')) || 0);
					const round = (n) => Math.round(n * 100) / 100;
					const tracks = () => Array.from(view.scrollDOM.querySelectorAll(':scope > .selectable-tables-header'));
					const head = () => model.pins.head;
					const cellsOf = (rail) => [rail.table.table, rail.corner?.table].filter(Boolean).flatMap((table) => Array.from(table.querySelectorAll('th, td')).filter((cell) => cell.getBoundingClientRect().width > 0));
					const drawnIn = (block) => Array.from(block?.tbody?.rows ?? []).find((tr) => !tr.classList.contains('selectable-tables-spacer') && tr.cells.length > 1 && tr.getBoundingClientRect().height > 0);
					// How far the header's cells lie from the table's own columns, at most, as a row drawn in the page has them, its
					// corner's from the header's own; and whether it shows the frozen rows as they're rendered now.
					const against = () => {
						const own = head()?.rail;
						const real = model.blocks.filter((block) => block?.dom.isConnected).map(drawnIn).find(Boolean);
						if (!real || !own) return { off: NaN, why: !own ? 'no header' : 'no row drawn in the page' };
						const wide = (cells) => Array.from(cells ?? []).filter((cell) => cell.getBoundingClientRect().width > 0);
						const a = wide(own.table.table.rows[0]?.cells);
						const b = wide(real.cells);
						let off = a.length === b.length && a.length > 0 ? 0 : NaN;
						a.forEach((cell, i) => {
							const x = cell.getBoundingClientRect();
							const y = b[i]?.getBoundingClientRect();
							if (y) off = Math.max(off, Math.abs(x.left - y.left), Math.abs(x.width - y.width));
						});
						wide(own.corner?.table.rows[0]?.cells).forEach((cell, i) => {
							const y = a[i]?.getBoundingClientRect();
							if (y) off = Math.max(off, Math.abs(cell.getBoundingClientRect().width - y.width), Math.abs(cell.getBoundingClientRect().top - y.top));
						});
						const text = (tr) => Array.from(tr.cells).map((cell) => cell.textContent).join('|');
						const rows = Array.from(own.table.table.rows).filter((tr) => !tr.classList.contains('selectable-tables-spacer'));
						const source = model.pins.source?.rows ?? [];
						const same = rows.length > 0 && rows.length === source.length && rows.every((tr, i) => text(tr) === text(source[i]));
						return { off: round(off), same, differs: same ? undefined : { header: rows.map(text).join(' / ').slice(0, 200), rendered: source.map(text).join(' / ').slice(0, 200) }, cells: cellsOf(own).length, top: round((a[0]?.getBoundingClientRect().top ?? NaN) - pinAt()) };
					};
					const lined = (r) => r.off <= 0.5 && r.same && r.cells > 0;
					const shows = () => {
						const own = head()?.rail;
						return own ? round(parseFloat(getComputedStyle(own.fade).opacity) * parseFloat(getComputedStyle(own.fade, '::after').opacity)) : NaN;
					};
					const aim = async (edge, to) => {
						for (let i = 0; i < 10; i++) {
							const off = edge() - to();
							if (Math.abs(off) < 0.3) return;
							view.scrollDOM.scrollTop += off;
							await sleep(120);
							await frames(3);
						}
					};
					// The table's top `down` px above where rows pin; a row deep in the table at the pane's top; the table's end.
					const aimTop = async (down) => {
						view.dispatch({ effects: view.constructor.scrollIntoView(model.from, { y: 'start', yMargin: 100 }) });
						await sleep(500);
						await frames(4);
						await aim(() => (model.blocks[0]?.table.isConnected ? model.blocks[0].table.getBoundingClientRect().top : pinAt() - down - 400), () => pinAt() - down);
					};
					const aimRow = async (row) => {
						view.dispatch({ effects: view.constructor.scrollIntoView(view.state.doc.line(view.state.doc.lineAt(model.from).number + 2 + row).from, { y: 'start' }) });
						await sleep(500);
						await frames(4);
					};
					const aimEnd = async (left) => {
						view.dispatch({ effects: view.constructor.scrollIntoView(model.to, { y: 'start' }) });
						await sleep(500);
						const last = () => model.blocks[model.blockCount - 1];
						await aim(() => (last()?.table.isConnected ? last().table.getBoundingClientRect().bottom : pinAt() + 5000), () => pinAt() + model.pins.room.height - model.pins.room.band + left);
					};
					const slideTo = async (x) => {
						const bar = model.sideways().bar;
						if (bar) bar.scrollLeft = x;
						await frames(4);
					};
					const side = app.workspace.leftSplit;
					const sideWas = side.collapsed;
					const scheme = document.body.classList.contains('theme-dark') ? 'obsidian' : 'moonstone';
					await part(async () => {
						try {
							await aimTop(300);
							// How many copies of the frozen rows each block in the page holds: none, the one header has the only one.
							const railsIn = () => model.blocks.filter((block) => block?.dom.isConnected).map((block) => block.dom.querySelectorAll('.selectable-tables-rail, .selectable-tables-copy-table, .selectable-tables-corner').length);
							const on = { tracks: tracks().length, rails: railsIn(), hidden: tracks()[0]?.getAttribute('aria-hidden'), inContent: !!view.contentDOM.querySelector('.selectable-tables-header') };
							check('Header 1: a long table has one header, outside the note\'s text', on.tracks === 1 && on.hidden === 'true' && !on.inContent, on);

							// Where it's drawn: as the table's top passes, deep in the table, and as it leaves with the table's end.
							const places = {};
							places.top = against();
							await aimRow(1000);
							places.middle = against();
							on.deep = railsIn();
							await aimRow(1650);
							places.deep = against();
							on.inText = view.contentDOM.querySelectorAll('.selectable-tables-copy-table, .selectable-tables-corner').length;
							check('Header 2: no block holds a copy of the frozen rows, at the table\'s top or deep in it', [on.rails, on.deep].every((list) => list.length > 0 && list.every((each) => each === 0)) && on.inText === 0, on);
							check('Header 3: past the table\'s top, at row 1,000 and at row 1,650, the header\'s cells lie over the table\'s columns, where rows pin, showing the frozen rows', ['top', 'middle', 'deep'].every((at) => lined(places[at]) && Math.abs(places[at].top) <= 0.5), places);
							const track = tracks()[0].getBoundingClientRect();
							await aimTop(300);
							const first = model.blocks[0].table.getBoundingClientRect();
							const spans = { top: round(tracks()[0].getBoundingClientRect().top - first.top), height: round(track.height), estimate: round(model.pins.room.height) };
							check('Header 4: its track starts at the table\'s top', Math.abs(spans.top) <= 0.5 && spans.height > 10000, spans);

							// The shadow under it, from computed styles, which follow the timeline: none at rest, whole 16 px past where
							// rows pin and deep in the table, and gone as the rows leave with the table's end.
							const shade = {};
							await aimTop(-40);
							shade.rest = shows();
							shade.restAt = round(head().rail.copy.getBoundingClientRect().top - model.blocks[0].table.getBoundingClientRect().top);
							await aimTop(8);
							shade.half = shows();
							await aimTop(24);
							shade.whole = shows();
							await aimRow(1000);
							shade.middle = shows();
							await aimEnd(40);
							shade.nearEnd = shows();
							shade.endAgainst = against();
							await aimEnd(8);
							shade.fading = shows();
							await aimEnd(-30);
							shade.leaving = shows();
							const lastTable = model.blocks[model.blockCount - 1].table.getBoundingClientRect();
							const copyRows = Array.from(head().rail.table.table.rows).filter((tr) => tr.getBoundingClientRect().height > 0);
							shade.leftWith = round(copyRows[copyRows.length - 1].getBoundingClientRect().bottom - lastTable.bottom);
							check('Header 5: its shadow shows nothing at rest, fades in over 16 px, is whole deep in the table, and fades out before the rows leave with the table\'s end', shade.rest === 0 && Math.abs(shade.restAt) <= 0.5 && shade.half > 0.2 && shade.half < 0.8 && shade.whole === 1 && shade.middle === 1 && shade.nearEnd === 1 && shade.fading > 0.2 && shade.fading < 0.8 && shade.leaving === 0 && Math.abs(shade.leftWith) <= 0.5, shade);

							// Sideways, at three places: the header follows the table's scrollbar, and its corner stays put.
							await aimRow(1000);
							const slide = model.sideways().max ?? model.sideways().slide ?? 0;
							const slid = [];
							const cornerAt = () => round(head().rail.corner?.box.getBoundingClientRect().left ?? NaN);
							const cornerWas = cornerAt();
							for (const x of [0, Math.round(slide / 3), slide]) {
								await slideTo(x);
								const real = model.blocks.find((block) => block?.dom.isConnected).table.getBoundingClientRect().left;
								slid.push({ x, ...against(), table: round(head().rail.table.table.getBoundingClientRect().left - real), corner: round(cornerAt() - cornerWas) });
							}
							await slideTo(0);
							check('Header 6: slid sideways to three places, the header lines up with the table\'s columns to the pixel, and its corner stays put', slide > 0 && slid.every((each) => lined(each) && Math.abs(each.table) <= 0.5 && (Number.isNaN(each.corner) || each.corner === 0)), { slide, slid });

							// The selected table's tint, a selected cell's outline, a range, and Find's marks.
							const marks = {};
							const select = app.plugins.plugins['selectable-tables'].debug.cells(view);
							model.setSelected(true);
							view.dom.classList.add('selectable-tables-selected');
							await frames(4);
							const tinted = (el) => getComputedStyle(el, '::after').backgroundColor;
							marks.tint = { header: tinted(head().rail.table.table), on: head().header.dom.classList.contains('is-selected') };
							model.setSelected(false);
							view.dom.classList.remove('selectable-tables-selected');
							model.markCell({ row: 0, column: 2 });
							await frames(3);
							marks.cell = { ...against(), outlined: head().rail.table.table.querySelectorAll('.selectable-tables-cell').length };
							model.markCell({ row: 1, column: 3 }, { row: 0, column: 1 });
							await frames(3);
							marks.range = { ...against(), marked: head().rail.table.table.querySelectorAll('th.is-selected, td.is-selected').length };
							model.markCell(null);
							await frames(3);
							marks.none = { ...against(), marked: head().rail.table.table.querySelectorAll('.selectable-tables-cell, .is-selected').length };
							const word = head().rail.table.thead.rows[0].cells[2].textContent.trim();
							app.workspace.getLeaf(false).view.showSearch(false);
							await settle();
							const find = Object.values(app.workspace.getLeaf(false).view.editMode).find((value) => value?.searchInputEl);
							find.searchInputEl.value = word;
							find.searchInputEl.dispatchEvent(new Event('input'));
							await sleep(700);
							await frames(3);
							// Find shows its match in the real header, at the table's top: back deep in the table, the marks are still on.
							await aimRow(1000);
							marks.find = { word, ...against(), matches: head().rail.table.thead.querySelectorAll('.selectable-tables-match, .selectable-tables-match-cell, .obsidian-search-match-highlight').length };
							find.searchInputEl.value = '';
							find.searchInputEl.dispatchEvent(new Event('input'));
							await sleep(300);
							find.hide();
							await settle();
							void select;
							check('Header 7: the selected table\'s tint, a selected cell\'s outline, a range across a pinned row and Find\'s match each show on the header', marks.tint.on && !!marks.tint.header && marks.tint.header !== 'rgba(0, 0, 0, 0)' && lined(marks.cell) && marks.cell.outlined === 1 && lined(marks.range) && marks.range.marked >= 4 && lined(marks.none) && marks.none.marked === 0 && lined(marks.find) && marks.find.matches > 0, marks);

							// Anything that moves the table without changing it: light and dark, the pane's width, a line above.
							const moved = {};
							app.changeTheme(scheme === 'obsidian' ? 'moonstone' : 'obsidian');
							await sleep(1500);
							await aimRow(1000);
							moved.look = against();
							app.changeTheme(scheme);
							await sleep(1500);
							if (sideWas) side.expand();
							else side.collapse();
							await sleep(1200);
							await aimRow(1000);
							const box = model.blocks.find((block) => block?.dom.isConnected).dom.parentElement.getBoundingClientRect();
							moved.width = { ...against(), track: round(tracks()[0].getBoundingClientRect().left - box.left), wide: round(tracks()[0].getBoundingClientRect().width - box.width) };
							if (sideWas) side.collapse();
							else side.expand();
							await sleep(1200);
							view.dispatch({ changes: { from: 0, insert: 'A line added above the table.\n\n' } });
							await sleep(600);
							await aimTop(300);
							moved.line = { ...against(), track: round(tracks()[0].getBoundingClientRect().top - model.blocks[0].table.getBoundingClientRect().top) };
							view.dispatch({ changes: { from: 0, to: 'A line added above the table.\n\n'.length } });
							await sleep(600);
							check('Header 8: after a switch between light and dark, a change of the pane\'s width and a line added above the table, the header is still on the table', lined(moved.look) && lined(moved.width) && Math.abs(moved.width.track) <= 1.5 && lined(moved.line) && Math.abs(moved.line.track) <= 0.5, moved);

							// Nothing follows the note's scroll: by real wheel input, the header's rows aren't drawn again, and its track is
							// written only as rows drawn take their real heights and the table's height with them, not once a frame.
							await aimRow(300);
							let writes = 0;
							let drawn = 0;
							const watch = new MutationObserver((list) => {
								for (const each of list) {
									if (each.type === 'childList') drawn++;
									else if (each.target === tracks()[0]) writes++;
									else drawn++;
								}
							});
							watch.observe(tracks()[0], { attributes: true, subtree: true, childList: true, characterData: true });
							const pane = view.scrollDOM.getBoundingClientRect();
							await cdp.sendCommand('Input.synthesizeScrollGesture', { x: Math.round(pane.left + pane.width / 2), y: Math.round(pane.top + pane.height / 2), yDistance: -6000, speed: 12000, gestureSourceType: 'mouse' });
							await sleep(600);
							await frames(4);
							watch.disconnect();
							const after = against();
							check('Header 9: a fast scroll down 6,000 px draws nothing in the header again, places its track fewer than 30 times, and leaves it whole where rows pin', drawn === 0 && writes < 30 && lined(after) && Math.abs(after.top) <= 0.5 && crashed(view) === 0, { drawn, writes, after });

							// --- Presses on the header (BMT-170), each a real one through the window's debugger, deep in the table. The header
							// lies beside the note's text, so every press is heard on the header itself, and acts on the real cell. The same
							// presses were made on a block's copy too while there was one (BMT-170), and the header answered each the same.
							const codes = { Escape: 27, Enter: 13, Tab: 9 };
							const key = async (name) => {
								const event = { key: name, code: name, windowsVirtualKeyCode: codes[name] };
								await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'rawKeyDown' });
								await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
								await settle();
							};
							const mouse = async ({ x, y }, { button = 'left', count = 1, modifiers = 0 } = {}) => {
								await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, modifiers });
								await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: count, modifiers });
								await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: count, modifiers });
								await sleep(300);
								await frames(3);
							};
							const at = (cell) => (cell ? `${cell.row},${cell.column}` : '-');
							const now = () => {
								const cells = preview.cells(view);
								const open = preview.openCell(view);
								return { selected: at(cells?.selected), anchor: at(cells?.anchor), open: at(open?.cell), focus: view.contentDOM.contains(document.activeElement) };
							};
							const menusShown = () => Array.from(document.querySelectorAll('body > .menu'));
							const titles = () => Array.from(menusShown().pop()?.querySelectorAll('.menu-item-title') ?? []).map((item) => item.textContent);
							const freezeItems = () => Array.from(menusShown().pop()?.querySelectorAll('.menu-item') ?? []).filter((item) => item.dataset.section === 'selectable-tables-freeze').length;
							const closeMenus = async () => {
								for (let i = 0; i < 3 && menusShown().length; i++) {
									menusShown().pop()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
									await sleep(250);
								}
								view.focus();
							};
							// The note holds still for a few frames: rows drawn after a jump take their real heights, which moves it.
							const still = async () => {
								let last = NaN;
								for (let i = 0; i < 30; i++) {
									await frames(4);
									await sleep(80);
									const top = view.scrollDOM.scrollTop;
									if (top === last) return;
									last = top;
								}
							};
							// Takes back what a step wrote, by Cmd+Z as pressed, then line by line if the note still differs; says whether Undo did it.
							const putBack = async () => {
								for (let i = 0; i < 4 && view.state.doc.toString() !== textBefore; i++) {
									const event = { key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: 4, commands: ['undo'] };
									await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'rawKeyDown' });
									await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
									await sleep(500);
								}
								const undone = view.state.doc.toString() === textBefore;
								if (!undone) {
									const want = textBefore.split('\n');
									const changes = [];
									for (let n = 1; n <= view.state.doc.lines && n <= want.length; n++) {
										const line = view.state.doc.line(n);
										if (line.text !== want[n - 1]) changes.push({ from: line.from, to: line.to, insert: want[n - 1] });
									}
									if (changes.length && view.state.doc.lines === want.length) view.dispatch({ changes });
									await sleep(800);
								}
								return undone;
							};
							const presses = async () => {
								const rail = () => head()?.rail;
								// A pinned cell as drawn on top: the corner's where columns pin, else the copy's.
								const topCell = (row, column) => {
									const own = rail();
									const corner = own?.corner?.table.rows[row]?.cells[column];
									return corner && corner.getBoundingClientRect().width > 0 ? corner : own?.table.table.rows[row]?.cells[column];
								};
								// A whole-pixel point well inside a cell, off any link in it, and whether that cell is what's drawn there.
								const inCell = (row, column) => {
									const cell = topCell(row, column);
									const r = cell.getBoundingClientRect();
									const point = { x: Math.round(r.right - 12), y: Math.round(r.top + r.height / 2) };
									const hit = document.elementFromPoint(point.x, point.y);
									return { ...point, onTop: !!hit && cell.contains(hit) && !!hit.closest('.selectable-tables-header') };
								};
								// A body row well under the pinned rows, and how far it has moved on the screen since.
								const bodyRow = () => Array.from(model.rendered.values()).find((tr) => tr.isConnected && tr.getBoundingClientRect().top > pinAt() + model.pins.room.height + 150);
								const deepDown = async () => {
									await slideTo(0);
									await aimRow(1040);
									await still();
								};
								const out = {};
								await deepDown();
								view.focus();
								await key('Escape');
								// Another cell is selected first: a click on the selected cell opens it.
								await mouse(inCell(0, 3));
								await still();
								let top = view.scrollDOM.scrollTop;
								const moved = () => round(view.scrollDOM.scrollTop - top);

								// A click selects the real cell, and a double-click opens it where it's pinned, the note still.
								const pressed = inCell(0, 2);
								const cellTop = topCell(0, 2).getBoundingClientRect().top;
								await mouse(pressed);
								out.click = { onTop: pressed.onTop, ...now(), moved: moved() };
								await mouse(pressed, { count: 2 });
								await sleep(400);
								await still();
								const editor = preview.openCell(view)?.view.dom;
								const under = document.elementFromPoint(pressed.x, pressed.y);
								out.open = { ...now(), moved: moved(), cellTall: round(topCell(0, 2).getBoundingClientRect().height), editorOff: editor ? round(editor.getBoundingClientRect().top - cellTop) : NaN, reaches: !!editor && !!under && !!under.closest('td, th')?.contains(editor), editorFocus: !!editor?.contains(document.activeElement) };

								// Typing that wraps the open cell: the pinned row under it moves down, and so does a body row far below.
								const pinnedWas = topCell(1, 2).getBoundingClientRect().top;
								const body = bodyRow();
								const bodyWas = body?.getBoundingClientRect().top;
								await cdp.sendCommand('Input.insertText', { text: ' meadow lantern harbor willow thistle canvas orchard copper river pebble meadow lantern harbor willow thistle canvas orchard copper river pebble' });
								await sleep(900);
								await still();
								out.typed = { pinnedBy: round(topCell(1, 2).getBoundingClientRect().top - pinnedWas), bodyBy: body?.isConnected ? round(body.getBoundingClientRect().top - bodyWas) : NaN, crashed: crashed(view) };
								await key('Tab');
								await sleep(400);
								await frames(4);
								out.tabbed = now();
								await key('Escape');
								await sleep(400);
								await frames(6);
								out.left = { ...now(), lined: lined(against()) };
								out.left.undone = await putBack();
								await key('Escape');
								await deepDown();

								// A drag across cells makes a range, and Shift with a click stretches it.
								const from = inCell(0, 1);
								const to = inCell(0, 3);
								await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y });
								await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', clickCount: 1 });
								for (let i = 1; i <= 8; i++) {
									await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(from.x + ((to.x - from.x) * i) / 8), y: from.y, button: 'left', buttons: 1 });
									await frames(2);
								}
								await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', clickCount: 1 });
								await sleep(300);
								await frames(3);
								out.dragged = now();
								await mouse(inCell(1, 2), { modifiers: 8 });
								out.stretched = now();

								// A right-click inside the range, then on a cell outside it.
								await mouse(inCell(0, 2), { button: 'right' });
								out.rangeMenu = { menus: menusShown().length, clear: titles().includes('Clear cells'), freeze: freezeItems(), ...now() };
								await closeMenus();
								const outside = inCell(0, 3);
								await mouse(outside, { button: 'right' });
								out.cellMenu = { onTop: outside.onTop, menus: menusShown().length, titles: titles().length, freeze: freezeItems(), ...now() };
								await closeMenus();
								await key('Escape');

								// The column grips in the band above the pinned header: a click selects the column, a drag moves it.
								const gripOf = async (column) => {
									const cell = inCell(0, column);
									await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cell.x, y: cell.y });
									await frames(3);
									const grip = topCell(0, column).querySelector('.table-col-drag-handle');
									const r = grip?.getBoundingClientRect();
									const point = r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null;
									return point && { ...point, hit: document.elementFromPoint(point.x, point.y)?.closest('.table-col-drag-handle') === grip };
								};
								const grip = await gripOf(2);
								if (grip) await mouse(grip);
								out.grip = { hit: !!grip?.hit, ...now() };
								await key('Escape');
								await still();
								top = view.scrollDOM.scrollTop;
								const names = (cells) => cells.map((cell) => cell.replace(TABLE_MARK, '').trim().split(' ').slice(0, 2).join(' '));
								const grip2 = await gripOf(2);
								const landOn = topCell(0, 4).getBoundingClientRect();
								if (grip2) {
									const end = { x: Math.round(landOn.left + landOn.width * 0.75), y: grip2.y };
									await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x: grip2.x, y: grip2.y, button: 'left', clickCount: 1 });
									for (let i = 1; i <= 10; i++) {
										await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(grip2.x + ((end.x - grip2.x) * i) / 10), y: grip2.y, button: 'left', buttons: 1 });
										await frames(2);
									}
									await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x: end.x, y: end.y, button: 'left', clickCount: 1 });
									await sleep(700);
									await frames(6);
								}
								out.column = {
									hit: !!grip2?.hit,
									order: names(view.state.doc.lineAt(model.from).text.split('|').slice(1, -1)).slice(0, 6).join(),
									shown: names(Array.from(rail()?.table.table.rows[0]?.cells ?? []).map((cell) => cell.textContent)).slice(1, 6).join(),
									lined: lined(against()),
									moved: moved(),
									crashed: crashed(view),
								};
								out.column.undone = await putBack();
								await key('Escape');
								await deepDown();

								// A sideways swipe with the pointer over the pinned rows moves the table; a wheel down scrolls the note.
								const over = inCell(0, 3);
								top = view.scrollDOM.scrollTop;
								await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: over.x, y: over.y });
								await cdp.sendCommand('Input.synthesizeScrollGesture', { x: over.x, y: over.y, xDistance: -240, yDistance: 0, speed: 1200, gestureSourceType: 'mouse', preventFling: true });
								await sleep(300);
								await frames(4);
								out.swiped = { onTop: over.onTop, scroll: round(model.sideways().scroll), moved: moved(), lined: lined(against()) };
								const hit = document.elementFromPoint(over.x, over.y);
								await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseWheel', x: over.x, y: over.y, deltaX: 0, deltaY: 300 });
								await sleep(400);
								await frames(4);
								out.wheeled = { onTop: !!hit && !!rail()?.box.contains(hit), moved: moved(), scroll: round(model.sideways().scroll) };
								await deepDown();

								// Links in the pinned Row 1: Cmd with the pointer over one shows its preview, and a click follows it. What a
								// click opens is recorded and held back, so the run stays in this note and no browser comes forward.
								const followed = [];
								const openLinkText = app.workspace.openLinkText;
								const windowOpen = window.open;
								app.workspace.openLinkText = (...args) => (followed.push(['note', args[0], args[1], String(args[2])].join()), Promise.resolve());
								window.open = (...args) => (followed.push(['web', args[0]].join()), null);
								const heard = [];
								const hoverRef = app.workspace.on('hover-link', (info) => heard.push(`${info.source}:${info.linktext}`));
								const previewsShown = () => Array.from(document.querySelectorAll('.popover.hover-popover')).filter((p) => p.isConnected);
								try {
									const onLink = (el) => {
										const r = el.getClientRects()[0] ?? el.getBoundingClientRect();
										return { x: Math.round(r.left + Math.min(r.width / 2, 20)), y: Math.round(r.top + r.height / 2) };
									};
									const inner = topCell(1, 1)?.querySelector('a.internal-link');
									const innerAt = inner && onLink(inner);
									const hitLink = !!innerAt && document.elementFromPoint(innerAt.x, innerAt.y) === inner;
									if (innerAt) {
										await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: innerAt.x - 3, y: innerAt.y });
										await sleep(900);
									}
									const plain = previewsShown().length;
									if (innerAt) {
										await cdp.sendCommand('Input.dispatchKeyEvent', { key: 'Meta', code: 'MetaLeft', windowsVirtualKeyCode: 91, type: 'rawKeyDown', modifiers: 4 });
										await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: innerAt.x, y: innerAt.y, modifiers: 4 });
										for (let i = 0; i < 20 && !previewsShown().length; i++) await sleep(100);
									}
									const withCmd = previewsShown().length;
									await cdp.sendCommand('Input.dispatchKeyEvent', { key: 'Meta', code: 'MetaLeft', windowsVirtualKeyCode: 91, type: 'keyUp', modifiers: 0 });
									const away = inCell(0, 2);
									await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: away.x, y: away.y });
									for (let i = 0; i < 30 && previewsShown().length; i++) await sleep(100);
									for (const popover of previewsShown()) popover.remove();
									const before = now();
									if (innerAt) await mouse(innerAt);
									// A web address, in column 4: the table slides until its link shows.
									let outer = topCell(1, 4)?.querySelector('a.external-link');
									const box = model.sidewaysBox();
									if (outer && box) await slideTo(model.sideways().scroll + outer.getBoundingClientRect().left - (box.left + box.width / 2));
									outer = topCell(1, 4)?.querySelector('a.external-link');
									const outerAt = outer && onLink(outer);
									const hitOuter = !!outerAt && document.elementFromPoint(outerAt.x, outerAt.y) === outer;
									if (hitOuter) await mouse(outerAt);
									const after = now();
									out.links = { hitLink, hitOuter, plain, withCmd, heard: Array.from(new Set(heard)).join(), followed: followed.join(' '), kept: before.selected === after.selected && before.anchor === after.anchor, open: after.open };
								} finally {
									app.workspace.openLinkText = openLinkText;
									window.open = windowOpen;
									app.workspace.offref(hoverRef);
								}
								await deepDown();

								// The corner, where the frozen column meets the frozen rows.
								await mouse(inCell(0, 3));
								await still();
								const corner = rail()?.corner?.table.rows[0]?.cells[0];
								const cornerAt = inCell(0, 0);
								const cornerBox = corner?.getBoundingClientRect();
								top = view.scrollDOM.scrollTop;
								// Opened, the corner shows the freeze mark, which wraps in the narrow column and grows the header; CodeMirror
								// moves the note's scroll by as much, to keep the rows on screen still. So a row on screen tells whether the
								// note moved, not the scroll (BMT-174). The cell's own editor then scrolled the note back up most of the way, to a
								// caret it read where the carried row was before the note moved (BMT-182). The rows are read again after
								// Escape, and once more for the corner opened by a press.
								const cornerRow = bodyRow();
								const cornerRowTop = cornerRow?.getBoundingClientRect().top;
								const rowNow = () => (cornerRow?.isConnected && cornerRowTop !== undefined ? round(cornerRow.getBoundingClientRect().top - cornerRowTop) : NaN);
								await mouse(cornerAt);
								const cornerClick = now();
								await mouse(cornerAt, { count: 2 });
								await sleep(400);
								await still();
								const cornerEditor = preview.openCell(view)?.view.dom.getBoundingClientRect();
								out.corner = { isCorner: !!corner && cornerAt.onTop && topCell(0, 0) === corner, clicked: cornerClick.selected, clickOpen: cornerClick.open, open: now().open, moved: moved(), rowMoved: rowNow(), editorOff: cornerEditor && cornerBox ? round(cornerEditor.top - cornerBox.top) : NaN, editorIn: !!cornerEditor && !!cornerBox && cornerEditor.left >= cornerBox.left - 1 && cornerEditor.right <= cornerBox.right + 1 };
								await key('Escape');
								await sleep(300);
								await frames(4);
								out.corner.left = now().open;
								await still();
								out.corner.rowLeft = rowNow();
								// A press that opens it, as a click did before BMT-137, from another cell selected.
								await mouse(inCell(0, 3));
								await still();
								const pressedFrom = rowNow();
								preview.setClickSelects(false);
								try {
									await mouse(cornerAt);
									await sleep(400);
									await still();
									out.corner.pressed = { open: now().open, rowMoved: round(rowNow() - pressedFrom) };
									await key('Escape');
									await sleep(300);
									await frames(4);
									await still();
									out.corner.pressed.left = now().open;
									out.corner.pressed.rowLeft = round(rowNow() - pressedFrom);
								} finally {
									preview.setClickSelects(true);
								}
								out.corner.against = against();
								out.corner.lined = lined(out.corner.against);
								out.corner.text = view.state.doc.toString() === textBefore;
								out.corner.crashed = crashed(view);
								await key('Escape');

								// Typed until the frozen rows are taller than half the pane, the corner deep in the table keeps them pinned while
								// it's open, and the rows on screen still: with the pause, and written on every key. Rows past half the pane
								// stopped pinning, which took the note to the open cell's real row at the table's top (BMT-196). Closed, the mark
								// no longer shows, so they're under half and pin by the rule again.
								const frozenHigh = () => (model.pins.heights ?? []).reduce((sum, height) => sum + height, 0);
								out.tall = [];
								for (const hold of [500, 0]) {
									await deepDown();
									await mouse(inCell(0, 3));
									await still();
									const tallRow = bodyRow();
									const tallRowTop = tallRow?.getBoundingClientRect().top;
									const tallBy = () => (tallRow?.isConnected && tallRowTop !== undefined ? round(tallRow.getBoundingClientRect().top - tallRowTop) : NaN);
									const each = { hold, words: 0 };
									holdFor(hold);
									try {
										await mouse(inCell(0, 0), { count: 2 });
										await sleep(400);
										await still();
										const opened = preview.openCell(view);
										each.open = at(opened?.cell);
										// At the text's end, past the mark: typed inside it, the mark breaks and the table unfreezes.
										opened?.view.dispatch({ selection: { anchor: opened.view.state.doc.length } });
										for (const word of ['meadow', 'lantern', 'harbor', 'willow', 'thistle', 'orchard', 'copper', 'pebble', 'river', 'canvas', 'bramble', 'sorrel', 'clover', 'fennel', 'juniper', 'hazel', 'marigold', 'nettle', 'yarrow', 'tansy']) {
											if (frozenHigh() * 2 > view.scrollDOM.clientHeight) break;
											await cdp.sendCommand('Input.insertText', { text: ` ${word}` });
											await sleep(150);
											await frames(3);
											each.words++;
										}
										await sleep(900);
										await still();
										Object.assign(each, { pane: view.scrollDOM.clientHeight, high: round(frozenHigh()), headed: model.pins.headed, stillOpen: now().open, rowBy: tallBy() });
										await key('Escape');
										await sleep(400);
										await frames(6);
										await still();
										Object.assign(each, { closed: now().open === '-', highAfter: round(frozenHigh()), headedAfter: model.pins.headed, rowLeft: tallBy(), lined: lined(against()), crashed: crashed(view) });
									} finally {
										holdFor(0);
									}
									each.undone = await putBack();
									await key('Escape');
									out.tall.push(each);
								}

								// Near the table's top, its header just pinned, its first body row 30 px above the pane's top: the corner's growth
								// took that row below the pane's top, so the note didn't move with it, as in a table of one block (BMT-197).
								await slideTo(0);
								await aimTop(100);
								const headNow = () => model.blocks[0]?.thead?.rows[0]?.getBoundingClientRect().height ?? 0;
								await aim(() => (model.blocks[0]?.table.isConnected ? model.blocks[0].table.getBoundingClientRect().top : NaN), () => view.scrollDOM.getBoundingClientRect().top - 30 - headNow());
								await still();
								await mouse(inCell(0, 3));
								await still();
								const nearRow = bodyRow();
								const nearRowTop = nearRow?.getBoundingClientRect().top;
								const nearBy = () => (nearRow?.isConnected && nearRowTop !== undefined ? round(nearRow.getBoundingClientRect().top - nearRowTop) : NaN);
								const headWas = headNow();
								await mouse(inCell(0, 0), { count: 2 });
								await sleep(400);
								await still();
								out.nearTop = { headed: model.pins.headed, open: now().open, grew: round(headNow() - headWas), rowBy: nearBy() };
								await key('Escape');
								await sleep(300);
								await frames(4);
								await still();
								Object.assign(out.nearTop, { left: now().open, rowLeft: nearBy(), text: view.state.doc.toString() === textBefore, crashed: crashed(view) });
								await key('Escape');
								return out;
							};
							// A click selects a cell, as it does for everyone: the script's other sections have it open one.
							preview.setClickSelects(true);
							// How far the note may move as a pinned cell opens deep down. It moved 19.5 to 20.5 px under Baseline until
							// BMT-174, as the open cell wrapped its widest word onto a line more, which grew the header.
							const STILL = 1;
							let one;
							try {
								one = await presses();
							} finally {
								preview.setClickSelects(false);
							}
							check('Header 10: deep in the table, a click on a header cell selects the real cell, with the keyboard in the note and the note still', one.click.onTop && one.click.selected === '0,2' && one.click.open === '-' && one.click.focus && Math.abs(one.click.moved) <= 1, one.click);
							check('Header 11: a double-click opens it where it\'s pinned, and a press there reaches the open cell under the header', one.open.open === '0,2' && one.open.reaches && one.open.editorFocus && Math.abs(one.open.moved) <= STILL && one.open.editorOff >= -1 && one.open.editorOff < one.open.cellTall, one.open);
							check('Header 12: a line that wraps in the open header cell moves the pinned row under it down, and a body row far below stays where it is', one.typed.pinnedBy > 8 && Math.abs(one.typed.bodyBy) <= 1 && one.typed.crashed === 0, one.typed);
							check('Header 13: Tab opens the next pinned cell, and Escape leaves the header whole', one.tabbed.open === '0,3' && one.left.open === '-' && one.left.selected === '0,3' && one.left.lined && one.left.undone, { tabbed: one.tabbed, left: one.left });
							check('Header 14: a drag from one header cell across to a third selects the range, and Shift with a click on a cell of the pinned row under it stretches the range there', one.dragged.anchor === '0,1' && one.dragged.selected === '0,3' && one.dragged.open === '-' && one.stretched.anchor === '0,1' && one.stretched.selected === '1,2', { dragged: one.dragged, stretched: one.stretched });
							check('Header 15: a right-click inside the range shows the range\'s menu, one menu with no freeze items, and the range stays', one.rangeMenu.menus === 1 && one.rangeMenu.clear && one.rangeMenu.freeze === 0 && one.rangeMenu.anchor === '0,1', one.rangeMenu);
							check('Header 16: a right-click on a header cell outside it selects that cell and shows one menu, with the freeze items', one.cellMenu.menus === 1 && one.cellMenu.freeze >= 3 && one.cellMenu.onTop && one.cellMenu.selected === '0,3', one.cellMenu);
							check('Header 17: a click on the grip above a pinned header cell selects its column, top to bottom', one.grip.hit && [one.grip.selected, one.grip.anchor].sort().join(' ') === `0,2 ${model.grid.rows - 1},2`, one.grip);
							check('Header 18: a drag of that grip moves the column, and the header shows the new order', one.column.hit && one.column.order !== 'Name,Column 1,Column 2,Column 3,Column 4,Column 5' && one.column.order.startsWith(`Name,${one.column.shown}`.slice(0, 30)) && one.column.lined && one.column.undone && one.column.crashed === 0, one.column);
							check('Header 19: a sideways swipe with the pointer over the header moves the table and the header with it, and the note not at all', one.swiped.onTop && one.swiped.scroll > 150 && Math.abs(one.swiped.moved) <= 1 && one.swiped.lined, one.swiped);
							check('Header 20: a wheel down over the header scrolls the note, and the table stays where it is sideways', one.wheeled.onTop && one.wheeled.moved > 100 && Math.abs(one.wheeled.scroll - one.swiped.scroll) <= 0.5, one.wheeled);
							check('Header 21: with the pointer over a link in the pinned row, no preview shows until Cmd is held, and a click on a note\'s link or a web address opens it', one.links.hitLink && one.links.hitOuter && one.links.plain === 0 && one.links.withCmd === 1 && one.links.heard === 'editor:Table 50 by 8' && one.links.followed === `note,Table 50 by 8,${note}.md,false web,https://example.com/lantern` && one.links.open === '-', one.links);
							check('Header 22: a click on the corner cell selects the real cell, and a double-click or a press opens it in place, the rows under it still while it\'s open and after Escape', one.corner.isCorner && one.corner.clicked === '0,0' && one.corner.clickOpen === '-' && one.corner.open === '0,0' && one.corner.editorIn && one.corner.left === '-' && Math.abs(one.corner.rowMoved) <= 1 && Math.abs(one.corner.rowLeft) <= 1 && one.corner.pressed?.open === '0,0' && one.corner.pressed.left === '-' && Math.abs(one.corner.pressed.rowMoved) <= 1 && Math.abs(one.corner.pressed.rowLeft) <= 1 && one.corner.lined && one.corner.text && one.corner.crashed === 0, one.corner);
							check('Header 25: deep in the table, the corner typed until the frozen rows are taller than half the pane keeps them pinned and the rows on screen still, with the pause and written on every key; closed, they pin again and the rows are still where they were', one.tall.length === 2 && one.tall.every((t) => t.open === '0,0' && t.words > 0 && t.high * 2 > t.pane && t.headed && t.stillOpen === '0,0' && Math.abs(t.rowBy) <= 1 && t.closed && t.highAfter * 2 <= t.pane && t.headedAfter && Math.abs(t.rowLeft) <= 1 && t.lined && t.crashed === 0), one.tall);
							check('Header 26: near the table\'s top, with its header just pinned, the corner opened and closed keeps the rows on screen still', one.nearTop.headed && one.nearTop.open === '0,0' && one.nearTop.grew > 20 && Math.abs(one.nearTop.rowBy) <= 1 && one.nearTop.left === '-' && Math.abs(one.nearTop.rowLeft) <= 1 && one.nearTop.text && one.nearTop.crashed === 0, one.nearTop);


							// The table's settings turn the header off and on at once: `freeze none` in their place, then them back.
							const markWas = tableMark(view.state.doc.toString()) ?? '';
							const markAt = markWas ? view.state.doc.toString().indexOf(markWas) : -1;
							const marked = { found: markAt >= 0 };
							if (markAt >= 0) {
								view.dispatch({ changes: { from: markAt, to: markAt + markWas.length, insert: freezeMark(0, 0) } });
								await sleep(500);
								await frames(6);
								marked.off = { tracks: tracks().length, pinned: models(view)[0]?.pins.pinned.rows, left: view.contentDOM.querySelectorAll('.selectable-tables-rail, .selectable-tables-strip').length };
								view.dispatch({ changes: { from: markAt, to: markAt + freezeMark(0, 0).length, insert: markWas } });
								await sleep(500);
								await frames(6);
								await aimRow(1000);
								marked.on = { tracks: tracks().length, ...against() };
							}
							check('Header 23: with the table\'s mark set to freeze nothing the header is gone at once, and with the mark back it pins again', marked.found && marked.off.tracks === 0 && !marked.off.pinned && marked.off.left === 0 && marked.on.tracks === 1 && lined(marked.on) && Math.abs(marked.on.top) <= 0.5 && crashed(view) === 0, marked);

							// A table edited across 100 rows both ways: at 99 rows it's one block, whose real rows pin, with no header; at 101
							// it's two, and the one header pins; and back.
							const file = app.vault.getAbstractFileByPath(`${note}.md`);
							const text = view.state.doc.toString().split('\n');
							const headLine = view.state.doc.lineAt(model.from).number - 1;
							const end = view.state.doc.lineAt(model.to).number;
							const sized = (rows) => [...text.slice(0, headLine + 2 + rows), ...text.slice(end)].join('\n');
							const across = [];
							for (const rows of [99, 101, 99]) {
								await app.vault.modify(file, sized(rows));
								await sleep(1500);
								const table = models(view)[0];
								view.dispatch({ effects: view.constructor.scrollIntoView(view.state.doc.line(view.state.doc.lineAt(table.from).number + 2 + 40).from, { y: 'start' }) });
								await sleep(700);
								await frames(6);
								const single = table.blockCount === 1;
								const real = table.blocks[0]?.thead;
								const top = single ? real?.rows[0]?.getBoundingClientRect().top : table.pins.head?.rail.table.table.rows[0]?.getBoundingClientRect().top;
								across.push({
									rows,
									blocks: table.blockCount,
									tracks: tracks().length,
									copies: view.contentDOM.querySelectorAll('.selectable-tables-rail:not(.selectable-tables-shade-rail), .selectable-tables-copy-table, .selectable-tables-corner').length,
									pinned: table.pins.pinned.rows,
									off: round((top ?? NaN) - pinAt()),
									sticks: !!real?.isConnected && real.classList.contains('selectable-tables-pinned-row'),
									crashed: crashed(view),
								});
							}
							check('Header 24: a table cut to 99 rows pins its real rows with no header, grown to 101 it pins the one header, and cut back to 99 its real rows again', across.length === 3 && across.every((each, i) => each.pinned && Math.abs(each.off) <= 1 && each.copies === 0 && each.crashed === 0 && (i === 1 ? each.blocks === 2 && each.tracks === 1 && !each.sticks : each.blocks === 1 && each.tracks === 0 && each.sticks)), across);
						} finally {
							model.setSelected(false);
							view.dom.classList.remove('selectable-tables-selected');
							if (side.collapsed !== sideWas) (sideWas ? side.collapse() : side.expand());
							if (document.body.classList.contains('theme-dark') !== (scheme === 'obsidian')) app.changeTheme(scheme);
							const file = app.vault.getAbstractFileByPath(`${note}.md`);
							if ((await app.vault.read(file)) !== textBefore) await app.vault.modify(file, textBefore);
							await sleep(300);
						}
					});
					// --- A table's box changing width while the note's text keeps its own (BMT-205): under Baseline's wider
					// table widths the box follows the pane, and a note's own cssclasses can set it, but the columns were fitted
					// again only when the text's width changed. Each change is made after a fit, as a user makes it: a theme's
					// class with Obsidian's css-change, as a theme's settings send it, then the pane made wider and narrower by the
					// left sidebar, with the note's text at its line width under Baseline; or the note opened in a tab whose last
					// note was fitted at the standard width. Each time the fit's room is the box's, the table is drawn as wide as
					// its fit, a table wider than its box slides with its bar, and the long table's header and a short table's
					// shadow under its pinned rows span the table.
					await part(async () => {
						const WIDTHS = ['table-100', 'table-wide', 'table-max', 'maximize-tables', 'maximize-tables-auto'];
						const LOOKS = [
							['Baseline', ['table-100', 'table-wide', 'table-max']],
							['Minimal', ['table-wide', 'table-max', 'table-100', 'maximize-tables', 'maximize-tables-auto']],
						];
						const themeWas = app.customCss.theme;
						const widthsWere = WIDTHS.filter((cls) => document.body.classList.contains(cls));
						const collapsedWas = side.collapsed;
						const files = [note, 'Frozen tables'].map((name) => app.vault.getAbstractFileByPath(`${name}.md`));
						const textsWere = await Promise.all(files.map((file) => app.vault.read(file)));
						const settled = async (ms) => {
							await sleep(ms);
							await frames(6);
						};
						const lookIs = async (theme, cls) => {
							if (app.customCss.theme !== theme) app.customCss.setTheme(theme);
							document.body.classList.remove(...WIDTHS);
							if (cls) document.body.classList.add(cls);
							app.workspace.trigger('css-change');
							await settled(900);
						};
						const paneIs = async (narrow) => {
							if (narrow) side.expand();
							else side.collapse();
							await settled(900);
						};
						// The table's box: the box around a long table's blocks, or a short table's one block.
						const boxOf = (m) => view.contentDOM.querySelector(`.selectable-tables-blocks[data-selectable-tables-table="${m.id}"]`) ?? m.blocks.find((block) => block?.dom.isConnected)?.dom ?? null;
						// The room the table's box gives it now and the room its columns were fitted to, how wide it's drawn and how
						// wide its fit is, and how wide the long table's header and the shadow under pinned rows are.
						const fitOf = (m) => {
							const box = boxOf(m);
							const block = m?.blocks.find((each) => each?.dom.isConnected);
							if (!box || !block) return { drawn: false };
							const style = getComputedStyle(box);
							const copy = m.pins.head?.rail.table.table ?? null;
							const shade = m.pins.head?.rail.shade ?? m.pins.parts.get(block)?.shadeRail?.shade ?? null;
							return {
								drawn: true,
								room: round(box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)),
								fitRoom: round(m.metrics?.available ?? NaN),
								table: round(block.table.getBoundingClientRect().width),
								fit: round(parseFloat(block.table.style.width)),
								slides: m.slides,
								bar: !!m.sideways().bar,
								header: copy ? round(copy.getBoundingClientRect().width) : null,
								shade: shade ? round(shade.getBoundingClientRect().width) : null,
								text: round(view.contentDOM.clientWidth),
							};
						};
						const fitted = (f) => f.drawn && Math.abs(f.room - f.fitRoom) <= 1 && Math.abs(f.table - f.fit) <= 1 && (f.slides ? f.bar : f.table <= f.room + 1) && (f.header === null || Math.abs(f.header - f.table) <= 1) && (f.shade === null || Math.abs(f.shade - f.table) <= 1);
						// The long table at rest, pinned deep in it, and slid to its far end there, if it slides.
						const longAt = async () => {
							model = models(view)[0];
							await aimTop(-40);
							const rest = against();
							await aimRow(1000);
							const pinned = against();
							const fit = fitOf(model);
							const slide = model.sideways().slide ?? 0;
							let slid = null;
							if (slide > 0) {
								await slideTo(slide);
								slid = against();
								await slideTo(0);
							}
							return { rest, pinned, slid, fit };
						};
						const linedAt = (o) => [o.rest, o.pinned, o.slid].every((r) => r === null || (r.off <= 1 && r.same && r.cells > 0)) && fitted(o.fit) && o.fit.header !== null && o.fit.shade !== null;
						// Plants, a short frozen table, 300 px past its top, where its rows pin.
						const plants = () => models(view).find((m) => frozenAs(view.state.doc.lineAt(m.from).text) === '2 1') ?? null;
						const shortAt = async () => {
							for (let i = 0; i < 6 && !plants()?.blocks[0]?.table.isConnected; i++) {
								view.dispatch({ effects: view.constructor.scrollIntoView(plants()?.from ?? view.state.doc.toString().indexOf('## Plants'), { y: 'start' }) });
								await settled(300);
							}
							const m = plants();
							if (!m?.blocks[0]?.table.isConnected) return { fit: { drawn: false } };
							for (let i = 0; i < 8; i++) {
								const off = m.blocks[0].table.getBoundingClientRect().top - pinAt() + 300;
								if (Math.abs(off) < 0.3) break;
								view.scrollDOM.scrollTop += off;
								await frames(3);
							}
							await settled(200);
							const fit = fitOf(m);
							// Slid to its far end, a table wider than its box shows its last column whole, inside the box.
							let end = null;
							const bar = m.sideways().bar;
							if (fit.slides && bar) {
								bar.scrollLeft = bar.scrollWidth;
								await frames(4);
								const box = boxOf(m);
								const row = m.blocks[0].table.tBodies[0]?.rows[0];
								const last = row?.cells[row.cells.length - 1];
								if (box && last) {
									const inner = box.getBoundingClientRect().right - box.clientLeft - parseFloat(getComputedStyle(box).paddingRight);
									end = round(inner - last.getBoundingClientRect().right);
								}
								bar.scrollLeft = 0;
								await frames(4);
							}
							return { pinned: m.pins.pinned.rows, fit, end };
						};
						const found = { baseline: [], minimal: [], own: [], short: [] };
						try {
							view = await open(note);
							await settled(600);
							for (const [theme, classes] of LOOKS) {
								if (!app.customCss.themes[theme]) continue;
								for (const cls of classes) {
									await paneIs(true);
									await lookIs(theme, cls);
									for (const narrow of [false, true]) {
										await paneIs(narrow);
										found[theme.toLowerCase()].push({ cls, pane: narrow ? 'narrower' : 'wider', ...(await longAt()) });
									}
								}
							}
							// A note's own table width, in its properties, opened in a tab that last showed Table 50 by 8, fitted at the
							// standard width.
							await app.vault.modify(files[0], `---\ncssclasses: table-100\n---\n${textsWere[0]}`);
							await sleep(600);
							for (const [theme] of LOOKS) {
								if (!app.customCss.themes[theme]) continue;
								await paneIs(false);
								view = await open('Table 50 by 8');
								await lookIs(theme, null);
								view = await open(note);
								await settled(900);
								found.own.push({ theme, classed: !!view.dom.closest('.table-100'), ...(await longAt()) });
							}
							await app.vault.modify(files[0], textsWere[0]);
							await sleep(600);
							view = await open('Frozen tables');
							await settled(600);
							for (const [theme, classes] of LOOKS) {
								if (!app.customCss.themes[theme]) continue;
								for (const cls of classes) {
									await paneIs(true);
									await lookIs(theme, cls);
									for (const narrow of [false, true]) {
										await paneIs(narrow);
										found.short.push({ theme, cls, pane: narrow ? 'narrower' : 'wider', ...(await shortAt()) });
									}
								}
							}
						} finally {
							document.body.classList.remove(...WIDTHS);
							document.body.classList.add(...widthsWere);
							if (app.customCss.theme !== themeWas) app.customCss.setTheme(themeWas);
							app.workspace.trigger('css-change');
							if (side.collapsed !== collapsedWas) (collapsedWas ? side.collapse() : side.expand());
							for (const [i, file] of files.entries()) if ((await app.vault.read(file)) !== textsWere[i]) await app.vault.modify(file, textsWere[i]);
							await sleep(300);
						}
						const all = (list, ok) => list.length > 0 && list.every(ok);
						// Under Baseline the note's text stays at its line width as the pane changes, so only the box changes.
						const sameText = found.baseline.every((o) => found.baseline.every((other) => other.cls !== o.cls || Math.abs(other.fit.text - o.fit.text) <= 1));
						check('Header 27: under Baseline\'s table widths (100% pane width, Wide, Maximum), with the pane made wider, then narrower, and the note\'s text at its line width, Frozen table 2000 by 12 is fitted to its box each time, and its pinned header spans the table with each cell over its column, at rest, pinned and slid sideways', all(found.baseline, linedAt) && sameText, { sameText, found: found.baseline });
						check('Header 28: the same under Minimal\'s table widths (Wide, Max, 100%, and its two that fit tables to the page)', all(found.minimal, linedAt), found.minimal);
						check('Header 29: with its own table width in its properties (cssclasses: table-100), opened in a tab that last showed Table 50 by 8, Frozen table 2000 by 12 is fitted to its box and its header lines up, under Baseline and Minimal, and under Minimal the table fills the pane', found.own.length === LOOKS.length && found.own.every((o) => o.classed && linedAt(o) && (o.theme !== 'Minimal' || o.fit.slides || Math.abs(o.fit.table - o.fit.room) <= 1)), found.own);
						check('Header 30: Plants, a short frozen table, under each of those widths with the pane made wider, then narrower: fitted to its box, the shadow under its pinned rows spans the table, and a table wider than its box slides, with its bar, as far as its last column, shown whole', all(found.short, (o) => o.pinned > 0 && fitted(o.fit) && o.fit.shade !== null && (!o.fit.slides || (o.end !== null && o.end >= -1 && o.end <= 24))), found.short);
					});
				}
				// --- A table whose cells wrap, laid out again for a new width in one step (BMT-213): every row's height changes at
				// once, and the row at the pane's top stays there, as far into it as it was, with the rows in the pane drawn. In
				// BMT-205 Wrapping table, 400 rows whose cells wrap, so a block of 100 rows is many panes tall, and a short copy of
				// its first 80 rows. Each width is changed as a user changes it: a theme's class with Obsidian's css-change, a
				// pane split and closed, readable line length, the left sidebar. Alone with window.__checkCellsOnly and
				// __checkLayoutsOnly both true.
				if (!window.__checkCellsOnly || window.__checkLayoutsOnly) {
					preview.use(true);
					await sleep(400);
					const note = 'BMT-205 Wrapping table';
					const shortNote = 'Layouts check short table';
					const WIDTHS = ['table-100', 'table-wide', 'table-max'];
					const themeWas = app.customCss.theme;
					const widthsWere = WIDTHS.filter((cls) => document.body.classList.contains(cls));
					const readableWas = app.vault.getConfig('readableLineLength');
					// Whether the vault's app.json names readable line length, so a run that set it and put it back leaves the file as it was.
					const readableSaved = Object.prototype.hasOwnProperty.call(app.vault.config ?? {}, 'readableLineLength');
					const side = app.workspace.leftSplit;
					const collapsedWas = side.collapsed;
					const file = app.vault.getAbstractFileByPath(`${note}.md`);
					const textWas = file ? await app.vault.read(file) : null;
					const wideNote = 'Layouts check wide table';
					const found = { theme: [], split: [], readable: [], open: null, short: [], sidebar: [], sidebarFit: [], wheel: null, frozen: [], wideBar: null, wideHead: null };
					let extra = null;
					const settled = async (ms = 900) => {
						await sleep(ms);
						await frames(6);
					};
					const round = (n) => Math.round(n * 100) / 100;
					// The same row at the pane's top, as far into it, as a share of its height, within 2 px, and rows drawn.
					const held = (was, now) => was.row !== null && now.row === was.row && Math.abs(now.into - (was.into / was.height) * now.height) <= 2 && now.drawn > 0 && !now.gap && now.crashed === 0;
					try {
						if (!file) throw new Error(`no note ${note}`);
						if (!side.collapsed) side.collapse();
						let view;
						const modelOf = () => models(view)[0];
						// The row at the pane's top, from the rows drawn in the page, how far into it, and how many rows are drawn in
						// the pane, and whether the pane's top is in the space CodeMirror leaves for lines it hasn't drawn.
						const atTop = () => {
							const model = modelOf();
							const sc = view.scrollDOM;
							const pane = sc.getBoundingClientRect().top;
							let top = null;
							let drawn = 0;
							for (const [row, tr] of model?.rendered ?? []) {
								if (!tr.isConnected) continue;
								const r = tr.getBoundingClientRect();
								if (r.top <= pane && r.bottom > pane) top = { row, into: round(pane - r.top), height: round(r.height) };
								if (r.height > 0 && r.bottom > pane && r.top < pane + sc.clientHeight) drawn++;
							}
							const gap = Array.from(view.contentDOM.querySelectorAll('.cm-gap')).some((g) => {
								const r = g.getBoundingClientRect();
								return r.height > 0 && r.top <= pane + 4 && r.bottom > pane + 4;
							});
							return { ...(top ?? { row: null }), drawn, gap, width: round(view.contentDOM.clientWidth), crashed: crashed(view) };
						};
						// Scrolled to a share of the note. A jump this far can leave CodeMirror's viewport undrawn, when one block fills
						// it (a CodeMirror bug apart from this one): an empty transaction draws it.
						const place = async (share) => {
							const sc = view.scrollDOM;
							sc.scrollTop = share * (sc.scrollHeight - sc.clientHeight);
							await settled(600);
							view.dispatch({});
							await settled(400);
							return atTop();
						};
						// A change to the width and back, from a place in the note: the row at the top each time.
						// Each change has to lay the table out again: its shape's number moves on.
						const both = async (share, to, back, label) => {
							const was = await place(share);
							const shape = modelOf()?.shapeId;
							await to();
							await settled();
							const changed = atTop();
							const shapeChanged = modelOf()?.shapeId;
							await back();
							await settled();
							const after = atTop();
							const laidOut = shapeChanged !== shape && modelOf()?.shapeId !== shapeChanged;
							return { label, share, was, changed, after, laidOut, ok: laidOut && held(was, changed) && held(was, after) };
						};
						const widthIs = async (cls) => {
							document.body.classList.remove(...WIDTHS);
							if (cls) document.body.classList.add(cls);
							app.workspace.trigger('css-change');
						};
						const themeIs = async (theme) => {
							if (app.customCss.theme !== theme) app.customCss.setTheme(theme);
							await widthIs(null);
							await settled(1500);
						};
						const split = async () => {
							extra = app.workspace.getLeaf('split', 'vertical');
						};
						const unsplit = async () => {
							extra?.detach();
							extra = null;
						};
						const readable = (on) => async () => {
							app.vault.setConfig('readableLineLength', on);
						};
						const all = (list) => list.length > 0 && list.every((o) => o.ok);
						// Every part's theme: the run's own, or Baseline when it has none.
						const themeOn = async () => {
							if (app.customCss.theme !== (themeWas || 'Baseline')) await themeIs(themeWas || 'Baseline');
						};
						await part(async () => {
							view = await open(note);
							await settled(1500);
							progress('layouts: a theme\'s table width');
							for (const theme of ['Baseline', 'Minimal']) {
								await themeIs(theme);
								for (const share of [0.45, 0.2, 0.8]) found.theme.push({ theme, ...(await both(share, () => widthIs('table-100'), () => widthIs(null), 'table-100')) });
							}
							await themeIs(themeWas || 'Baseline');
							progress('layouts: a pane split, readable line length');
							for (const share of [0.45, 0.3]) found.readable.push(await both(share, readable(!readableWas), readable(readableWas), 'readable line length'));
							// With readable line length on, the note's text is narrower than this table's narrowest fit, so a split changes
							// no row's height: the splits run with it off, the text as wide as the pane.
							app.vault.setConfig('readableLineLength', false);
							await settled();
							for (const share of [0.45, 0.7]) found.split.push(await both(share, split, unsplit, 'split'));
							// A cell open near the pane's top stays open, and in view, through a split and back.
							{
								const was = await place(0.45);
								const model = modelOf();
								const row = was.row ?? 0;
								model.openCell({ row: Math.min(model.count - 1, row + 1), column: 2 });
								await settled(600);
								const openNow = () => {
									const cell = preview.openCell(view);
									const r = cell?.view?.dom?.getBoundingClientRect();
									const sc = view.scrollDOM.getBoundingClientRect();
									return { open: !!cell, row: cell?.cell?.row, inView: !!r && r.bottom > sc.top && r.top < sc.bottom };
								};
								// Opening the cell scrolls it into view as it always has: the row held is the one at the top once it's open.
								const opened = { ...openNow(), top: atTop() };
								await split();
								await settled();
								const splitNow = { ...openNow(), top: atTop() };
								await unsplit();
								await settled();
								const back = { ...openNow(), top: atTop() };
								found.open = { was, opened, splitNow, back };
								await cdp.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
								await cdp.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
								await settled(400);
							}
							app.vault.setConfig('readableLineLength', readableWas);
							await settled();
							progress('layouts: the left sidebar');
							// The left sidebar opened and closed, with readable line length off: the text's width changes with the pane.
							app.vault.setConfig('readableLineLength', false);
							await settled();
							for (const share of [0.45, 0.6]) found.sidebar.push(await both(share, async () => side.expand(), async () => side.collapse(), 'sidebar, readable line length off'));
							app.vault.setConfig('readableLineLength', readableWas);
							await settled();
							// Under Baseline's 100% pane width with readable line length on, the box follows the pane and the text doesn't:
							// the columns are fitted again once the room holds still (BMT-205), three times over.
							if (app.customCss.theme === 'Baseline' && readableWas) {
								await widthIs('table-100');
								await settled(1500);
								const was = await place(0.45);
								const rounds = [];
								for (let i = 0; i < 3; i++) {
									side.expand();
									await settled(1200);
									const opened = atTop();
									side.collapse();
									await settled(1200);
									rounds.push({ opened, closed: atTop() });
								}
								found.sidebarFit.push({ was, rounds, ok: rounds.every((r) => held(was, r.opened) && held(was, r.closed)) });
								// A wheel scroll while the new layout waits for the room to hold still wins: the row at the top after it is
								// the one held, not the one before the sidebar opened.
								{
									const before = await place(0.45);
									side.expand();
									await sleep(60);
									const r = view.scrollDOM.getBoundingClientRect();
									await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseWheel', x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), deltaX: 0, deltaY: 400 });
									await sleep(60);
									const wheeled = atTop();
									await settled(1200);
									const after = atTop();
									side.collapse();
									await settled(1200);
									found.wheel = { before, wheeled, after, ok: wheeled.row !== before.row && held(wheeled, after) };
								}
								await widthIs(null);
								await settled();
							}
							check('Layout 1: in BMT-205 Wrapping table, scrolled to 20%, 45% and 80%, a theme\'s table width set and taken off (100% pane width, with css-change) keeps the row at the pane\'s top there, as far into it within 2 px, with rows drawn in the pane, under Baseline and Minimal', all(found.theme), found.theme);
							check('Layout 2: the same with a pane split beside it and closed again, with readable line length off', all(found.split), found.split);
							check('Layout 3: the same with readable line length turned off and on, or on and off', all(found.readable), found.readable);
							check('Layout 4: a cell open near the pane\'s top stays open and in view through a split and back, and the row at the top holds', !!found.open && found.open.opened.open && found.open.splitNow.open && found.open.splitNow.inView && found.open.back.open && found.open.back.inView && held(found.open.opened.top, found.open.splitNow.top) && held(found.open.opened.top, found.open.back.top), found.open);
							check('Layout 6: with readable line length off, the left sidebar opened and closed keeps the row at the pane\'s top', all(found.sidebar), found.sidebar);
							check('Layout 8: a wheel scroll while the new layout waits for the room to hold still, after the left sidebar opens, wins: the row at the top after the wheel is the one held', !!found.wheel?.ok, found.wheel ?? 'not run: needs Baseline with readable line length on');
							check('Layout 7: under Baseline\'s 100% pane width with readable line length on, the left sidebar opened and closed three times keeps the row at the pane\'s top, with rows drawn in the pane each time (BMT-205\'s blank)', found.sidebarFit.length === 1 && all(found.sidebarFit), found.sidebarFit.length ? found.sidebarFit : 'not run: needs Baseline with readable line length on');
						});
						await part(async () => {
							progress('layouts: a short table');
							await themeOn();
							// A table of 80 rows whose cells wrap, one block: the same.
							{
								const lines = textWas.split('\n');
								const head = lines.findIndex((line) => line.startsWith('|'));
								const text = `# Short wrapping table\n\nAn invented copy of a wrapping table's first 80 rows, made and deleted by the check script.\n\n${lines.slice(head, head + 82).join('\n')}\n\nText after the table.\n\n${'A line after the table, so the table can be scrolled to the top of the pane.\n\n'.repeat(40)}`;
								const old = app.vault.getAbstractFileByPath(`${shortNote}.md`);
								if (old) await app.vault.modify(old, text);
								else await app.vault.create(`${shortNote}.md`, text);
								view = await open(shortNote);
								await settled(1500);
								for (const share of [0.15, 0.3]) found.short.push(await both(share, () => widthIs('table-100'), () => widthIs(null), 'table-100'));
								app.vault.setConfig('readableLineLength', false);
								await settled();
								for (const share of [0.15, 0.3]) found.short.push(await both(share, split, unsplit, 'split'));
								app.vault.setConfig('readableLineLength', readableWas);
								await settled();
							}
							progress('layouts: frozen rows');
							// The short table with its first three rows frozen: rows that pin are drawn where they stick, so the row at the
							// pane's top is read from the table's own heights, below its block's first row.
							{
								const temp = app.vault.getAbstractFileByPath(`${shortNote}.md`);
								const text = await app.vault.read(temp);
								await app.vault.modify(temp, text.replace(/^\| Status \|/m, `| ${freezeMark(4, 0)} Status |`));
								await settled(1200);
								const laid = (row) => {
									const model = modelOf();
									const block = model?.blocks[0];
									if (!block?.tbody.isConnected) return null;
									return block.tbody.getBoundingClientRect().top + model.heights.top(row) - view.scrollDOM.getBoundingClientRect().top;
								};
								for (const row of [1, 2]) {
									const model = modelOf();
									const sc = view.scrollDOM;
									// The pane's top a third of the way into the row.
									for (let i = 0; i < 6; i++) {
										const off = laid(row);
										if (off === null) break;
										const want = off + model.heights.get(row) / 3;
										if (Math.abs(want) < 0.5) break;
										sc.scrollTop += want;
										await settled(300);
									}
									const share = -laid(row) / model.heights.get(row);
									const at = () => {
										const off = laid(row);
										return off === null ? null : round(off + share * modelOf().heights.get(row));
									};
									const was = at();
									await widthIs('table-100');
									await settled();
									const changed = at();
									await widthIs(null);
									await settled();
									const after = at();
									found.frozen.push({ row, share: round(share), was, changed, after, frozen: modelOf()?.pins.room.rows, ok: [was, changed, after].every((v) => v !== null && Math.abs(v) <= 2) });
								}
							}
							check('Layout 5: a table of 80 rows whose cells wrap keeps the row at the pane\'s top through a theme\'s table width and a split', all(found.short), found.short);
							check('Layout 9: a table of 80 rows with its first three rows frozen, the pane\'s top in a frozen row, keeps that row there through a theme\'s table width, read from the table\'s heights within 2 px', found.frozen.length === 2 && all(found.frozen), found.frozen);
						});
						await part(async () => {
							progress('layouts: a wide table out of the page');
							await themeOn();
							// A long table wider than any pane, its header row frozen, slid sideways, then out of the page while the left
							// sidebar opens and closes: what it draws in the note's scroller, its bar and its one header, was placed for
							// where it was, and after the pane narrowed the whole note could be scrolled sideways, and its header stood over
							// the note's text (BMT-213). An invented note: paragraphs that rewrap as the pane changes, so the table moves,
							// 150 rows of ten long words that don't break, and lines after it to scroll to.
							{
								const word = (r, c) => 'abcdefghijklmnop'.repeat(2).slice((r + c) % 16, ((r + c) % 16) + 28);
								const rows = Array.from({ length: 150 }, (_, r) => `| ${Array.from({ length: 10 }, (_, c) => word(r, c)).join(' | ')} |`);
								const para = 'A paragraph before the table, long enough to wrap onto more lines when the pane is narrower, so the table moves down the note as the pane narrows and back up as it widens again. '.repeat(3);
								const text = `# Wide table\n\n${`${para}\n\n`.repeat(6)}| ${freezeMark(1, 0)} ${Array.from({ length: 10 }, (_, c) => `Column ${c + 1}`).join(' | ')} |\n|${'---|'.repeat(10)}\n${rows.join('\n')}\n\n${'A line after the table, so the note can be scrolled away from it.\n\n'.repeat(300)}`;
								const old = app.vault.getAbstractFileByPath(`${wideNote}.md`);
								if (old) await app.vault.modify(old, text);
								else await app.vault.create(`${wideNote}.md`, text);
								app.vault.setConfig('readableLineLength', false);
								view = await open(wideNote);
								await settled(1500);
								const to = async (pos, y) => {
									view.dispatch({ effects: view.constructor.scrollIntoView(pos, { y }) });
									await settled(1200);
								};
								// What the table draws in the scroller: whether its bar is put away, and its one header's track, shown or
								// not, and how far its top is from the table's, within the note's content.
								const outside = () => {
									const model = modelOf();
									const sc = view.scrollDOM;
									const bar = model?.sideways().bar ?? null;
									const track = model?.pins.head?.header.track ?? null;
									const pane = sc.getBoundingClientRect();
									const top = pane.top + sc.clientTop - sc.scrollTop;
									const tableTop = model ? view.documentTop + view.lineBlockAt(model.from).top + (model.metrics?.padTop ?? 0) - top : null;
									const shownTrack = !!track && getComputedStyle(track).display !== 'none';
									return {
										shown: !!model?.shown,
										bar: bar ? (getComputedStyle(bar).visibility === 'hidden' ? 'away' : 'shown') : 'none',
										track: track ? (shownTrack ? 'shown' : 'away') : 'none',
										trackOff: shownTrack && tableTop !== null ? round(parseFloat(track.style.top) - tableTop) : null,
									};
								};
								const tableAt = view.state.doc.line(view.state.doc.toString().split('\n').findIndex((line) => line.startsWith('|')) + 3).from;
								await to(tableAt, 'start');
								const slid = !!modelOf()?.slides;
								modelOf()?.slideBy(120);
								await settled(600);
								const was = round(modelOf()?.sideways().scroll ?? -1);
								const on = outside();
								await to(view.state.doc.length, 'end');
								const away = outside();
								side.expand();
								await settled(1200);
								const sc = view.scrollDOM;
								const pane = { client: sc.clientWidth, content: sc.scrollWidth };
								sc.scrollLeft = 10000;
								const shift = sc.scrollLeft;
								sc.scrollLeft = 0;
								const opened = outside();
								side.collapse();
								await settled(1200);
								const closed = outside();
								await to(tableAt, 'start');
								const back = round(modelOf()?.sideways().scroll ?? -1);
								const backOn = outside();
								app.vault.setConfig('readableLineLength', readableWas);
								await settled();
								found.wideBar = { slid, was, ...pane, shift, back, ok: slid && was > 100 && !away.shown && shift === 0 && pane.content <= pane.client && Math.abs(back - was) <= 1 };
								const putAway = (o) => !o.shown && o.bar !== 'shown' && o.track !== 'shown';
								const placed = (o) => o.shown && o.bar === 'shown' && o.track === 'shown' && Math.abs(o.trackOff) <= 3;
								found.wideHead = { on, away, opened, closed, backOn, ok: placed(on) && putAway(away) && putAway(opened) && putAway(closed) && placed(backOn) };
							}
							check('Layout 10: a long table wider than the pane, slid sideways and scrolled out of the page, then the left sidebar opened, with readable line length off: nothing in the note reaches past the pane, so it can\'t be scrolled sideways, and the table is as far along when it\'s back', !!found.wideBar?.ok, found.wideBar);
							check('Layout 11: that table, 150 rows with its header row frozen, has its bar and its one header put away while it\'s out of the page, through the sidebar opened and closed, and back on it both are shown, the header\'s track at the table\'s top within 3 px', !!found.wideHead?.ok, found.wideHead);
						});
					} catch (error) {
						check('Layouts: the section ran to its end', false, String(error && error.stack || error).slice(0, 600));
					} finally {
						extra?.detach();
						extra = null;
						document.body.classList.remove(...WIDTHS);
						document.body.classList.add(...widthsWere);
						if (app.customCss.theme !== themeWas) app.customCss.setTheme(themeWas);
						app.workspace.trigger('css-change');
						if (app.vault.getConfig('readableLineLength') !== readableWas) app.vault.setConfig('readableLineLength', readableWas);
						if (!readableSaved && app.vault.config && 'readableLineLength' in app.vault.config) {
							delete app.vault.config.readableLineLength;
							await app.vault.saveConfig();
						}
						if (collapsedWas) side.collapse();
						else side.expand();
						if (file && textWas !== null && (await app.vault.read(file)) !== textWas) await app.vault.modify(file, textWas);
						await open(note).catch(() => {});
						const temp = app.vault.getAbstractFileByPath(`${shortNote}.md`);
						if (temp) await app.vault.delete(temp, true);
						const wide = app.vault.getAbstractFileByPath(`${wideNote}.md`);
						if (wide) await app.vault.delete(wide, true);
						await settled(600);
					}
				}
				// --- Freeze tables by default (BMT-140): the settings tab's Freeze tables, read and set through the tab's own
				// definitions and controls, since Obsidian 1.15 opens Settings in a popout window. A table with no mark of its own
				// freezes the default; its own mark wins, freeze none included; Unfreeze and Freeze rows up to here on a table the
				// default freezes write a mark of its own. Alone with window.__checkCellsOnly and
				// __checkDefaultFreezeOnly all true.
				if (!window.__checkCellsOnly || window.__checkDefaultFreezeOnly) {
					preview.use(true);
					preview.setClickSelects(true);
					await sleep(400);
					const tab = app.setting.pluginTabs.find((each) => each.id === 'selectable-tables');
					const FREEZE_KEYS = ['freezeTables', 'freezeRows', 'freezeColumns'];
					const settingsBefore = Object.fromEntries(FREEZE_KEYS.map((key) => [key, tab?.getControlValue?.(key)]));
					const setTo = async (key, value) => {
						await tab?.setControlValue?.(key, value);
						await sleep(300);
						await frames(3);
					};
					const tableUnder = (view, heading) => {
						const at = heading ? view.state.doc.toString().indexOf(`## ${heading}`) : 0;
						return models(view).find((model) => model.from > at) ?? null;
					};
					// The note scrolled to a heading, or the first table, so the table under it is found and drawn: the parser reads
					// only so far past the screen.
					const scrollUnder = async (view, heading) => {
						for (let i = 0; i < 4; i++) {
							const at = heading ? view.state.doc.toString().indexOf(`## ${heading}`) : (tableUnder(view, null)?.from ?? 0);
							view.dispatch({ effects: view.constructor.scrollIntoView(Math.max(0, at), { y: 'start' }) });
							await sleep(250);
							await frames(3);
						}
					};
					// What a table freezes, read once it's drawn: a table out of the page reads its freeze as it comes back.
					const frozenAt = async (view, heading) => {
						await scrollUnder(view, heading);
						const model = tableUnder(view, heading);
						return model ? `${model.pins.frozen.rows} ${model.pins.frozen.columns}` : null;
					};
					const headerAt = (view, heading) => {
						const model = tableUnder(view, heading);
						return model ? view.state.doc.lineAt(model.from).text : '';
					};
					// A click on a cell, which selects it.
					const selectCell = async (view, heading, cell) => {
						await scrollUnder(view, heading);
						const model = tableUnder(view, heading);
						model?.showCell(cell);
						await sleep(300);
						await frames(2);
						const r = model?.cellElement(cell)?.getBoundingClientRect();
						if (!r) return null;
						const x = r.left + r.width / 2;
						const y = r.top + r.height / 2;
						await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
						await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
						await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
						await sleep(350);
						const selected = preview.cells(view)?.selected;
						return selected ? `${selected.row},${selected.column}` : null;
					};
					const command = async (id) => {
						const ran = app.commands.executeCommandById(`selectable-tables:${id}`);
						await sleep(400);
						await frames(3);
						return ran;
					};
					// Cmd+Z, a real key through the window's debugger, with the note's keyboard.
					const undo = async () => {
						const event = { key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: 4, unmodifiedText: 'z', text: '' };
						await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'rawKeyDown' });
						await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
						await sleep(400);
						await frames(3);
					};
					const textBefore = { frozen: notesAtStart.get('Frozen tables.md'), big: notesAtStart.get('Table 2000 by 12.md') };
					try {
						// Own 202: the settings, off.
						await setTo('freezeTables', false);
						const definitions = tab?.getSettingDefinitions?.() ?? [];
						const byKey = Object.fromEntries(definitions.map((each) => [each.control?.key, each]));
						const shows = (key) => {
							const visible = byKey[key]?.visible;
							return typeof visible === 'function' ? visible() : visible !== false;
						};
						const counts = (key) => Object.keys(byKey[key]?.control?.options ?? {}).join('');
						const offSetting = {
							toggle: byKey.freezeTables?.name === 'Freeze tables' && byKey.freezeTables.control.type === 'toggle',
							desc: byKey.freezeTables?.desc,
							on: tab?.getControlValue('freezeTables'),
							rows: [byKey.freezeRows?.name, byKey.freezeRows?.control?.type, counts('freezeRows'), shows('freezeRows')],
							columns: [byKey.freezeColumns?.name, byKey.freezeColumns?.control?.type, counts('freezeColumns'), shows('freezeColumns')],
						};

						// Read by more than one part, each of which sets its own.
						let view;
						await part(async () => {
							check('Own 202: the settings tab holds Freeze tables, a toggle, off, with its description, and Freeze rows and Freeze columns, 0 to 9, hidden while it\'s off', offSetting.toggle && offSetting.desc === 'Keeps the first rows and columns of every table in view as you scroll, unless the table has a freeze of its own.' && offSetting.on === false && offSetting.rows.join() === 'Freeze rows,dropdown,0123456789,false' && offSetting.columns.join() === 'Freeze columns,dropdown,0123456789,false', offSetting);
						});

						// Own 203: turned on with Frozen tables open: Sheds, with no mark, freezes 1 and 1; Plants and Tools keep their own.
						await part(async () => {
							view = await open('Frozen tables');
							await sleep(400);
							const shedsOff = await frozenAt(view, 'Sheds');
							await setTo('freezeTables', true);
							const on = { shedsOff, rows: tab?.getControlValue('freezeRows'), columns: tab?.getControlValue('freezeColumns'), shown: [shows('freezeRows'), shows('freezeColumns')], sheds: await frozenAt(view, 'Sheds'), plants: await frozenAt(view, 'Plants'), tools: await frozenAt(view, 'Tools') };
							check('Own 203: turned on, Freeze rows and Freeze columns show at 1 and 1, and with Frozen tables open Sheds, which has no mark, freezes 1 and 1 at once, while Plants and Tools keep their own', shedsOff === '0 0' && on.rows === '1' && on.columns === '1' && on.shown.join() === 'true,true' && on.sheds === '1 1' && on.plants === '2 1' && on.tools === '1 2', on);
						});

						// Own 204: Table 2000 by 12, with no mark, freezes 1 and 1, and its header pins as the note scrolls down into it.
						await part(async () => {
							await setTo('freezeTables', true);
							view = await open('Table 2000 by 12');
							await sleep(500);
							const bigFrozen = await frozenAt(view, null);
							const big = tableUnder(view, null);
							view.scrollDOM.scrollTop += 3000;
							await sleep(400);
							await frames(6);
							const pinsRows = !!big?.pins.pinned.rows;
							check('Own 204: Table 2000 by 12, with no mark of its own, freezes 1 and 1, and its header row pins as the note scrolls into it', bigFrozen === '1 1' && pinsRows, { bigFrozen, pinsRows });

							// Own 205: Freeze rows set to 2 with it open: it freezes 2 rows at once.
							await setTo('freezeRows', '2');
							const two = await frozenAt(view, null);
							check('Own 205: Freeze rows set to 2 with Table 2000 by 12 open freezes its header and first row at once', two === '2 1', two);

							// Own 206: Unfreeze table on it writes freeze none, so it stays unfrozen; Undo takes it back.
							const atOne = await selectCell(view, null, { row: 1, column: 0 });
							const unfroze = await command('unfreeze-table');
							const unfrozen = { atOne, unfroze, header: headerAt(view, null).slice(0, 48), frozen: await frozenAt(view, null) };
							await undo();
							unfrozen.undone = { mark: !!tableMark(headerAt(view, null)), frozen: await frozenAt(view, null) };
							check('Own 206: Unfreeze table on a table the default freezes writes freeze none, which keeps it unfrozen, and Undo takes it back', atOne === '1,0' && unfroze !== false && unfrozen.header.includes(freezeMark(0, 0)) && unfrozen.frozen === '0 0' && !unfrozen.undone.mark && unfrozen.undone.frozen === '2 1', unfrozen);

							// Own 207: Freeze rows up to here from row 3 writes a mark of its own, 4 rows and the default's 1 column, which
							// keeps it when the default changes.
							const atThree = await selectCell(view, null, { row: 3, column: 0 });
							await command('freeze-rows');
							const own = { atThree, header: headerAt(view, null).slice(0, 48), frozen: await frozenAt(view, null) };
							await setTo('freezeColumns', '3');
							own.afterDefault = await frozenAt(view, null);
							await undo();
							own.undone = { mark: !!tableMark(headerAt(view, null)), frozen: await frozenAt(view, null) };
							check('Own 207: Freeze rows up to here on a table the default freezes writes a mark of its own, which keeps its freeze when the default changes, and Undo takes it back to the default', atThree === '3,0' && own.header.includes(freezeMark(4, 1)) && own.frozen === '4 1' && own.afterDefault === '4 1' && !own.undone.mark && own.undone.frozen === '2 3', own);

							// Own 208: turned off, Table 2000 by 12 stops pinning, Plants keeps its own, and Unfreeze table there takes its mark
							// out, as before.
							await setTo('freezeTables', false);
							const off = { big: await frozenAt(view, null) };
							view = await open('Frozen tables');
							await sleep(400);
							off.plants = await frozenAt(view, 'Plants');
							off.sheds = await frozenAt(view, 'Sheds');
							off.at = await selectCell(view, 'Plants', { row: 3, column: 1 });
							await command('unfreeze-table');
							off.header = headerAt(view, 'Plants').slice(0, 48);
							off.unfrozen = await frozenAt(view, 'Plants');
							await undo();
							off.undone = await frozenAt(view, 'Plants');
							check('Own 208: turned off, Table 2000 by 12 freezes nothing, Plants keeps its own freeze, and Unfreeze table on Plants takes its mark out, as before, and Undo puts it back', off.big === '0 0' && off.plants === '2 1' && off.sheds === '0 0' && off.at === '3,1' && !tableMark(off.header) && off.unfrozen === '0 0' && off.undone === '2 1', off);

							// Own 209: nothing crashed, the drawing matches the text, and both notes are as they were.
							const frozenView = view;
							const bigText = (await app.vault.read(app.vault.getAbstractFileByPath('Table 2000 by 12.md')));
							check('Own 209: nothing crashed, the drawing matches the text, and Frozen tables and Table 2000 by 12 are as they were', crashed(frozenView) === 0 && rowsRight(frozenView).length === 0 && frozenView.state.doc.toString() === textBefore.frozen && bigText === textBefore.big, { crashed: crashed(frozenView), rows: rowsRight(frozenView).slice(0, 5), frozen: frozenView.state.doc.toString() === textBefore.frozen, big: bigText === textBefore.big });
						});
					} finally {
						// The settings as they were, the switch first, since turning it on sets 1 and 1.
						for (const key of FREEZE_KEYS) if (tab && settingsBefore[key] !== undefined && tab.getControlValue(key) !== settingsBefore[key]) await tab.setControlValue(key, settingsBefore[key]);
						for (const [name, key] of [['Frozen tables.md', 'frozen'], ['Table 2000 by 12.md', 'big']]) {
							const file = app.vault.getAbstractFileByPath(name);
							if (file && textBefore[key] !== undefined && (await app.vault.read(file)) !== textBefore[key]) await app.vault.modify(file, textBefore[key]);
						}
						preview.setClickSelects(false);
						preview.use(false);
						await sleep(300);
					}
				}
				// --- Select columns (BMT-207): a setting after a column's header name, <!-- column: select … --> or multiselect, makes its
				// body cells draw their values, split on commas, as colored pills, and a value not on the list as a gray pill. In
				// Select columns and Select table 2000 by 12: the pills match each cell's text after edits, Undo, a moved column and
				// a freeze command, rows of pills are as tall as estimated, pinned rows deep in the long table draw them, and typing
				// over the header cell keeps the mark. And the list of values that opens under a select cell (BMT-208), and the
				// window that makes and edits a column's list (BMT-209). Alone with window.__checkCellsOnly and __checkSelectsOnly both true.
				if (!window.__checkCellsOnly || window.__checkSelectsOnly) {
					preview.use(true);
					await sleep(400);
					const codes = { Escape: 27, Enter: 13, Tab: 9, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Backspace: 8, Home: 36, End: 35, PageUp: 33, PageDown: 34 };
					const key = async (name, { alt, ctrl, meta, shift } = {}) => {
						const modifiers = (alt ? 1 : 0) | (ctrl ? 2 : 0) | (meta ? 4 : 0) | (shift ? 8 : 0);
						const code = codes[name] ?? name.toUpperCase().charCodeAt(0);
						const text = name.length === 1 && !(modifiers & 6) ? name : '';
						const event = { key: name, code: name.length === 1 ? `Key${name.toUpperCase()}` : name, windowsVirtualKeyCode: code, modifiers, unmodifiedText: macChar(name), text };
						await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: text ? 'keyDown' : 'rawKeyDown' });
						await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
						await settle();
					};
					const pointAt = async ({ x, y }) => {
						await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
						await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
						await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
						await sleep(350);
					};
					const where = (view) => {
						const selected = preview.cells(view)?.selected;
						return selected ? `${selected.row},${selected.column}` : '-';
					};
					// Selects a cell as a hand would: a press opens it, and Escape selects it.
					const selectCell = async (view, model, row, column) => {
						const td = model.cellElement({ row, column });
						if (!td) return false;
						const r = td.getBoundingClientRect();
						await pointAt({ x: r.left + 6, y: r.top + r.height / 2 });
						await key('Escape');
						return where(view) === `${row},${column}`;
					};
					const leave = async (view) => {
						for (let i = 0; i < 3; i++) await key('Escape');
						view.dispatch({ selection: { anchor: 0 } });
						await sleep(150);
					};
					// A table's cells and a header cell's list, read here on their own, not with the plugin's code.
					const cellsOfLine = (line) =>
						line
							.trim()
							.replace(/^\|/, '')
							.replace(/(?<!\\)\|$/, '')
							.split(/(?<!\\)\|/)
							.map((cell) => cell.trim());
					const COLORS = ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink'];
					const isColor = (text) => COLORS.includes(text.toLowerCase()) || /^#[0-9a-f]{3,8}$/i.test(text) || (/^[a-z]+$/i.test(text) && CSS.supports('color', text));
					const listOf = (cell) => {
						const match = /<!--\s*column\s*:(?:[^>]*?;)?\s*(multiselect|select)\b(.*?)\s*(?:;|-->)/i.exec(cell.replace(/(`+)[^`]+\1/g, ''));
						if (!match) return null;
						return match[2]
							.split(',')
							.map((part) => part.trim())
							.filter(Boolean)
							.map((part) => {
								const colored = /^(.*?)\s*\(([^()]*)\)$/.exec(part);
								return colored && colored[1] && isColor(colored[2].trim()) ? colored[1] : part;
							});
					};
					const valuesOf = (text) =>
						text
							.replace(/%%.*?%%|<!--(?:-?[^>-])(?:-?[^-])*-->/g, '')
							.replace(/\\\|/g, '|')
							.split(',')
							.map((part) => part.trim())
							.filter(Boolean);
					const px = (value) => parseFloat(value) || 0;
					// Every drawn select cell's pills are its values, in order, gray exactly where a value isn't on the list, each one
					// line tall by its margin box and inside its cell; no other cell, and no header cell, holds a pill.
					const pillsWrong = (view) => {
						const wrong = [];
						let pills = 0;
						for (const model of models(view)) {
							if (!model.shown) continue;
							const header = view.state.doc.lineAt(model.from);
							const lists = cellsOfLine(header.text).map(listOf);
							if (model.boxes[0]?.querySelector('thead .selectable-tables-pill')) wrong.push({ table: model.from, header: 'holds a pill' });
							for (const { row, tr } of model.drawnRows()) {
								if (!tr.isConnected || row >= model.count) continue;
								const cells = cellsOfLine(view.state.doc.line(header.number + 2 + row).text);
								Array.from(tr.cells).forEach((td, column) => {
									const list = lists[column];
									const drawn = Array.from(td.querySelectorAll('.selectable-tables-pill'));
									pills += drawn.length;
									const texts = drawn.map((el) => el.textContent);
									const want = list ? valuesOf(cells[column] ?? '') : [];
									const gray = drawn.map((el) => el.classList.contains('is-unlisted')).join();
									const wantGray = want.map((value) => !list.includes(value)).join();
									if (texts.join('\u0001') !== want.join('\u0001') || gray !== wantGray) wrong.push({ table: model.from, row, column, texts, want, gray, wantGray });
									if (!drawn.length) return;
									const wrapper = td.querySelector(':scope > .table-cell-wrapper');
									const tdStyle = getComputedStyle(td);
									const box = td.getBoundingClientRect();
									const right = box.right - px(tdStyle.paddingRight) - px(tdStyle.borderRightWidth) - (wrapper ? px(getComputedStyle(wrapper).paddingRight) : 0);
									const lineHeight = px(getComputedStyle(wrapper ?? td).lineHeight);
									for (const el of drawn) {
										const r = el.getBoundingClientRect();
										const content = el.firstElementChild;
										if (r.right > right + 1 || r.height + px(getComputedStyle(el).marginTop) + px(getComputedStyle(el).marginBottom) > lineHeight + 0.5 || (content && content.scrollWidth > content.clientWidth + 1)) wrong.push({ table: model.from, row, column, cut: el.textContent, right: r.right, room: right, height: r.height, lineHeight });
									}
								});
							}
						}
						return { wrong: wrong.slice(0, 6), count: wrong.length, pills };
					};
					// Each drawn select cell takes as many lines as estimated, a pill's line each, and a row its select cells set the
					// height of is as tall as estimated, within a pixel.
					const heightsWrong = (view) => {
						const wrong = [];
						let cells = 0;
						for (const model of models(view)) {
							if (!model.shown) continue;
							const lists = cellsOfLine(view.state.doc.lineAt(model.from).text).map(listOf);
							const metrics = model.metrics;
							for (const { row, tr } of model.drawnRows()) {
								if (!tr.isConnected || row >= model.count || !metrics) continue;
								const height = tr.getBoundingClientRect().height;
								const estimate = model.estimatedHeight(row);
								lists.forEach((list, column) => {
									if (!list) return;
									const pills = Array.from(tr.cells[column]?.querySelectorAll('.selectable-tables-pill') ?? []);
									const tops = new Set(pills.map((el) => Math.round(el.getBoundingClientRect().top)));
									const lines = model.estimatedLines(row, column);
									cells++;
									if (pills.length && tops.size !== lines) wrong.push({ table: model.from, row, column, drawnLines: tops.size, lines, columnWidth: model.widths?.[column], room: pills[0].parentElement.getBoundingClientRect().width, pills: pills.map((el) => el.getBoundingClientRect().width) });
									const ownHeight = lines * metrics.lineHeight + (lines - 1) * metrics.pillLineGap + metrics.padY + metrics.border;
									if (pills.length && Math.abs(ownHeight - estimate) < 0.01 && Math.abs(height - estimate) > 1) wrong.push({ table: model.from, row, column, height, estimate });
								});
							}
						}
						return { wrong: wrong.slice(0, 6), count: wrong.length, cells };
					};
					const note = 'Select columns';
					const bigNote = 'Select table 2000 by 12';
					const textBefore = {};
					for (const name of [note, bigNote]) {
						const file = app.vault.getAbstractFileByPath(`${name}.md`);
						if (file) textBefore[name] = await app.vault.read(file);
					}
					const under = (view, heading) => {
						const at = view.state.doc.toString().indexOf(`## ${heading}`);
						return models(view).find((model) => model.from > at) ?? null;
					};
					const show = async (view, heading) => {
						const at = view.state.doc.toString().indexOf(`## ${heading}`);
						view.dispatch({ effects: view.constructor.scrollIntoView(Math.max(0, at), { y: 'start' }) });
						await sleep(400);
						await frames(3);
						return under(view, heading);
					};
					const headerCell = (view, model, column) => cellsOfLine(view.state.doc.lineAt(model.from).text)[column] ?? '';
					try {
						if (!textBefore[note] || !textBefore[bigNote]) throw new Error(`missing ${!textBefore[note] ? note : bigNote}: npm run test-vault writes the long one`);

						// Read by more than one part, each of which sets its own.
						let view, big;
						// While a long table scrolls fast, rows that come in show gray bars for their cells' text, and their
						// contents once the scroll stops (BMT-217), each row as tall either way. `watch` follows each frame while `action`
						// runs and for 700 ms after: how many cells show bars, each such row's height, where the rows were in the last
						// frame with bars after the note stopped, and when the note last moved; then whether the rows that showed bars hold
						// their contents, as tall and where they were, within half a pixel.
						const BARS = '.selectable-tables-bars';
						// A pill as the check reads it: its value, and gray when its column's list gives it no color.
						const pillText = (cell) => Array.from(cell?.querySelectorAll('.selectable-tables-pill') ?? []).map((el) => `${el.textContent}${el.classList.contains('is-unlisted') ? ' gray' : ''}`).join();
						const middleOf = (el) => {
							const b = el?.getBoundingClientRect();
							return b ? { x: b.left + b.width / 2, y: b.top + b.height / 2 } : null;
						};
						// What the list shows: its filter, its values, `>` before the one Enter picks and `*` after one that's checked, its
						// cell's values at its top, and how far it is from the cell, under or over it. Null with no list in the page.
						const listNow = (model, row, column) => {
							const lists = document.querySelectorAll('.selectable-tables-list');
							if (!lists.length) return null;
							const [dom] = lists;
							const filter = dom.querySelector('input');
							const box = dom.getBoundingClientRect();
							const cell = model?.drawnCell({ row, column })?.getBoundingClientRect();
							return {
								lists: lists.length,
								filter: filter.value,
								keys: document.activeElement === filter,
								items: Array.from(dom.querySelectorAll('.suggestion-item'), (item) => `${item.classList.contains('is-selected') ? '>' : ''}${item.querySelector('.suggestion-content').textContent}${item.querySelector('.suggestion-flair svg') ? '*' : ''}`).join('|'),
								// Pills above the filter, which the list no longer draws (Brian, 12/22): the cell shows its values.
								top: dom.querySelectorAll('.selectable-tables-list-top .multi-select-pill').length,
								near: !!cell && Math.abs(box.left - cell.left) < 2 && Math.min(Math.abs(box.top - cell.bottom), Math.abs(cell.top - box.bottom)) < 8,
								seen: getComputedStyle(dom).opacity === '1' && box.width > 100 && box.height > 40 && box.top >= 0 && box.bottom <= window.innerHeight && box.right <= window.innerWidth,
							};
						};
						const clickCellAt = async (model, row, column, count = 1) => {
							const at = middleOf(model.drawnCell({ row, column }));
							if (!at) return;
							await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
							for (let clickCount = 1; clickCount <= count; clickCount++) {
								await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', ...at, button: 'left', clickCount });
								await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at, button: 'left', clickCount });
							}
							await sleep(300);
						};
						const barCount = () => view.contentDOM.querySelectorAll(BARS).length;
						const watch = async (action) => {
							const frameLog = [];
							const heights = new Map();
							const tops = new Map();
							let going = true;
							const t0 = performance.now();
							const loop = () => {
								if (!going) return;
								const cells = Array.from(view.contentDOM.querySelectorAll(BARS));
								for (const box of cells) {
									const tr = box.closest('tr');
									if (!tr || tr.closest('.selectable-tables-strip')) continue;
									const r = tr.getBoundingClientRect();
									heights.set(tr, r.height);
									tops.set(tr, [r.top, performance.now() - t0]);
								}
								frameLog.push([performance.now() - t0, view.scrollDOM.scrollTop, cells.length]);
								requestAnimationFrame(loop);
							};
							requestAnimationFrame(loop);
							await action();
							await sleep(700);
							going = false;
							let stopped = 0;
							for (let i = frameLog.length - 1; i > 0; i--) {
								if (Math.abs(frameLog[i][1] - frameLog[i - 1][1]) > 0.5) {
									stopped = frameLog[i][0];
									break;
								}
							}
							const lastBars = frameLog.filter((f) => f[2] > 0).at(-1);
							const changed = [];
							let moved = 0;
							const paneNow = view.scrollDOM.getBoundingClientRect();
							let compared = 0;
							for (const [tr, height] of heights) {
								if (!tr.isConnected || tr.querySelector(BARS)) continue;
								compared++;
								const r = tr.getBoundingClientRect();
								if (Math.abs(r.height - height) > 0.5) changed.push([height, r.height]);
								// A row in the pane that last showed bars once the note had stopped.
								const [top, at] = tops.get(tr);
								if (at >= stopped && r.bottom > paneNow.top && r.top < paneNow.bottom) moved = Math.max(moved, Math.abs(r.top - top));
							}
							return { frames: frameLog.length, barFrames: frameLog.filter((f) => f[2] > 0).length, contentsAfterStop: lastBars ? Math.round(lastBars[0] - stopped) : null, barsLeft: barCount(), compared, changed: changed.slice(0, 5), moved: Math.round(moved * 100) / 100 };
						};
						const gesture = (speed, distance) => {
							const pane = view.scrollDOM.getBoundingClientRect();
							return cdp.sendCommand('Input.synthesizeScrollGesture', { x: Math.round(pane.left + pane.width / 2), y: Math.round(pane.top + pane.height / 2), yDistance: -distance, speed, gestureSourceType: 'mouse', preventFling: true });
						};
						const toRow = async (row) => {
							big = models(view)[0];
							view.scrollDOM.scrollTop = view.lineBlockAt(big.from).top + big.heights.top(row);
							await sleep(600);
							await frames(3);
							big = models(view)[0];
						};
						const fastRight = (flick) => flick.barFrames > 0 && flick.contentsAfterStop !== null && flick.contentsAfterStop <= 250 && flick.barsLeft === 0 && flick.compared > 0 && flick.changed.length === 0 && flick.moved <= 1;
						const dragBar = async () => {
							await toRow(100);
							const bar = view.scrollDOM;
							const barBox = bar.getBoundingClientRect();
							const barX = barBox.right - 5;
							await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseWheel', x: barBox.left + barBox.width / 2, y: barBox.top + barBox.height / 2, deltaX: 0, deltaY: 40 });
							await sleep(100);
							const range = bar.scrollHeight - bar.clientHeight;
							const thumb = Math.max(20, (bar.clientHeight * bar.clientHeight) / bar.scrollHeight);
							const perPx = range / (bar.clientHeight - thumb);
							let barY = barBox.top + thumb / 2 + (bar.scrollTop / range) * (bar.clientHeight - thumb);
							await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: barX, y: barY });
							await sleep(300);
							const dragFrom = bar.scrollTop;
							let pressedMid = null;
							const dragged = await watch(async () => {
								await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x: barX, y: barY, button: 'left', buttons: 1, clickCount: 1 });
								const start = performance.now();
								let last = start;
								while (performance.now() - start < 1000) {
									await sleep(16);
									const now = performance.now();
									barY += (8000 * (now - last)) / 1000 / perPx;
									last = now;
									await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: barX, y: barY, button: 'left', buttons: 1 });
								}
								pressedMid = preview.pressState(view);
								await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x: barX, y: barY, button: 'left', buttons: 0, clickCount: 1 });
							});
							const released = preview.pressState(view);
							const barMoved = Math.round(bar.scrollTop - dragFrom);
							return { barMoved, dragged, pressedMid, released, thumb: Math.round(thumb), perPx: Math.round(perPx) };
						};
						const dragRight = (one) => one.barMoved > 4000 && fastRight(one.dragged) && one.pressedMid?.pressed === true && one.released?.pressed === false && one.released?.listening === false && crashed(view) === 0;
						const openLong = async (note) => {
							view = await open(note);
							await sleep(1500);
							await frames(3);
							big = models(view)[0];
						};
						await part(async () => {
							view = await open(note);
							progress('selects: the sample tables');
							let tasks = await show(view, 'Tasks');
							const status = tasks ? Array.from({ length: tasks.count }, (_, row) => tasks.cellElement({ row: row + 1, column: 1 })) : [];
							const colors = status.map((td) => {
								const pill = td?.querySelector('.selectable-tables-pill');
								if (!pill) return null;
								// The pill's color as drawn: which of Obsidian's eight its color variable comes to.
								const drawn = getComputedStyle(pill);
								const color = ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink'].find((name) => drawn.getPropertyValue('--selectable-tables-pill-color').trim() === drawn.getPropertyValue(`--color-${name}`).trim()) ?? drawn.getPropertyValue('--selectable-tables-pill-color').trim();
								return { text: pill.textContent, color, background: drawn.backgroundColor };
							});
							const tag = tasks?.cellElement({ row: 1, column: 2 });
							const tasksDrawn = { colors, tag: !!tag?.querySelector('a.tag') && !tag.querySelector('.selectable-tables-pill'), pills: pillsWrong(view) };
							const colorFor = { 'To Do': 'red', 'In Progress': 'orange', Done: 'green' };
							check('Selects 1: in Tasks, each Status cell shows its value as one pill, Done in the green its mark gives it and the others in Obsidian\'s colors in list order, tinted; the tag in Notes keeps Obsidian\'s look', colors.length === 5 && colors.every((c) => c && c.color === colorFor[c.text] && c.background !== 'rgba(0, 0, 0, 0)') && tasksDrawn.tag && tasksDrawn.pills.count === 0, tasksDrawn);
							const recipes = await show(view, 'Recipes');
							const recipeCells = recipes ? Array.from({ length: recipes.count }, (_, row) => recipes.cellElement({ row: row + 1, column: 1 })) : [];
							const salad = recipeCells[5];
							const saladTops = new Set(Array.from(salad?.querySelectorAll('.selectable-tables-pill') ?? []).map((el) => Math.round(el.getBoundingClientRect().top)));
							const cake = Array.from(recipeCells[4]?.querySelectorAll('.selectable-tables-pill') ?? []).map((el) => ({ text: el.textContent, gray: el.classList.contains('is-unlisted'), color: getComputedStyle(el).borderColor }));
							const recipesDrawn = { pills: pillsWrong(view), heights: heightsWrong(view), saladPills: salad?.querySelectorAll('.selectable-tables-pill').length, saladLines: saladTops.size, cake };
							check('Selects 2: in Recipes, a Tags cell shows a pill for each value, the pills wrap between each other in the four-tag cell, none is cut off or broken inside, and each cell takes the lines estimated for it', recipesDrawn.saladPills === 4 && recipesDrawn.saladLines > 1 && recipesDrawn.pills.count === 0 && recipesDrawn.heights.count === 0 && recipesDrawn.heights.cells > 0, recipesDrawn);
							check('Selects 3: in Recipes, Dessert, which isn\'t on the list, shows as a gray pill beside Vegetarian\'s colored one', cake.length === 2 && cake[0].text === 'Dessert' && cake[0].gray && !cake[1].gray && cake[0].color !== cake[1].color, cake);

							progress('selects: typing over the header cell');
							tasks = await show(view, 'Tasks');
							const markWas = headerCell(view, tasks, 1);
							const picked = await selectCell(view, tasks, 0, 1);
							await realType('State');
							await key('Escape');
							await sleep(300);
							tasks = under(view, 'Tasks');
							const typed = { picked, header: headerCell(view, tasks, 1), pills: pillsWrong(view), shown: tasks?.cellElement({ row: 1, column: 1 })?.querySelectorAll('.selectable-tables-pill').length };
							check('Selects 4: typing State over Tasks\' selected Status header cell, then Escape, makes it read State with its select mark kept after it, and the pills still draw', picked && typed.header === `State ${markWas.slice(markWas.indexOf('<!--'))}` && typed.shown === 1 && typed.pills.count === 0 && typed.pills.pills > 0, { ...typed, markWas });
							await leave(view);
							await restore(view, textBefore[note]);

							progress('selects: a freeze command, a moved column, an edit and Undo');
							tasks = await show(view, 'Tasks');
							const frozeAt = await selectCell(view, tasks, 1, 0);
							app.commands.executeCommandById('selectable-tables:freeze-rows');
							await sleep(500);
							tasks = under(view, 'Tasks');
							const frozen = { at: frozeAt, freeze: frozenAs(view.state.doc.lineAt(tasks.from).text) === '2 0', list: listOf(headerCell(view, tasks, 1)), pills: pillsWrong(view) };
							check('Selects 5: Freeze rows up to here on Tasks\' first row writes the freeze mark, leaves the select mark as it was, and the pills still draw', frozen.at && frozen.freeze && frozen.list?.join() === 'To Do,In Progress,Done' && frozen.pills.count === 0 && frozen.pills.pills > 0, frozen);
							await leave(view);
							await restore(view, textBefore[note]);
							tasks = await show(view, 'Tasks');
							const movedAt = await selectCell(view, tasks, 1, 1);
							app.commands.executeCommandById('selectable-tables:table-col-left');
							await sleep(500);
							tasks = under(view, 'Tasks');
							const moved = { at: movedAt, first: listOf(headerCell(view, tasks, 0))?.length ?? 0, second: listOf(headerCell(view, tasks, 1)), pills: pillsWrong(view), inFirst: tasks.cellElement({ row: 2, column: 0 })?.querySelectorAll('.selectable-tables-pill').length };
							check('Selects 6: Move column left on Status takes its mark with it, and its pills draw in its new place, none in the column now beside it', moved.at && moved.first === 3 && moved.second === null && moved.inFirst === 1 && moved.pills.count === 0, moved);
							await leave(view);
							await restore(view, textBefore[note]);
							tasks = await show(view, 'Tasks');
							const line = view.state.doc.line(view.state.doc.lineAt(tasks.from).number + 3);
							const at = line.from + line.text.indexOf('In Progress') + 'In Progress'.length;
							view.dispatch({ changes: { from: at, insert: ', Later' } });
							await sleep(400);
							await frames(3);
							const edited = { pills: pillsWrong(view), later: Array.from(under(view, 'Tasks')?.cellElement({ row: 2, column: 1 })?.querySelectorAll('.selectable-tables-pill') ?? []).map((el) => `${el.textContent}${el.classList.contains('is-unlisted') ? ' gray' : ''}`) };
							const head = view.state.doc.lineAt(under(view, 'Tasks').from);
							const markEnd = head.from + head.text.indexOf('Done (green)') + 'Done (green)'.length;
							view.dispatch({ changes: { from: markEnd, insert: ', Later' } });
							await sleep(400);
							await frames(3);
							const listed = { pills: pillsWrong(view), later: Array.from(under(view, 'Tasks')?.cellElement({ row: 2, column: 1 })?.querySelectorAll('.selectable-tables-pill') ?? []).map((el) => `${el.textContent}${el.classList.contains('is-unlisted') ? ' gray' : ''}`) };
							await key('z', { meta: true });
							await sleep(300);
							await key('z', { meta: true });
							await sleep(400);
							await frames(3);
							const undone = { same: view.state.doc.toString() === textBefore[note], pills: pillsWrong(view) };
							check('Selects 7: a value added to a Status cell\'s text draws as a gray pill, added to the list it takes a color, and Undo puts both back, the pills matching the text each time', edited.later.join() === 'In Progress,Later gray' && listed.later.join() === 'In Progress,Later' && edited.pills.count === 0 && listed.pills.count === 0 && undone.same && undone.pills.count === 0, { edited, listed, undone });
							const noMark = view.state.doc.lineAt(under(view, 'Tasks').from);
							const markFrom = noMark.from + noMark.text.indexOf(' <!-- column:');
							view.dispatch({ changes: { from: markFrom, to: noMark.from + noMark.text.indexOf('-->', noMark.text.indexOf('<!-- column:')) + 3 } });
							await sleep(400);
							await frames(3);
							const pillsIn = (model) => (model?.boxes ?? []).reduce((sum, box) => sum + box.querySelectorAll('.selectable-tables-pill').length, 0);
							const plain = { inTasks: pillsIn(under(view, 'Tasks')), pills: pillsWrong(view), text: under(view, 'Tasks')?.cellElement({ row: 1, column: 1 })?.textContent.trim() };
							await restore(view, textBefore[note]);
							await sleep(300);
							await frames(3);
							const back = { inTasks: pillsIn(under(view, 'Tasks')), pills: pillsWrong(view) };
							check('Selects 8: the select mark taken out of Tasks\' header draws its cells as plain text, and put back draws the pills again', plain.inTasks === 0 && plain.text === 'Done' && plain.pills.count === 0 && back.inTasks === 5 && back.pills.count === 0, { plain, back });
							// Freeze columns up to here writes its mark beside the select mark, and the pills still draw. Recipes is too
							// narrow to slide, so no frozen columns' copy is drawn: Selects 10 checks the copy in the long table.
							let recipesNow = await show(view, 'Recipes');
							const stripAt = await selectCell(view, recipesNow, 1, 1);
							app.commands.executeCommandById('selectable-tables:freeze-columns');
							await sleep(600);
							await frames(4);
							recipesNow = under(view, 'Recipes');
							const recipesHead = view.state.doc.lineAt(recipesNow.from).text;
							const realPills = Array.from({ length: recipesNow?.count ?? 0 }, (_, row) => pillText(recipesNow.cellElement({ row: row + 1, column: 1 })));
							const stripped = { at: stripAt, freeze: frozenAs(recipesHead) === '0 2', select: /<!-- column: multiselect [^>]*-->/.test(recipesHead), real: realPills, pills: pillsWrong(view) };
							check('Selects 9: Freeze columns up to here on Recipes\' Tags column writes its mark and keeps the select mark, and the pills still draw, matching their text, the gray one gray', stripped.at && stripped.freeze && stripped.select && realPills.includes('Dessert gray,Vegetarian') && stripped.pills.count === 0 && stripped.pills.pills > 0, stripped);
							await leave(view);
							await restore(view, textBefore[note]);

							// The list of values under a select cell (BMT-208), with a click selecting a cell, as it does outside these checks.
							progress('selects: the list of values');
							preview.setClickSelects(true);
							tasks = await show(view, 'Tasks');
							const rowOf = (model, row) => cellsOfLine(view.state.doc.line(view.state.doc.lineAt(model.from).number + 1 + row).text);
							const undoes = async () => {
								await key('z', { meta: true });
								await sleep(250);
							};

							// Steps 1 and 2: Enter on a Status cell, ↓ to Done, Enter, and Undo.
							await clickCellAt(tasks, 3, 1);
							const enter = { picked: where(view) };
							await key('Enter');
							enter.list = listNow(tasks, 3, 1);
							await key('ArrowDown');
							await key('ArrowDown');
							enter.down = listNow(tasks, 3, 1)?.items;
							await key('Enter');
							await sleep(250);
							enter.after = { list: listNow(), cell: rowOf(tasks, 3)[1], pill: pillText(tasks.cellElement({ row: 3, column: 1 })), at: where(view), keys: view.hasFocus };
							await undoes();
							enter.undone = { cell: rowOf(tasks, 3)[1], at: where(view), same: view.state.doc.toString() === textBefore[note] };
							check('Selects 18: Enter on a selected Status cell opens the list of its column\'s values by the cell, the current one checked; ↓ to Done and Enter writes it, with the list closed, the cell still selected and the keys in the note, and one Undo puts the old value back', enter.picked === '3,1' && enter.list?.lists === 1 && enter.list.items === '>To Do*|In Progress|Done' && enter.list.keys && enter.list.near && enter.list.seen && enter.down === 'To Do*|In Progress|>Done' && enter.after.list === null && enter.after.cell === 'Done' && enter.after.pill === 'Done' && enter.after.at === '3,1' && enter.after.keys && enter.undone.cell === 'To Do' && enter.undone.at === '3,1' && enter.undone.same, enter);

							// Step 3: typing on a selected cell filters, and Enter picks.
							await clickCellAt(tasks, 4, 1);
							await realType('pro');
							const typing = { list: listNow(tasks, 4, 1), cell: rowOf(tasks, 4)[1] };
							await key('Enter');
							await sleep(250);
							typing.after = { list: listNow(), cell: rowOf(tasks, 4)[1], at: where(view) };
							await undoes();
							check('Selects 19: typing pro on a selected Status cell opens the list with pro in its filter, the cell\'s text as it was, In Progress the one value left, over Add "pro"; Enter writes it', typing.list?.filter === 'pro' && typing.list.keys && typing.list.items === '>In Progress|Add "pro"' && typing.cell === 'To Do' && typing.after.list === null && typing.after.cell === 'In Progress' && typing.after.at === '4,1' && view.state.doc.toString() === textBefore[note], typing);

							// Steps 4 and 5: a multi-select cell, with a value picked, a checked one picked again to take it off, and one added.
							recipesNow = await show(view, 'Recipes');
							await clickCellAt(recipesNow, 1, 1);
							await key('Enter');
							const multi = { list: listNow(recipesNow, 1, 1) };
							const itemOf = (text) => Array.from(document.querySelectorAll('.selectable-tables-list .suggestion-item')).find((item) => item.querySelector('.suggestion-content').textContent === text);
							const spicy = middleOf(itemOf('Spicy'));
							if (spicy) await pointAt(spicy);
							multi.picked = { list: listNow(recipesNow, 1, 1), cell: rowOf(recipesNow, 1)[1], pills: pillText(recipesNow.cellElement({ row: 1, column: 1 })) };
							const meal = middleOf(itemOf('Meal'));
							if (meal) await pointAt(meal);
							multi.crossed = { list: listNow(recipesNow, 1, 1), cell: rowOf(recipesNow, 1)[1] };
							// Backspace in the empty filter takes nothing out.
							await key('Backspace');
							await sleep(150);
							multi.backspace = { list: listNow(recipesNow, 1, 1), cell: rowOf(recipesNow, 1)[1] };
							await key('Escape');
							multi.after = { list: listNow(), cell: rowOf(recipesNow, 1)[1], at: where(view), keys: view.hasFocus, pills: pillsWrong(view), heights: heightsWrong(view) };
							check('Selects 20: in a Tags cell\'s list its values are checked, with no pills above the filter; Spicy clicked is added and checked and the list stays open, Meal clicked again is taken out, Backspace in the empty filter takes nothing out, and Escape closes it with the values left in the cell, commas between them', multi.list?.top === 0 && multi.list.items === 'Meal*|Snack|Side|Vegan*|Vegetarian|Spicy' && multi.list.near && multi.list.seen && multi.picked.cell === 'Meal, Vegan, Spicy' && multi.picked.pills === 'Meal,Vegan,Spicy' && multi.picked.list?.items.replace(/>/g, '') === 'Meal*|Snack|Side|Vegan*|Vegetarian|Spicy*' && multi.picked.list.top === 0 && multi.picked.list.keys && multi.crossed.cell === 'Vegan, Spicy' && multi.crossed.list?.items.replace(/>/g, '') === 'Meal|Snack|Side|Vegan*|Vegetarian|Spicy*' && multi.backspace.list?.lists === 1 && multi.backspace.cell === 'Vegan, Spicy' && multi.after.list === null && multi.after.cell === 'Vegan, Spicy' && multi.after.at === '1,1' && multi.after.keys && multi.after.pills.count === 0 && multi.after.heights.count === 0, multi);
							const beforeAdd = view.state.doc.toString();
							await key('Enter');
							await realType('Picnic');
							const adds = { list: listNow(recipesNow, 1, 1)?.items };
							await key('Enter');
							await sleep(300);
							recipesNow = under(view, 'Recipes');
							adds.after = { list: listNow(recipesNow, 1, 1), cell: rowOf(recipesNow, 1)[1], on: listOf(headerCell(view, recipesNow, 1))?.join('|'), pills: pillText(recipesNow.cellElement({ row: 1, column: 1 })), right: pillsWrong(view) };
							await key('Escape');
							await undoes();
							adds.undone = view.state.doc.toString() === beforeAdd;
							// A value that would end the header's comment is written escaped, and reads back.
							await key('Enter');
							await realType('A--B');
							await key('Enter');
							await sleep(300);
							recipesNow = under(view, 'Recipes');
							adds.dashes = { header: headerCell(view, recipesNow, 1), cell: rowOf(recipesNow, 1)[1], list: listNow(recipesNow, 1, 1)?.items, headerDrawn: recipesNow.cellElement({ row: 0, column: 1 })?.textContent.trim() };
							await key('Escape');
							await undoes();
							check('Selects 21: Picnic typed in the list offers Add "Picnic", and Enter puts it in the cell and on the header\'s list, its pill in a color, with one Undo for both; A--B is written on the list as A\\-\\-B, and the header still reads Tags', adds.list === '>Add "Picnic"' && adds.after.cell === 'Vegan, Spicy, Picnic' && adds.after.on === 'Meal|Snack|Side|Vegan|Vegetarian|Spicy|Picnic' && adds.after.pills === 'Vegan,Spicy,Picnic' && adds.after.right.count === 0 && adds.after.list?.items.replace(/>/g, '') === 'Meal|Snack|Side|Vegan*|Vegetarian|Spicy*|Picnic*' && adds.after.list.top === 0 && adds.undone && adds.dashes.header.includes('Spicy, A\\-\\-B -->') && adds.dashes.cell === 'Vegan, Spicy, A--B' && !!adds.dashes.list?.endsWith('A--B*') && adds.dashes.headerDrawn === 'Tags' && view.state.doc.toString() === beforeAdd, adds);
							await leave(view);
							await restore(view, textBefore[note]);

							// Step 7: clearing, pasting and formatting; and a header cell and a plain cell, which open for editing.
							tasks = await show(view, 'Tasks');
							await clickCellAt(tasks, 1, 1);
							await key('Backspace');
							await sleep(250);
							const others = { cleared: rowOf(tasks, 1)[1], list: listNow() };
							await undoes();
							await clickCellAt(tasks, 3, 1);
							const pasting = new DataTransfer();
							pasting.setData('text/plain', 'Done');
							document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: pasting, bubbles: true, cancelable: true }));
							await sleep(300);
							others.pasted = { cell: rowOf(tasks, 3)[1], pill: pillText(tasks.cellElement({ row: 3, column: 1 })) };
							await undoes();
							await clickCellAt(tasks, 2, 1);
							const beforeBold = view.state.doc.toString();
							await key('b', { meta: true });
							await sleep(200);
							others.bold = view.state.doc.toString() === beforeBold;
							await clickCellAt(tasks, 0, 1);
							await key('Enter');
							others.header = { open: preview.openCell(view)?.cell ?? null, list: listNow() };
							await key('Escape');
							await clickCellAt(tasks, 2, 2);
							await key('Enter');
							others.plain = { open: preview.openCell(view)?.cell ?? null, list: listNow() };
							check('Selects 22: Backspace empties a selected Status cell, Done pasted into one draws its pill, and Cmd+B on one changes nothing; Enter on the column\'s header cell, and on a cell of a plain column, opens it for editing, with no list', others.cleared === '' && others.list === null && others.pasted.cell === 'Done' && others.pasted.pill === 'Done' && others.bold && others.header.open?.row === 0 && others.header.list === null && others.plain.open?.column === 2 && others.plain.list === null && view.state.doc.toString() === textBefore[note], others);

							// Clicks, and Tab: from an open cell into a select cell, and out of the list.
							await key('Tab', { shift: true });
							await sleep(200);
							const ways = { tabIn: { list: listNow(tasks, 2, 1), open: preview.openCell(view)?.cell ?? null, at: where(view) } };
							await realType('don');
							await key('Tab');
							await sleep(250);
							ways.tabOut = { list: listNow(), at: where(view), cell: rowOf(tasks, 2)[1], keys: view.hasFocus };
							await undoes();
							await leave(view);
							await clickCellAt(tasks, 2, 1);
							ways.first = { list: listNow(), at: where(view) };
							await sleep(500);
							await clickCellAt(tasks, 2, 1);
							ways.second = listNow(tasks, 2, 1);
							await sleep(500);
							await clickCellAt(tasks, 2, 1);
							ways.third = { list: listNow(), at: where(view) };
							await leave(view);
							await sleep(500);
							await clickCellAt(tasks, 2, 1, 2);
							ways.double = listNow(tasks, 2, 1);
							await clickCellAt(tasks, 2, 0);
							ways.elsewhere = { list: listNow(), at: where(view) };
							check('Selects 23: Shift+Tab from an open Notes cell opens the Status cell\'s list, and don then Tab writes Done and selects the next cell; a click selects a Status cell, a second opens its list, a third closes it, a double-click opens it, and a press on another cell closes it and selects that cell', ways.tabIn.list?.keys && ways.tabIn.open === null && ways.tabIn.at === '2,1' && ways.tabOut.list === null && ways.tabOut.at === '2,2' && ways.tabOut.cell === 'Done' && ways.tabOut.keys && ways.first.list === null && ways.first.at === '2,1' && ways.second?.lists === 1 && ways.second.items === 'To Do|>In Progress*|Done' && ways.third.list === null && ways.third.at === '2,1' && ways.double?.lists === 1 && ways.elsewhere.list === null && ways.elsewhere.at === '2,0' && view.state.doc.toString() === textBefore[note], ways);

							// The list goes with what it belongs to, and takes its key scope and what it listens for with it.
							// What the window listens for, by type, listener and phase, as removeEventListener matches them; `mine` holds
							// what opening the list added.
							const heard = new Set();
							let mine = new Set();
							const add = window.addEventListener;
							const remove = window.removeEventListener;
							const gone = {};
							// Obsidian keeps a key scope per window (1.16: `getWindowStack`), the one on top being the window's `scope`.
							const scopeNow = () => (app.keymap.getWindowStack?.(window) ?? app.keymap).scope;
							const scopeWas = scopeNow();
							const capture = (options) => (typeof options === 'boolean' ? options : !!options?.capture);
							window.addEventListener = function (type, run, options) {
								if (![...heard].some((each) => each.type === type && each.run === run && each.capture === capture(options))) heard.add({ type, run, capture: capture(options) });
								return add.call(this, type, run, options);
							};
							window.removeEventListener = function (type, run, options) {
								for (const each of heard) if (each.type === type && each.run === run && each.capture === capture(options)) heard.delete(each);
								return remove.call(this, type, run, options);
							};
							try {
								const opensAgain = async () => {
									tasks = await show(view, 'Tasks');
									await leave(view);
									await clickCellAt(tasks, 2, 1);
									heard.clear();
									await key('Enter');
									mine = new Set(heard);
									return listNow(tasks, 2, 1)?.lists === 1 && mine.size > 0 && scopeNow() !== scopeWas;
								};
								const left = () => ({ lists: document.querySelectorAll('.selectable-tables-list').length, heard: [...mine].filter((each) => heard.has(each)).map((each) => each.type).join(), scope: scopeNow() === scopeWas });
								// Past the edit guard, as Sync or another pane's edit comes in.
								const rowAt = () => view.state.doc.line(view.state.doc.lineAt(tasks.from).number + 3).from;
								gone.opened = [await opensAgain()];
								view.dispatch({ changes: { from: rowAt(), insert: '| A new row | Done | |\n' }, filter: false });
								await sleep(300);
								gone.row = left();
								await restore(view, textBefore[note]);
								gone.opened.push(await opensAgain());
								view.dispatch({ changes: { from: tasks.from, to: tasks.to }, filter: false });
								await sleep(300);
								gone.table = left();
								await restore(view, textBefore[note]);
								gone.opened.push(await opensAgain());
								view.scrollDOM.scrollTop = view.lineBlockAt(tasks.to).bottom + 40;
								await sleep(400);
								gone.scrolled = { ...left(), by: Math.round(view.scrollDOM.scrollTop) };
								gone.opened.push(await opensAgain());
								preview.use(false);
								await sleep(400);
								gone.off = left();
								preview.use(true);
								await sleep(500);
								view = await open(note);
								gone.opened.push(await opensAgain());
								view = await open('Cell moves');
								await sleep(300);
								gone.note = left();
								view = await open(note);
							} finally {
								window.addEventListener = add;
								window.removeEventListener = remove;
							}
							const nothingLeft = (each) => each?.lists === 0 && each.heard === '' && each.scope;
							check('Selects 24: the list closes, with its key scope and every listener it added, when a row is put in above its cell, its table is deleted, its cell scrolls out of view, the plugin stops drawing, or another note opens in the tab', gone.opened.length === 5 && gone.opened.every(Boolean) && [gone.row, gone.table, gone.scrolled, gone.off, gone.note].every(nothingLeft) && crashed(view) === 0, gone);
							await leave(view);
							await restore(view, textBefore[note]);

							// The window that makes and edits a column's list (BMT-209), from the right-click menu, with real presses and keys.
							progress('selects: the select list window');
							const menusShown = () => Array.from(document.querySelectorAll('.menu'));
							const titlesOf = (menu) => Array.from(menu?.querySelectorAll('.menu-item') ?? [], (el) => el.querySelector('.menu-item-title')?.textContent ?? '');
							const menuItem = (menu, title) => Array.from(menu?.querySelectorAll('.menu-item') ?? []).find((el) => el.querySelector('.menu-item-title')?.textContent === title) ?? null;
							const pressOn = async (el, button = 'left') => {
								const at = middleOf(el);
								if (!at) return false;
								await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
								await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', ...at, button, clickCount: 1 });
								await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at, button, clickCount: 1 });
								await sleep(300);
								return true;
							};
							const closeMenus = async () => {
								for (let i = 0; i < 4 && menusShown().length; i++) {
									menusShown().pop().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
									await sleep(150);
								}
							};
							// A cell's Column submenu, the pointer resting on Column, as a hand opens it.
							const columnMenu = async (model, row, column) => {
								await pressOn(model.drawnCell({ row, column }), 'right');
								const item = menuItem(menusShown()[0], 'Column');
								if (!item) return [];
								await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...middleOf(item) });
								for (let i = 0; i < 20 && menusShown().length < 2; i++) await sleep(100);
								await sleep(150);
								return menusShown().length > 1 ? titlesOf(menusShown().at(-1)) : [];
							};
							const chooseColumn = async (model, row, column, title) => {
								const titles = await columnMenu(model, row, column);
								await pressOn(menuItem(menusShown().at(-1), title));
								await sleep(300);
								return titles;
							};
							const listWindow = () => document.querySelector('.selectable-tables-select-window');
							const rowsOfWindow = () => Array.from(listWindow()?.querySelectorAll('.selectable-tables-value') ?? []);
							// Each value in the window, with its color, and what it says is wrong.
							const windowNow = () =>
								listWindow() && {
									title: listWindow().querySelector('.modal-title')?.textContent,
									kind: listWindow().querySelector('select')?.value,
									values: rowsOfWindow()
										.map((row) => `${row.querySelector('input').value}=${row.querySelector('.selectable-tables-swatch').getAttribute('aria-label').replace('Color: ', '')}`)
										.join('|'),
									problems: rowsOfWindow().map((row) => row.querySelector('.selectable-tables-value-problem').textContent).filter(Boolean),
								};
							const windowButton = (text) => Array.from(listWindow()?.querySelectorAll('button') ?? []).find((el) => el.textContent === text) ?? null;
							const inRow = (value, selector) => rowsOfWindow().find((row) => row.querySelector('input').value === value)?.querySelector(selector) ?? null;
							// A value typed over: its field pressed, all of it selected, and the new text typed.
							const retype = async (value, text) => {
								const field = inRow(value, 'input');
								await pressOn(field);
								field?.select();
								await realType(text);
							};
							const columnCells = (model, column) => Array.from({ length: model.count }, (_, row) => rowOf(model, row + 1)[column]).join('|');
							const columnPills = (model, column) => Array.from({ length: model.count }, (_, row) => pillText(model.cellElement({ row: row + 1, column }))).join('|');
							const noteIs = (text) => view.state.doc.toString() === text;

							// Steps 1 and 2: Rooms' plain Room column, made a multi-select list; Escape first, which writes nothing.
							let rooms = await show(view, 'Rooms');
							const made = { menu: await chooseColumn(rooms, 2, 0, 'Make a select list…') };
							made.window = windowNow();
							await key('Escape');
							await sleep(200);
							made.escaped = { window: !!listWindow(), same: noteIs(textBefore[note]), at: where(view), keys: view.hasFocus };
							await chooseColumn(rooms, 2, 0, 'Make a select list…');
							const type = listWindow()?.querySelector('select');
							if (type) {
								type.value = 'multiselect';
								type.dispatchEvent(new Event('change', { bubbles: true }));
							}
							await pressOn(windowButton('OK'));
							await sleep(300);
							rooms = under(view, 'Rooms');
							made.after = { window: !!listWindow(), header: headerCell(view, rooms, 0), pills: columnPills(rooms, 0), right: pillsWrong(view), at: where(view), keys: view.hasFocus, padded: new Set(view.state.doc.sliceString(rooms.from, rooms.to).split('\n').map((line) => line.length)).size === 1 };
							await undoes();
							made.undone = { same: noteIs(textBefore[note]), at: where(view) };
							const grip = (await show(view, 'Rooms')).drawnCell({ row: 0, column: 0 })?.querySelector('.table-col-drag-handle');
							await pressOn(grip, 'right');
							made.grip = titlesOf(menusShown()[0]).at(-1);
							await closeMenus();
							await leave(view);
							check('Selects 26: Make a select list… comes last under Column and in a column\'s grip menu; its window lists Rooms\' four rooms, each with a color; Escape writes nothing; Multi-select and OK write the list after Room, draw pills, keep the cell selected and pad the table again, and one Undo takes it all back', made.menu.at(-1) === 'Make a select list…' && made.menu.at(-2) === 'Delete column' && !made.menu.includes('Edit select list…') && made.window?.title === 'Make a select list' && made.window.kind === 'select' && made.window.values === 'Kitchen=red|Study=orange|Hall=yellow|Attic=green' && !made.escaped.window && made.escaped.same && made.escaped.at === '2,0' && made.escaped.keys && !made.after.window && made.after.header === 'Room <!-- column: multiselect Kitchen, Study, Hall, Attic -->' && made.after.pills === 'Kitchen|Study|Hall|Attic' && made.after.right.count === 0 && made.after.at === '2,0' && made.after.keys && made.after.padded && made.undone.same && made.undone.at === '2,0' && made.grip === 'Make a select list…', made);

							// Step 3: To Do renamed, with Enter for OK, and one Undo.
							tasks = await show(view, 'Tasks');
							const renamed = { menu: (await chooseColumn(tasks, 3, 1, 'Edit select list…')).slice(-2) };
							renamed.window = windowNow();
							await retype('To Do', 'Not started');
							await key('Enter');
							await sleep(300);
							tasks = under(view, 'Tasks');
							renamed.after = { window: !!listWindow(), header: headerCell(view, tasks, 1), cells: columnCells(tasks, 1), right: pillsWrong(view), at: where(view) };
							const renamedText = view.state.doc.toString();
							await undoes();
							renamed.undone = noteIs(textBefore[note]);
							await key('z', { meta: true, shift: true });
							await sleep(300);
							renamed.redone = noteIs(renamedText);
							check('Selects 27: Edit select list… and Remove select list are the select column\'s items; To Do renamed Not started changes the list and both cells that held it, and one Undo takes back both', renamed.menu.join() === 'Edit select list…,Remove select list' && renamed.window?.title === 'Edit select list' && renamed.window.values === 'To Do=red|In Progress=orange|Done=green' && !renamed.after.window && renamed.after.header === 'Status <!-- column: select Not started, In Progress, Done (green) -->' && renamed.after.cells === 'Done|In Progress|Not started|Not started|Done' && renamed.after.right.count === 0 && renamed.after.at === '3,1' && renamed.undone && renamed.redone, renamed);

							// Steps 4 and 5: In Progress removed; then Done purple, and moved to the top.
							tasks = await show(view, 'Tasks');
							await chooseColumn(tasks, 3, 1, 'Edit select list…');
							await pressOn(inRow('In Progress', '[aria-label="Remove"]'));
							await pressOn(windowButton('OK'));
							await sleep(300);
							tasks = under(view, 'Tasks');
							const shaped = { removed: { header: headerCell(view, tasks, 1), pills: columnPills(tasks, 1), right: pillsWrong(view) } };
							await chooseColumn(tasks, 3, 1, 'Edit select list…');
							await pressOn(inRow('Done', '.selectable-tables-swatch'));
							shaped.colors = titlesOf(menusShown().at(-1)).join();
							await pressOn(menuItem(menusShown().at(-1), 'Purple'));
							await pressOn(inRow('Done', '[aria-label="Move up"]'));
							shaped.focus = document.activeElement?.closest('.selectable-tables-value')?.querySelector('input').value;
							shaped.window = windowNow();
							await pressOn(windowButton('OK'));
							await sleep(300);
							tasks = under(view, 'Tasks');
							shaped.moved = { header: headerCell(view, tasks, 1), purple: tasks.cellElement({ row: 1, column: 1 })?.querySelector('.selectable-tables-pill')?.classList.contains('selectable-tables-pill-purple'), right: pillsWrong(view) };
							check('Selects 28: In Progress removed leaves its cell\'s text, a gray pill; Done given Purple from its color\'s menu and moved up is first on the list with its color, its pill purple and To Do\'s still red', shaped.removed.header === 'Status <!-- column: select Not started, Done (green) -->' && shaped.removed.pills === 'Done|In Progress gray|Not started|Not started|Done' && shaped.removed.right.count === 0 && shaped.colors === 'Red,Orange,Yellow,Green,Cyan,Blue,Purple,Pink,Other color…' && shaped.focus === 'Done' && shaped.window?.values === 'Done=purple|Not started=red' && shaped.moved.header === 'Status <!-- column: select Done (purple), Not started (red) -->' && shaped.moved.purple && shaped.moved.right.count === 0, shaped);

							// Step 6: the list removed; then what the window won't take, a color typed, and the table changed under it.
							await chooseColumn(tasks, 3, 1, 'Remove select list');
							tasks = under(view, 'Tasks');
							const off = { header: headerCell(view, tasks, 1), pills: pillsIn(tasks), text: tasks.cellElement({ row: 1, column: 1 })?.textContent.trim(), window: !!listWindow() };
							await leave(view);
							await restore(view, textBefore[note]);
							tasks = await show(view, 'Tasks');
							await chooseColumn(tasks, 3, 1, 'Edit select list…');
							await retype('To Do', 'a, b');
							await pressOn(windowButton('OK'));
							off.comma = { window: windowNow(), same: noteIs(textBefore[note]) };
							await retype('a, b', 'To Do');
							await pressOn(windowButton('Add value'));
							await realType('Waiting');
							await pressOn(inRow('Waiting', '.selectable-tables-swatch'));
							await pressOn(menuItem(menusShown().at(-1), 'Other color…'));
							await realType('teal');
							off.typed = windowNow();
							const headLine = view.state.doc.lineAt(tasks.from);
							const nameAt = headLine.from + headLine.text.indexOf('Status') + 'Status'.length;
							view.dispatch({ changes: { from: nameAt, insert: 'es' }, filter: false });
							await sleep(300);
							const changedText = view.state.doc.toString();
							await pressOn(windowButton('OK'));
							off.changed = { window: !!listWindow(), same: noteIs(changedText), said: Array.from(document.querySelectorAll('.notice')).some((el) => el.textContent.includes('has changed since this window opened')) };
							view.dispatch({ changes: { from: nameAt, to: nameAt + 2 }, filter: false });
							await sleep(300);
							await pressOn(windowButton('OK'));
							await sleep(300);
							off.added = { window: !!listWindow(), header: headerCell(view, under(view, 'Tasks'), 1) };
							await closeMenus();
							windowButton('Cancel')?.click();
							await leave(view);
							await restore(view, textBefore[note]);
							check('Selects 29: Remove select list takes the list out and leaves plain text; the window says a value can\'t hold a comma and stays open, writes nothing while the header has changed since it opened, and takes a value added with a typed color, teal', off.header === 'Status' && off.pills === 0 && off.text === 'Done' && !off.window && off.comma.window?.problems.length === 1 && off.comma.same && off.typed?.values === 'To Do=red|In Progress=orange|Done=green|Waiting=teal' && off.typed.problems.length === 0 && off.changed.window && off.changed.same && off.changed.said && !off.added.window && off.added.header === 'Status <!-- column: select To Do, In Progress, Done (green), Waiting (teal) -->' && crashed(view) === 0 && noteIs(textBefore[note]), off);

							preview.setClickSelects(false);

							progress('selects: Select table 2000 by 12');
						});
						await part(async () => {
							view = await open(bigNote);
							// The table starts below 40 lines of text, past what the parser reads when the note opens: it's scrolled to first.
							const firstRow = view.state.doc.toString().indexOf('\n|') + 1;
							for (let i = 0; i < 30 && !models(view)[0]; i++) {
								view.dispatch({ effects: view.constructor.scrollIntoView(firstRow, { y: 'start' }) });
								await sleep(150);
							}
							await drawTable(view, () => models(view)[0]);
							big = models(view)[0];
							if (!big) throw new Error(`no table found in ${bigNote}`);
							// The frozen columns' copy of each drawn row, its Status and Tags cells against the real row's: the table
							// freezes its first three columns, and slides.
							const stripWrong = (model) => {
								const copies = (model?.boxes ?? []).filter((box) => box.isConnected).flatMap((box) => Array.from(box.querySelectorAll('.selectable-tables-strip tbody > tr:not(.selectable-tables-spacer)')));
								const wrong = [];
								let pills = 0;
								let compared = 0;
								for (const tr of copies) {
									// The copy's real row, as a press on it finds it.
									const real = model.pins.realRow(tr);
									if (!real) continue;
									compared++;
									for (const column of [1, 2]) {
										const copy = pillText(tr.cells[column]);
										const drawn = pillText(real.cells[column]);
										pills += tr.cells[column]?.querySelectorAll('.selectable-tables-pill').length ?? 0;
										if (copy !== drawn && wrong.length < 5) wrong.push({ row: real.rowIndex, column, copy, real: drawn });
									}
								}
								return { copies: compared, pills, wrong };
							};
							const top = { pills: pillsWrong(view), heights: heightsWrong(view), strip: stripWrong(big) };
							const bigAt = await selectCell(view, big, 3, 1);
							await key('ArrowDown', { meta: true });
							await sleep(800);
							await frames(6);
							big = models(view)[0];
							const pinned = big.pins.source?.rows ?? [];
							const pinnedPills = (column) => pinned[1]?.cells[column]?.querySelectorAll('.selectable-tables-pill').length ?? 0;
							const end = { at: where(view), pinnedRows: pinned.length, status: pinnedPills(1), tags: pinnedPills(2), pills: pillsWrong(view), heights: heightsWrong(view), strip: stripWrong(big), rows: rowsRight(view).slice(0, 5), crashed: crashed(view) };
							const stripRight = (strip) => strip.copies > 0 && strip.pills > 0 && strip.wrong.length === 0;
							check('Selects 10: in Select table 2000 by 12, the rows at its top and, after Cmd+↓, its pinned rows, the rows at its end and the frozen columns\' copy show their pills, matching their text and the real rows, each select cell as many lines tall as estimated', bigAt && end.at === `${big.count},1` && end.pinnedRows === 2 && end.status === 1 && end.tags > 0 && top.pills.count === 0 && top.pills.pills > 0 && end.pills.count === 0 && end.pills.pills > 0 && stripRight(top.strip) && stripRight(end.strip) && top.heights.count === 0 && end.heights.count === 0 && end.rows.length === 0 && end.crashed === 0, { bigAt, top, end });
							await leave(view);
							progress('selects: bars in a fast scroll');
							await toRow(100);
							const fast = await watch(() => gesture(8000, 10000));
							big = models(view)[0];
							// The timer that ends a fast scroll and the frame callback that watches for a pause have stopped on their own.
							const fastAfter = { pills: pillsWrong(view), heights: heightsWrong(view), rows: rowsRight(view).slice(0, 5), crashed: crashed(view), timer: big.settleTimer, watch: big.pauseWatch, fast: big.fast };
							check('Selects 12: in Select table 2000 by 12, a scroll at 8,000 px/s draws rows coming in as gray bars, and within 0.25 s of its stop every drawn row holds its contents, matching its text, as tall and where it was with bars; nothing it started is left running', fastRight(fast) && fastAfter.pills.count === 0 && fastAfter.pills.pills > 0 && fastAfter.heights.count === 0 && fastAfter.rows.length === 0 && fastAfter.crashed === 0 && fastAfter.timer === null && fastAfter.watch === 0 && fastAfter.fast === false, { fast, fastAfter });

							// A slow scroll, ↓ held through cells and Cmd+↓ draw contents straight away.
							await toRow(600);
							const slow = await watch(() => gesture(1000, 2000));
							await toRow(900);
							const heldAt = await selectCell(view, big, 901, 1);
							const held = await watch(async () => {
								const event = { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40, modifiers: 0, unmodifiedText: macChar('ArrowDown') };
								const until = performance.now() + 2000;
								for (let repeat = false; performance.now() < until; repeat = true) {
									await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, autoRepeat: repeat, type: 'rawKeyDown' });
									await sleep(33);
								}
								await cdp.sendCommand('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
							});
							const heldTo = where(view);
							await sleep(500);
							const jump = await watch(() => key('ArrowDown', { meta: true }));
							const jumpTo = where(view);
							await leave(view);
							// A jump by CodeMirror's own scroll into view, as a link to a heading or the outline makes: no wheel, so no
							// bars, however far and in however many steps it lands.
							await toRow(100);
							const linked = await watch(async () => {
								const line = view.state.doc.lineAt(big.from).number + 2 + 1500;
								view.dispatch({ effects: view.constructor.scrollIntoView(view.state.doc.line(line).from, { y: 'center' }) });
								await sleep(300);
							});
							check('Selects 13: a scroll at 1,000 px/s, ↓ held for 2 s through Status cells, Cmd+↓ to the table\'s end and a jump 1,400 rows down by CodeMirror\'s scroll into view draw no bars', slow.frames > 30 && slow.barFrames === 0 && heldAt && heldTo !== '901,1' && held.barFrames === 0 && jumpTo === `${big.count},1` && jump.barFrames === 0 && linked.barFrames === 0 && pillsWrong(view).count === 0, { slow, heldAt, heldTo, held, jumpTo, jump, linked });

							// Slid sideways, the frozen columns' copy takes the contents as they arrive, and the pinned rows hold pills throughout.
							await toRow(300);
							big.slideBy(300);
							await sleep(400);
							await frames(3);
							let pinnedBars = 0;
							const slid = await watch(async () => {
								const pinnedWatch = setInterval(() => {
									for (const tr of models(view)[0]?.pins.source?.rows ?? []) pinnedBars += tr.querySelectorAll(BARS).length;
								}, 16);
								try {
									await gesture(8000, 8000);
								} finally {
									clearInterval(pinnedWatch);
								}
							});
							big = models(view)[0];
							const slidAfter = { strip: stripWrong(big), stripBars: (big.boxes ?? []).reduce((n, box) => n + box.querySelectorAll(`.selectable-tables-strip ${BARS}`).length, 0), pinned: big.pins.source?.rows?.length ?? 0, pinnedPills: (big.pins.source?.rows ?? []).reduce((n, tr) => n + tr.querySelectorAll('.selectable-tables-pill').length, 0), sideways: big.sideways?.() ?? null };
							check('Selects 14: slid sideways, after a fast scroll stops the frozen columns\' copies of Status and Tags show the same pills as the cells under them, and the pinned rows show pills throughout', fastRight(slid) && stripRight(slidAfter.strip) && slidAfter.stripBars === 0 && slidAfter.pinned === 2 && slidAfter.pinnedPills > 0 && pinnedBars === 0, { slid, slidAfter, pinnedBars });
							big.slideBy(-10000);
							await sleep(300);

							// Find's mark is drawn again on the pills as they arrive. Obsidian's Find marks only its current match: here the
							// fourth Dessert, every 97th row, which a fast scroll from 150 rows above brings in as bars.
							const findBar = await (async () => {
								app.workspace.getLeaf(false).view.showSearch(false);
								await settle();
								return Object.values(app.workspace.getLeaf(false).view.editMode).find((value) => value?.searchInputEl);
							})();
							findBar.searchInputEl.value = 'Dessert';
							findBar.searchInputEl.dispatchEvent(new Event('input'));
							await sleep(600);
							for (let n = 0; n < 3; n++) {
								findBar.findNext();
								await sleep(400);
							}
							await frames(3);
							big = models(view)[0];
							const matchRow = Math.min(...big.matches.keys());
							let matchBars = false;
							let found = null;
							let marked = null;
							if (Number.isFinite(matchRow) && matchRow > 150) {
								await toRow(matchRow - 150);
								// The table keeps rows it drew lately, the match's among them, drawn with pills when Find showed it: let it go,
								// as the table does with its oldest, so the scroll draws it anew.
								const kept = big.spare.get(matchRow);
								if (kept && !big.rendered.has(matchRow)) {
									big.spare.delete(matchRow);
									big.release(kept);
								}
								const pane = view.scrollDOM.getBoundingClientRect();
								const distance = Math.round(view.lineBlockAt(big.from).top + big.heights.top(matchRow) - view.scrollDOM.scrollTop - pane.height / 3);
								const watchMatch = setInterval(() => {
									const tr = models(view)[0]?.rendered.get(matchRow);
									if (tr?.querySelector(BARS)) matchBars = true;
								}, 8);
								try {
									found = await watch(() => gesture(8000, distance));
								} finally {
									clearInterval(watchMatch);
								}
								big = models(view)[0];
								const td = big.rendered.get(matchRow)?.cells[2];
								marked = { drawn: !!td?.isConnected, onPill: !!td?.querySelector('.selectable-tables-pill .selectable-tables-match'), bars: !!td?.matches(BARS), pills: td?.querySelectorAll('.selectable-tables-pill').length ?? 0 };
							}
							findBar.searchInputEl.value = '';
							findBar.searchInputEl.dispatchEvent(new Event('input'));
							findBar.hide();
							await sleep(300);
							await leave(view);
							check('Selects 15: with Find on a Tags value, its match comes in during a fast scroll as bars, and once the contents arrive it\'s marked on its pill', !!found && found.barFrames > 0 && found.barsLeft === 0 && found.changed.length === 0 && matchBars && marked?.drawn && marked.onPill && !marked.bars && marked.pills > 0, { matchRow, found, matchBars, marked });

							// A Tags cell double-clicked just after a fast scroll stops opens its list where it is, and shows its pills.
							await toRow(400);
							let target = null;
							const quick = await watch(async () => {
								await gesture(8000, 6000);
								await sleep(50);
								big = models(view)[0];
								const pane = view.scrollDOM.getBoundingClientRect();
								const middle = big.drawnRows().find(({ tr }) => {
									const r = tr.getBoundingClientRect();
									return tr.isConnected && r.top > pane.top + pane.height / 3 && r.bottom < pane.bottom - pane.height / 3;
								});
								if (!middle) return;
								const td = middle.tr.cells[2];
								const r = td.getBoundingClientRect();
								target = { row: middle.row, top: r.top, bars: td.matches(BARS) };
								const x = Math.round(r.left + 8);
								const y = Math.round(r.top + r.height / 2);
								await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
								for (const clickCount of [1, 2]) {
									await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount });
									await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount });
								}
							});
							const opened = { open: preview.openCell(view)?.cell ?? null, list: target ? listNow(models(view)[0], target.row + 1, 2) : null, at: where(view) };
							const openedTd = target ? models(view)[0]?.cellElement({ row: target.row + 1, column: 2 }) : null;
							const openedAt = { ...opened, moved: openedTd && target ? Math.round((openedTd.getBoundingClientRect().top - target.top) * 100) / 100 : null };
							if (opened.list) await key('Escape');
							await sleep(400);
							const closedTd = target ? models(view)[0]?.cellElement({ row: target.row + 1, column: 2 }) : null;
							const closed = { at: where(view), pills: closedTd?.querySelectorAll('.selectable-tables-pill').length ?? 0, bars: !!closedTd?.matches(BARS), want: target ? valuesOf(cellsOfLine(view.state.doc.line(view.state.doc.lineAt(models(view)[0].from).number + 2 + target.row).text)[2] ?? '').length : -1 };
							await leave(view);
							check('Selects 16: a Tags cell double-clicked 50 ms after a fast scroll stops opens its list where it is, and after Escape it\'s selected and shows its pills', !!target && opened.list?.lists === 1 && opened.list.near && opened.list.seen && opened.open === null && opened.at === `${target.row + 1},2` && openedAt.moved !== null && Math.abs(openedAt.moved) < 1 && closed.at === `${target.row + 1},2` && closed.pills === closed.want && !closed.bars && crashed(view) === 0, { quick, target, openedAt, closed });

							// A drag of the note's scrollbar is the person's own scroll too (BMT-215): fast, it brings rows in as
							// bars, and their contents once it stops. On a Mac the scrollbar lies over the note's right edge and shows once the note
							// scrolls: a small scroll shows it, the pointer rests on it past the time a scroll counts as the wheel's, then the
							// thumb is pressed, dragged at about 8,000 px/s for a second and let go.
							progress('selects: a drag of the scrollbar');
							const pillDrag = await dragBar();
							check('Selects 17: a fast drag of the note\'s scrollbar brings rows in as bars and shows their contents within 0.25 s of the stop, each row as tall and where it was, and once it\'s let go nothing listens for the press', dragRight(pillDrag), pillDrag);

							// Step 6: the list deep in the long table, by its cell and by a pinned row's, following the cell as the note
							// scrolls; and how long it takes to show, from the key to the end of the frame that draws it (BMT-208).
							progress('selects: the list deep in the long table');
							preview.setClickSelects(true);
							await toRow(1000);
							await leave(view);
							await toRow(1000);
							const deepPane = view.scrollDOM.getBoundingClientRect();
							const deepRow = big.drawnRows().find(({ tr }) => tr.isConnected && tr.getBoundingClientRect().top > deepPane.top + deepPane.height / 3)?.row ?? -2;
							const deep = { row: deepRow + 1, opens: {} };
							for (const column of [1, 2]) {
								await clickCellAt(big, deep.row, column);
								const times = [];
								for (let n = 0; n < 12; n++) {
									times.push(
										await new Promise((resolve) => {
											const from = performance.now();
											view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
											requestAnimationFrame(() => {
												const { port1, port2 } = new MessageChannel();
												port1.onmessage = () => resolve(listNow(big, deep.row, column)?.seen ? Math.round((performance.now() - from) * 10) / 10 : Infinity);
												port2.postMessage(0);
											});
										}),
									);
									if (n === 0) deep[column] = listNow(big, deep.row, column);
									await key('Escape');
								}
								deep.opens[column] = times;
							}
							await key('Enter');
							view.scrollDOM.scrollTop += 40;
							await sleep(200);
							deep.followed = listNow(big, deep.row, 2);
							await key('Escape');
							const pinnedTop = view.scrollDOM.scrollTop;
							await clickCellAt(big, 1, 1);
							await key('Enter');
							deep.pinned = { list: listNow(big, 1, 1), at: where(view), moved: Math.round(view.scrollDOM.scrollTop - pinnedTop) };
							await key('Escape');
							preview.setClickSelects(false);
							const slowest = Math.max(...Object.values(deep.opens).flat());
							check('Selects 25: around row 1,000 of Select table 2000 by 12, a Status cell\'s list and a Tags cell\'s open by the cell within 100 ms, and follow it as the note scrolls; a pinned row\'s opens by its pinned cell, the note still', deep[1]?.near && deep[1].seen && deep[2]?.near && deep[2].seen && slowest < 100 && deep.followed?.near && deep.pinned.list?.near && deep.pinned.list.seen && deep.pinned.at === '1,1' && deep.pinned.moved === 0 && crashed(view) === 0, deep);

							await leave(view);
							const bigText = await app.vault.read(app.vault.getAbstractFileByPath(`${bigNote}.md`));
							check('Selects 11: nothing crashed, and both notes are as they were', crashed(view) === 0 && view.state.doc.toString() === textBefore[bigNote] && bigText === textBefore[bigNote], { crashed: crashed(view) });

							// Bars are for every table of more than 100 rows, select columns or not (BMT-217): a table of short cells, one whose
							// cells wrap, and none in a table of 50 rows. A selected cell keeps its outline, and a press on a table's cell
							// brings the contents in at once.
							progress('selects: bars in tables without select columns');
						});
						await part(async () => {
							await openLong('Table 2000 by 12');
							await toRow(300);
							const outlined = await selectCell(view, big, 301, 1);
							await toRow(100);
							const flat = await watch(() => gesture(8000, 10000));
							const flatRows = rowsRight(view).slice(0, 5);
							await toRow(285);
							const outline = { at: where(view), shown: !!models(view)[0]?.cellElement({ row: 301, column: 1 })?.isConnected };
							await leave(view);
							await toRow(600);
							// Text keeps up at this speed, so bars, which select tables show past 3,000 px/s, would only take it away.
							const calm = await watch(() => gesture(3500, 7000));
							check('Selects 30: in Table 2000 by 12, with no select column, a scroll at 8,000 px/s shows bars and its rows hold their contents within 0.25 s of the stop, as tall and where they were; a selected cell it passes stays selected; a scroll at 3,500 px/s shows no bars', outlined && fastRight(flat) && flatRows.length === 0 && outline.at === '301,1' && outline.shown && calm.frames > 30 && calm.barFrames === 0 && crashed(view) === 0, { outlined, flat, flatRows, outline, calm });

							await toRow(100);
							let pressed = null;
							await watch(async () => {
								const going = gesture(8000, 8000);
								await sleep(500);
								const pane = view.scrollDOM.getBoundingClientRect();
								const box = models(view)[0].dom?.getBoundingClientRect?.() ?? view.contentDOM.getBoundingClientRect();
								const before = barCount();
								const hit = document.elementFromPoint(box.left + 30, pane.top + pane.height / 2)?.closest('td');
								hit?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' }));
								pressed = { before, hit: !!hit, after: view.contentDOM.querySelectorAll(`tr:not(.selectable-tables-strip tr) > ${BARS}`).length, kept: !!hit?.isConnected && !hit.matches(BARS) && !!hit.firstElementChild };
								hit?.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' }));
								await going;
							});
							check('Selects 31: a press on a cell while its table shows bars brings every drawn row\'s contents in at once, the pressed cell still in the page', pressed?.hit && pressed.before > 0 && pressed.after === 0 && pressed.kept, pressed);
							await leave(view);

							// The scrollbar moves a long note in steps, with frames between them in which it stands still.
							progress('selects: a drag of the scrollbar in a table without select columns');
							const textDrag = await dragBar();
							check('Selects 33: in Table 2000 by 12, a fast drag of the scrollbar shows bars for most of the drag, and its contents within 0.25 s of the stop', dragRight(textDrag) && textDrag.dragged.barFrames > 15, textDrag);
							await leave(view);
						});

						await part(async () => {
							await openLong('BMT-205 Wrapping table');
							await toRow(30);
							const wrapping = await watch(() => gesture(8000, 12000));
							const wrappingRows = rowsRight(view).slice(0, 5);
							await openLong('Table 50 by 8');
							await toRow(0);
							const small = await watch(() => gesture(8000, 2000));
							check('Selects 32: in BMT-205 Wrapping table, whose cells wrap, bars give way to contents with no row changing height or moving; Table 50 by 8 shows none', fastRight(wrapping) && wrappingRows.length === 0 && small.barFrames === 0 && crashed(view) === 0, { wrapping, wrappingRows, small });
							for (const name of ['Table 2000 by 12', 'BMT-205 Wrapping table', 'Table 50 by 8']) check(`Selects 32: ${name} is as it was`, (await app.vault.read(app.vault.getAbstractFileByPath(`${name}.md`))) === notesAtStart.get(`${name}.md`), name);
						});
					} catch (error) {
						check('Selects: the section ran to its end', false, String(error?.stack ?? error));
					} finally {
						for (const [name, text] of Object.entries(textBefore)) {
							const file = app.vault.getAbstractFileByPath(`${name}.md`);
							if (file && (await app.vault.read(file)) !== text) await app.vault.modify(file, text);
						}
						preview.use(false);
						await sleep(300);
					}
				}
			} finally {
				preview.skew(0);
				preview.setClickSelects(clicksWere);
				holdFor();
				preview.use(false);
				await sleep(300);
			}
			}

			// --- Obsidian's own tables, where the plugin's doesn't draw: a canvas card and a hover preview, in editing, and
			// every note once the copy of Obsidian's language can't be made, as after an Obsidian update. They draw as
			// Obsidian draws them without the plugin: its widget, with none of the plugin's keys or freezing. Last, since
			// it turns the plugin off and on, and the plugin's table has to come back after. Alone with
			// window.__checkCellsOnly and __checkFallbackOnly both true.
			// Not in the earlier sections' run (window.__checkEarlierOnly), which ends before the cells'.
			if ((!window.__checkCellsOnly && !window.__checkEarlierOnly) || window.__checkFallbackOnly) {
				const CANT_DRAW = "Better Markdown Tables can't draw tables in this version of Obsidian. Tables are Obsidian's own until the plugin is updated.";
				const ownIn = (root) => root.querySelectorAll('.selectable-tables-own').length;
				const obsidianIn = (root) => root.querySelectorAll('.cm-table-widget:not(.selectable-tables-own)').length;
				const viewOf = (root) => {
					const el = root.querySelector('.cm-editor');
					return el ? EditorView.findFromDOM(el) : null;
				};
				const EditorView = (await open('Watering schedule')).constructor;
				// Any step that brings a minimized window forward is named, and the window put away again at once: hidden, when it was never
				// shown (run-check.mjs with several windows).
				const ownWindow = window.electron.remote.getCurrentWindow();
				const offScreen = () => ownWindow.isMinimized() || !ownWindow.isVisible();
				const minimizedAtStart = ownWindow.isMinimized();
				const offAtStart = offScreen();
				const guard = (step) => {
					if (!offAtStart || offScreen()) return;
					if (minimizedAtStart) ownWindow.minimize();
					else ownWindow.hide();
					// A hover preview switched to editing always does it, so there it's only noted.
					results.push({ name: `Fallback: the window came forward at ${step}, and was put away again`, ok: step === 'the hover preview' });
				};
				preview.use(true);
				await sleep(400);
				const canvasPath = 'Fallback check.canvas';
				try {
					// A canvas card and a hover preview, in editing: only with window.__checkOutsideNotes, since a hover preview
					// switched to editing brings a minimized window back in front (11/25). Run it in a window that may come forward.
					if (window.__checkOutsideNotes) {
					// A canvas card holding a table, opened for editing.
					const table = '| Plant | Room |\n| ----- | ---- |\n| Fern | Kitchen |\n| Basil | Balcony |';
					const canvasFile = await app.vault.create(canvasPath, JSON.stringify({ nodes: [{ id: 'card', type: 'text', text: `Above\n\n${table}\n\nBelow`, x: 0, y: 0, width: 500, height: 400 }], edges: [] }));
					const canvasLeaf = app.workspace.getLeaf(false);
					await canvasLeaf.openFile(canvasFile);
					await sleep(800);
					const canvas = canvasLeaf.view.canvas;
					const node = canvas?.nodes?.get('card');
					node?.startEditing();
					await sleep(800);
					// The card's editor sits outside the card's own element, so it's read from the card.
					const cardView = node?.child?.editMode?.editor?.cm ?? null;
					const card = { editor: !!cardView?.dom.isConnected, obsidian: cardView ? obsidianIn(cardView.contentDOM) : 0, own: cardView ? ownIn(cardView.contentDOM) : 0 };
					if (cardView) {
						const start = cardView.state.doc.toString().indexOf('| Plant');
						cardView.dispatch({ selection: { anchor: start, head: start + table.length } });
						await sleep(300);
						card.selectedClass = cardView.dom.classList.contains('selectable-tables-selected');
						card.crashed = crashed(cardView);
					}
					guard('the canvas card');
					check('Fallback 1: a canvas card in editing draws its table as Obsidian\'s own, with none of the plugin\'s, and a table selected there gets none of the plugin\'s marks', card.editor && card.obsidian === 1 && card.own === 0 && card.selectedClass === false && card.crashed === 0, card);
					canvas?.deselectAll?.();
					await sleep(300);

					// A hover preview of a note with tables, switched to editing.
					const view = await open('About this vault');
					const leaf = app.workspace.getLeaf(false);
					const link = view.contentDOM.querySelector('.cm-hmd-internal-link, .cm-underline') ?? view.contentDOM;
					const r = link.getBoundingClientRect();
					app.workspace.trigger('hover-link', { event: new MouseEvent('mouseover', { clientX: r.left + 5, clientY: r.top + 5, metaKey: true, ctrlKey: true }), source: 'preview', hoverParent: leaf.view, targetEl: link, linktext: 'Cell moves', sourcePath: 'About this vault.md' });
					let popover = null;
					for (let i = 0; i < 30 && !popover?.hoverEl?.isConnected; i++) {
						await sleep(100);
						popover = leaf.view.hoverPopover;
					}
					const embed = (popover?._children ?? []).find((child) => typeof child.toggleMode === 'function');
					if (embed?.getMode?.() === 'preview') embed.toggleMode();
					await sleep(800);
					const hover = { shown: !!popover?.hoverEl?.isConnected, editing: embed?.getMode?.(), obsidian: popover?.hoverEl ? obsidianIn(popover.hoverEl) : 0, own: popover?.hoverEl ? ownIn(popover.hoverEl) : 0 };
					const hoverView = popover?.hoverEl && viewOf(popover.hoverEl);
					hover.crashed = hoverView ? crashed(hoverView) : null;
					guard('the hover preview');
					check('Fallback 2: a hover preview in editing draws its tables as Obsidian\'s own, with none of the plugin\'s', hover.shown && hover.editing === 'source' && hover.obsidian > 0 && hover.own === 0 && hover.crashed === 0, hover);
					popover?.hide?.();
					await sleep(300);
					}

					// The copy made to fail, as after an Obsidian update: the note opened next learns it can't be made.
					let view;
					const noticesBefore = Array.from(document.querySelectorAll('.notice')).filter((el) => el.textContent.includes("can't draw tables")).length;
					preview.breakCopy(true);
					view = await open('Watering schedule');
					view = await open('Cell moves');
					await sleep(1200);
					const shown = () => Array.from(document.querySelectorAll('.notice')).filter((el) => el.textContent.includes("can't draw tables"));
					const notices = shown();
					const fell = { drawing: preview.isOn(), notices: notices.length - noticesBefore, text: notices[notices.length - 1]?.textContent ?? null, obsidian: obsidianIn(view.contentDOM), own: ownIn(view.contentDOM), crashed: crashed(view) };
					guard('the copy made to fail');
					check('Fallback 3: when the copy can\'t be made, the plugin stops drawing tables, says so once in its words, and the note\'s tables are Obsidian\'s own', !fell.drawing && fell.notices === 1 && fell.text === CANT_DRAW && fell.obsidian > 0 && fell.own === 0 && fell.crashed === 0, fell);
					// Another note: no second notice.
					view = await open('Two report tables');
					await sleep(800);
					check('Fallback 4: another note opened after it shows Obsidian\'s own tables, and no second notice', obsidianIn(view.contentDOM) > 0 && ownIn(view.contentDOM) === 0 && shown().length - noticesBefore === 1, { obsidian: obsidianIn(view.contentDOM), notices: shown().length - noticesBefore });
					// A cell of Obsidian's table opens on a press and takes typing, as without the plugin.
					const textBefore = view.state.doc.toString();
					const widget = view.contentDOM.querySelector('.cm-table-widget');
					const cell = widget?.querySelectorAll('td')[0];
					if (cell) await realClick(cell);
					await sleep(400);
					const cellEl = view.contentDOM.querySelector('.cm-table-widget .table-cell-wrapper .cm-editor');
					const typed = { opened: !!cellEl };
					if (cellEl) {
						await cdp.sendCommand('Input.insertText', { text: 'Q' });
						await sleep(400);
						const after = view.state.doc.toString();
						// Obsidian's table keeps its column's padding as you type, so the text can stay as long.
						typed.inTable = after.includes('Q') && !textBefore.includes('Q');
						await press(EditorView.findFromDOM(cellEl).contentDOM, 'Escape');
						await sleep(300);
					}
					typed.crashed = crashed(view);
					guard('typing in Obsidian\'s cell');
					check('Fallback 5: a press opens a cell of Obsidian\'s table there, and typing goes into it', typed.opened && typed.inTable && typed.crashed === 0, typed);
					if (view.state.doc.toString() !== textBefore) view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: textBefore } });
					await sleep(300);
					// The freeze commands and the table commands have no cell to act on, so the palette doesn't offer them.
					const active = app.workspace.activeEditor;
					const offered = app.commands.listCommands().filter((command) => command.id.startsWith('selectable-tables:') && (command.editorCheckCallback ? command.editorCheckCallback(true, active?.editor, active) : command.checkCallback ? command.checkCallback(true) : true)).map((command) => command.id);
					guard('the commands');
					check('Fallback 6: with Obsidian\'s tables, none of the plugin\'s commands is offered', offered.length === 0, offered);
				} finally {
					preview.breakCopy(false);
					const file = app.vault.getAbstractFileByPath(canvasPath);
					if (file) await app.vault.delete(file);
					// The plugin turned off and on draws its tables again.
					await app.plugins.disablePlugin('selectable-tables');
					await sleep(500);
					await app.plugins.enablePlugin('selectable-tables');
					await sleep(1500);
					guard('the plugin turned off and on');
				}
				const back = app.plugins.plugins['selectable-tables']?.debug;
				const view = await open('Two report tables');
				await sleep(800);
				check('Fallback 7: turned off and on, the plugin draws its tables again', !!back?.isOn() && ownIn(view.contentDOM) > 0 && obsidianIn(view.contentDOM) === 0, { drawing: back?.isOn(), own: ownIn(view.contentDOM), obsidian: obsidianIn(view.contentDOM) });
			}
		}
	} catch (error) {
		results.push({ name: 'the check script itself', ok: false, detail: String(error && error.stack || error) });
	}
	unwinding = true;
	// Notes put back as they were, with no editor holding a change that would save over them.
	try {
		const leaf = app.workspace.getLeaf(false);
		await leaf.openFile(app.vault.getAbstractFileByPath('Watering schedule.md'), { state: { mode: 'source', source: false } });
		await sleep(300);
		// Twice after the runner's stop, which can come within the 2 s Obsidian takes to save an editor's last change.
		for (const wait of window.__checkStop ? [0, 2500] : [0]) {
			await sleep(wait);
			for (const [path, text] of notesAtStart) {
				const file = app.vault.getAbstractFileByPath(path);
				if (file && (await app.vault.read(file)) !== text) {
					await app.vault.modify(file, text);
					results.push({ name: `note put back after the run: ${path}`, ok: true });
				}
			}
		}
	} catch (error) {
		results.push({ name: 'putting the notes back', ok: false, detail: String(error) });
	}
	if (drewAtStart) app.plugins.plugins['selectable-tables']?.debug?.use(true);
	app.plugins.plugins['selectable-tables']?.debug?.holdFor?.();
	if (attachedHere) cdp.detach();

	const failed = results.filter((r) => !r.ok);
	// The obsidian module isn't loadable from the CLI's eval, so the app's version comes from its main process.
	const version = window.electron.ipcRenderer.sendSync('version');
	const summary = { obsidian: version, passed: results.length - failed.length, failed: failed.length, results };
	const path = window.require('path').join(app.vault.adapter.basePath, '..', 'check-results.json');
	window.require('fs').writeFileSync(path, JSON.stringify(summary, null, '\t'));
	window.__checkProgress = { running: false, count: results.length, last: 'done', at: Date.now() };
	console.log(`Better Markdown Tables check: ${summary.passed} passed, ${summary.failed} failed. Results in ${path}`);
	return `${summary.passed} passed, ${summary.failed} failed`;
})();
