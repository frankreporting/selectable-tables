// In-Obsidian checks for Better Markdown Tables. They test the plugin's own table on the test vault's notes, with
// simulated key presses, and with real ones through the browser, against Obsidian's own table where Obsidian has the
// same, and then what a user gets when the plugin's table can't be drawn. Every check that shouldn't edit a note
// compares its text before and after, and every note is put back as it was.
//
// Run in the test vault only, with the plugin built and copied in (npm run test-vault), through
// scripts/run-check.mjs, which sets the vault up first. By hand:
//   obsidian vault="Selectable Tables Test" dev:cdp method=Emulation.setFocusEmulationEnabled params='{"enabled":true}'
//   obsidian vault="Selectable Tables Test" eval code="eval(require('fs').readFileSync('<repo>/scripts/obsidian-check.js','utf8'))"
// Results go to test-vault/check-results.json (git ignores it) and to the console.
(async () => {
	const app = window.app;
	const results = [];
	// Progress for scripts/run-check.mjs, which watches the run: how many results, the last one, and when.
	const progress = (last) => {
		window.__checkProgress = { running: true, count: results.length, last, at: Date.now() };
	};
	const record = results.push.bind(results);
	results.push = (...items) => {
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
	const box = (el) => {
		const { width, height } = el.getBoundingClientRect();
		return `${width}x${height}`;
	};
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
	const selectsWhole = (cm, t) => Math.min(sel(cm).anchor, sel(cm).head) === t.from && Math.max(sel(cm).anchor, sel(cm).head) === t.to;
	const keyCodes = { ArrowDown: 'ArrowDown', ArrowUp: 'ArrowUp', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight', Enter: 'Enter', Escape: 'Escape', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete' };
	async function press(target, key, mods = {}) {
		const el = target.contentDOM ?? target;
		el.dispatchEvent(new KeyboardEvent('keydown', { key, code: keyCodes[key] ?? key, bubbles: true, cancelable: true, ...mods }));
		await settle();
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
	const command = { metaKey: true };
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
	// Selects a table from the line above it, or from the line below.
	async function selectTable(cm, t, fromAbove = true) {
		await caretOnLine(cm, fromAbove ? t.first - 1 : t.last + 1);
		await press(cm, fromAbove ? 'ArrowRight' : 'ArrowLeft');
	}
	// Presses keys on a selected cell. Each press has to open nothing, edit nothing and keep the table's size.
	async function keys(cm, t, ...pressed) {
		const before = { text: cm.state.doc.toString(), size: box(t.el) };
		let quiet = true;
		for (const [key, mods] of pressed.map((p) => (Array.isArray(p) ? p : [p]))) {
			await press(cm, key, mods);
			quiet = quiet && !openCell(cm) && box(t.el) === before.size && cm.state.doc.toString() === before.text;
		}
		return quiet;
	}
	const repeat = (key, times) => Array(times).fill(key);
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
	// Whether the plugin draws its tables as the run starts: some sections leave them to Obsidian to compare against, and
	// the plugin's table is put back at the end.
	const drewAtStart = !!app.plugins.plugins['selectable-tables']?.debug?.isOn();
	try {
		// The sections from before the relaunch, which tested the plugin's keys and freezing on Obsidian's own table. Those
		// stopped running at the relaunch, so these never run now: BMT-135 deletes them, keeping any check of an Obsidian
		// behavior the plugin's table still relies on.
		existing: {
		break existing;
		// --- What the plugin relies on in Obsidian
		let cm = await open('Two report tables');
		let original = cm.state.doc.toString();
		let [t1, t2] = tables(cm);
		check('relies 1: a rendered table is one block widget carrying cm-table-widget', t1 && t2 && typeof t1.type === 'number' && t1.el.classList.contains('cm-table-widget') && cm.state.sliceDoc(t1.from, t1.to).startsWith('| Plant'), { t1, t2 });
		cm.dispatch({ selection: { anchor: t1.from + 3 } });
		await sleep(300);
		check('relies 2a: a caret inside a table opens a cell', openCell(cm), sel(cm));
		// With the cell open, select the whole table, then focus the note's editor, as Escape in a cell
		// does. (Focusing it with the note's caret still inside the table opens the cell again.)
		cm.dispatch({ selection: { anchor: t1.from, head: t1.to } });
		await sleep(200);
		check('relies 2b: a selection over the whole table opens no cell and tints the table', t1.el.classList.contains('is-selected'), sel(cm));
		cm.focus();
		await sleep(300);
		check('relies 3: focusing the note\'s editor closes an open cell', !openCell(cm) && cm.hasFocus, sel(cm));
		cm.dispatch({ selection: { anchor: t1.from, head: t1.to } });
		await settle();
		check('relies 6: the selected table\'s tint is drawn on the table element', tint(t1), getComputedStyle(t1.el.querySelector('table'), '::after').content);

		// --- A. Passing
		await caretOnLine(cm, t1.first - 1);
		await press(cm, 'ArrowDown');
		check('A1 ↓ from the line above lands on the line below, no cell opened', sel(cm).line === t1.last + 1 && !openCell(cm), sel(cm));
		await press(cm, 'ArrowUp');
		check('A2 ↑ goes back to the line above', sel(cm).line === t1.first - 1 && !openCell(cm), sel(cm));
		await caretOnLine(cm, 1, 100);
		const visited = [];
		for (let i = 0; i < cm.state.doc.lines + 2; i++) {
			await press(cm, 'ArrowDown');
			visited.push(sel(cm).line);
			if (openCell(cm)) break;
		}
		const inside = (l) => (l >= t1.first && l <= t1.last) || (l >= t2.first && l <= t2.last);
		check('A3 holding ↓ never stops in a table', !visited.some(inside) && !openCell(cm) && sel(cm).line === cm.state.doc.lines, visited);
		const back = [];
		for (let i = 0; i < cm.state.doc.lines + 2; i++) {
			await press(cm, 'ArrowUp');
			back.push(sel(cm).line);
		}
		check('A4 holding ↑ back to the top never stops in a table', !back.some(inside) && sel(cm).line === 1, back);
		check('A: passing left the note unchanged', cm.state.doc.toString() === original);

		// --- B. Selecting from the side
		await caretOnLine(cm, t1.first - 1);
		await press(cm, 'ArrowRight');
		let s = sel(cm);
		const frame = getComputedStyle(t1.el.querySelector('table'), '::after');
		check('B5 → selects the whole table, tinted and framed, with no caret showing', s.anchor === t1.from && s.head === t1.to && t1.el.classList.contains('is-selected') && cm.dom.classList.contains('selectable-tables-selected') && getComputedStyle(cm.dom.querySelector('.cm-cursorLayer')).display === 'none' && parseFloat(frame.borderTopWidth) > 0, { ...s, border: frame.borderTopWidth });
		await press(cm, 'ArrowRight');
		s = sel(cm);
		check('B6 → again: the caret at the start of the line below', s.head === t1.to + 1 && s.anchor === s.head, s);
		await press(cm, 'ArrowLeft');
		await press(cm, 'ArrowLeft');
		s = sel(cm);
		check('B7 ← selects it, ← again: the end of the line above', s.head === t1.from - 1 && s.anchor === s.head && !openCell(cm), s);

		// --- C. Enter, Escape
		await press(cm, 'ArrowRight');
		await press(cm, 'Enter');
		check('C9 Enter selects the first cell and opens nothing', at(cm) === '0,0' && !openCell(cm), at(cm));
		await press(cm, 'Enter');
		await sleep(200);
		check('C10 Enter again opens it', openAt(cm) === '0,0' && t1.el.contains(openCell(cm)), openAt(cm));
		const cell = cellEditor(cm);
		if (cell) {
			await press(cell, 'Escape');
			await sleep(200);
			s = sel(cm);
			check('C11 Escape in the cell closes it and selects that cell', !openCell(cm) && at(cm) === '0,0' && s.anchor === t1.from && s.head === t1.to && cm.hasFocus, { ...s, at: at(cm) });
			await press(cm, 'Escape');
			check('C12 Escape again selects the whole table', marked(cm).length === 0 && sel(cm).head === t1.to && tint(t1), sel(cm));
			await press(cm, 'Escape');
			s = sel(cm);
			check('C13 Escape again: the caret back on the side it was selected from', s.head === t1.from - 1 && s.anchor === s.head, s);
		}
		check('C: Enter and Escape left the note unchanged', cm.state.doc.toString() === original);

		// --- What the plugin relies on for selected cells
		cm = await open('Cell moves');
		original = cm.state.doc.toString();
		let seed = await tableUnder(cm, 'Seed trays');
		const seedRows = seed.el.querySelector('table').rows;
		const seedText = (row, column) => seedRows[row].cells[column].querySelector('.table-cell-wrapper').textContent.trim();
		check('relies 4: the rows on screen line up with the text: the header is row 0, the delimiter has no row', seedRows.length === seed.last - seed.first && seedText(0, 0) === 'Tray' && seedText(1, 0) === 'A1' && seedText(4, 2) === 'Water twice', seedRows.length);
		const fern = cm.state.doc.line(seed.first + 2);
		cm.dispatch({ selection: { anchor: fern.from + fern.text.indexOf('Fern') } });
		await sleep(300);
		check('relies 5: a caret in a cell\'s text opens exactly that cell', openAt(cm) === '1,1', openAt(cm));
		await closeCell(cm, seed.from - 1);
		await restore(cm, original);

		// --- Cells A. Moving
		seed = await tableUnder(cm, 'Seed trays');
		await selectTable(cm, seed);
		const size = box(seed.el);
		await press(cm, 'Enter');
		const cellFrame = getComputedStyle(marked(cm)[0] ?? cm.contentDOM, '::after');
		check('1 Enter selects the first cell: its frame, no table tint, no caret, nothing opened', at(cm) === '0,0' && parseFloat(cellFrame.borderTopWidth) > 0 && !tint(seed) && getComputedStyle(cm.dom.querySelector('.cm-cursorLayer')).display === 'none' && !openCell(cm), { at: at(cm), border: cellFrame.borderTopWidth, tint: tint(seed) });
		let quiet = await keys(cm, seed, 'ArrowDown', 'ArrowRight');
		check('2 ↓ then → reach Fern, still a rendered link, at the same size', quiet && at(cm) === '1,1' && marked(cm)[0].querySelector('a') && box(seed.el) === size, at(cm));
		quiet = await keys(cm, seed, 'ArrowRight');
		const notes = at(cm);
		quiet = (await keys(cm, seed, 'ArrowRight')) && quiet;
		check('3 → reaches the last column, and the next stops there', quiet && notes === '1,2' && at(cm) === '1,2', at(cm));
		quiet = await keys(cm, seed, ...repeat('ArrowDown', 3));
		const water = at(cm);
		quiet = (await keys(cm, seed, 'ArrowDown')) && quiet;
		check('4 ↓ reaches the last row, and the next stops there', quiet && water === '4,2' && at(cm) === '4,2', at(cm));
		quiet = await keys(cm, seed, ...repeat('ArrowLeft', 4), ...repeat('ArrowUp', 6));
		check('5 holding ← and ↑ runs to the first cell and stops, nothing opening', quiet && at(cm) === '0,0', at(cm));
		quiet = await keys(cm, seed, ...repeat('Tab', 3));
		const wrapped = at(cm);
		quiet = (await keys(cm, seed, ['Tab', { shiftKey: true }])) && quiet;
		check('6 Tab wraps to the next row, Shift+Tab back', quiet && wrapped === '1,0' && at(cm) === '0,2', { wrapped, at: at(cm) });
		quiet = await keys(cm, seed, ...repeat('ArrowDown', 4), 'Tab');
		check('7 Tab on the last cell does nothing, and adds no row', quiet && at(cm) === '4,2' && seedRows.length === 5, at(cm));
		quiet = await keys(cm, seed, ...repeat('ArrowUp', 4), ...repeat('ArrowLeft', 2), ['Tab', { shiftKey: true }]);
		check('8 Shift+Tab on the first cell does nothing', quiet && at(cm) === '0,0', at(cm));

		// --- Cells B. Enter and Escape
		await keys(cm, seed, 'ArrowDown', 'ArrowRight');
		await press(cm, 'Enter');
		await sleep(250);
		let inner = openCell(cm) && cellView(cm);
		check('9 Enter opens that cell, showing its source, the caret at the end', openAt(cm) === '1,1' && inner && inner.state.doc.toString() === '[[Watering schedule|Fern]]' && inner.state.selection.main.head === inner.state.doc.length, openAt(cm));
		inner.dispatch(inner.state.replaceSelection('x'));
		await settle();
		await press(cellEditor(cm), 'Escape');
		await sleep(250);
		check('10 Escape closes it, shows the edit, and selects that cell', !openCell(cm) && at(cm) === '1,1' && marked(cm)[0].textContent.includes('Fernx') && cm.state.doc.toString() !== original, at(cm));
		await press(cm, 'Enter');
		await sleep(250);
		inner = cellView(cm);
		inner.dispatch({ changes: { from: inner.state.doc.length - 1, to: inner.state.doc.length } });
		await settle();
		await press(cellEditor(cm), 'Escape');
		await sleep(250);
		check('11 taking the x back out leaves the note as it was, the cell selected', at(cm) === '1,1' && cm.state.doc.toString() === original, at(cm));
		seed = tables(cm).find((t) => t.first === seed.first);
		await press(cm, 'Escape');
		check('12 Escape selects the whole table, tinted', marked(cm).length === 0 && sel(cm).anchor === seed.from && sel(cm).head === seed.to && tint(seed), sel(cm));
		await press(cm, 'Enter');
		check('13 Enter goes back to the cell it left', at(cm) === '1,1', at(cm));
		await press(cm, 'Escape');
		await press(cm, 'Escape');
		check('14 Escape twice: the caret on the side the table was selected from', sel(cm).line === seed.first - 1 && sel(cm).anchor === sel(cm).head && marked(cm).length === 0, sel(cm));
		await press(cm, 'ArrowRight');
		await press(cm, 'Enter');
		check('15 arriving from outside starts at the first cell', at(cm) === '0,0', at(cm));
		const water2 = cm.state.doc.line(seed.first + 5);
		cm.dispatch({ selection: { anchor: water2.from + water2.text.indexOf('Water') } });
		await sleep(300);
		check('16 opening a cell directly takes the selection off the cell', openAt(cm) === '4,2' && marked(cm).length === 0, openAt(cm));
		await press(cellEditor(cm), 'Escape');
		await sleep(250);
		check('16 Escape selects that cell', at(cm) === '4,2', at(cm));
		await press(cm, 'ArrowUp');
		check('16 ↑ moves on from there', at(cm) === '3,2', at(cm));
		await press(cm, 'Enter');
		await sleep(250);
		check('17 a cell with an escaped pipe opens showing it as a plain pipe', cellView(cm).state.doc.toString() === 'a | b', cellView(cm)?.state.doc.toString());
		await press(cellEditor(cm), 'Escape');
		await sleep(250);
		await keys(cm, seed, 'ArrowUp');
		await press(cm, 'Enter');
		await sleep(250);
		check('18 an empty cell opens, empty', openAt(cm) === '2,2' && cellView(cm).state.doc.length === 0, openAt(cm));
		await press(cellEditor(cm), 'Escape');
		await sleep(250);
		await keys(cm, seed, ...repeat('ArrowUp', 2), ...repeat('ArrowLeft', 2));
		await press(cm, 'Enter');
		await sleep(250);
		await press(cellEditor(cm), 'Tab');
		await sleep(250);
		const tabbed = openAt(cm);
		await press(cellEditor(cm), 'Enter');
		await sleep(250);
		const entered = openAt(cm);
		await press(cellEditor(cm), 'Escape');
		await sleep(250);
		check('19 in an open cell, Tab and Enter are Obsidian\'s, and Escape selects the cell they ended on', tabbed === '0,1' && entered === '1,1' && at(cm) === '1,1', { tabbed, entered, at: at(cm) });
		await press(cm, 'Enter');
		await sleep(250);
		await press(cellEditor(cm), 'ArrowRight', { shiftKey: true });
		await press(cellEditor(cm), 'ArrowRight', { shiftKey: true });
		await sleep(200);
		const widget = seed.el;
		const ranged = widget.classList.contains('has-selection');
		await press(cellEditor(cm), 'Escape');
		await sleep(250);
		check('21 Escape from a range of cells clears it and selects the cell it started on', ranged && !widget.classList.contains('has-selection') && !widget.querySelector('td.is-selected, th.is-selected') && at(cm) === '1,1', { ranged, left: widget.classList.contains('has-selection'), at: at(cm) });
		await restore(cm, original);

		// --- Cells C. Keys that change nothing
		seed = await tableUnder(cm, 'Seed trays');
		await selectTable(cm, seed);
		await press(cm, 'Enter');
		await keys(cm, seed, 'ArrowDown', 'ArrowRight');
		quiet = await keys(cm, seed, ['Enter', { shiftKey: true }]);
		check('22 Shift+Enter does nothing', quiet && at(cm) === '1,1', at(cm));
		quiet = await keys(cm, seed, 'Backspace', 'Delete');
		const cut = clipboard(cm, 'cut');
		const paste = clipboard(cm, 'paste', 'pasted');
		await settle();
		check('23 Backspace, Delete, Cut and Paste do nothing', quiet && cut.taken && !cut.text && paste.taken && cm.state.doc.toString() === original && at(cm) === '1,1', { cut, paste });
		quiet = await keys(cm, seed, ['ArrowRight', { shiftKey: true }]);
		app.commands.executeCommandById('editor:swap-line-up');
		await settle();
		app.commands.executeCommandById('editor:swap-line-down');
		await settle();
		check('24 Shift+→ and moving the line change nothing, and the cell stays selected', quiet && cm.state.doc.toString() === original && at(cm) === '1,1', at(cm));
		const copy = clipboard(cm, 'copy');
		check('26 Copy gives the cell\'s Markdown, with a plain pipe', copy.taken && copy.text === '[[Watering schedule|Fern]]', copy);
		await press(cm, 'Escape');
		const whole = clipboard(cm, 'copy');
		check('F Copy on the whole table is still CodeMirror\'s', !whole.text || whole.text.startsWith('| Tray'), whole);
		await press(cm, 'Escape');
		const below = cm.state.doc.line(seed.last + 2);
		cm.dispatch({ changes: { from: below.to, insert: 'y' }, selection: { anchor: below.to + 1 }, userEvent: 'input.type' });
		// Past CodeMirror's half-second grouping, so undo takes back only the y.
		await sleep(700);
		await selectTable(cm, seed);
		await press(cm, 'Enter');
		await keys(cm, seed, 'ArrowDown', 'ArrowRight', 'ArrowDown');
		const undoMac = navigator.platform.startsWith('Mac');
		await press(cm, 'z', { metaKey: undoMac, ctrlKey: !undoMac, code: 'KeyZ' });
		check('25 moving between cells adds no undo step: undo takes back the last edit', cm.state.doc.toString() === original, cm.state.doc.line(seed.last + 2).text);
		await restore(cm, original);

		// --- Cells D. Leaving
		seed = await tableUnder(cm, 'Seed trays');
		await selectTable(cm, seed);
		await press(cm, 'Enter');
		await caretOnLine(cm, seed.last + 2);
		check('27 moving the selection elsewhere drops the cell', marked(cm).length === 0 && sel(cm).line === seed.last + 2, at(cm));
		await selectTable(cm, seed);
		await press(cm, 'Enter');
		await press(cm, 'Escape');
		await press(cm, 'ArrowDown', command);
		check('28 Cmd+↓ on the selected table goes to the note\'s end, and no cell stays marked', marked(cm).length === 0 && sel(cm).head === cm.state.doc.length, at(cm));
		seed = await tableUnder(cm, 'Seed trays');
		await selectTable(cm, seed);
		await press(cm, 'Enter');
		const leaf = app.workspace.getMostRecentLeaf().view;
		await leaf.setState({ ...leaf.getState(), mode: 'source', source: true }, { history: false });
		await sleep(400);
		const inSource = marked(leaf.editor.cm).length;
		await leaf.setState({ ...leaf.getState(), mode: 'source', source: false }, { history: false });
		await sleep(400);
		cm = leaf.editor.cm;
		check('29 Source mode and back leave no cell marked', inSource === 0 && marked(cm).length === 0, inSource);
		seed = await tableUnder(cm, 'Seed trays');
		await selectTable(cm, seed);
		await press(cm, 'Enter');
		cm = await open('Two report tables');
		const elsewhere = marked(cm).length;
		cm = await open('Cell moves');
		check('30 another note and back leave no cell marked', elsewhere === 0 && marked(cm).length === 0, elsewhere);
		const synced = await tableUnder(cm, 'Seed trays');
		await selectTable(cm, synced);
		await press(cm, 'Enter');
		await keys(cm, synced, 'ArrowDown', 'ArrowRight');
		// A reload from disk, which is how Sync arrives, carries the set event.
		const basil = cm.state.doc.line(synced.first + 3);
		const letter = basil.from + basil.text.indexOf('Basil');
		cm.dispatch({ changes: { from: letter, to: letter + 1, insert: 'M' }, userEvent: 'set' });
		await sleep(300);
		const edited = cm.state.doc.toString() !== original;
		const during = at(cm);
		cm.dispatch({ changes: { from: letter, to: letter + 1, insert: 'B' }, userEvent: 'set' });
		await sleep(300);
		check('Sync: a reload from disk passes, and the cell stays marked', edited && during === '1,1' && at(cm) === '1,1' && cm.state.doc.toString() === original, { edited, during, after: at(cm) });

		// A second pane on the same note edits through its own editor.
		const otherLeaf = app.workspace.getLeaf('split');
		await otherLeaf.openFile(app.vault.getAbstractFileByPath('Cell moves.md'), { state: { mode: 'source', source: true } });
		await sleep(500);
		const other = otherLeaf.view.editor;
		const inOther = other.posToOffset({ line: synced.first + 2, ch: 0 });
		const otherLine = other.getLine(synced.first + 2);
		other.replaceRange('M', other.offsetToPos(inOther + otherLine.indexOf('Basil')), other.offsetToPos(inOther + otherLine.indexOf('Basil') + 1));
		await sleep(400);
		const reached = cm.state.doc.toString() === other.getValue() && cm.state.doc.toString() !== original;
		other.replaceRange('B', other.offsetToPos(inOther + otherLine.indexOf('Basil')), other.offsetToPos(inOther + otherLine.indexOf('Basil') + 1));
		await sleep(400);
		otherLeaf.detach();
		await sleep(300);
		cm.focus();
		await settle();
		check('a second pane\'s edit reaches this note, and the cell stays marked', reached && at(cm) === '1,1' && cm.state.doc.toString() === original, { reached, at: at(cm) });

		// Obsidian's commands edit with no user event. Each of these acts on the whole selection.
		const commands = ['set-heading-1', 'toggle-blockquote', 'toggle-comments', 'clear-formatting', 'toggle-bullet-list', 'toggle-checklist-status', 'cycle-list-checklist', 'insert-callout', 'insert-codeblock', 'insert-horizontal-rule', 'insert-mathblock', 'insert-table', 'insert-footnote'];
		const changedBy = [];
		for (const command of commands) {
			const start = await tableUnder(cm, 'Seed trays');
			await selectTable(cm, start);
			await press(cm, 'Enter');
			app.commands.executeCommandById(`editor:${command}`);
			await settle();
			if (cm.state.doc.toString() !== original) changedBy.push(command);
			await restore(cm, original);
		}
		check('Obsidian\'s editor commands leave the table alone while a cell is selected', changedBy.length === 0, changedBy);

		// The + button below a table, and the mouse in general, go through Obsidian's table editor.
		const pressed = await tableUnder(cm, 'Seed trays');
		await selectTable(cm, pressed);
		await press(cm, 'Enter');
		const addRow = pressed.el.querySelector('.table-row-btn');
		addRow.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, isPrimary: true }));
		const unmarked = marked(cm).length === 0;
		addRow.click();
		await sleep(300);
		const lines = cm.state.doc.lines;
		const added = lines === original.split('\n').length + 1;
		const drawn = pressed.el.querySelector('table').rows.length;
		await restore(cm, original);
		await sleep(300);
		check('a press drops the cell, and the + button adds a row to the note and the drawn table alike', unmarked && added && drawn === 6, { unmarked, lines, drawn });
		const resumed = await tableUnder(cm, 'Seed trays');
		await selectTable(cm, resumed);
		await press(cm, 'Escape');
		await press(cm, 'Escape');

		// --- Cells E. Odd tables
		const uneven = await tableUnder(cm, 'Uneven rows');
		const unevenRows = uneven.el.querySelector('table').rows;
		check('relies 4: a short row is filled, so every row has the same number of cells', Array.from(unevenRows).every((r) => r.cells.length === 4), Array.from(unevenRows).map((r) => r.cells.length));
		await selectTable(cm, uneven);
		await press(cm, 'Enter');
		await keys(cm, uneven, ...repeat('ArrowDown', 2), ...repeat('ArrowRight', 2));
		const filler = at(cm);
		quiet = await keys(cm, uneven, 'Enter');
		const refused = () => marked(cm)[0]?.classList.contains('selectable-tables-refused');
		const redFrame = refused() && getComputedStyle(marked(cm)[0], '::after').borderTopColor;
		check('31 Enter on a table Obsidian didn\'t write opens nothing, changes nothing, and frames the cell in red', filler === '2,2' && quiet && refused() && redFrame !== getComputedStyle(cm.dom.querySelector('.cm-content')).color, { filler, quiet, redFrame });
		await keys(cm, uneven, 'ArrowUp');
		check('31 the red goes when the selection moves on', at(cm) === '1,2' && !refused(), at(cm));
		await click(uneven.el.querySelector('table').rows[2].cells[2]);
		const tidied = cm.state.doc.toString() !== original;
		check('31 a click tidies the table and opens that cell, as it always has', tidied && openAt(cm) === '2,2', { tidied, open: openAt(cm) });
		cellView(cm).dispatch(cellView(cm).state.replaceSelection('x'), { userEvent: 'input.type' });
		await settle();
		await press(cellEditor(cm), 'Escape');
		await sleep(300);
		check('31 what\'s typed there reaches the note', at(cm) === '2,2' && /\| Mid +\| 5 +\| x +\|/.test(cm.state.doc.toString()), cm.state.doc.toString().split('\n').find((l) => l.startsWith('| Mid')));
		await keys(cm, uneven, 'ArrowUp');
		await press(cm, 'Enter');
		await sleep(300);
		check('32 once tidied, Enter opens cells again', openAt(cm) === '1,2', openAt(cm));
		await press(cellEditor(cm), 'Escape');
		await sleep(250);
		await press(cm, 'Escape');
		await press(cm, 'Escape');
		await restore(cm, original);

		// A cell that ends in a space and sets its column's width: closing it trims Obsidian's copy only.
		const trimmed = await tableUnder(cm, 'Seed trays');
		await selectTable(cm, trimmed);
		await press(cm, 'Enter');
		await keys(cm, trimmed, 'ArrowDown', 'ArrowRight', 'ArrowRight');
		await press(cm, 'Enter');
		await sleep(300);
		cellView(cm).dispatch(cellView(cm).state.replaceSelection(' and shady '), { userEvent: 'input.type' });
		await settle();
		await press(cellEditor(cm), 'Escape');
		await sleep(300);
		const beforeRefusal = cm.state.doc.toString();
		quiet = await keys(cm, trimmed, 'Enter');
		check('a cell left ending in a space: Enter refuses rather than type in the wrong place', quiet && refused() && cm.state.doc.toString() === beforeRefusal, { quiet, open: openAt(cm) });
		await click(trimmed.el.querySelector('table').rows[1].cells[2]);
		cellView(cm).dispatch(cellView(cm).state.replaceSelection('x'), { userEvent: 'input.type' });
		await settle();
		await press(cellEditor(cm), 'Escape');
		await sleep(300);
		const keptRow = cm.state.doc.toString().split('\n').find((l) => l.includes('Keep damp'));
		// The caret sits where the press landed, mid-cell, so the x lands inside the text.
		check('after a click, what\'s typed stays in that cell, and the row keeps its pipes', (keptRow.match(/(?<!\\)\|/g) ?? []).length === 4 && keptRow.replace('x', '').includes('**Keep damp** and shady'), keptRow);
		await press(cm, 'Escape');
		await press(cm, 'Escape');
		await restore(cm, original);

		// Obsidian ignores the delimiter's dash count, so a click wouldn't change this table: it must open.
		const shortDelimiter = await tableUnder(cm, 'Short delimiter');
		await selectTable(cm, shortDelimiter);
		await press(cm, 'Enter');
		await press(cm, 'Enter');
		await sleep(300);
		check('a table with a short delimiter opens from the keyboard', openAt(cm) === '0,0', openAt(cm));
		await press(cellEditor(cm), 'Escape');
		await sleep(250);
		await press(cm, 'Escape');
		await press(cm, 'Escape');
		await restore(cm, original);

		// Undo can put the selection back on a table other than the one holding the cell.
		const firstTable = await tableUnder(cm, 'Seed trays');
		const secondTable = await tableUnder(cm, 'Uneven rows');
		cm.focus();
		cm.dispatch({ selection: { anchor: secondTable.from, head: secondTable.to } });
		await sleep(700);
		await press(cm, 'Delete');
		await sleep(250);
		const held = await tableUnder(cm, 'Seed trays');
		await selectTable(cm, held);
		await press(cm, 'Enter');
		await press(cm, 'z', { metaKey: navigator.platform.startsWith('Mac'), ctrlKey: !navigator.platform.startsWith('Mac'), code: 'KeyZ' });
		await sleep(300);
		check('undo that selects another table leaves no cell marked', firstTable && marked(cm).length === 0 && cm.state.doc.toString() === original, at(cm));
		await restore(cm, original);

		// An input method's first key on a selected cell starts a paragraph below the table, before its text.
		const composed = await tableUnder(cm, 'Seed trays');
		await selectTable(cm, composed);
		await press(cm, 'Enter');
		await press(cm, 'Process', { keyCode: 229 });
		const paragraphAt = composed.to + 2;
		check('an input method\'s key on a selected cell starts a paragraph below the table', marked(cm).length === 0 && sel(cm).anchor === paragraphAt && sel(cm).head === paragraphAt && cm.state.doc.toString() === `${original.slice(0, paragraphAt)}\n\n${original.slice(paragraphAt)}`, sel(cm));
		await restore(cm, original);

		// A held Enter stops at the selected cell, and a drag over the table drops it.
		const heldTable = await tableUnder(cm, 'Seed trays');
		await selectTable(cm, heldTable);
		await press(cm, 'Enter', { repeat: true });
		const repeatedOnTable = marked(cm).length;
		await press(cm, 'Enter');
		await press(cm, 'Enter', { repeat: true });
		await press(cm, 'Enter', { repeat: true });
		check('a held Enter opens nothing', repeatedOnTable === 0 && at(cm) === '0,0' && !openCell(cm), at(cm));
		heldTable.el.querySelector('td').dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true }));
		await sleep(200);
		check('a drag over the table drops the selected cell', marked(cm).length === 0, at(cm));
		await caretOnLine(cm, heldTable.first - 1);
		await restore(cm, original);

		const wide = await tableUnder(cm, 'Wide table');
		await selectTable(cm, wide);
		await press(cm, 'Enter');
		await keys(cm, wide, ...repeat('ArrowRight', 15));
		await sleep(200);
		const shown = (scroller) => {
			const cell = marked(cm)[0].getBoundingClientRect();
			const view = scroller.getBoundingClientRect();
			return cell.left >= view.left - 1 && cell.right <= view.right + 1 && cell.top >= view.top - 1 && cell.bottom <= view.bottom + 1;
		};
		check('33 holding → scrolls the wide table sideways to its last column', at(cm) === '0,15' && wide.el.scrollLeft > 0 && shown(wide.el), { at: at(cm), scrollLeft: wide.el.scrollLeft });
		await keys(cm, wide, ...repeat('ArrowLeft', 15));
		await sleep(200);
		check('33 holding ← scrolls it back', at(cm) === '0,0' && shown(wide.el), wide.el.scrollLeft);
		await press(cm, 'Escape');
		await press(cm, 'Escape');

		const tall = await tableUnder(cm, 'Tall table');
		await selectTable(cm, tall);
		await press(cm, 'Enter');
		await keys(cm, tall, ...repeat('ArrowDown', 42));
		await sleep(200);
		check('34 holding ↓ scrolls the note and stops on the last row, the cell in view', at(cm) === '40,0' && shown(cm.scrollDOM), { at: at(cm), top: cm.scrollDOM.scrollTop });
		await keys(cm, tall, ...repeat('ArrowUp', 42));
		await sleep(200);
		check('34 holding ↑ goes back to the first row, the cell in view', at(cm) === '0,0' && shown(cm.scrollDOM), at(cm));
		await press(cm, 'Escape');
		await press(cm, 'Escape');
		check('Cells: the note is as it was', cm.state.doc.toString() === original);

		// --- What the check on key moves relies on
		cm = await open('Two report tables');
		original = cm.state.doc.toString();
		[t1, t2] = tables(cm);
		await caretOnLine(cm, 3);
		const wordEvents = await eventsDuring(cm, () => real('ArrowRight', option));
		const lineEvents = await eventsDuring(cm, () => real('ArrowDown', option));
		check('relies 9a: a word jump and Option+↓ send select', wordEvents.join() === 'select' && lineEvents.join() === 'select', { wordEvents, lineEvents });
		const textLine = cm.contentDOM.querySelectorAll('.cm-line')[1];
		const clickEvents = await eventsDuring(cm, () => realClick(textLine));
		check('relies 9b: a click sends select.pointer', clickEvents.includes('select.pointer') && !clickEvents.includes('select'), clickEvents);
		const leftOpen = t1.el.querySelector('table').rows[2].cells[0];
		await realClick(leftOpen);
		check('a real click on a cell still opens it', openAt(cm) === '2,0' && cm.state.doc.toString() === original, openAt(cm));
		const betweenCells = await eventsDuring(cm, () => press(cellEditor(cm), 'Tab'));
		await sleep(200);
		check('relies 9c: Obsidian\'s own moves between cells send no user event', openAt(cm) === '2,1' && !betweenCells.some((e) => e.startsWith('select')), { open: openAt(cm), betweenCells });
		await closeCell(cm, t1.from - 1);
		await restore(cm, original);

		// --- Jumps A. Word jumps next to a table
		[t1, t2] = tables(cm);
		await caretOnLine(cm, 3, 100);
		await real('ArrowRight', option);
		check('J1 Option+→ at the end of the line above selects the table, and opens no cell', selectsWhole(cm, t1) && sel(cm).head === t1.to && !openCell(cm) && tint(t1), sel(cm));
		await real('ArrowRight', option);
		check('J2 Option+→ again: the caret on the line below', sel(cm).line === t1.last + 1 && sel(cm).anchor === sel(cm).head && !openCell(cm), sel(cm));
		await caretOnLine(cm, t1.last + 2);
		await real('ArrowLeft', option);
		check('J3 Option+← at the start of the line below selects the table', selectsWhole(cm, t1) && sel(cm).head === t1.from && !openCell(cm), sel(cm));
		await real('ArrowLeft', option);
		check('J4 Option+← again: the caret on the line above', sel(cm).line === t1.first - 1 && sel(cm).anchor === sel(cm).head && !openCell(cm), sel(cm));
		await caretOnLine(cm, 3, 100);
		await real('ArrowRight', option);
		await press(cm, 'Escape');
		check('J5 Escape goes back to the side the word jump came from', sel(cm).line === t1.first - 1 && sel(cm).anchor === sel(cm).head, sel(cm));
		const sizes = `${box(t1.el)} ${box(t2.el)}`;
		// Walks the note with one key: nothing may open, and each table takes exactly one press.
		async function walk(key, mods, done) {
			const walked = { stops: [], onFirst: 0, onSecond: 0, opened: false };
			for (let i = 0; i < 300 && !done(); i++) {
				await real(key, mods, () => sleep(60));
				walked.stops.push(sel(cm).line);
				walked.opened = walked.opened || !!openCell(cm);
				if (selectsWhole(cm, t1)) walked.onFirst++;
				if (selectsWhole(cm, t2)) walked.onSecond++;
			}
			return walked;
		}
		const atEnd = () => sel(cm).head === cm.state.doc.length && sel(cm).anchor === sel(cm).head;
		const atStart = () => sel(cm).head === 0 && sel(cm).anchor === 0;
		await caretOnLine(cm, 1);
		const forward = await walk('ArrowRight', option, atEnd);
		check('J6 holding Option+→: one press on each table, nothing opens, nothing changes size', forward.onFirst === 1 && forward.onSecond === 1 && !forward.opened && atEnd() && `${box(t1.el)} ${box(t2.el)}` === sizes, forward);
		const backward = await walk('ArrowLeft', option, atStart);
		check('J6 holding Option+←: the same, going back', backward.onFirst === 1 && backward.onSecond === 1 && !backward.opened && atStart(), backward);
		const down = await walk('ArrowDown', option, atEnd);
		const up = await walk('ArrowUp', option, atStart);
		results.push({ name: 'J7 Option+↓ and Option+↑, real keys: no cell opens, each table takes one press', ok: !down.opened && !up.opened && down.onFirst === 1 && down.onSecond === 1 && up.onFirst === 1 && up.onSecond === 1, stops: { down: down.stops, up: up.stops } });
		check('Jumps A: the note is as it was', cm.state.doc.toString() === original);

		// --- Jumps B. Page keys and big jumps in the note
		// A note that has just opened, held at key-repeat speed: this outruns Obsidian's parser, so the
		// keys land on tables that are still text.
		await open('Two report tables');
		cm = await open('Long note');
		original = cm.state.doc.toString();
		await caretOnLine(cm, 1);
		const passedDown = { selected: 0, opened: false };
		for (let i = 0; i < 400 && sel(cm).head !== cm.state.doc.length; i++) {
			await real('PageDown', {}, () => sleep(30));
			passedDown.selected += sel(cm).anchor === sel(cm).head ? 0 : 1;
			passedDown.opened = passedDown.opened || !!openCell(cm);
		}
		check('J8 holding Page Down through a long note selects no table and opens no cell', sel(cm).head === cm.state.doc.length && !passedDown.selected && !passedDown.opened, { passedDown, ...sel(cm) });
		for (let i = 0; i < 400 && sel(cm).head !== 0; i++) {
			await real('PageUp', {}, () => sleep(30));
			passedDown.selected += sel(cm).anchor === sel(cm).head ? 0 : 1;
			passedDown.opened = passedDown.opened || !!openCell(cm);
		}
		check('J8 holding Page Up back does the same', sel(cm).head === 0 && !passedDown.selected && !passedDown.opened, { passedDown, ...sel(cm) });

		// Held at key-repeat speed, Option+↓ steps a line at a time, so it stays where tables are drawn.
		await caretOnLine(cm, 1);
		let heldOpened = false;
		for (let i = 0; i < 200; i++) {
			await real('ArrowDown', option, () => sleep(30));
			heldOpened = heldOpened || !!openCell(cm);
		}
		check('J8 holding Option+↓ in a long note opens no cell', !heldOpened, sel(cm));
		await restore(cm, original);

		cm = await open('Cell moves');
		original = cm.state.doc.toString();
		seed = await tableUnder(cm, 'Seed trays');
		await selectTable(cm, seed);
		await real('PageDown');
		check('J9 Page Down on a selected table: the caret on the line below', sel(cm).line === seed.last + 1 && sel(cm).anchor === sel(cm).head && !openCell(cm), sel(cm));
		await press(cm, 'ArrowLeft');
		await real('PageUp');
		check('J10 Page Up on a selected table: the caret on the line above', sel(cm).line === seed.first - 1 && sel(cm).anchor === sel(cm).head && !openCell(cm), sel(cm));
		await press(cm, 'ArrowRight');
		await real('ArrowDown', option);
		const optionBelow = sel(cm).line;
		await press(cm, 'ArrowLeft');
		await real('ArrowUp', option);
		check('J11 Option+↓ and Option+↑ leave a selected table the same way', optionBelow === seed.last + 1 && sel(cm).line === seed.first - 1 && !openCell(cm), { optionBelow, ...sel(cm) });
		await press(cm, 'ArrowRight');
		const kept = sel(cm);
		for (const [key, mods] of [['Home'], ['End'], ['ArrowLeft', command], ['ArrowRight', command]]) await real(key, mods);
		check('J12 Home, End, Cmd+← and Cmd+→ do nothing on a selected table', sel(cm).anchor === kept.anchor && sel(cm).head === kept.head && !openCell(cm), sel(cm));
		for (const [key, mods] of [['Home', { shiftKey: true }], ['End', { shiftKey: true }], ['ArrowLeft', { metaKey: true, shiftKey: true }], ['ArrowRight', { metaKey: true, shiftKey: true }]]) await real(key, mods);
		check('J12 Shift with them does nothing, and opens no cell', sel(cm).anchor === kept.anchor && sel(cm).head === kept.head && !openCell(cm), sel(cm));
		await press(cm, 'ArrowRight');
		await press(cm, 'ArrowLeft');
		const fromBelow = sel(cm);
		for (const [key, mods] of [['Home', { shiftKey: true }], ['End', { shiftKey: true }]]) await real(key, mods);
		check('J12 the same on a table selected from below', sel(cm).anchor === fromBelow.anchor && sel(cm).head === fromBelow.head && !openCell(cm), sel(cm));
		await press(cm, 'ArrowLeft');
		await press(cm, 'ArrowRight');
		await real('ArrowDown', command);
		const noteEnd = sel(cm).head;
		await real('ArrowUp', command);
		check('J13 Cmd+↓ and Cmd+↑ go to the note\'s end and start from a selected table', noteEnd === cm.state.doc.length && sel(cm).head === 0 && !openCell(cm), { noteEnd, ...sel(cm) });
		check('Jumps B: the note is as it was', cm.state.doc.toString() === original);

		// --- Jumps C. A selected cell
		cm = await open('Cell moves');
		original = cm.state.doc.toString();
		seed = await tableUnder(cm, 'Seed trays');
		await selectTable(cm, seed);
		await press(cm, 'Enter');
		await keys(cm, seed, 'ArrowDown', 'ArrowRight');
		const visit = async (t, ...pressed) => {
			const places = [];
			let quietly = true;
			for (const p of pressed) {
				quietly = (await keys(cm, t, p)) && quietly;
				places.push(at(cm));
			}
			return quietly ? places.join(' ') : `not quiet: ${places.join(' ')}`;
		};
		let places = await visit(seed, 'End', 'Home', ['ArrowRight', command], ['ArrowLeft', command]);
		check('J16 End, Home, Cmd+→ and Cmd+← go to the row\'s ends, nothing opening', places === '1,2 1,0 1,2 1,0', places);
		await keys(cm, seed, 'ArrowRight');
		places = await visit(seed, 'PageDown', 'PageUp', ['ArrowDown', command], ['ArrowUp', command], ['End', { metaKey: true }], ['Home', { metaKey: true }], ['ArrowDown', { ctrlKey: true }], ['ArrowUp', { ctrlKey: true }]);
		check('J17 Page keys, Cmd+↑/↓, Cmd+Home/End and Ctrl+↑/↓ go to the column\'s ends, nothing opening', places === '4,1 0,1 4,1 0,1 4,1 0,1 4,1 0,1', places);
		places = await visit(seed, ['ArrowUp', command], 'PageUp');
		check('J18 already at the top, they stay there, and the table stays selected', places === '0,1 0,1' && selectsWhole(cm, seed), places);
		for (const key of ['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown']) await real(key, option);
		check('J19 Option with an arrow does nothing, with real keys', at(cm) === '0,1' && selectsWhole(cm, seed) && !openCell(cm), at(cm));
		places = await visit(seed, ['End', { shiftKey: true }], ['PageDown', { shiftKey: true }], ['ArrowDown', { shiftKey: true, metaKey: true }], ['ArrowRight', { shiftKey: true, altKey: true }]);
		check('J20 Shift with any of these does nothing', places === '0,1 0,1 0,1 0,1' && selectsWhole(cm, seed), places);
		await keys(cm, seed, ['ArrowDown', command], 'Escape', 'Enter');
		const remembered = at(cm);
		await press(cm, 'Escape');
		await press(cm, 'Escape');
		check('J21 a cell reached by a jump is remembered like any other', remembered === '4,1' && sel(cm).line === seed.first - 1 && sel(cm).anchor === sel(cm).head, { remembered, ...sel(cm) });

		const unevenRows2 = await tableUnder(cm, 'Uneven rows');
		await selectTable(cm, unevenRows2);
		await press(cm, 'Enter');
		await keys(cm, unevenRows2, ...repeat('ArrowDown', 2));
		places = await visit(unevenRows2, 'End', 'ArrowDown', 'PageDown', 'PageUp');
		check('J22 on uneven rows, End goes to the filled cell at the table\'s edge, and the column goes on from there', places === '2,3 3,3 4,3 0,3', places);
		await press(cm, 'Escape');
		await press(cm, 'Escape');

		const wideTable = await tableUnder(cm, 'Wide table');
		await selectTable(cm, wideTable);
		await press(cm, 'Enter');
		await press(cm, 'End');
		await sleep(200);
		const lastColumn = at(cm);
		const wideShown = wideTable.el.scrollLeft > 0;
		await press(cm, 'Home');
		await sleep(200);
		check('J23 End and Home scroll a wide table sideways to the cell', lastColumn === '0,15' && wideShown && at(cm) === '0,0' && wideTable.el.scrollLeft < 2, { lastColumn, wideShown, left: wideTable.el.scrollLeft });
		await press(cm, 'Escape');
		await press(cm, 'Escape');

		const tallTable = await tableUnder(cm, 'Tall table');
		await selectTable(cm, tallTable);
		await press(cm, 'Enter');
		await keys(cm, tallTable, 'ArrowRight');
		const inView = () => {
			const cell = marked(cm)[0].getBoundingClientRect();
			const view = cm.scrollDOM.getBoundingClientRect();
			return cell.top >= view.top - 1 && cell.bottom <= view.bottom + 1;
		};
		await press(cm, 'PageDown');
		await sleep(200);
		const bottomShown = at(cm) === '40,1' && inView();
		await press(cm, 'PageUp');
		await sleep(200);
		check('J24 Page Down and Page Up scroll a tall table to the cell', bottomShown && at(cm) === '0,1' && inView(), { at: at(cm), bottomShown });
		await press(cm, 'Escape');
		await press(cm, 'Escape');
		check('Jumps C: the note is as it was', cm.state.doc.toString() === original);

		// --- Jumps D. An open cell
		seed = await tableUnder(cm, 'Seed trays');
		await selectTable(cm, seed);
		await press(cm, 'Enter');
		await keys(cm, seed, 'ArrowDown', 'ArrowRight', 'Enter');
		await sleep(250);
		const fernOpen = openAt(cm);
		const scrolled = cm.scrollDOM.scrollTop;
		await press(cellEditor(cm), 'PageDown');
		await sleep(250);
		check('J25 Page Down in a cell closes it and selects the column\'s bottom cell, and the note stays put', fernOpen === '1,1' && !openCell(cm) && at(cm) === '4,1' && selectsWhole(cm, seed) && cm.hasFocus && cm.scrollDOM.scrollTop === scrolled, { fernOpen, at: at(cm), ...sel(cm) });
		await press(cm, 'Enter');
		await sleep(250);
		await press(cellEditor(cm), 'ArrowUp', command);
		await sleep(250);
		check('J26 Cmd+↑ in a cell closes it and selects the column\'s top cell', !openCell(cm) && at(cm) === '0,1', at(cm));
		await press(cm, 'Enter');
		await sleep(250);
		await press(cellEditor(cm), 'ArrowDown', { ctrlKey: true });
		await sleep(250);
		const byControl = at(cm);
		await press(cm, 'Enter');
		await sleep(250);
		await press(cellEditor(cm), 'Home', command);
		await sleep(250);
		check('J26 Ctrl+↓ and Cmd+Home in a cell do the same', byControl === '4,1' && at(cm) === '0,1' && !openCell(cm), { byControl, at: at(cm) });
		await keys(cm, seed, ...repeat('ArrowDown', 4), 'ArrowRight');
		await press(cm, 'Enter');
		await sleep(250);
		cellView(cm).dispatch(cellView(cm).state.replaceSelection('x'), { userEvent: 'input.type' });
		await settle();
		await press(cellEditor(cm), 'ArrowUp', command);
		await sleep(300);
		check('J27 a jump keeps what was typed in the cell it left', at(cm) === '0,2' && !openCell(cm) && cm.state.doc.toString().includes('Water twicex'), at(cm));
		await restore(cm, original);
		seed = await tableUnder(cm, 'Seed trays');
		await selectTable(cm, seed);
		await press(cm, 'Enter');
		await keys(cm, seed, 'ArrowDown', 'ArrowRight', 'Enter');
		await sleep(250);
		inner = cellView(cm);
		const textCaret = [];
		for (const [key, mods] of [['Home'], ['End'], ['ArrowLeft', command], ['ArrowRight', command], ['ArrowLeft', option], ['ArrowRight', option]]) {
			await press(cellEditor(cm), key, mods);
			textCaret.push(openCell(cm) ? inner.state.selection.main.head : 'closed');
		}
		check('J28 Home, End, Cmd+←/→ and Option+←/→ move through the open cell\'s text', !textCaret.includes('closed') && openAt(cm) === '1,1' && new Set(textCaret).size > 1, textCaret);
		await press(cellEditor(cm), 'Escape');
		await sleep(250);
		await press(cm, 'Escape');
		await press(cm, 'Escape');
		seed = await tableUnder(cm, 'Seed trays');
		await realClick(seed.el.querySelector('table').rows[1].cells[2]);
		const clicked = openAt(cm);
		await press(cellEditor(cm), 'ArrowDown', command);
		await sleep(250);
		check('J30 a cell opened with a click: Cmd+↓ selects the column\'s bottom cell', clicked === '1,2' && at(cm) === '4,2' && !openCell(cm), { clicked, at: at(cm) });
		await press(cm, 'Escape');
		await press(cm, 'Escape');
		await restore(cm, original);

		// --- Jumps E. What stays as it was
		cm = await open('Two report tables');
		original = cm.state.doc.toString();
		const pastedTable = '| Tool  | Shed |\n| ----- | ---- |\n| Rake  | Back |';
		const noteLength = cm.state.doc.length;
		cm.dispatch({ changes: { from: noteLength, insert: pastedTable }, selection: { anchor: noteLength + pastedTable.length }, userEvent: 'input.paste' });
		await sleep(400);
		await real('ArrowLeft', option);
		await sleep(250);
		s = sel(cm);
		check('J35 Option+← right after pasting a table selects it, and opens no cell', !openCell(cm) && s.anchor === noteLength + pastedTable.length && s.head === noteLength, s);
		await restore(cm, original);
		cm.dispatch({ changes: { from: noteLength, insert: pastedTable }, selection: { anchor: noteLength + pastedTable.length }, userEvent: 'input.paste' });
		await sleep(400);
		await real('Home');
		await sleep(250);
		s = sel(cm);
		check('J35 Home right after pasting a table selects it from below, and opens no cell', !openCell(cm) && s.anchor === noteLength + pastedTable.length && s.head === noteLength, s);
		await restore(cm, original);
		[t1] = tables(cm);
		await caretOnLine(cm, t1.first - 1);
		await real('ArrowDown', { altKey: true, shiftKey: true });
		await real('End');
		await sleep(250);
		check('J35 End with a selection Shift left on a table\'s edge selects the table, and opens no cell', selectsWhole(cm, t1) && !openCell(cm), sel(cm));
		await caretOnLine(cm, 1);
		await restore(cm, original);
		[t1] = tables(cm);
		await selectTable(cm, t1);
		await press(cm, 'Enter');
		await press(cm, 'a', { metaKey: navigator.platform.startsWith('Mac'), ctrlKey: !navigator.platform.startsWith('Mac'), code: 'KeyA' });
		await settle();
		check('J36 Select all from a selected cell selects the note, and takes the cell off', sel(cm).head === cm.state.doc.length && sel(cm).anchor === 0 && marked(cm).length === 0, sel(cm));
		await caretOnLine(cm, 1);
		const leafView = app.workspace.getMostRecentLeaf().view;
		leafView.editor.setCursor({ line: t1.first + 1, ch: 3 });
		await sleep(300);
		check('J38 a caret set with no user event, as the Search pane and other plugins do, still opens a cell', openCell(cm), sel(cm));
		await closeCell(cm, t1.from - 1);
		await restore(cm, original);
		await leafView.setState({ ...leafView.getState(), mode: 'source', source: true }, { history: false });
		await sleep(400);
		cm = leafView.editor.cm;
		await caretOnLine(cm, 3, 100);
		await real('ArrowRight', option);
		check('J39 Source mode: Option+→ moves through the table\'s text', sel(cm).anchor === sel(cm).head && sel(cm).line === 5, sel(cm));
		await leafView.setState({ ...leafView.getState(), mode: 'source', source: false }, { history: false });
		await sleep(400);

		// --- Vim: its motions stay its own while it's driving, so the check stands aside. Turning it on
		// writes the vault's tracked app.json, so that goes back exactly as it was, whatever happens here.
		const fs = window.require('fs');
		const appConfig = window.require('path').join(app.vault.adapter.basePath, '.obsidian', 'app.json');
		const savedConfig = fs.readFileSync(appConfig, 'utf8');
		cm = await open('Two report tables');
		original = cm.state.doc.toString();
		try {
			app.vault.setConfig('vimMode', true);
			await sleep(800);
			cm = await open('Two report tables');
			check('relies 10: Vim puts cm-vimMode on the scroller outside insert mode', cm.scrollDOM.classList.contains('cm-vimMode'), cm.scrollDOM.className);
			[t1] = tables(cm);
			await caretOnLine(cm, t1.first - 1);
			await press(cm, 'w');
			await sleep(300);
			const vimState = cm.cm?.state?.vim;
			check('in Vim\'s normal mode, w is Vim\'s: it enters the table, and starts no Visual mode', sel(cm).anchor === sel(cm).head && sel(cm).head >= t1.from && !vimState?.visualMode, { ...sel(cm), visual: vimState?.visualMode });
			await closeCell(cm, t1.from - 1);
			await press(cm, 'i');
			await settle();
			const insertClass = cm.scrollDOM.classList.contains('cm-vimMode');
			await caretOnLine(cm, 3, 100);
			await real('ArrowRight', option);
			const insertSelected = selectsWhole(cm, t1) && !openCell(cm);
			await press(cm, 'Escape');
			check('in Vim\'s insert mode, the class is off and a word jump selects the table', !insertClass && insertSelected && cm.state.doc.toString() === original, { insertClass, insertSelected });
			// Back in normal mode, a letter on a selected table is Vim's, and starts no paragraph.
			[t1] = tables(cm);
			cm.dispatch({ selection: { anchor: t1.from, head: t1.to } });
			await settle();
			const vimSelected = cm.scrollDOM.classList.contains('cm-vimMode') && cm.dom.classList.contains('selectable-tables-selected');
			await press(cm, 'l');
			check('in Vim\'s normal mode, a letter on a selected table is Vim\'s, and starts no paragraph', vimSelected && cm.state.doc.toString() === original, { vimSelected, ...sel(cm) });
			await press(cm, 'Escape');
			await closeCell(cm, t1.from - 1);
		} finally {
			app.vault.setConfig('vimMode', undefined);
			await sleep(2500);
			fs.writeFileSync(appConfig, savedConfig);
		}

		// --- Open cells keep their width
		const columns = (t) => Array.from(t.el.querySelector('table').rows[0].cells, (c) => Math.round(c.getBoundingClientRect().width * 10) / 10).join(', ');
		const WIDTH_COPY = 'selectable-tables-width-copy';
		const copiesIn = (el) => el.querySelectorAll(`.${WIDTH_COPY}`).length;
		// A copy anywhere but in the box holding an open cell's editor was left behind.
		const strayCopies = (el) => Array.from(el.querySelectorAll(`.${WIDTH_COPY}`)).filter((copy) => !copy.parentElement.querySelector(':scope > * > .cm-editor')).length;
		// A cell's boxes: its rendered text, and while it's open, the box Obsidian builds for its editor.
		const boxesOf = (cell) => {
			const wrappers = Array.from(cell.children).filter((child) => child.classList.contains('table-cell-wrapper'));
			const editorBox = wrappers.find((wrapper) => wrapper.querySelector(':scope > * > .cm-editor'));
			return { wrappers, editorBox, rendered: wrappers.find((wrapper) => wrapper !== editorBox) };
		};
		const openTd = (cm) => cm.contentDOM.querySelector('.cm-table-widget.has-focus .cm-editor')?.closest('td, th');
		const lineElement = (cm, text) => Array.from(cm.contentDOM.querySelectorAll('.cm-line')).find((line) => line.textContent === text);
		cm = await open('Markdown in cells');
		original = cm.state.doc.toString();
		const plants = await tableUnder(cm, 'Plants');
		const closedWidths = columns(plants);
		await selectTable(cm, plants);
		await press(cm, 'Enter');
		await keys(cm, plants, 'ArrowDown');
		await press(cm, 'Enter');
		await sleep(300);
		const openFern = openTd(cm);
		const fernBoxes = boxesOf(openFern);
		const editorElement = fernBoxes.editorBox?.querySelector(':scope > * > .cm-editor')?.parentElement;
		check('relies 8a: an open cell has its rendered text hidden, and a box of its own holding the editor\'s element, which holds .cm-editor', fernBoxes.wrappers.length === 2 && fernBoxes.rendered?.style.display === 'none' && editorElement, openFern.innerHTML.slice(0, 200));
		const fernCopy = fernBoxes.editorBox?.querySelector(`:scope > .${WIDTH_COPY}`);
		check('an open cell gets one copy of its rendered text, right after the editor\'s element, unseen', copiesIn(openFern) === 1 && fernCopy && editorElement.nextElementSibling === fernCopy && fernCopy.textContent === fernBoxes.rendered.textContent && getComputedStyle(fernCopy).visibility === 'hidden' && fernCopy.getBoundingClientRect().height === 0, { copies: copiesIn(openFern), text: fernCopy?.textContent });
		check('opening a cell with a link moves no column', columns(plants) === closedWidths, { closedWidths, open: columns(plants) });
		// Focus leaving and coming back to a cell that's still open, as when the window comes forward again.
		cellView(cm).contentDOM.blur();
		await settle();
		cellView(cm).focus();
		await settle();
		check('focus back on an open cell adds no second copy', openTd(cm) === openFern && copiesIn(openFern) === 1, { same: openTd(cm) === openFern, copies: copiesIn(openFern) });
		await press(cellEditor(cm), 'Tab');
		await sleep(300);
		check('moving to another open cell moves no column', columns(plants) === closedWidths, { closedWidths, moved: columns(plants) });
		check('Tab to the next cell leaves no copy behind, and the cell it opens has one', openTd(cm) !== openFern && boxesOf(openFern).wrappers.length === 1 && copiesIn(openFern) === 0 && copiesIn(openTd(cm)) === 1 && strayCopies(plants.el) === 0, { left: copiesIn(openFern), opened: copiesIn(openTd(cm)) });
		cellView(cm).dispatch(cellView(cm).state.replaceSelection(' and a good deal more text than the cell had'), { userEvent: 'input.type' });
		await settle();
		check('typing in an open cell moves no column', columns(plants) === closedWidths, { closedWidths, typing: columns(plants) });
		const typedIn = openTd(cm);
		await press(cellEditor(cm), 'Escape');
		await sleep(300);
		check('relies 8b: once a cell closes, its editor\'s box is gone, and its rendered text shows', !openCell(cm) && boxesOf(typedIn).wrappers.length === 1 && !typedIn.querySelector('.cm-editor') && boxesOf(typedIn).rendered.style.display !== 'none', typedIn.innerHTML.slice(0, 200));
		check('Escape leaves no copy behind', copiesIn(plants.el) === 0, copiesIn(plants.el));
		await press(cm, 'Escape');
		await press(cm, 'Escape');
		await restore(cm, original);
		// A click out of an open cell, onto a line of text.
		await selectTable(cm, plants);
		await press(cm, 'Enter');
		await keys(cm, plants, 'ArrowDown');
		await press(cm, 'Enter');
		await sleep(300);
		const openedBeforeClick = copiesIn(plants.el);
		await realClick(lineElement(cm, 'A line between the tables.'));
		check('a click out of an open cell leaves no copy behind', openedBeforeClick === 1 && !openCell(cm) && copiesIn(plants.el) === 0, { openedBeforeClick, after: copiesIn(plants.el) });
		// A row added with the + button while a cell is open: Obsidian builds the table anew.
		await selectTable(cm, plants);
		await press(cm, 'Enter');
		await keys(cm, plants, 'ArrowDown');
		await press(cm, 'Enter');
		await sleep(300);
		const addRowOpen = plants.el.querySelector('.table-row-btn');
		addRowOpen.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, isPrimary: true }));
		addRowOpen.click();
		await sleep(300);
		const rowAdded = cm.state.doc.lines === original.split('\n').length + 1;
		check('a row added with a cell open leaves no copy behind', rowAdded && strayCopies(plants.el) === 0 && copiesIn(plants.el) <= 1, { rowAdded, copies: copiesIn(plants.el), stray: strayCopies(plants.el) });
		await restore(cm, original);
		await sleep(300);
		check('Open cells: the note is as it was', cm.state.doc.toString() === original);
		cm = await open('Cell moves');
		original = cm.state.doc.toString();
		const empties = await tableUnder(cm, 'Seed trays');
		const emptyClosed = columns(empties);
		await selectTable(cm, empties);
		await press(cm, 'Enter');
		await keys(cm, empties, ...repeat('ArrowDown', 2), ...repeat('ArrowRight', 2));
		await press(cm, 'Enter');
		await sleep(300);
		const emptyCopies = copiesIn(openTd(cm));
		cellView(cm).dispatch(cellView(cm).state.replaceSelection('a sentence typed into an empty cell, which is wider than the column was'), { userEvent: 'input.type' });
		await settle();
		const emptyTyping = columns(empties);
		await press(cellEditor(cm), 'Escape');
		await sleep(300);
		check('an empty cell gets no copy, and still grows as you type, as it always has', emptyCopies === 0 && emptyTyping !== emptyClosed, { emptyCopies, emptyClosed, emptyTyping });
		await press(cm, 'Escape');
		await press(cm, 'Escape');
		await restore(cm, original);
		cm = await open('Pictures in cells');
		original = cm.state.doc.toString();
		const pictures = await tableUnder(cm, 'Picture');
		const picturesClosed = columns(pictures);
		await selectTable(cm, pictures);
		await press(cm, 'Enter');
		await keys(cm, pictures, 'ArrowDown', 'ArrowRight');
		await press(cm, 'Enter');
		await sleep(300);
		const pictureCell = openTd(cm);
		const pictureCopy = pictureCell && boxesOf(pictureCell).editorBox?.querySelector(`.${WIDTH_COPY}`);
		check('a cell with a picture keeps its column\'s width open, its copy holding the picture', placeOf(pictureCell) === '1,1' && pictureCopy?.querySelector('img') && columns(pictures) === picturesClosed, { open: placeOf(pictureCell), closed: picturesClosed, opened: columns(pictures) });
		await press(cellEditor(cm), 'Escape');
		await sleep(300);
		await press(cm, 'Escape');
		await press(cm, 'Escape');
		const player = await tableUnder(cm, 'Player');
		await selectTable(cm, player);
		await press(cm, 'Enter');
		await keys(cm, player, 'ArrowDown', 'ArrowRight');
		await press(cm, 'Enter');
		await sleep(300);
		const playerCell = openTd(cm);
		check('a cell holding a player gets no copy, which would load it again', placeOf(playerCell) === '1,1' && boxesOf(playerCell).rendered?.querySelector('audio') && copiesIn(playerCell) === 0, { open: placeOf(playerCell), audio: !!boxesOf(playerCell ?? document.body).rendered?.querySelector('audio') });
		await press(cellEditor(cm), 'Escape');
		await sleep(300);
		await press(cm, 'Escape');
		await press(cm, 'Escape');
		await restore(cm, original);
		check('Pictures: the note is as it was', cm.state.doc.toString() === original);

		// --- D. Typing, Tab, delete
		cm = await open('Two report tables');
		original = cm.state.doc.toString();
		[t1] = tables(cm);
		await caretOnLine(cm, t1.first - 1);
		await press(cm, 'ArrowRight');
		await press(cm, 'Tab');
		await press(cm, 'Enter', { shiftKey: true });
		s = sel(cm);
		check('D18 Tab and Shift+Enter on a selected table change nothing', cm.state.doc.toString() === original && s.anchor === t1.from && s.head === t1.to && !openCell(cm), s);
		await restore(cm, original);

		// Typing on a selected table or cell starts a paragraph below the table, with a blank line on each
		// side, and one undo takes it all back and selects the table again, from the side it was selected from.
		// Cmd+Z (Ctrl+Z elsewhere): Obsidian's undo command doesn't run from the CLI's eval.
		const mac = navigator.platform.startsWith('Mac');
		const undo = () => press(cm, 'z', { metaKey: mac, ctrlKey: !mac, code: 'KeyZ' });
		// The note with `text` in a paragraph of its own below the table ending at `end`, past its blank line.
		const typedBelow = (end, text) => `${original.slice(0, end + 2)}${text}\n\n${original.slice(end + 2)}`;
		const selectedFrom = (t, fromAbove) => sel(cm).anchor === (fromAbove ? t.from : t.to) && sel(cm).head === (fromAbove ? t.to : t.from);
		const near = (t) => JSON.stringify(cm.state.doc.toString().slice(t.to - 3, t.to + 20));
		let typed;
		let after;
		for (const [name, text] of [['a letter', 'h'], ['a digit', '5'], ['Space', ' ']]) {
			[t1] = tables(cm);
			await selectTable(cm, t1);
			await realType(text);
			typed = cm.state.doc.toString() === typedBelow(t1.to, text) && sel(cm).head === t1.to + 2 + text.length;
			after = near(t1);
			await undo();
			check(`D19 ${name} on a selected table starts a paragraph below it, and one undo selects the table again`, typed && cm.state.doc.toString() === original && selectedFrom(t1, true), { after, ...sel(cm) });
			await restore(cm, original);
		}
		[, t2] = tables(cm);
		await selectTable(cm, t2, false);
		await realType('h');
		typed = cm.state.doc.toString() === typedBelow(t2.to, 'h');
		after = near(t2);
		await undo();
		check('D19 typing on a table selected from below starts the paragraph below it too, and undo selects it from below', typed && cm.state.doc.toString() === original && selectedFrom(t2, false), { after, ...sel(cm) });
		await restore(cm, original);
		[t1] = tables(cm);
		await selectTable(cm, t1);
		await press(cm, 'Enter');
		const cellBefore = at(cm);
		await realType('h');
		typed = cm.state.doc.toString() === typedBelow(t1.to, 'h') && marked(cm).length === 0;
		after = near(t1);
		await undo();
		check('D20 typing on a selected cell starts a paragraph below the table, and one undo selects the table again', cellBefore === '0,0' && typed && cm.state.doc.toString() === original && selectedFrom(t1, true) && marked(cm).length === 0, { cellBefore, after, ...sel(cm) });
		await restore(cm, original);

		// An input method's composition, and a dead key's, lands in the new paragraph and ends normally.
		const compositions = [
			['an input method on a Mac', { key: 'n', code: 'KeyN' }, ['n', 'に', 'にh', 'にほ', 'にほn', 'にほん', '日本'], '日本'],
			['an input method on Windows', { key: 'Process', code: 'KeyN' }, ['n', 'に', '日本'], '日本'],
			['Option+E', { key: 'Dead', code: 'KeyE', altKey: true }, ['´'], 'é'],
		];
		for (const [name, key, steps, commit] of compositions) {
			[t1] = tables(cm);
			await selectTable(cm, t1);
			await realCompose(key, steps, commit);
			typed = cm.state.doc.toString() === typedBelow(t1.to, commit) && sel(cm).head === t1.to + 2 + commit.length;
			const ended = !cm.composing && !cm.compositionStarted;
			after = near(t1);
			await undo();
			check(`D21 ${name} on a selected table composes in a paragraph below it and ends, and one undo selects the table again`, typed && ended && cm.state.doc.toString() === original && selectedFrom(t1, true), { after, ended, ...sel(cm) });
			await restore(cm, original);
		}
		cm = await open('Markdown in cells');
		check('D21 a note opened after the compositions still draws its tables', tables(cm).length > 0, tables(cm).length);
		cm = await open('Two report tables');

		[t1] = tables(cm);
		await selectTable(cm, t1);
		clipboard(cm, 'paste', 'pasted');
		await settle();
		check('D22 Paste still replaces a selected table', cm.state.doc.toString() === original.slice(0, t1.from) + 'pasted' + original.slice(t1.to), near(t1));
		await restore(cm, original);

		[t1] = tables(cm);
		cm.dispatch({ selection: { anchor: t1.from, head: t1.to } });
		// Past CodeMirror's half-second grouping, so undo takes back only the delete.
		await sleep(700);
		await press(cm, 'Backspace');
		check('D16 Backspace deletes the selected table', cm.state.doc.toString() === original.slice(0, t1.from) + original.slice(t1.to));
		await undo();
		check('D16 undo brings it back unchanged', cm.state.doc.toString() === original);
		await restore(cm, original);

		// --- Paste and Delete next to a table
		await restore(cm, original);
		const pasted = '| Tool  | Shed |\n| ----- | ---- |\n| Rake  | Back |';
		const end = cm.state.doc.length;
		cm.dispatch({ changes: { from: end, insert: pasted }, selection: { anchor: end + pasted.length }, userEvent: 'input.paste' });
		await sleep(400);
		await press(cm, 'ArrowLeft');
		await sleep(250);
		s = sel(cm);
		check('40 ← right after pasting a table selects it, and opens no cell', !openCell(cm) && s.anchor === end + pasted.length && s.head === end, s);
		await restore(cm, original);
		[t1] = tables(cm);
		await caretOnLine(cm, t1.first - 1);
		await press(cm, 'Delete');
		s = sel(cm);
		check('Delete on the line above a table selects it, and removes nothing', !openCell(cm) && s.anchor === t1.from && s.head === t1.to && cm.state.doc.toString() === original, s);
		await caretOnLine(cm, t1.first - 1);

		// --- E. Shift
		[t1] = tables(cm);
		await caretOnLine(cm, t1.first - 1);
		await press(cm, 'ArrowDown', { shiftKey: true });
		s = sel(cm);
		check('E19 Shift+↓ takes the whole table', s.anchor === t1.from - 1 && s.head === t1.to + 1 && !openCell(cm) && t1.el.classList.contains('is-selected'), s);
		await press(cm, 'ArrowUp', { shiftKey: true });
		s = sel(cm);
		check('E19 Shift+↑ shrinks it back to nothing', s.anchor === s.head && s.head === t1.from - 1, s);

		// --- G. Edges
		cm = await open('Table first');
		original = cm.state.doc.toString();
		let [t] = tables(cm);
		// Obsidian keeps a blank line around the tables it makes; at a note's edge, the plugin steps aside.
		await caretOnLine(cm, t.last + 1);
		await press(cm, 'ArrowUp');
		await sleep(200);
		check('G22 Table first: ↑ from below is left to Obsidian, which enters the table', openCell(cm) && cm.state.doc.toString() === original, sel(cm));
		await closeCell(cm, cm.state.doc.line(t.last + 1).from);
		await restore(cm, original);
		[t] = tables(cm);
		await caretOnLine(cm, t.last + 1);
		await press(cm, 'ArrowLeft');
		await press(cm, 'Enter');
		await press(cm, 'Escape');
		await press(cm, 'Escape');
		check('E35 Table first: Enter, then Escape twice, ends on the line below, with no line added', sel(cm).line === t.last + 1 && cm.state.doc.toString() === original, sel(cm));
		await press(cm, 'ArrowLeft');
		await press(cm, 'Enter');
		await press(cm, 'Enter');
		await sleep(200);
		check('G22 Enter twice on the first table of a note opens its first cell', openAt(cm) === '0,0' && cm.state.doc.toString() === original, sel(cm));
		await closeCell(cm, cm.state.doc.line(t.last + 1).from);

		cm = await open('Table last');
		original = cm.state.doc.toString();
		[t] = tables(cm);
		await caretOnLine(cm, t.first - 1);
		await press(cm, 'ArrowDown');
		await sleep(200);
		check('G23 Table last: ↓ from above is left to Obsidian, which enters the table', openCell(cm) && cm.state.doc.toString() === original, sel(cm));
		await closeCell(cm, cm.state.doc.line(t.first - 1).from);
		await restore(cm, original);
		[t] = tables(cm);
		await selectTable(cm, t);
		await press(cm, 'Enter');
		const lastRow = t.el.querySelector('table').rows.length - 1;
		await keys(cm, t, ...repeat('ArrowDown', lastRow + 1), ...repeat('ArrowRight', 3));
		const bottom = at(cm);
		await keys(cm, t, 'ArrowDown');
		const stayed = bottom === at(cm) && bottom.startsWith(`${lastRow},`);
		await press(cm, 'Escape');
		await press(cm, 'Escape');
		check('E36 Table last: the selection stays on the last row, and Escape twice ends on the line above, with no line added', stayed && sel(cm).line === t.first - 1 && cm.state.doc.toString() === original, { bottom, ...sel(cm) });

		cm = await open('Properties then table');
		original = cm.state.doc.toString();
		[t] = tables(cm);
		check('G24 a table right below the properties is rendered', t && cm.state.sliceDoc(t.from, t.to).startsWith('| Task'), t);
		if (t) {
			await caretOnLine(cm, t.last + 1);
			await press(cm, 'ArrowUp');
			await sleep(200);
			check('G24 ↑ from below is left to Obsidian, which enters the table', openCell(cm) && cm.state.doc.toString() === original, sel(cm));
			await closeCell(cm, cm.state.doc.line(t.last + 1).from);
			await restore(cm, original);
		}

		cm = await open('Edge cases');
		original = cm.state.doc.toString();
		// A short window draws only the note's top, so its end is drawn too before the tables are counted.
		const top = tables(cm);
		cm.dispatch({ effects: cm.constructor.scrollIntoView(cm.state.doc.length, { y: 'end' }) });
		await sleep(300);
		const edge = [...top, ...tables(cm)].filter((t, i, all) => all.findIndex((u) => u.from === t.from) === i).sort((x, y) => x.from - y.from);
		cm.dispatch({ effects: cm.constructor.scrollIntoView(0, { y: 'start' }) });
		await sleep(300);
		// Drawn: the table under the long heading, the two a blank line apart, and the right-to-left one (STA-88).
		check('G26/27 the callout and the list item hold no rendered table', edge.length === 4, edge.map((e) => e.first));
		const [heading, a, b] = edge;
		await caretOnLine(cm, heading.first - 1, 0);
		const rows = [];
		for (let i = 0; i < 6 && sel(cm).line === heading.first - 1; i++) {
			await press(cm, 'ArrowDown');
			rows.push(sel(cm).line);
		}
		check('G25 ↓ walks the wrapped heading, then passes the table', rows.length > 1 && rows.at(-1) === heading.last + 1 && !openCell(cm), rows);
		await caretOnLine(cm, a.first - 1);
		await press(cm, 'ArrowDown');
		const between = sel(cm).line;
		await press(cm, 'ArrowDown');
		check('G28 two close tables: one stop on the blank line between, then past the second', between === a.last + 1 && sel(cm).line === b.last + 1, { between, after: sel(cm).line });
		check('G: the edge notes are unchanged', cm.state.doc.toString() === original);

		cm = await open('Images and tables');
		original = cm.state.doc.toString();
		[t] = tables(cm);
		check('H a table between two images is rendered', !!t, tables(cm).length);
		await caretOnLine(cm, t.last + 1);
		await press(cm, 'ArrowLeft');
		await press(cm, 'Enter');
		check('E37 a table between images: Enter selects its first cell', at(cm) === '0,0' && !openCell(cm), at(cm));
		await press(cm, 'Escape');
		await press(cm, 'Escape');
		check('E37 Escape twice leaves it, unchanged', marked(cm).length === 0 && cm.state.doc.toString() === original, sel(cm));

		// --- I. Source mode: no rendered tables, the plugin steps aside
		cm = await open('Two report tables');
		const view = app.workspace.getMostRecentLeaf().view;
		await view.setState({ ...view.getState(), mode: 'source', source: true }, { history: false });
		await sleep(400);
		cm = view.editor.cm;
		check('I32 Source mode draws no table widgets', tables(cm).length === 0);
		await view.setState({ ...view.getState(), mode: 'source', source: false }, { history: false });
		await sleep(400);

		// --- What frozen rows and columns rely on
		{
			const frames = async (count = 3) => {
				for (let i = 0; i < count; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
			};
			const FROZEN = 'selectable-tables-frozen', ROW = 'selectable-tables-frozen-row';
			cm = await open('Frozen tables');
			original = cm.state.doc.toString();
			const pane = () => cm.scrollDOM.getBoundingClientRect();
			// A table with its top at the pane's top, and its element, which Obsidian can replace.
			// The tables above it change height as they're drawn, so in a short window the first scroll can fall
			// short of the table, and it scrolls again.
			async function frozenTable(heading, past = 0) {
				const start = cm.state.doc.toString().indexOf(`## ${heading}`);
				const line = cm.state.doc.lineAt(start).number;
				const under = () => tables(cm).find((t) => t.from > start && t.first - line <= 3);
				let found = null;
				for (let tries = 0; tries < 5 && !found; tries++) {
					cm.dispatch({ effects: cm.constructor.scrollIntoView(start, { y: 'start' }) });
					await sleep(300);
					found = under();
				}
				cm.scrollDOM.scrollTop += found.el.getBoundingClientRect().top - pane().top + 16 + past;
				await frames();
				await sleep(150);
				return { ...under(), heading };
			}
			const rowsOf = (t) => t.el.querySelector('table').rows;
			const frozenRows = (t) => Array.from(rowsOf(t)).filter((row) => row.classList.contains(ROW)).map((row) => row.rowIndex);
			const topInPane = (el) => el.getBoundingClientRect().top - pane().top;
			// A mark's space (STA-56): the header cells holding a mark, by column, and how many lines a cell's text takes.
			const MARK_CELL = 'selectable-tables-mark-cell';
			const markCells = (t) => Array.from(rowsOf(t)[0].cells).flatMap((cell, column) => (cell.classList.contains(MARK_CELL) ? [column] : [])).join();
			// Lines by where the text sits: a tag's padded box starts a few pixels above the text beside it, and a
			// space that collapses away has no width.
			const linesIn = (cell) => {
				const range = document.createRange();
				range.selectNodeContents(cell.querySelector('.table-cell-wrapper') ?? cell);
				const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0).sort((a, b) => a.top - b.top);
				let lines = 0, last = -Infinity;
				for (const rect of rects) {
					if (rect.top - last > rect.height / 2) lines++;
					last = rect.top;
				}
				return lines;
			};
			// A narrow table squeezes every column to its longest word, its first to "Name", whatever the pane's
			// width. A long cell of the fourth column wrapping shows it.
			const squeeze = async (t) => {
				t.el.style.setProperty('width', '600px');
				await frames();
				return linesIn(rowsOf(t)[1].cells[3]) >= 2;
			};
			const unsqueeze = async (t) => {
				t.el.style.removeProperty('width');
				if (!t.el.getAttribute('style')) t.el.removeAttribute('style');
				await frames();
			};

			const plain = await frozenTable('Sheds');
			const padding = getComputedStyle(plain.el);
			check('relies 13: a table widget is padded by the drag handle size, and scrolls sideways', parseFloat(padding.paddingLeft) === 16 && padding.paddingLeft === padding.getPropertyValue('--table-drag-handle-size').trim() && padding.overflowX === 'auto' && padding.overflowY === 'hidden', { padding: padding.paddingLeft, x: padding.overflowX, y: padding.overflowY });
			const rebuilt = { table: plain.el.querySelector('table'), widget: plain.el };
			plain.el.querySelector('.table-row-btn').click();
			await sleep(300);
			check('relies 14: building a table anew keeps the widget and empties what\'s in it', tables(cm).some((t) => t.el === rebuilt.widget) && rebuilt.widget.querySelector('table') !== rebuilt.table && !rebuilt.table.isConnected, rebuilt.widget.isConnected);
			await restore(cm, original);
			await sleep(300);

			const reading = app.workspace.getMostRecentLeaf().view;
			await reading.setState({ ...reading.getState(), mode: 'preview' }, { history: false });
			await sleep(600);
			const box = reading.containerEl.querySelector('.markdown-preview-view .el-table');
			check('relies 15: a table in Reading view sits in an .el-table box with its own scroll', box && getComputedStyle(box).overflowX === 'auto', box && getComputedStyle(box).overflowX);
			await reading.setState({ ...reading.getState(), mode: 'source', source: false }, { history: false });
			await sleep(400);
			cm = reading.editor.cm;

			// --- Frozen rows and columns
			const plants = await frozenTable('Plants');
			check('Frozen 1 a mark of 2 rows and 1 column marks those', plants.el.classList.contains(FROZEN) && plants.el.classList.contains(`${FROZEN}-rows`) && plants.el.classList.contains(`${FROZEN}-columns-1`) && frozenRows(plants).join() === '0,1', { classes: plants.el.className, rows: frozenRows(plants) });
			check('Frozen 1 a frozen table draws its own borders, and stays the note\'s text', getComputedStyle(plants.el.querySelector('table')).borderCollapse === 'separate' && cm.state.doc.toString() === original);
			check('Frozen 1 the mark doesn\'t show in the cell', rowsOf(plants)[0].cells[0].textContent.trim() === 'Name', rowsOf(plants)[0].cells[0].textContent);
			const header = rowsOf(plants)[0];
			const height = header.offsetHeight + rowsOf(plants)[1].offsetHeight;
			const tableBox = plants.el.querySelector('table');
			const widgetTop = plants.el.getBoundingClientRect().top - pane().top + cm.scrollDOM.scrollTop;
			const placed = [];
			for (const past of [-200, 0, 16, 40, 400, 1000, tableBox.offsetHeight - height - 10, tableBox.offsetHeight - height + 16, tableBox.offsetHeight - 40]) {
				cm.scrollDOM.scrollTop = widgetTop + past;
				await frames();
				const top = topInPane(tableBox), bottom = top + tableBox.offsetHeight;
				placed.push({ past, row: topInPane(header), wanted: Math.min(Math.max(0, top), bottom - height) });
			}
			check('Frozen 1 the rows wait for the table\'s top, pin at the pane\'s top, and leave at its end', placed.every(({ row, wanted }) => Math.abs(row - wanted) <= 1), placed);
			const body = rowsOf(plants)[10];
			cm.scrollDOM.scrollTop = widgetTop + 500;
			await frames();
			const under = document.elementFromPoint(pane().left + pane().width / 2, pane().top + 6);
			check('Frozen 1 the rows are solid, and on top of what passes under them', under && !!under.closest(`.${ROW}`) && getComputedStyle(header.cells[3]).backgroundColor !== 'rgba(0, 0, 0, 0)', under?.tagName);
			const lefts = [];
			for (const x of [0, 1, 8, 16, 17, 60, 300, 8, 0]) {
				plants.el.scrollLeft = x;
				await frames(2);
				lefts.push(body.cells[0].getBoundingClientRect().left - plants.el.getBoundingClientRect().left);
			}
			check('Frozen 3 the frozen column doesn\'t move as sideways scrolling starts or ends', lefts.every((left) => Math.abs(left - 16) < 0.5), lefts);
			plants.el.scrollLeft = 300;
			await frames();
			check('Frozen 3 the first column covers the strip beside it, and what passes is below it', parseFloat(getComputedStyle(body.cells[0]).boxShadow.match(/-?\d+(\.\d+)?px/)[0]) === -16 && parseInt(getComputedStyle(body.cells[0]).zIndex) === 2, getComputedStyle(body.cells[0]).boxShadow);
			const corner = rowsOf(plants)[0].cells[0];
			const cornerPoint = corner.getBoundingClientRect();
			check('Frozen 3 the top-left cell stays above everything', document.elementFromPoint(cornerPoint.left + 6, cornerPoint.top + 6)?.closest('th, td') === corner);
			plants.el.scrollLeft = 0;
			await frames();

			await selectTable(cm, plants);
			cm.scrollDOM.scrollTop = widgetTop + 500;
			await frames();
			check('Frozen 5 the selected table\'s tint lies over the frozen rows and column', plants.el.classList.contains('is-selected') && parseInt(getComputedStyle(tableBox, '::after').zIndex) > parseInt(getComputedStyle(header).zIndex), getComputedStyle(tableBox, '::after').zIndex);
			plants.el.scrollLeft = 300;
			await frames();
			const cover = plants.el.querySelector('.selectable-tables-tint-cover');
			const covered = document.elementsFromPoint(plants.el.getBoundingClientRect().left + 6, pane().top + 200);
			const coverBox = cover && getComputedStyle(cover, '::before');
			check('Frozen 5 scrolled sideways, a cover keeps the tint out of the strip beside the frozen column, and sticks with it', cover && getComputedStyle(cover).display === 'block' && getComputedStyle(cover).position === 'sticky' && parseFloat(coverBox.width) === 14 && parseInt(getComputedStyle(cover).zIndex) > parseInt(getComputedStyle(tableBox, '::after').zIndex) && Math.abs(cover.getBoundingClientRect().left - body.cells[0].getBoundingClientRect().left) < 1, { cover: !!cover, width: coverBox?.width, hit: covered.length });
			plants.el.scrollLeft = 0;
			await frames();
			await press(cm, 'Enter');
			const frame = getComputedStyle(rowsOf(plants)[0].cells[0], '::after');
			check('Frozen 5 Enter selects a cell, and its frame sits inside it, where no neighbor covers it', at(cm) === '0,0' && parseFloat(frame.borderTopWidth) > 0 && [frame.top, frame.right, frame.bottom, frame.left].every((side) => side === '0px'), { at: at(cm), top: frame.top, right: frame.right, bottom: frame.bottom, left: frame.left });
			cm.scrollDOM.scrollTop = widgetTop + 700;
			await frames();
			await sleep(100);
			const pinnedAt = cm.scrollDOM.scrollTop;
			await keys(cm, plants, 'ArrowRight', 'ArrowRight', 'ArrowLeft', 'ArrowRight', 'ArrowLeft', 'ArrowLeft');
			await sleep(100);
			check('Frozen 5 moving across a pinned row leaves the note where it is', Math.abs(cm.scrollDOM.scrollTop - pinnedAt) < 1 && at(cm) === '0,0', { moved: cm.scrollDOM.scrollTop - pinnedAt, at: at(cm) });
			await press(cm, 'ArrowUp');
			await sleep(100);
			check('Frozen 5 ↑ on the top row takes the table back to its start', at(cm) === '0,0' && Math.abs(topInPane(plants.el)) <= 1, { at: at(cm), top: topInPane(plants.el) });
			await keys(cm, plants, 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowRight');
			plants.el.scrollLeft = 300;
			cm.scrollDOM.scrollTop = widgetTop + 700;
			await frames();
			await sleep(100);
			await press(cm, 'ArrowLeft');
			await press(cm, 'ArrowLeft');
			await sleep(100);
			check('Frozen 5 ← into the frozen column takes the table back to its left', at(cm) === '3,0' && plants.el.scrollLeft === 0, { at: at(cm), left: plants.el.scrollLeft });
			cm.scrollDOM.scrollTop = widgetTop + 700;
			await frames();
			await sleep(100);
			await press(cm, 'PageUp');
			await sleep(100);
			check('Frozen 5 a jump to the top of the column does too', at(cm) === '0,0' && Math.abs(topInPane(plants.el)) <= 1, { at: at(cm), top: topInPane(plants.el) });
			await press(cm, 'Escape');
			await press(cm, 'Escape');

			// --- Cells stay in view around frozen rows and columns
			// What shows at a cell's top corners is the cell, not what's drawn over it, and its bottom is in the pane.
			const inView = (cell) => {
				const { left, right, top, bottom } = cell.getBoundingClientRect();
				return [left + 3, right - 3].every((x) => document.elementFromPoint(x, top + 3)?.closest('td, th') === cell) && bottom <= pane().bottom + 1;
			};
			const selectedCell = () => marked(cm)[0];
			const opened = () => openCell(cm)?.querySelector('.cm-editor').closest('td, th');
			// Scrolls a cell to just below the frozen rows, as a hand would, and on under them by `under` px.
			async function placeBelow(t, cell, under = 0) {
				const last = Array.from(rowsOf(t)).filter((row) => row.classList.contains(ROW)).pop();
				cm.scrollDOM.scrollTop += cell.getBoundingClientRect().top - last.getBoundingClientRect().bottom + under;
				await frames();
				await sleep(100);
			}
			// The same sideways, with the cell against the last of `columns` frozen columns.
			async function placeBeside(t, cell, columns) {
				t.el.scrollLeft += cell.getBoundingClientRect().left - cell.parentElement.cells[columns - 1].getBoundingClientRect().right;
				await frames();
				await sleep(100);
			}

			const stay = await frozenTable('Plants', 600);
			const stayCell = (row, column) => rowsOf(stay)[row].cells[column];
			await selectTable(cm, stay);
			await press(cm, 'Enter');
			await keys(cm, stay, ...repeat('ArrowDown', 20), 'ArrowRight', 'ArrowRight');
			await placeBelow(stay, selectedCell());
			const upward = [];
			for (let i = 0; i < 4; i++) {
				await press(cm, 'ArrowUp');
				upward.push(inView(selectedCell()));
			}
			check('Stay 1 a selected cell moving ↑ is never under the frozen rows', at(cm) === '16,2' && upward.every(Boolean), { at: at(cm), upward });
			check('Stay 1 its margins are gone once it\'s shown', selectedCell().style.scrollMarginBlockStart === '' && selectedCell().style.scrollMarginInlineStart === '', selectedCell().getAttribute('style'));
			const moved = cm.scrollDOM.scrollTop;
			await press(cm, 'ArrowDown');
			check('Stay 1 a cell that\'s already clear moves with no scroll', Math.abs(cm.scrollDOM.scrollTop - moved) < 1 && at(cm) === '17,2', { moved: cm.scrollDOM.scrollTop - moved, at: at(cm) });
			await keys(cm, stay, 'ArrowRight', 'ArrowRight');
			await placeBeside(stay, selectedCell(), 1);
			await press(cm, 'ArrowLeft');
			check('Stay 2 a selected cell moving ← is never under the frozen column', inView(selectedCell()) && at(cm) === '17,3', { at: at(cm), left: stay.el.scrollLeft });
			await keys(cm, stay, 'Home');
			await placeBelow(stay, selectedCell());
			await press(cm, 'ArrowUp');
			check('Stay 1 a frozen column\'s cell moving ↑ clears the frozen rows', inView(selectedCell()) && at(cm) === '16,0', at(cm));
			await keys(cm, stay, 'PageUp', 'ArrowDown', 'ArrowRight', 'ArrowRight', 'ArrowRight');
			cm.scrollDOM.scrollTop += 500;
			await frames();
			await sleep(100);
			await placeBeside(stay, selectedCell(), 1);
			const pinned = cm.scrollDOM.scrollTop;
			await press(cm, 'ArrowLeft');
			check('Stay 2 a pinned row\'s cell moving ← clears the frozen column, and the note stays', inView(selectedCell()) && at(cm) === '1,2' && Math.abs(cm.scrollDOM.scrollTop - pinned) < 1, { at: at(cm), moved: cm.scrollDOM.scrollTop - pinned });
			await keys(cm, stay, 'PageDown');
			const rowsHeight = rowsOf(stay)[0].offsetHeight + rowsOf(stay)[1].offsetHeight;
			cm.scrollDOM.scrollTop += stay.el.querySelector('table').getBoundingClientRect().bottom - pane().top - rowsHeight;
			await frames();
			await sleep(100);
			await press(cm, 'ArrowRight');
			check('Stay 1 a cell under the rows at the table\'s end comes clear of them', inView(selectedCell()), at(cm));
			await keys(cm, stay, 'PageUp', ...repeat('ArrowDown', 20), 'ArrowLeft');
			await placeBelow(stay, selectedCell(), selectedCell().offsetHeight);
			check('Stay a cell scrolled under the frozen rows counts as hidden', !inView(selectedCell()), at(cm));
			const heard = [];
			const hear = (event) => heard.push(event.target.closest('td, th'));
			cm.contentDOM.addEventListener('focusin', hear, true);
			await press(cm, 'Enter');
			cm.contentDOM.removeEventListener('focusin', hear, true);
			check('relies 16: opening a cell focuses its own editor, inside the cell', heard.length === 1 && heard[0] === opened(), heard.length);
			check('Stay 3 Enter on a hidden cell opens it clear of the frozen rows', openAt(cm) === '20,2' && inView(opened()), openAt(cm));
			await placeBelow(stay, opened(), opened().offsetHeight);
			await press(cellView(cm), 'Escape');
			check('Stay 3 Escape from a hidden cell selects it, clear of the frozen rows', at(cm) === '20,2' && inView(selectedCell()), at(cm));
			await press(cm, 'Escape');
			await press(cm, 'Escape');

			const openDown = await frozenTable('Plants', 900);
			const openCellAt = (row, column) => rowsOf(openDown)[row].cells[column];
			await placeBelow(openDown, openCellAt(25, 2));
			await realClick(openCellAt(25, 2));
			const openedAt = cm.scrollDOM.scrollTop;
			check('Stay 3 a click opens a cell just below the frozen rows, and the note stays', openAt(cm) === '25,2' && Math.abs(cm.scrollDOM.scrollTop - openedAt) < 1, openAt(cm));
			await real('ArrowUp');
			await sleep(200);
			check('Stay 3 an open cell moving ↑ is never under the frozen rows', openAt(cm) === '24,2' && inView(opened()), openAt(cm));
			await closeCell(cm, cm.state.doc.line(openDown.first - 1).from);
			const again = await frozenTable('Plants', 900);
			const lowest = Array.from(rowsOf(again)).filter((row) => row.getBoundingClientRect().bottom < pane().bottom - 4).pop();
			await realClick(lowest.cells[2]);
			const downward = [];
			for (let i = 0; i < 3; i++) {
				await real('ArrowDown');
				await sleep(200);
				downward.push(inView(opened()));
			}
			check('Stay 3 an open cell moving ↓ past the pane\'s bottom stays in view', openAt(cm) === `${lowest.rowIndex + 3},2` && downward.every(Boolean), { at: openAt(cm), from: lowest.rowIndex, downward });
			await closeCell(cm, cm.state.doc.line(again.first - 1).from);
			const sideways = await frozenTable('Plants', 900);
			const sideCell = rowsOf(sideways)[30].cells[3];
			await placeBelow(sideways, sideCell, -80);
			await placeBeside(sideways, sideCell, 1);
			await realClick(sideCell);
			await real('Tab', { shiftKey: true });
			await sleep(200);
			check('Stay 3 an open cell moving ← is never under the frozen column', openAt(cm) === '30,2' && inView(opened()), { at: openAt(cm), left: sideways.el.scrollLeft });
			await closeCell(cm, cm.state.doc.line(sideways.first - 1).from);
			sideways.el.scrollLeft = 0;
			const far = await frozenTable('Plants', 1200);
			const farLine = cm.state.doc.line(far.first + 6);
			cm.focus();
			cm.dispatch({ selection: { anchor: farLine.from + farLine.text.indexOf('|', 2) + 3 } });
			await sleep(300);
			check('Stay 3 a caret landing far above opens its cell clear of the frozen rows', openAt(cm) === '5,1' && inView(opened()), openAt(cm));
			await closeCell(cm, cm.state.doc.line(far.first - 1).from);
			const partly = await frozenTable('Plants', 900);
			const partlyCell = rowsOf(partly)[25].cells[2];
			await placeBelow(partly, partlyCell, partlyCell.offsetHeight / 3);
			await realClick(partlyCell);
			check('Stay 3 a click on a cell half under the frozen rows brings it clear', openAt(cm) === '25,2' && inView(opened()), openAt(cm));
			await closeCell(cm, cm.state.doc.line(partly.first - 1).from);

			const clicked = await frozenTable('Plants', 600);
			const pinnedCell = rowsOf(clicked)[0].cells[3];
			const { left: cellLeft, top: cellTop, width: cellWidth, height: cellHeight } = pinnedCell.getBoundingClientRect();
			const point = { x: cellLeft + cellWidth / 2, y: cellTop + cellHeight / 2 };
			const beforeClick = cm.scrollDOM.scrollTop;
			await realClick(pinnedCell);
			const clickedEditor = cellView(cm);
			check('Stay 4 a click on a pinned cell opens it where it was pressed, and the note stays', openAt(cm) === '0,3' && Math.abs(cm.scrollDOM.scrollTop - beforeClick) < 1 && clickedEditor.state.selection.main.head === clickedEditor.posAtCoords(point), { at: openAt(cm), moved: cm.scrollDOM.scrollTop - beforeClick, head: clickedEditor.state.selection.main.head, there: clickedEditor.posAtCoords(point) });
			await cdp.sendCommand('Input.insertText', { text: 'x' });
			await sleep(200);
			check('Stay 4 it takes typing, and the note stays', cm.state.doc.toString() !== original && Math.abs(cm.scrollDOM.scrollTop - beforeClick) < 1, { at: openAt(cm), moved: cm.scrollDOM.scrollTop - beforeClick });
			await closeCell(cm, cm.state.doc.line(clicked.first - 1).from);
			await restore(cm, original);
			await sleep(300);
			// Typing brings back a cell scrolled out of sight, as it does in any table.
			const underRows = (t, cell) => placeBelow(t, cell, cell.offsetHeight);
			const underColumn = async (t, cell) => {
				await placeBeside(t, cell, 1);
				t.el.scrollLeft += cell.offsetWidth;
				await frames();
				await sleep(100);
			};
			for (const [name, column, hide] of [['under the frozen rows', 2, underRows], ['of a frozen column, under the frozen rows', 0, underRows], ['under the frozen column', 3, underColumn]]) {
				const typedIn = await frozenTable('Plants', 900);
				const typedCell = rowsOf(typedIn)[20].cells[column];
				await placeBelow(typedIn, typedCell, -200);
				await realClick(typedCell);
				await hide(typedIn, opened());
				const hid = !inView(opened());
				await cdp.sendCommand('Input.insertText', { text: 'x' });
				await sleep(200);
				check(`Stay 3 typing in a cell ${name} brings it back`, hid && openAt(cm) === `20,${column}` && inView(opened()), { hid, at: openAt(cm) });
				await closeCell(cm, cm.state.doc.line(typedIn.first - 1).from);
				typedIn.el.scrollLeft = 0;
				await restore(cm, original);
				await sleep(300);
			}
			const columnClicked = await frozenTable('Plants', 600);
			columnClicked.el.scrollLeft = 200;
			await frames();
			await sleep(100);
			const stuck = rowsOf(columnClicked)[20].cells[0];
			await placeBelow(columnClicked, stuck, -60);
			const stuckAt = { top: cm.scrollDOM.scrollTop, left: columnClicked.el.scrollLeft };
			await realClick(stuck);
			check('Stay 4 a click on a frozen column\'s cell opens it, and nothing moves', openAt(cm) === '20,0' && Math.abs(cm.scrollDOM.scrollTop - stuckAt.top) < 1 && Math.abs(columnClicked.el.scrollLeft - stuckAt.left) < 1, { at: openAt(cm), top: cm.scrollDOM.scrollTop - stuckAt.top, left: columnClicked.el.scrollLeft - stuckAt.left });
			await closeCell(cm, cm.state.doc.line(columnClicked.first - 1).from);
			columnClicked.el.scrollLeft = 0;
			await restore(cm, original);
			await sleep(300);

			const twoColumns = await frozenTable('Tools', 300);
			await selectTable(cm, twoColumns);
			await press(cm, 'Enter');
			await keys(cm, twoColumns, ...repeat('ArrowDown', 12), ...repeat('ArrowRight', 5));
			await placeBeside(twoColumns, selectedCell(), 2);
			await press(cm, 'ArrowLeft');
			check('Stay 2 a cell clears two frozen columns', inView(selectedCell()) && at(cm) === '12,4', { at: at(cm), left: twoColumns.el.scrollLeft });
			await press(cm, 'Escape');
			await press(cm, 'Escape');
			twoColumns.el.scrollLeft = 0;

			const unmarked = await frozenTable('Sheds', 100);
			await selectTable(cm, unmarked);
			await press(cm, 'Enter');
			await keys(cm, unmarked, ...repeat('ArrowDown', 5), 'ArrowRight', 'ArrowRight');
			check('Stay a table with nothing frozen gets no margins', selectedCell().getAttribute('style') === null, selectedCell().getAttribute('style'));
			await press(cm, 'Escape');
			await press(cm, 'Escape');
			check('Stay: the note is as it was', cm.state.doc.toString() === original);

			const grown = await frozenTable('Plants', 300);
			const pinEnd = () => rowsOf(grown)[0].style.getPropertyValue('--selectable-tables-pin-end');
			const before = pinEnd();
			await selectTable(cm, grown);
			await press(cm, 'Enter');
			await keys(cm, grown, 'ArrowDown');
			await press(cm, 'Enter');
			cellView(cm).dispatch({ changes: { from: 0, insert: 'Some text that wraps. ' }, userEvent: 'input.type' });
			await sleep(300);
			check('Frozen a frozen cell that grows updates the rows', pinEnd() !== before && grown.el.classList.contains(`${FROZEN}-rows`), { before, after: pinEnd() });
			cellView(cm).dispatch({ changes: { from: 0, insert: 'A long line of text that wraps inside the cell. '.repeat(6) }, userEvent: 'input.type' });
			await sleep(300);
			check('Frozen rows taller than half the pane stop pinning', !grown.el.classList.contains(`${FROZEN}-rows`), grown.el.className);
			await closeCell(cm, cm.state.doc.line(grown.first - 1).from);
			await restore(cm, original);
			await sleep(300);
			const room = await frozenTable('Plants', 300);
			check('Frozen they pin again when there\'s room', room.el.classList.contains(`${FROZEN}-rows`), room.el.className);

			const tools = await frozenTable('Tools', 300);
			const toolRow = rowsOf(tools)[12];
			check('Frozen 2 another table has its own freeze', frozenRows(tools).join() === '0' && tools.el.classList.contains(`${FROZEN}-columns-2`), tools.el.className);
			check('Frozen 2 its rows take over at the pane\'s top', Math.abs(topInPane(rowsOf(tools)[0])) <= 1, topInPane(rowsOf(tools)[0]));
			tools.el.scrollLeft = 400;
			await frames();
			const [first, second, third] = Array.from(toolRow.cells).map((cell) => cell.getBoundingClientRect());
			check('Frozen 3 a second frozen column sits exactly against the first, and the third passes under it', Math.abs(first.right - second.left) < 0.1 && third.left < second.right, { first: first.right, second: second.left, third: third.left });
			tools.el.scrollLeft = 0;
			await frames();

			const shed = await frozenTable('Sheds');
			check('Frozen 2 a table with no mark isn\'t frozen, and keeps its collapsed borders', !shed.el.classList.contains(FROZEN) && frozenRows(shed).length === 0 && getComputedStyle(shed.el.querySelector('table')).borderCollapse === 'collapse', shed.el.className);
			await selectTable(cm, shed);
			await press(cm, 'Enter');
			await press(cm, 'Enter');
			const typedIn = cellView(cm);
			typedIn.dispatch({ changes: { from: 0, insert: '%%freeze 1 1%% ' }, selection: { anchor: 15 }, userEvent: 'input.type' });
			await sleep(200);
			check('Frozen 6 a mark typed in a cell freezes the table at once', frozenRows(shed).join() === '0' && shed.el.classList.contains(`${FROZEN}-columns-1`), { rows: frozenRows(shed), classes: shed.el.className });
			await press(typedIn, 'Escape');
			await press(cm, 'Escape');
			await sleep(200);
			const typed = await frozenTable('Sheds');
			check('Frozen 6 the typed mark doesn\'t show', rowsOf(typed)[0].cells[0].textContent.trim() === 'Name', rowsOf(typed)[0].cells[0].textContent);
			await selectTable(cm, typed);
			await press(cm, 'Enter');
			await press(cm, 'Enter');
			check('Frozen 6 Enter still opens its cells', openAt(cm) === '0,0', openAt(cm));
			await closeCell(cm, cm.state.doc.line(typed.first - 1).from);
			await restore(cm, original);
			await sleep(300);
			const unfrozen = await frozenTable('Sheds');
			check('Frozen 6 taking the mark out ends the freeze, and leaves nothing behind', !unfrozen.el.classList.contains(FROZEN) && frozenRows(unfrozen).length === 0 && !unfrozen.el.getAttribute('style'), { classes: unfrozen.el.className, style: unfrozen.el.getAttribute('style') });

			const edited = await frozenTable('Plants');
			edited.el.querySelector('.table-row-btn').click();
			await sleep(300);
			check('Frozen 7 a row added from the table\'s button keeps the freeze', frozenRows(edited).join() === '0,1' && rowsOf(edited)[0].style.getPropertyValue('--selectable-tables-travel') !== '', frozenRows(edited));
			edited.el.querySelector('.table-col-btn').click();
			await sleep(300);
			check('Frozen 7 a column added from the table\'s button keeps the mark', cm.state.doc.toString().includes('%%freeze 2 1%%') && edited.el.classList.contains(`${FROZEN}-columns-1`), edited.el.className);
			await restore(cm, original);
			await sleep(300);

			// --- A mark's space. The mark draws nothing, but the space typed beside it stays in its header cell, and
			// Obsidian's cells keep every space, so in a column as narrow as "Name" it took a line of its own (STA-56).
			{
				const freezeRows = async () => {
					app.commands.executeCommandById('selectable-tables:freeze-rows');
					await sleep(300);
				};
				let spaced = await frozenTable('Plants');
				let squeezed = await squeeze(spaced);
				let name = rowsOf(spaced)[0].cells[0];
				check('relies 22: a mark draws nothing, and the space typed after it stays in its cell\'s text', name.querySelector('.table-cell-wrapper').textContent === ' Name', JSON.stringify(name.textContent));
				check('Mark 1 the header cell holding a typed mark is marked, and no other', markCells(spaced) === '0', markCells(spaced));
				check('Mark 1 that cell is one line, in a column squeezed to "Name"', squeezed && linesIn(name) === 1 && rowsOf(spaced)[0].offsetHeight < rowsOf(spaced)[1].offsetHeight, { squeezed, lines: linesIn(name), header: rowsOf(spaced)[0].offsetHeight, row: rowsOf(spaced)[1].offsetHeight });
				spaced.el.querySelector('.table-row-btn').click();
				await sleep(300);
				check('Mark 1 a row added from the table\'s button, which builds the table anew, keeps the mark\'s cell marked', markCells(spaced) === '0' && linesIn(rowsOf(spaced)[0].cells[0]) === 1, markCells(spaced));
				await unsqueeze(spaced);
				await restore(cm, original);
				await sleep(300);

				// Toggling the class on a header row that's already right, as each change to a header line does.
				spaced = await frozenTable('Plants');
				const cells = Array.from(rowsOf(spaced)[0].cells);
				const started = performance.now();
				for (let i = 0; i < 1000; i++) cells.forEach((cell, column) => cell.classList.toggle(MARK_CELL, column === 0));
				const each = (performance.now() - started) / 1000;
				check(`Mark speed: setting a header row's ${cells.length} cells takes ${each.toFixed(4)} ms`, each < 0.05, each);

				let shed = await frozenTable('Sheds');
				squeezed = await squeeze(shed);
				const height = rowsOf(shed)[0].offsetHeight;
				check('Mark 2 a table with no mark has no cell marked', markCells(shed) === '', markCells(shed));
				await selectTable(cm, shed);
				await press(cm, 'Enter');
				await freezeRows();
				shed = await frozenTable('Sheds');
				name = rowsOf(shed)[0].cells[0];
				check('Mark 2 Freeze rows up to here marks the Name cell, and the header row stays as tall', squeezed && cm.state.doc.lineAt(shed.from).text.includes('%%freeze 1 0%% Name') && markCells(shed) === '0' && linesIn(name) === 1 && Math.abs(rowsOf(shed)[0].offsetHeight - height) <= 1, { squeezed, header: cm.state.doc.lineAt(shed.from).text.slice(0, 30), marked: markCells(shed), lines: linesIn(name), before: height, after: rowsOf(shed)[0].offsetHeight });
				await press(cm, 'Enter');
				const typedIn = openCell(cm) && cellView(cm);
				const shown = typedIn?.state.doc.toString();
				check('Mark 3 the open cell shows the mark and its space as typed', shown === '%%freeze 1 0%% Name', JSON.stringify(shown));
				if (typedIn) {
					typedIn.dispatch({ changes: { from: typedIn.state.doc.length, insert: 's' }, selection: { anchor: typedIn.state.doc.length + 1 }, userEvent: 'input.type' });
					await sleep(200);
					await press(typedIn, 'Escape');
				}
				await sleep(200);
				check('relies 22: opening, editing and closing a cell keeps its element', rowsOf(shed)[0].cells[0] === name && name.isConnected && name.textContent === ' Names', { same: rowsOf(shed)[0].cells[0] === name, text: JSON.stringify(name.textContent) });
				check('Mark 3 the cell stays marked and one line after it was opened and edited', name.classList.contains(MARK_CELL) && linesIn(name) === 1, { marked: markCells(shed), lines: linesIn(name) });
				await press(cm, 'Escape');
				await press(cm, 'Escape');

				// Formatted text, which a mark written right against it would change: a tag needs a space before it.
				for (const [label, text] of [['bold', '**Name**'], ['a tag', '#shed'], ['a link', '[[Name]]']]) {
					await restore(cm, original);
					const line = cm.state.doc.lineAt(cm.state.doc.toString().indexOf('| Name    | Bed', cm.state.doc.toString().indexOf('## Sheds')));
					cm.dispatch({ changes: { from: line.from, to: line.from + '| Name    '.length, insert: `| %%freeze 1 0%% ${text} ` } });
					await sleep(300);
					shed = await frozenTable('Sheds');
					squeezed = await squeeze(shed);
					name = rowsOf(shed)[0].cells[0];
					check(`Mark 4 a header cell starting with ${label} is marked, and one line`, squeezed && markCells(shed) === '0' && linesIn(name) === 1 && shed.el.classList.contains(FROZEN), { squeezed, marked: markCells(shed), lines: linesIn(name), html: name.querySelector('.table-cell-wrapper')?.innerHTML.slice(0, 80) });
					await unsqueeze(shed);
				}
				await restore(cm, original);
				await sleep(300);
				shed = await frozenTable('Sheds');
				check('Mark 5 taking the mark out takes the class off', markCells(shed) === '', markCells(shed));
				check('Mark: the note is as it was', cm.state.doc.toString() === original);
			}

			// --- Freezing from a command
			{
				const ids = ['freeze-rows', 'freeze-columns', 'freeze-rows-and-columns', 'unfreeze-table'];
				const commandOf = (id) => app.commands.commands[`selectable-tables:${id}`];
				const offered = (id) => commandOf(id)?.checkCallback?.(true) === true;
				const run = async (id) => {
					const ran = app.commands.executeCommandById(`selectable-tables:${id}`);
					await sleep(300);
					return ran;
				};
				const header = (t) => cm.state.doc.lineAt(t.from).text;
				// Through the command palette, as Brian runs it: the palette takes the focus, and gives it back.
				async function fromPalette(name) {
					app.commands.executeCommandById('command-palette:open');
					await sleep(300);
					const input = document.querySelector('.prompt-input');
					input.value = name;
					input.dispatchEvent(new Event('input'));
					await sleep(300);
					const chosen = document.querySelector('.prompt .suggestion-item.is-selected')?.textContent ?? '';
					await press(input, 'Enter');
					await sleep(300);
					return chosen;
				}
				// The third row and second column, as the test plan has it.
				async function selectThirdRow(t) {
					await selectTable(cm, t);
					await press(cm, 'Enter');
					await press(cm, 'ArrowDown');
					await press(cm, 'ArrowDown');
					await press(cm, 'ArrowRight');
				}
				check('Command the four commands are registered', ids.every(commandOf), ids.filter((id) => !commandOf(id)));

				let shed = await frozenTable('Sheds');
				await caretOnLine(cm, shed.first - 1);
				check('Command 5 none is offered with the caret on a text line', !ids.some(offered), ids.filter(offered));
				await selectTable(cm, shed);
				check('Command none is offered on a selected table', !ids.some(offered), ids.filter(offered));
				await press(cm, 'Enter');
				check('Command on the first cell, every freeze is offered, but not Unfreeze on a table with no mark', offered('freeze-rows') && offered('freeze-columns') && offered('freeze-rows-and-columns') && !offered('unfreeze-table'), ids.filter(offered));
				await press(cm, 'Escape');
				await press(cm, 'Escape');

				shed = await frozenTable('Sheds');
				await selectThirdRow(shed);
				check('Command on the third row and second column', at(cm) === '2,1', at(cm));
				const chosen = await fromPalette('Freeze rows up to here');
				shed = await frozenTable('Sheds');
				check('Command 1 the palette runs Freeze rows up to here', chosen.includes('Freeze rows up to here'), chosen);
				check('Command 1 Freeze rows up to here freezes rows 1 to 3', header(shed).includes('%%freeze 3 0%%') && frozenRows(shed).join() === '0,1,2', { header: header(shed), rows: frozenRows(shed) });
				check('Command 1 the cell is still selected, over the whole table, and the note has the keyboard', at(cm) === '2,1' && selectsWhole(cm, shed) && cm.hasFocus && !openCell(cm), { at: at(cm), sel: sel(cm), focus: cm.hasFocus });
				const frozenText = cm.state.doc.toString();
				await press(cm, 'ArrowDown');
				check('Command 1 the arrows still move the cell, and change nothing', at(cm) === '3,1' && cm.state.doc.toString() === frozenText, at(cm));
				await press(cm, 'ArrowUp');

				await press(cm, 'z', { metaKey: true });
				await sleep(300);
				shed = await frozenTable('Sheds');
				check('Command 2 Undo takes the freeze back, and the text is as it was', cm.state.doc.toString() === original && frozenRows(shed).length === 0 && !shed.el.classList.contains(FROZEN), header(shed));
				check('Command 2 the cell stays selected after Undo', at(cm) === '2,1' && selectsWhole(cm, shed), at(cm));
				// Redo through Obsidian's editor: a Shift+Cmd+Z sent to one element doesn't reach it, even on a text line.
				app.workspace.activeEditor.editor.redo();
				await sleep(300);
				const redone = cm.state.doc.toString() === frozenText;
				check('Command 2 Redo puts it back', redone, cm.state.doc.lineAt(shed.from).text);
				if (redone) await press(cm, 'z', { metaKey: true });
				await sleep(300);
				check('Command 2 and Undo again takes it back', cm.state.doc.toString() === original);

				await run('freeze-rows-and-columns');
				shed = await frozenTable('Sheds');
				check('Command 3 Freeze rows and columns up to here freezes rows 1 to 3 and columns 1 and 2', header(shed).includes('%%freeze 3 2%%') && frozenRows(shed).join() === '0,1,2' && shed.el.classList.contains(`${FROZEN}-columns-2`), { header: header(shed), rows: frozenRows(shed), classes: shed.el.className });
				check('Command 3 Unfreeze is offered once there\'s a mark', offered('unfreeze-table'), ids.filter(offered));
				await press(cm, 'Enter');
				check('Command 3 Enter still opens a cell', openAt(cm) === '2,1', openAt(cm));

				check('relies 20: with a cell open, an editor command gets the note\'s editor', app.workspace.activeEditor?.editor?.cm === cm, app.workspace.activeEditor?.getViewType?.());
				check('Command the commands are offered with a cell open', ids.every(offered), ids.filter(offered));
				// One cell right, so that freezing its column changes the mark.
				await press(cellEditor(cm), 'Escape');
				await press(cm, 'ArrowRight');
				await press(cm, 'Enter');
				check('Command the third row\'s third cell is open', openAt(cm) === '2,2', openAt(cm));
				await fromPalette('Freeze columns up to here');
				shed = await frozenTable('Sheds');
				check('Command from an open cell, the cell closes and stays selected, and the table freezes', !openCell(cm) && at(cm) === '2,2' && header(shed).includes('%%freeze 3 3%%') && shed.el.classList.contains(`${FROZEN}-columns-3`), { open: openAt(cm), at: at(cm), header: header(shed) });
				check('Command from an open cell, the note has the keyboard after', cm.hasFocus && selectsWhole(cm, shed), { focus: cm.hasFocus, sel: sel(cm) });

				await press(cm, 'ArrowUp');
				await press(cm, 'ArrowUp');
				await press(cm, 'ArrowLeft');
				await press(cm, 'ArrowLeft');
				const copiedHeader = clipboard(cm, 'copy');
				check('Command 6 Copy on the first header cell gives its text without the mark', at(cm) === '0,0' && copiedHeader.taken && copiedHeader.text === 'Name', { at: at(cm), copiedHeader });

				await run('unfreeze-table');
				shed = await frozenTable('Sheds');
				check('Command 4 Unfreeze table leaves no mark, and the table\'s text as it was', cm.state.doc.toString() === original && !shed.el.classList.contains(FROZEN) && frozenRows(shed).length === 0, header(shed));
				check('Command 4 Unfreeze is no longer offered, and the cell stays selected', !offered('unfreeze-table') && at(cm) === '0,0', { offered: ids.filter(offered), at: at(cm) });
				await press(cm, 'Escape');
				await press(cm, 'Escape');
				check('Command: the note is as it was', cm.state.doc.toString() === original);

				// --- The selected cell stays in view when Unfreeze or Undo unpins its row or column
				{
					let sheds = shed;
					// How much of the selected cell is hidden, at its top, bottom, left and right: by the pane, its
					// table's box, or the rows and columns pinned over it. `gap` is its distance from the top and left
					// it can show at, past its own scroll margin, which a scroll that goes just far enough leaves at 0.
					const shown = () => {
						const cell = cm.contentDOM.querySelector('.selectable-tables-cell');
						if (!cell) return { inView: false, at: at(cm) };
						const widget = cell.closest('.cm-table-widget');
						const r = cell.getBoundingClientRect(), p = pane(), w = widget.getBoundingClientRect();
						const pinned = widget.classList.contains(`${FROZEN}-rows`) ? Array.from(widget.querySelectorAll(`tr.${ROW}`)) : [];
						const top = pinned.length && !pinned.includes(cell.parentElement) ? Math.max(...pinned.map((row) => row.getBoundingClientRect().bottom)) : p.top;
						const sticky = (c) => getComputedStyle(c).position === 'sticky';
						const before = sticky(cell) ? [] : Array.from(cell.parentElement.cells).filter((c) => c.cellIndex < cell.cellIndex && sticky(c));
						const left = Math.max(p.left, before.length ? Math.max(...before.map((c) => c.getBoundingClientRect().right)) : w.left);
						const hidden = [top - r.top, r.bottom - p.bottom, left - r.left, r.right - Math.min(p.right, w.right)].map((px) => Math.max(0, Math.round(px)));
						const margin = getComputedStyle(cell);
						const gap = [r.top - top - parseFloat(margin.scrollMarginTop), r.left - left - parseFloat(margin.scrollMarginLeft)].map(Math.round);
						return { inView: hidden.every((px) => px < 2), hidden, gap, at: at(cm) };
					};
					const scroll = () => ({ top: Math.round(cm.scrollDOM.scrollTop), left: Math.round(sheds.el.scrollLeft) });
					const still = (before) => Math.abs(scroll().top - before.top) < 2 && Math.abs(scroll().left - before.left) < 2;
					const flush = (gap) => Math.abs(gap) < 2;
					// Puts a row's place in the table at the pane's top, where it would be with nothing pinned.
					async function toRow(row) {
						const table = sheds.el.querySelector('table');
						const above = Array.from(table.rows).slice(0, row).reduce((sum, r) => sum + r.offsetHeight, 0);
						cm.scrollDOM.scrollTop += table.getBoundingClientRect().top + above - pane().top;
						await frames();
						await sleep(150);
					}
					async function sideways(px) {
						sheds.el.scrollLeft = px;
						await frames();
						await sleep(150);
					}
					const undo = async () => {
						await press(cm, 'z', { metaKey: true });
						await sleep(300);
					};
					// Shed 3's Sown cell, with Sheds' header row just above the pane.
					async function selectSown() {
						await restore(cm, original);
						await selectThirdRow(await frozenTable('Sheds'));
						await press(cm, 'ArrowDown');
						await press(cm, 'ArrowRight');
						sheds = await frozenTable('Sheds', 40);
					}

					await selectSown();
					check('Keep on Shed 3\'s Sown cell, with the header row out of view', at(cm) === '3,2' && shown().inView, shown());
					let before = scroll();
					await run('freeze-rows');
					check('Keep 1 Freeze rows up to here pins the cell\'s row, and the note doesn\'t move', frozenRows(sheds).join() === '0,1,2,3' && shown().inView && still(before), { rows: frozenRows(sheds), shown: shown(), before, after: scroll() });
					await toRow(20);
					check('Keep 2 scrolled down to Shed 20, the pinned cell is in view', shown().inView, shown());
					await run('unfreeze-table');
					let unpinned = shown();
					check('Keep 2 Unfreeze table scrolls the note back just far enough to show the cell', !sheds.el.classList.contains(FROZEN) && unpinned.inView && flush(unpinned.gap[0]), unpinned);

					await run('freeze-rows');
					await toRow(20);
					await undo();
					unpinned = shown();
					check('Keep 3 Undo of a freeze, scrolled down, takes it back and shows the cell', !sheds.el.classList.contains(FROZEN) && cm.state.doc.toString() === original && unpinned.inView && flush(unpinned.gap[0]), unpinned);
					await toRow(20);
					app.workspace.activeEditor.editor.redo();
					await sleep(300);
					check('Keep 3 Redo pins the cell\'s row again, in view', frozenRows(sheds).join() === '0,1,2,3' && shown().inView, shown());
					// Down to Shed 10, below the frozen rows, and unfrozen: Undo pins the rows again over where it sits.
					for (let i = 0; i < 7; i++) await press(cm, 'ArrowDown');
					await run('unfreeze-table');
					await toRow(10);
					await undo();
					const covered = shown();
					check('Keep 3 Undo of Unfreeze shows the cell below the rows it pins again', covered.at === '10,2' && frozenRows(sheds).join() === '0,1,2,3' && covered.inView, { rows: frozenRows(sheds), covered });

					await press(cm, 'Escape');
					await selectSown();
					await sideways(260);
					check('Keep 4 scrolled sideways, Name is out of view and the cell in view', sheds.el.querySelector('table').rows[3].cells[0].getBoundingClientRect().right < sheds.el.getBoundingClientRect().left && shown().inView, shown());
					before = scroll();
					await run('freeze-columns');
					check('Keep 4 Freeze columns up to here pins Name, Bed and Sown, and nothing moves', sheds.el.classList.contains(`${FROZEN}-columns-3`) && shown().inView && still(before), { shown: shown(), before, after: scroll() });
					await sideways(700);
					await run('unfreeze-table');
					unpinned = shown();
					check('Keep 4 Unfreeze table scrolls the table back just far enough to show the cell', unpinned.inView && flush(unpinned.gap[1]) && scroll().left > 0, { unpinned, left: scroll().left });

					await sideways(260);
					before = scroll();
					await run('freeze-rows-and-columns');
					check('Keep 5 Freeze rows and columns up to here leaves the cell in view, and nothing moves', header(sheds).includes('%%freeze 4 3%%') && shown().inView && still(before), { header: header(sheds), shown: shown(), before, after: scroll() });
					await toRow(20);
					await sideways(700);
					check('Keep 5 scrolled down and sideways, the cell is in view at the inside corner', shown().inView, shown());
					await run('unfreeze-table');
					unpinned = shown();
					check('Keep 5 Unfreeze table scrolls the note and the table just far enough to show the cell', unpinned.inView && flush(unpinned.gap[0]) && flush(unpinned.gap[1]), unpinned);

					await press(cm, 'Escape');
					await selectSown();
					sheds = await frozenTable('Sheds', -60);
					before = scroll();
					await run('freeze-rows');
					check('Keep 6 with the header in view, Freeze rows up to here doesn\'t move the note', shown().inView && still(before), { shown: shown(), before, after: scroll() });
					await run('unfreeze-table');
					check('Keep 6 nor does Unfreeze table', shown().inView && still(before), { shown: shown(), before, after: scroll() });

					// A freeze taken out by Sync arrives as a reload, which mustn't move the note.
					await run('freeze-rows');
					await toRow(20);
					before = scroll();
					const line = cm.state.doc.lineAt(sheds.from);
					const mark = line.text.indexOf('%%freeze 4 0%% ');
					cm.dispatch({ changes: { from: line.from + mark, to: line.from + mark + '%%freeze 4 0%% '.length }, userEvent: 'set' });
					await frames();
					await sleep(300);
					check('Keep a freeze taken out by Sync leaves the note where it is', mark > 0 && !sheds.el.classList.contains(FROZEN) && at(cm) === '3,2' && still(before), { mark, at: at(cm), before, after: scroll() });

					await press(cm, 'Escape');
					await press(cm, 'Escape');
					await restore(cm, original);
					check('Keep: the note is as it was', cm.state.doc.toString() === original);
				}

				// A table Obsidian didn't write keeps its spacing.
				cm = await open('Cell moves');
				const cellNote = cm.state.doc.toString();
				const odd = await tableUnder(cm, 'Uneven rows');
				await selectTable(cm, odd);
				await press(cm, 'Enter');
				await run('freeze-rows');
				const lines = cellNote.split('\n');
				const changed = cm.state.doc.toString().split('\n').filter((line, index) => line !== lines[index]);
				check('Command on a table Obsidian didn\'t write, only its header row changes', changed.length === 1 && changed[0] === '| %%freeze 1 0%% Shelf | Pots | Soil |', changed);
				await press(cm, 'z', { metaKey: true });
				await sleep(300);
				check('Command and Undo takes that back too', cm.state.doc.toString() === cellNote);
				await press(cm, 'Escape');
				await press(cm, 'Escape');
				await restore(cm, cellNote);
				cm = await open('Frozen tables');
			}

			// --- Freezing from the right-click menu, with real right-clicks: Obsidian builds its menus from the
			// browser's own events. A script can't read a native menu, which a Mac shows unless the vault says
			// otherwise, so Obsidian draws its own here: the setting changes in memory, is never saved, and goes back.
			{
				const config = app.vault.config;
				const hadNative = Object.hasOwn(config, 'nativeMenus');
				const nativeBefore = config.nativeMenus;
				const shownMenu = () => Array.from(document.querySelectorAll('.menu')).pop() ?? null;
				// Escape sent to the menu itself, so the note's editor never hears it.
				async function closeMenu() {
					shownMenu()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
					await sleep(200);
				}
				try {
					config.nativeMenus = false;
					app.updateUseNativeMenu();
					const SECTION = 'selectable-tables-freeze';
					const names = ['Freeze rows up to here', 'Freeze columns up to here', 'Freeze rows and columns up to here', 'Unfreeze table'];
					const header = (t) => cm.state.doc.lineAt(t.from).text;
					const tableNamed = (heading) => {
						const start = cm.state.doc.toString().indexOf(`## ${heading}`);
						const line = cm.state.doc.lineAt(start).number;
						return tables(cm).find((t) => t.from > start && t.first - line <= 3);
					};
					const items = () => Array.from(shownMenu()?.querySelectorAll('.menu-item') ?? []).map((item) => ({ title: item.querySelector('.menu-item-title')?.textContent ?? '', section: item.dataset.section ?? '' }));
					const freezeItems = () => items().filter((item) => item.section === SECTION).map((item) => item.title);
					const sections = () => [...new Set(items().map((item) => item.section))];
					async function rightClick(el, x) {
						const { left, top, width, height } = el.getBoundingClientRect();
						const point = { x: x ?? left + width / 2, y: top + height / 2, button: 'right', clickCount: 1 };
						await cdp.sendCommand('Input.dispatchMouseEvent', { ...point, type: 'mousePressed' });
						await cdp.sendCommand('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased' });
						await sleep(500);
					}
					async function choose(title) {
						const item = Array.from(shownMenu()?.querySelectorAll('.menu-item') ?? []).find((el) => el.querySelector('.menu-item-title')?.textContent === title);
						if (item) await realClick(item);
						await sleep(300);
						return !!item;
					}
					const undo = async () => {
						await press(cm, 'z', { metaKey: true });
						await sleep(300);
					};

					// 1. A cell that isn't open, with nothing selected: the caret on the line above the table.
					let sheds = await frozenTable('Sheds');
					await caretOnLine(cm, sheds.first - 1);
					sheds = await frozenTable('Sheds');
					let heard = null;
					const hear = (event) => {
						heard = { prevented: event.defaultPrevented, pointer: event.pointerType };
					};
					cm.contentDOM.addEventListener('contextmenu', hear);
					await rightClick(rowsOf(sheds)[2].cells[1]);
					cm.contentDOM.removeEventListener('contextmenu', hear);
					check('relies 21: a right-click on a cell that isn\'t open reaches the note\'s content with its default prevented, by Obsidian\'s Menu.forEvent', heard?.prevented === true && heard.pointer === 'mouse', heard);
					check('Menu 1 a right-click on a cell shows Obsidian\'s own items for the table, and opens no cell', sections().includes('table') && sections().includes('table-sort') && !openCell(cm), { sections: sections(), open: openAt(cm) });
					check('Menu 1 the freeze items are in that same menu, after Obsidian\'s, with no Unfreeze on a table with no mark', freezeItems().join() === names.slice(0, 3).join() && sections().at(-1) === SECTION, { freeze: freezeItems(), sections: sections() });
					check('Menu 1 chose Freeze rows up to here', await choose(names[0]), items());
					sheds = tableNamed('Sheds');
					check('Menu 1 Freeze rows up to here freezes rows 1 to 3, up to the right-clicked cell', header(sheds).includes('%%freeze 3 0%%') && frozenRows(sheds).join() === '0,1,2', { header: header(sheds), rows: frozenRows(sheds) });
					check('Menu 1 the right-clicked cell is selected, over the whole table, with the keyboard in the note', at(cm) === '2,1' && selectsWhole(cm, sheds) && cm.hasFocus && !openCell(cm) && !shownMenu(), { at: at(cm), sel: sel(cm), focus: cm.hasFocus, menu: !!shownMenu() });
					const frozenText = cm.state.doc.toString();
					await press(cm, 'ArrowDown');
					check('Menu 1 the arrows move the cell from there, and change nothing', at(cm) === '3,1' && cm.state.doc.toString() === frozenText, at(cm));
					await press(cm, 'ArrowUp');
					await undo();
					sheds = tableNamed('Sheds');
					check('Menu 1 Undo takes it back, and the cell stays selected', cm.state.doc.toString() === original && frozenRows(sheds).length === 0 && at(cm) === '2,1', { at: at(cm), header: header(sheds) });

					// 2. An open cell, opened by Enter one cell to the right: a right-click in its text.
					await press(cm, 'ArrowRight');
					await press(cm, 'Enter');
					check('Menu 2 the third row\'s third cell is open', openAt(cm) === '2,2', openAt(cm));
					let fromMenu = null;
					const ref = app.workspace.on('editor-menu', (menu, editor, info) => {
						fromMenu = { cellEditor: editor !== info.editor, noteInfo: info.editor?.cm === cm, own: editor.cm === cellView(cm) };
					});
					await rightClick(cellEditor(cm));
					app.workspace.offref(ref);
					check('relies 21: a right-click in an open cell fires editor-menu with the cell\'s own editor, and the note\'s view as its info', fromMenu?.cellEditor && fromMenu.noteInfo && fromMenu.own, fromMenu);
					check('Menu 2 a right-click in an open cell shows the freeze items too, with the editor\'s items and Obsidian\'s own for the table', freezeItems().join() === names.slice(0, 3).join() && sections().includes('table') && sections().some((section) => section !== SECTION && !section.startsWith('table')), { freeze: freezeItems(), sections: sections() });
					check('Menu 2 chose Freeze columns up to here', await choose(names[1]), items());
					sheds = tableNamed('Sheds');
					check('Menu 2 the cell closes and stays selected, and its column and those to its left freeze', !openCell(cm) && at(cm) === '2,2' && header(sheds).includes('%%freeze 0 3%%') && sheds.el.classList.contains(`${FROZEN}-columns-3`), { open: openAt(cm), at: at(cm), header: header(sheds) });
					check('Menu 2 the keyboard is in the note after', cm.hasFocus && selectsWhole(cm, sheds), { focus: cm.hasFocus, sel: sel(cm) });
					await undo();
					check('Menu 2 Undo takes only that back', cm.state.doc.toString() === original, header(tableNamed('Sheds')));

					// 3. Another cell, with one open.
					await press(cm, 'Enter');
					check('Menu 3 the cell is open again', openAt(cm) === '2,2', openAt(cm));
					sheds = tableNamed('Sheds');
					await rightClick(rowsOf(sheds)[3].cells[0]);
					check('Menu 3 a right-click on another cell, with one open, offers the freeze items', freezeItems().join() === names.slice(0, 3).join(), { freeze: freezeItems(), sections: sections() });
					check('Menu 3 chose Freeze rows and columns up to here', await choose(names[2]), items());
					sheds = tableNamed('Sheds');
					check('Menu 3 it freezes up to the right-clicked cell, which is selected, and the open cell closes', header(sheds).includes('%%freeze 4 1%%') && frozenRows(sheds).join() === '0,1,2,3' && at(cm) === '3,0' && !openCell(cm) && cm.hasFocus, { header: header(sheds), at: at(cm), open: openAt(cm) });
					await undo();
					check('Menu 3 Undo takes it back', cm.state.doc.toString() === original, header(tableNamed('Sheds')));

					// 4. A frozen table offers Unfreeze too.
					await press(cm, 'Escape');
					await press(cm, 'Escape');
					let plants = await frozenTable('Plants');
					await rightClick(rowsOf(plants)[3].cells[2]);
					check('Menu 4 on a frozen table, Unfreeze table is offered too', freezeItems().join() === names.join(), freezeItems());
					check('Menu 4 chose Unfreeze table', await choose(names[3]), items());
					plants = tableNamed('Plants');
					check('Menu 4 Unfreeze table takes the mark out, and the right-clicked cell is selected', !header(plants).includes('%%freeze') && !plants.el.classList.contains(FROZEN) && at(cm) === '3,2', { header: header(plants), at: at(cm) });
					await undo();
					check('Menu 4 Undo puts the freeze back', cm.state.doc.toString() === original && tableNamed('Plants').el.classList.contains(FROZEN), header(tableNamed('Plants')));
					await press(cm, 'Escape');
					await press(cm, 'Escape');

					// 5. A text line, with a cell selected in a table below it, where the commands are offered.
					sheds = await frozenTable('Sheds', -200);
					await selectTable(cm, sheds);
					await press(cm, 'Enter');
					// Selecting a table taller than the pane scrolls to its end, so the lines above it come back first.
					cm.scrollDOM.scrollTop += sheds.el.getBoundingClientRect().top - pane().top - 184;
					await frames();
					await sleep(150);
					const textLine = Array.from(cm.contentDOM.querySelectorAll(':scope > .cm-line')).find((el) => {
						const r = el.getBoundingClientRect();
						return el.textContent.startsWith('Line ') && r.top > pane().top + 10 && r.bottom < pane().bottom - 10;
					});
					check('Menu 5 a text line is on screen, with a cell selected', textLine && at(cm) === '0,0', { line: !!textLine, at: at(cm) });
					if (textLine) await rightClick(textLine, textLine.getBoundingClientRect().left + 20);
					check('Menu 5 a right-click on a text line shows Obsidian\'s menu, with no freeze items', items().length > 0 && freezeItems().length === 0, { sections: sections(), freeze: freezeItems() });
					await closeMenu();

					// 6. A range dragged across cells keeps Obsidian's menu for the range.
					sheds = await frozenTable('Sheds');
					const first = rowsOf(sheds)[1].cells[1];
					await click(first);
					first.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 4, button: 0, view: window }));
					await sleep(300);
					sheds = tableNamed('Sheds');
					check('Menu 6 a fourth click selects every cell, as a range', sheds.el.classList.contains('has-selection'), sheds.el.className);
					await rightClick(rowsOf(sheds)[2].cells[2]);
					check('Menu 6 a right-click in a range shows Obsidian\'s menu for the range, with no freeze items', items().length > 0 && freezeItems().length === 0, { sections: sections(), freeze: freezeItems() });
					await closeMenu();
					await closeCell(cm, cm.state.doc.line(sheds.first - 1).from);

					// 7. The handles for dragging a row or a column have menus of their own, for that row or column.
					sheds = await frozenTable('Sheds');
					const handle = rowsOf(sheds)[2].cells[0].querySelector('.table-row-drag-handle');
					if (handle) {
						const { left, top, width, height } = handle.getBoundingClientRect();
						handle.dispatchEvent(new PointerEvent('contextmenu', { bubbles: true, cancelable: true, pointerType: 'mouse', button: 2, clientX: left + width / 2, clientY: top + height / 2, view: window }));
						await sleep(300);
					}
					check('Menu 7 a row\'s drag handle keeps Obsidian\'s menu for the row, with no freeze items', handle && items().length > 0 && freezeItems().length === 0, { handle: !!handle, sections: sections(), freeze: freezeItems() });
					await closeMenu();
					check('Menu: the note is as it was', cm.state.doc.toString() === original);
				} finally {
					await closeMenu();
					if (hadNative) config.nativeMenus = nativeBefore;
					else delete config.nativeMenus;
					app.updateUseNativeMenu();
					await restore(cm, original);
				}
			}

			const back = await frozenTable('Plants', 300);
			cm.scrollDOM.scrollTop = cm.scrollDOM.scrollHeight;
			await sleep(400);
			const gone = !back.el.isConnected;
			const returned = await frozenTable('Plants', 300);
			await frames();
			check('Frozen a table that leaves the editor\'s drawn range comes back pinned', gone && returned.el === back.el && Math.abs(topInPane(rowsOf(returned)[0])) <= 1, { gone, same: returned.el === back.el, top: topInPane(rowsOf(returned)[0]) });

			const leafView = app.workspace.getMostRecentLeaf().view;
			await leafView.setState({ ...leafView.getState(), mode: 'source', source: true }, { history: false });
			await sleep(400);
			check('Frozen Source mode leaves the table as text', cm.contentDOM.querySelectorAll(`.${FROZEN}`).length === 0);
			await leafView.setState({ ...leafView.getState(), mode: 'source', source: false }, { history: false });
			await sleep(400);
			const frozenAgain = await frozenTable('Plants');
			check('Frozen back in Live Preview, it\'s frozen again', frozenAgain.el.classList.contains(FROZEN) && frozenRows(frozenAgain).join() === '0,1', frozenAgain.el.className);
			await app.plugins.disablePlugin('selectable-tables');
			await sleep(400);
			const off = frozenAgain.el;
			check('Frozen turning the plugin off takes everything off', !off.classList.contains(FROZEN) && !off.querySelector(`.${ROW}`), off.className);
			await app.plugins.enablePlugin('selectable-tables');
			await sleep(800);
			const on = await frozenTable('Plants');
			check('Frozen turning it on again finds the table', on.el.classList.contains(FROZEN) && frozenRows(on).join() === '0,1', on.el.className);
			check('Frozen: the note is as it was', cm.state.doc.toString() === original);

			// --- A theme's own borders and colors. An invented theme in the manner of one that draws each cell's top
			// and start lines with separate borders, paints the table's body, and stripes the body's odd rows on the row.
			{
				const BODY = 'rgb(236, 238, 230)', STRIPE = 'rgba(255, 255, 255, 0.5)', COLUMN = 'rgba(0, 0, 255, 0.06)', OWN = 'selectable-tables-own-borders';
				const style = getComputedStyle;
				const layersOf = (cell) => style(cell).backgroundImage;
				const pageOf = (t) => style(t.el).getPropertyValue('--selectable-tables-page').trim();
				// What 0.2.0 painted frozen cells with, worked out on an element in the note.
				const primary = () => {
					const probe = document.body.appendChild(document.createElement('div'));
					probe.style.backgroundColor = 'var(--background-primary)';
					const color = style(probe).backgroundColor;
					probe.remove();
					return color;
				};
				const plainLook = await frozenTable('Plants');
				// Rows 10 and 11 are the body's 10th and 11th: even, then odd.
				const [even, odd] = [rowsOf(plainLook)[10].cells[0], rowsOf(plainLook)[11].cells[0]];
				check('Theme 1 in the default theme, frozen cells are the note\'s color with nothing over it, and the table draws its own borders', plainLook.el.classList.contains(OWN) && layersOf(even) === 'none' && layersOf(odd) === 'none' && style(even).backgroundColor === primary() && pageOf(plainLook) === primary(), { classes: plainLook.el.className, even: layersOf(even), odd: layersOf(odd), color: style(even).backgroundColor, page: pageOf(plainLook), primary: primary() });
				check('Theme 1 the first column\'s shadow over the strip beside it is the note\'s color too', style(even).boxShadow.startsWith(`${primary()} -16px`), style(even).boxShadow);
				const theme = document.createElement('style');
				theme.textContent = `
					body .markdown-rendered table { border-collapse: separate; border-spacing: 0; }
					body .markdown-rendered :is(th, td) { border: 0 solid var(--table-border-color); border-top-width: 1px; border-inline-start-width: 1px; }
					body .markdown-rendered table > tbody { background-color: ${BODY}; }
					body .markdown-rendered tbody > tr:nth-child(odd) { background-color: ${STRIPE}; }
					body .markdown-rendered tbody td:nth-child(even) { background-color: ${COLUMN}; }`;
				document.head.append(theme);
				app.workspace.trigger('css-change');
				await frames();
				const themed = await frozenTable('Plants');
				const [evenThemed, oddThemed] = [rowsOf(themed)[10].cells[0], rowsOf(themed)[11].cells[0]];
				check('Theme 2 a theme with separate borders keeps its own lines on frozen cells', !themed.el.classList.contains(OWN) && style(evenThemed).borderTopWidth === '1px' && style(evenThemed).borderLeftWidth === '1px' && style(rowsOf(themed)[0].cells[1]).borderLeftWidth === '1px', { classes: themed.el.className, top: style(evenThemed).borderTopWidth, left: style(evenThemed).borderLeftWidth });
				check('Theme 3 a frozen cell has the body\'s color behind it, and an odd row\'s stripe over that', layersOf(evenThemed).includes(BODY) && !layersOf(evenThemed).includes(STRIPE) && layersOf(oddThemed).indexOf(STRIPE) > -1 && layersOf(oddThemed).indexOf(STRIPE) < layersOf(oddThemed).indexOf(BODY), { even: layersOf(evenThemed), odd: layersOf(oddThemed) });
				check('Theme 3 the header, outside the body, doesn\'t take its color, and a frozen body row does', !layersOf(rowsOf(themed)[0].cells[2]).includes(BODY) && layersOf(rowsOf(themed)[1].cells[2]).includes(STRIPE), { header: layersOf(rowsOf(themed)[0].cells[2]), row: layersOf(rowsOf(themed)[1].cells[2]) });
				const [plainCell, stripedCell] = [layersOf(rowsOf(themed)[1].cells[2]), layersOf(rowsOf(themed)[1].cells[1])];
				check('Theme 3 an even column\'s own color lies over its row\'s, and an odd column has none', !plainCell.includes(COLUMN) && stripedCell.indexOf(COLUMN) > -1 && stripedCell.indexOf(COLUMN) < stripedCell.indexOf(STRIPE), { odd: plainCell, even: stripedCell });
				theme.remove();
				app.workspace.trigger('css-change');
				await frames();
				const back = await frozenTable('Plants');
				check('Theme 4 when the theme changes back, so do frozen tables', back.el.classList.contains(OWN) && layersOf(rowsOf(back)[11].cells[0]) === 'none' && style(rowsOf(back)[10].cells[0]).borderTopWidth === '0px', { classes: back.el.className, odd: layersOf(rowsOf(back)[11].cells[0]) });

				// Light and dark: Obsidian toggles the body's classes, then sends css-change.
				const scheme = app.vault.getConfig('theme');
				let changed = 0;
				const listening = app.workspace.on('css-change', () => changed++);
				const before = style(rowsOf(back)[0].cells[0]).backgroundColor;
				app.changeTheme(document.body.classList.contains('theme-dark') ? 'moonstone' : 'obsidian');
				await sleep(400);
				const flipped = await frozenTable('Plants');
				const after = style(rowsOf(flipped)[0].cells[0]).backgroundColor;
				check('relies 19: switching between light and dark sends css-change', changed > 0, changed);
				check('Theme 5 frozen cells follow light and dark', after !== before && after === primary(), { before, after, primary: primary() });
				app.workspace.offref(listening);
				app.changeTheme(scheme);
				await sleep(400);
				check('Theme: the note is as it was', cm.state.doc.toString() === original);
			}

			// --- A theme that centers tables with flex, as Baseline does with Table width on Auto (Center): its rule, on
			// the class that setting puts on the body, added after the plugin's styles. A control with one class more than
			// the plugin's rule puts plain centering back, as it was before `safe`, to show the check can see the fault.
			{
				const CENTER = 'table-width-fit-center';
				const centering = document.createElement('style');
				centering.textContent = `body.${CENTER} .markdown-source-view.mod-cm6 .cm-table-widget { display: flex; justify-content: center; }`;
				const control = document.createElement('style');
				control.textContent = `body.${CENTER} .markdown-source-view.mod-cm6 .cm-editor.selectable-tables .cm-table-widget.cm-table-widget { justify-content: center; }`;
				// Where a table sits in its box: from the box's start to the table's, and from the table's end to the box's.
				const placeIn = (t) => {
					const w = t.el, cs = getComputedStyle(w), wr = w.getBoundingClientRect(), tr = w.querySelector('table').getBoundingClientRect();
					const start = wr.left + w.clientLeft + parseFloat(cs.paddingLeft), end = wr.left + w.clientLeft + w.clientWidth - parseFloat(cs.paddingRight);
					return { before: tr.left - start, after: end - tr.right, left: tr.left, overflows: w.scrollWidth > w.clientWidth, display: cs.display, justify: cs.justifyContent };
				};
				// Scrolled to its end and back to its start, how far a row's first unfrozen cell sits under its frozen one.
				const underFrozen = async (t, row) => {
					t.el.scrollLeft = 100000;
					await frames();
					t.el.scrollLeft = 0;
					await frames();
					const cells = rowsOf(t)[row].cells;
					return cells[0].getBoundingClientRect().right - cells[1].getBoundingClientRect().left;
				};
				document.head.append(centering);
				document.body.classList.add(CENTER);
				app.workspace.trigger('css-change');
				await frames();
				try {
					const wide = await frozenTable('Plants');
					const at = placeIn(wide);
					const header = await underFrozen(wide, 0), body = await underFrozen(wide, 2);
					const bed = rowsOf(wide)[2].cells[1], bedBox = bed.getBoundingClientRect();
					const shown = document.elementFromPoint(bedBox.left + 3, bedBox.top + 3)?.closest('td, th') === bed;
					check('Center 1 with a theme centering tables with flex, a frozen table wider than its box starts at the box\'s edge', at.display === 'flex' && at.justify === 'safe center' && at.overflows && Math.abs(at.before) < 0.5, at);
					check('Center 1 scrolled right and back, Bed shows in full beside the frozen Name column', header <= 0.5 && body <= 0.5 && shown, { header, body, shown });
					document.head.append(control);
					await frames();
					const plainWide = placeIn(wide), hidden = await underFrozen(wide, 2);
					control.remove();
					await frames();
					check('Center 1 control: with plain centering, its start is out of reach and Bed sits under Name', plainWide.justify === 'center' && plainWide.before < -1 && hidden > 1, { ...plainWide, hidden });
					check('Center: the note is as it was', cm.state.doc.toString() === original);

					cm = await open('Cell moves');
					const small = await tableUnder(cm, 'Seed trays');
					const fits = placeIn(small);
					document.head.append(control);
					await frames();
					const plainSmall = placeIn(small);
					control.remove();
					await frames();
					check('Center 2 a table that fits stays centered, just where plain centering puts it', !fits.overflows && fits.justify === 'safe center' && fits.before > 20 && Math.abs(fits.before - fits.after) <= 1 && Math.abs(fits.left - plainSmall.left) < 0.01, { fits, plainSmall });
				} finally {
					control.remove();
					centering.remove();
					document.body.classList.remove(CENTER);
					app.workspace.trigger('css-change');
					await frames();
				}
				cm = await open('Frozen tables');
			}

			// --- A theme that rounds every cell, as Baseline does. A frozen cell is solid only inside its rounding, so rows
			// passing under a pinned row would show at its corners, unless the row lays what shows there at rest under
			// its cells. The rows are pinned by a real scroll and read back with capturePage, since page state reads
			// right even where the compositor draws rows wrong. Loud body rows, added once the table is read, make
			// anything showing through easy to count. A control takes the rows' shadow off, to show the check sees it.
			{
				const RADIUS = 8;
				const rounding = document.createElement('style');
				rounding.textContent = `
					body .markdown-rendered table { border-collapse: separate; border-spacing: 0; }
					body .markdown-rendered :is(th, td) { border: 1px solid var(--table-border-color); border-radius: ${RADIUS}px; }`;
				const loud = document.createElement('style');
				loud.textContent = `.markdown-rendered tbody tr:not(.${ROW}) > td { background: rgb(255, 0, 255) !important; }`;
				const control = document.createElement('style');
				control.textContent = `.markdown-source-view .cm-table-widget .${ROW} { box-shadow: none !important; }`;
				const contents = window.electron.remote.getCurrentWebContents();
				// Loud pixels as drawn, in a square the rounding's size at each corner of each header cell in the widget's view.
				const showing = async (t) => {
					const image = await contents.capturePage();
					const { width, height } = image.getSize();
					const scale = width / window.innerWidth, bitmap = image.toBitmap();
					const view = t.el.getBoundingClientRect();
					let count = 0;
					for (const cell of rowsOf(t)[0].cells) {
						const r = cell.getBoundingClientRect();
						if (r.left < view.left || r.right > view.right) continue;
						for (const [left, top] of [[r.left, r.top], [r.right - RADIUS, r.top], [r.left, r.bottom - RADIUS], [r.right - RADIUS, r.bottom - RADIUS]]) {
							for (let y = Math.round(top * scale); y < Math.round((top + RADIUS) * scale) && y < height; y++) {
								for (let x = Math.round(left * scale); x < Math.round((left + RADIUS) * scale) && x < width; x++) {
									// BGRA
									const i = (y * width + x) * 4;
									if (bitmap[i + 2] > 200 && bitmap[i + 1] < 80 && bitmap[i] > 200) count++;
								}
							}
						}
					}
					return count;
				};
				document.head.append(rounding);
				app.workspace.trigger('css-change');
				await frames();
				try {
					const tools = await frozenTable('Tools', -100);
					document.head.append(loud);
					await frames();
					const box = pane();
					await cdp.sendCommand('Input.synthesizeScrollGesture', { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2), xDistance: 0, yDistance: -400, speed: 1500, gestureSourceType: 'mouse', preventFling: true });
					await sleep(300);
					await frames(4);
					const header = rowsOf(tools)[0];
					const pinned = { top: topInPane(header), past: -topInPane(tools.el), radius: getComputedStyle(header.cells[2]).borderTopRightRadius };
					const leaks = await showing(tools);
					check('Corners 1 with a theme rounding every cell, rows scrolled under the pinned header don\'t show at its corners', Math.abs(pinned.top) <= 1 && pinned.past > 200 && pinned.radius === `${RADIUS}px` && leaks === 0, { ...pinned, leaks });
					document.head.append(control);
					await frames(4);
					const shown = await showing(tools);
					check('Corners 1 control: without the rows\' shadow, they do', shown > 0, shown);
				} finally {
					control.remove();
					loud.remove();
					rounding.remove();
					app.workspace.trigger('css-change');
					await frames();
				}
				check('Corners: the note is as it was', cm.state.doc.toString() === original);
			}

			// --- On a phone. Obsidian's own classes on the real editor; emulate-mobile gives a status bar of 59 px.
			const PHONE = ['is-mobile', 'is-phone', 'is-floating-nav', 'auto-full-screen', 'emulate-mobile'];
			const STATUS_BAR = 59;
			const reload = async () => {
				await app.plugins.disablePlugin('selectable-tables');
				await sleep(400);
				await app.plugins.enablePlugin('selectable-tables');
				await sleep(800);
			};
			// A phone shows only tabs marked mod-visible, which a desktop's aren't.
			const tabs = app.workspace.getMostRecentLeaf().containerEl.closest('.workspace-tabs');
			try {
				tabs.classList.add('mod-visible');
				document.body.classList.add(...PHONE);
				await sleep(500);
				// A key pressed with the pane hidden would land in the note's text.
				if (!pane().height) throw new Error('the pane is hidden, so the phone\'s layout can\'t be checked');
				const phone = await frozenTable('Plants', 500);
				const header = app.workspace.getMostRecentLeaf().view.containerEl.closest('.workspace-leaf-content').querySelector('.view-header');
				const rowTop = () => topInPane(rowsOf(phone)[0]);
				const headerBottom = () => header.getBoundingClientRect().bottom - pane().top;
				check('relies 17: on a phone a note runs under the floating header, from the top of the pane', getComputedStyle(header).position === 'fixed' && header.getBoundingClientRect().top >= pane().top && parseFloat(getComputedStyle(cm.scrollDOM).paddingTop) >= STATUS_BAR, { position: getComputedStyle(header).position, padding: getComputedStyle(cm.scrollDOM).paddingTop });
				check('Phone 1 with the header showing, rows pin just below it', Math.abs(rowTop() - (headerBottom() + 12)) <= 1, { row: rowTop(), header: headerBottom() });
				const held = rowTop();
				cm.scrollDOM.scrollTop += 300;
				await frames();
				check('Phone 1 they hold there as the note scrolls', Math.abs(rowTop() - held) <= 1, { held, row: rowTop() });
				document.body.classList.add('is-hidden-nav');
				await sleep(500);
				check('Phone 1 with the header hidden, rows pin below the status bar', Math.abs(rowTop() - STATUS_BAR) <= 1, rowTop());
				cm.scrollDOM.scrollTop += 300;
				await frames();
				check('Phone 1 they hold there as the note scrolls', Math.abs(rowTop() - STATUS_BAR) <= 1, rowTop());
				// The keyboard shrinks the pane, and the rows start their animation again then, still pinned.
				const running = rowsOf(phone)[0].getAnimations()[0];
				const fullHeight = pane().height;
				document.body.style.setProperty('--keyboard-height', '300px');
				await sleep(300);
				const shrunk = pane().height;
				const restarted = rowsOf(phone)[0].getAnimations()[0];
				cm.scrollDOM.scrollTop += 200;
				await frames();
				check('relies 18: on a phone the keyboard shrinks the pane by --keyboard-height', fullHeight - shrunk >= 250, { fullHeight, shrunk });
				check('Phone 1 a keyboard moving restarts the rows, and they stay pinned', restarted !== running && restarted?.animationName === 'selectable-tables-pin' && !document.querySelector('.selectable-tables-restarting') && Math.abs(rowTop() - STATUS_BAR) <= 1, { restarted: restarted !== running, name: restarted?.animationName, row: rowTop() });
				document.body.style.removeProperty('--keyboard-height');
				await sleep(300);
				const band = getComputedStyle(rowsOf(phone)[0].cells[1], '::before');
				check('Phone 2 the band above them is filled, and takes no presses', band.height === `${STATUS_BAR}px` && band.pointerEvents === 'none' && band.backgroundColor !== 'rgba(0, 0, 0, 0)', { height: band.height, events: band.pointerEvents, color: band.backgroundColor });
				cm.scrollDOM.scrollTop = 0;
				await frames();
				const arriving = await frozenTable('Plants', -120);
				const padded = rowsOf(arriving)[0].cells[1].getBoundingClientRect().top - arriving.el.getBoundingClientRect().top;
				check('Phone 2 with the table not yet pinned, the table\'s box clips the band, so it can\'t cover the text above', padded < STATUS_BAR && getComputedStyle(arriving.el).overflowY === 'hidden' && getComputedStyle(arriving.el).contain.includes('paint'), { padded, overflow: getComputedStyle(arriving.el).overflowY, contain: getComputedStyle(arriving.el).contain });

				const held2 = await frozenTable('Plants', 700);
				await selectTable(cm, held2);
				await press(cm, 'Enter');
				await keys(cm, held2, ...repeat('ArrowDown', 20), 'ArrowRight', 'ArrowRight');
				await placeBelow(held2, selectedCell());
				const climbing = [];
				for (let i = 0; i < 4; i++) {
					await press(cm, 'ArrowUp');
					climbing.push(inView(selectedCell()));
				}
				check('Phone 3 a selected cell moving ↑ stays clear of rows pinned below the status bar', at(cm) === '16,2' && climbing.every(Boolean), { at: at(cm), climbing });
				await keys(cm, held2, ...repeat('ArrowUp', 16));
				await sleep(200);
				check('Phone 3 ↑ on the top row takes the table back to where rows pin', at(cm) === '0,2' && Math.abs(topInPane(held2.el) - STATUS_BAR) <= 1, { at: at(cm), top: topInPane(held2.el) });
				await press(cm, 'Escape');
				await press(cm, 'Escape');
			} finally {
				document.body.classList.remove(...PHONE, 'is-hidden-nav');
				tabs.classList.remove('mod-visible');
				await sleep(300);
				await restore(cm, original);
			}
			const notPhone = await frozenTable('Plants', 300);
			check('Phone off a phone, rows pin at the pane\'s top', Math.abs(topInPane(rowsOf(notPhone)[0])) <= 1, topInPane(rowsOf(notPhone)[0]));
			const desktopRunning = rowsOf(notPhone)[0].getAnimations()[0];
			const container = document.querySelector('.app-container');
			container.style.maxHeight = 'calc(100vh - 300px)';
			await sleep(300);
			const desktopAfter = rowsOf(notPhone)[0].getAnimations()[0];
			container.style.removeProperty('max-height');
			await sleep(300);
			check('Phone off a phone, a shorter pane doesn\'t restart the rows', desktopAfter === desktopRunning, { same: desktopAfter === desktopRunning });

			// --- A device that can't pin rows
			const supports = CSS.supports;
			try {
				CSS.supports = (...args) => (String(args[0]).includes('animation-timeline') ? false : supports.apply(CSS, args));
				await reload();
				const scrolled = await frozenTable('Plants', 300);
				check('No pinning: nothing is marked, so columns don\'t pin without rows', !scrolled.el.classList.contains(FROZEN) && frozenRows(scrolled).length === 0 && getComputedStyle(rowsOf(scrolled)[1].cells[0]).position === 'relative' && !scrolled.el.querySelector('.selectable-tables-tint-cover'), scrolled.el.className);
				check('No pinning: the table scrolls as usual, with its usual borders', topInPane(rowsOf(scrolled)[0]) < -100 && getComputedStyle(scrolled.el.querySelector('table')).borderCollapse === 'collapse', { row: topInPane(rowsOf(scrolled)[0]) });
				check('No pinning: the mark still doesn\'t show', rowsOf(scrolled)[0].cells[0].textContent.trim() === 'Name', rowsOf(scrolled)[0].cells[0].textContent);
				const squeezed = await squeeze(scrolled);
				check('No pinning: the mark\'s cell is still marked, and one line in a squeezed column', squeezed && markCells(scrolled) === '0' && linesIn(rowsOf(scrolled)[0].cells[0]) === 1, { squeezed, marked: markCells(scrolled), lines: linesIn(rowsOf(scrolled)[0].cells[0]) });
				await unsqueeze(scrolled);
				await selectTable(cm, scrolled);
				await press(cm, 'Enter');
				await keys(cm, scrolled, 'ArrowDown', 'ArrowRight');
				check('No pinning: the table\'s keys still work', at(cm) === '1,1', at(cm));
				await press(cm, 'Escape');
				await press(cm, 'Escape');
			} finally {
				CSS.supports = supports;
				await reload();
				await restore(cm, original);
			}
			const pinsAgain = await frozenTable('Plants');
			check('No pinning: on a device that can, it freezes', pinsAgain.el.classList.contains(FROZEN) && frozenRows(pinsAgain).join() === '0,1', pinsAgain.el.className);
			check('Phone: the note is as it was', cm.state.doc.toString() === original);
		}
		}

		// --- Own table: the plugin draws Live Preview tables itself. Each check that compares against Obsidian's own table
		// leaves the note's tables to Obsidian for a moment (`use(false)`, as when the plugin can't draw them). Run
		// alone with window.__checkOwnOnly = true, and its cells' section alone with window.__checkCellsOnly = true too;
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
		// freezing tables by default. With window.__checkEarlierOnly
		// instead of __checkCellsOnly, only the sections before the cells'. With
		// window.__checkFallbackOnly instead, only the last section: Obsidian's own tables where the plugin's doesn't draw.
		// The note texts are put back as they were, and so is the plugin's table.
		const preview = app.plugins.plugins['selectable-tables']?.debug;
		if (preview) {
			// Every section but the clicks' has a click open a cell, through the plugin's own switch, which users no longer see
			// (BMT-137): they test a click opening a cell, as it did before STA-112. It's put back as it was at the end.
			const clicksWere = preview.clickSelects();
			preview.setClickSelects(false);
			const frames = async (n = 2) => {
				for (let i = 0; i < n; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
			};
			const crashed = (view) => view.plugins.filter((plugin) => !plugin.spec).length;
			const spansOf = (list) => (list ?? []).map(({ from, to }) => `${from}-${to}`).join(' ');
			const models = (view) => preview.models(view);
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

				// The large table: rows land right and columns hold, at its top, its middle and its end.
				let view = await open('Table 2000 by 12');
				let [big] = models(view);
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
				await open('Blank');

				// A press on a cell selects the whole table, tinted, with no caret; typing over it does nothing.
				view = await open('Table 50 by 8');
				const original = view.state.doc.toString();
				let [table] = models(view);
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

				// A link in a cell opens its note, and the table stays as it is.
				view = await open('Markdown in cells');
				[table] = models(view);
				const link = firstBox(table).querySelector('a.internal-link');
				link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, view: window }));
				await sleep(500);
				check('Own 5: a link in a cell opens its note', app.workspace.getActiveFile()?.basename === 'Watering schedule', app.workspace.getActiveFile()?.basename);

				// Edits from anywhere: seeded random edits, undo and redo, each checked against the text.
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

				// Whole rows added and taken out in the middle of the rows drawn, in the large table, then undone.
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

				// Select All then Delete, and Undo: the tables go and come back, and nothing crashes.
				view = await open('Markdown in cells');
				const cellsText = view.state.doc.toString();
				view.dispatch({ changes: { from: 0, to: view.state.doc.length }, userEvent: 'delete' });
				await frames(3);
				const emptied = { tables: models(view).length, crashed: crashed(view), text: view.state.doc.length };
				app.workspace.activeEditor.editor.undo();
				await sleep(400);
				check('Own 6: deleting the whole note takes its tables, and Undo brings them back, with nothing crashed', emptied.tables === 0 && emptied.text === 0 && !emptied.crashed && view.state.doc.toString() === cellsText && models(view).length === 3 && keptRight(view) && !crashed(view), { emptied, after: models(view).length });
				await restore(view, cellsText);

				// A second pane edits in Source mode: this pane's table follows as it types.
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

				// A narrower pane refits the columns, and a wider one brings them back: two more panes beside this one.
				view = await open('Markdown in cells');
				const widths = () => models(view).map((model) => firstBox(model)?.querySelector('table')?.style.width).join(' ');
				const wide = widths();
				const panes = [app.workspace.getLeaf('split', 'vertical'), app.workspace.getLeaf('split', 'vertical')];
				await sleep(800);
				const narrow = widths();
				for (const pane of panes) pane.detach();
				await sleep(800);
				check('Own 8: a narrower pane refits the columns, and a wider one brings them back', narrow !== wide && widths() === wide, { wide, narrow, back: widths() });

				// A freeze mark draws nothing, and its header cell takes the class that keeps it one line.
				view = await open('Frozen tables');
				[table] = models(view);
				view.dispatch({ effects: view.constructor.scrollIntoView(table.from, { y: 'start' }) });
				await sleep(400);
				[table] = models(view);
				const head = firstBox(table).querySelector('thead tr');
				const body = firstBox(table).querySelector('tbody tr:not(.selectable-tables-spacer)');
				check('Own 9: a frozen table draws unfrozen, its marked header cell keeps the mark\'s class, and the header row is no taller than a body row', !firstBox(table).classList.contains('selectable-tables-frozen') && head.querySelector('.selectable-tables-mark-cell') && !head.innerText.includes('%%') && head.getBoundingClientRect().height <= body.getBoundingClientRect().height + 1, { head: head.getBoundingClientRect().height, body: body.getBoundingClientRect().height });

				// Part B: a table of more than 100 rows is drawn as a block per 100 rows, in one box around them.
				view = await open('Table 2000 by 12');
				[big] = models(view);
				const lineOfRow = (row) => view.state.doc.lineAt(big.from).number + 2 + row;
				const toRow = async (row, y = 'center') => {
					view.dispatch({ effects: view.constructor.scrollIntoView(view.state.doc.line(lineOfRow(row)).from, { y }) });
					await sleep(600);
					await frames(3);
					[big] = models(view);
				};
				const drawnRow = (row) => big.drawnRows().find((entry) => entry.row === row && entry.tr.isConnected)?.tr;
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

				// Sideways, on a computer (STA-79): no box scrolls the table. A scrollbar of the plugin's own, in the note's
				// scroller, moves every block's table by a transform, and a sideways swipe over the table is passed on to it.
				view = await open('Table 2000 by 12');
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

				// A press on the box beside the large table selects it whole, and a key typed then starts a paragraph below it.
				view = await open('Table 2000 by 12');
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
					const whole = (view, model) => {
						const { from, to } = view.state.selection.main;
						return view.state.selection.ranges.length === 1 && from === model.from && to === model.to;
					};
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

					// ↑ and ↓ stop on a table with a tap, and pass it held.
					view = await open('Cell moves');
					const cellsText = view.state.doc.toString();
					let seed = models(view)[0];
					const aboveSeed = view.state.doc.lineAt(seed.from).number - 1;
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

					// The caret keeps its place across a table it stopped on.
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

					// A held ↓ and ↑ pass every table in Long note, and never select one.
					view = await open('Long note');
					await caretOnLine(view, 1);
					let selectedOnce = false;
					let presses = 0;
					const heldStart = performance.now();
					while (sel(view).line < view.state.doc.lines && presses < 2000) {
						await press(view, 'ArrowDown', { repeat: true });
						presses++;
						// Over 10 minutes with no result, so the runner is told it's still going.
						if (presses % 50 === 0) progress(`Own 35: holding ↓, ${presses} presses`);
						if (sel(view).anchor !== sel(view).head) selectedOnce = true;
					}
					const downMs = performance.now() - heldStart;
					let upSelected = false;
					let upPresses = 0;
					while (sel(view).line > 1 && upPresses < 2000) {
						await press(view, 'ArrowUp', { repeat: true });
						upPresses++;
						if (upPresses % 50 === 0) progress(`Own 35: holding ↑, ${upPresses} presses`);
						if (sel(view).anchor !== sel(view).head) upSelected = true;
					}
					check('Own 35: a held ↓ and ↑ go through Long note past every table without selecting one', !selectedOnce && !upSelected && sel(view).line === 1 && steadyOk(steady(view)), { presses, upPresses, selectedOnce, upSelected, downMs: Math.round(downMs) });

					// Selecting a 2,000-row table from above doesn't move the note, and ↓ passes all its rows.
					view = await open('Table 2000 by 12');
					const bigText = view.state.doc.toString();
					let big = models(view).find((model) => model.count > 1000);
					const aboveBig = view.state.doc.lineAt(big.from).number - 1;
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

					// Cells: Enter selects one, the arrows, Tab and Shift+Tab move it, and nothing opens or changes.
					view = await open('Cell moves');
					seed = models(view)[0];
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

					// A held ↓ through the 2,000-row table: the cell moves a row at a time across the seams, and stays in view.
					view = await open('Table 2000 by 12');
					big = models(view).find((model) => model.count > 1000);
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
					const sideBox = (model) => (model.boxes[0].parentElement.classList.contains('selectable-tables-blocks') ? model.boxes[0].parentElement : model.boxes[0]);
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
					view = await open('Cell moves');
					let find = await findIn();
					await search(find, 'Frost');
					const wide = models(view).find((model) => model.from > view.state.doc.toString().indexOf('## Wide table'));
					const findHighlight = () => Array.from(view.contentDOM.querySelectorAll('.selectable-tables-own span.obsidian-search-match-highlight')).filter((span) => span.isConnected);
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

					// Find in the 2,000-row table: row 1,500's match is drawn, highlighted and on screen at once.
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
						t0 = performance.now();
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

					// A Search pane result in a table flashes in its cell and selects that cell.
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

					// 60 seeded random steps: keys, cell moves, Find, edits elsewhere, Undo and Redo, on the 2,000-row table.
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
				}
				}
				// window.__checkEarlierOnly, with __checkOwnOnly, runs only the sections before the cells'.
				if (window.__checkEarlierOnly) break ownSections;

				if (!window.__checkFrozenCellsOnly && !window.__checkEditsOnly && !window.__checkDragsOnly && !window.__checkShadesOnly && !window.__checkRangesOnly && !window.__checkCellDragsOnly && !window.__checkCellEditsOnly && !window.__checkFormattingOnly && !window.__checkClicksOnly && !window.__checkRangeMenusOnly && !window.__checkTypingOnly && !window.__checkLinksOnly && !window.__checkDefaultFreezeOnly) {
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
					const whole = (view, model) => view.state.selection.ranges.length === 1 && view.state.selection.main.from === model.from && view.state.selection.main.to === model.to;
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

					// A press right after a word opens its cell, in Obsidian's own editor, with the caret there.
					view = await open('Markdown in cells');
					const mdText = view.state.doc.toString();
					const colWidths = (model) => Array.from(firstBox(model).querySelectorAll('col')).map((col) => col.style.width).join();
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
					const cellsText = view.state.doc.toString();
					const seed = models(view)[0];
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
					const belowSeed = view.state.doc.lineAt(models(view)[0].to).number + 1;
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
						view = await open('Cell moves');
					}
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
					editor.replaceRange('X', { line: tomatoLine().number - 1, ch: 4 });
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
					editor.replaceRange('z', { line: view.state.doc.lineAt(seed.from).number - 5, ch: 0 });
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

					// With a cell open, scroll 20,000 px away and type: the letter goes in the cell, and the note comes back to it.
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

					// Switching notes, or turning the switch off, closes the cell, and nothing typed is lost.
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
					const plainAnswer = editor.inTableCell === true;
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
								view.dispatch({ changes: { from: line.to, insert: ' e' }, annotations: remote.of(true) });
								await settle();
							}
							await frames(2);
							const s = cellSteady(view);
							fuzzLog.push(what);
							if (!cellSteadyOk(s)) cellsBad = { run, step, what, steady: s, texts: oc(view)?.texts(), last: fuzzLog.slice(-8) };
						}
						await key('Escape');
						await key('Escape');
						await restore(view, text);
					}
					check('Own 64: after each of 3 × 200 seeded random steps in open cells, nothing crashed, the drawing matches the text, and the open cell holds its note text', !cellsBad, cellsBad);
					view = await open('Watering schedule');
					await sleep(300);
					for (const name of touched) {
						const file = app.vault.getAbstractFileByPath(`${name}.md`);
						if ((await app.vault.read(file)) !== onDiskBefore[name]) await app.vault.modify(file, onDiskBefore[name]);
					}
					preview.use(false);
					await sleep(300);
				}

				if ((!window.__checkCellsOnly || window.__checkFrozenCellsOnly) && !window.__checkEditsOnly && !window.__checkClicksOnly) {
					// --- Cells of the plugin's frozen tables (STA-92): selecting, opening and freezing cells where frozen rows and
					// columns pin, on a computer. Real keys and presses through the window's debugger. Run alone with
					// window.__checkOwnOnly, __checkCellsOnly and __checkFrozenCellsOnly all true.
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
					// Every key that moves a cell, in Plants, Tools and the 2,000-row table, scrolled down and sideways: the cell is
					// never under what's pinned. A cell of a long table that isn't drawn yet is drawn before the frame is painted.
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
					check('Own 67: Sheds freezes 2 by 2 from Shed 1\'s Bed', view.state.doc.lineAt(sheds2.from).text.includes('%%freeze 2 2%%') && sheds2.pins.room.rows === 2 && sheds2.pins.room.columns === 2, { header: view.state.doc.lineAt(sheds2.from).text.slice(0, 30), room: sheds2.pins.room });
					await corner(sheds2, 1, 'Sheds', 4);
					await restore(view, frozenText);
					plants = named(view, 'Plants');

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

					// The freeze commands from a selected cell and an open one, Undo and Redo: the note's text as with the switch
					// off, Undo taking back the freeze alone, and the cell selected and in view after each.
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
					// The mark on Plants' header line, two lines below its heading.
					const marks = (texts) => texts.map((text) => (text.slice(text.indexOf('## Plants')).split('\n')[2].match(/%%freeze \d+ \d+%%/) ?? ['none'])[0]);
					check('Own 69: Undo takes back the freeze alone, and Redo puts it back', marks(on.texts).join() === '%%freeze 4 2%%,%%freeze 2 1%%,%%freeze 4 2%%,%%freeze 2 1%%,none,%%freeze 2 1%%', marks(on.texts));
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
						check('Own 70: Freeze columns up to here freezes up to the right-clicked cell, which is selected', chose && view.state.doc.lineAt(sheds.from).text.includes('%%freeze 0 2%%') && sheds.cell?.row === 2 && sheds.cell?.column === 1, { header: view.state.doc.lineAt(sheds.from).text.slice(0, 30), cell: sheds.cell });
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
						await pointAt(middle(sheds.cellElement({ row: 3, column: 2 }), 10));
						const inside = oc(view);
						if (inside) await pointAt(middle(inside.view.contentDOM), 'right');
						const menuTwo = freezeItems();
						const choseTwo = await choose('Unfreeze table');
						await frames(3);
						sheds = named(view, 'Sheds');
						check('Own 70: a right-click inside an open cell shows the freeze items, Unfreeze too, and Unfreeze closes the cell and takes the mark out', !!inside && menuTwo.length === 4 && menuTwo[3] === 'Unfreeze table' && choseTwo && !view.state.doc.lineAt(sheds.from).text.includes('%%freeze') && !oc(view) && sheds.cell?.row === 3, { menuTwo, open: !!oc(view), header: view.state.doc.lineAt(sheds.from).text.slice(0, 30) });
						await closeMenu();
					} finally {
						if (hadNative) config.nativeMenus = nativeBefore;
						else delete config.nativeMenus;
						app.updateUseNativeMenu();
					}
					await leave();
					await restore(view, frozenText);

					// The 2,000-row table, in blocks of 100: deep down, a press on the pinned header opens the cell where it's pinned
					// (STA-93), its real row carried down with the note while it's open; what's typed shows in the pinned header's
					// copies; a selected header cell's outline shows on the copy at every seam.
					view = await open('Frozen table 2000 by 12');
					await sleep(800);
					const bigText = view.state.doc.toString();
					const big = models(view)[0];
					await toRow(view, big, 520);
					const crossing = () => big.boxes.find((box) => {
						const r = box.isConnected && box.getBoundingClientRect();
						return r && r.top <= pinOf(view) && r.bottom > pinOf(view);
					});
					const copyCell = (column) => crossing()?.querySelector('.selectable-tables-copy-table table')?.rows[0]?.cells[column];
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
					// Shift+Enter grows the open header a line: Row 1's copies stay right under it, in every block, and the rows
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
					const rowOnes = big.boxes.filter((box) => box.isConnected).map((box) => box.querySelector('.selectable-tables-copy-table table')).filter(Boolean).map((table) => table.rows[1].getBoundingClientRect().top - table.rows[0].getBoundingClientRect().top);
					const crossingOne = crossing()?.querySelector('.selectable-tables-copy-table table')?.rows[1]?.getBoundingClientRect();
					check('Own 82: Shift+Enter in the open header deep down grows it, Row 1\'s copies stay right under it in every block, and the rows passing under don\'t move', !!grownHead && grownHead.height > tallBefore + 5 && !!crossingOne && Math.abs(crossingOne.top - grownHead.bottom) <= 1 && rowOnes.length > 0 && rowOnes.every((gap) => Math.abs(gap - grownHead.height) <= 1) && !!watched?.isConnected && Math.abs(watched.getBoundingClientRect().top - watchedTop) <= 1 && deep.view.state.doc.toString().endsWith('q\nw'), { tall: [tallBefore, grownHead?.height], rowOne: crossingOne?.top, bottom: grownHead?.bottom, rowOnes, watched: [watchedTop, watched?.getBoundingClientRect().top], text: deep.view.state.doc.toString() });
					// Scrolled on with real gestures, past three seams: the open cell stays pinned and drawn, Row 1 right under it.
					const seamsOpen = [];
					for (let i = 0; i < 3; i++) {
						const r = paneOf(view);
						await cdp.sendCommand('Input.synthesizeScrollGesture', { x: Math.round(view.scrollDOM.getBoundingClientRect().left + 300), y: Math.round((r.top + r.bottom) / 2), xDistance: 0, yDistance: -5400, speed: 6000, gestureSourceType: 'mouse', preventFling: true });
						await sleep(200);
						await frames(3);
						const head = deepHead()?.getBoundingClientRect();
						const one = crossing()?.querySelector('.selectable-tables-copy-table table')?.rows[1]?.getBoundingClientRect();
						seamsOpen.push({ top: head && Math.round((head.top - pinOf(view)) * 100) / 100, under: head && one ? Math.round((one.top - head.bottom) * 100) / 100 : null, shows: shows(deep.view.contentDOM), ink: await inked(deep.view.contentDOM) });
					}
					check('Own 83: scrolled on past three seams with real gestures, the open header stays pinned and drawn, with Row 1 right under it', seamsOpen.every((s) => Math.abs(s.top) <= 1 && s.under !== null && Math.abs(s.under) <= 1 && s.shows && s.ink > 20), seamsOpen);
					// Near the table's end the open header still pins, Row 1's copy under it; past it, both leave with the table's
					// last row; and the header comes back pinned.
					await toRow(view, big, 1990);
					const lastBox = big.boxes[big.boxes.length - 1];
					const lastTable = () => lastBox.querySelector(':scope > .table-wrapper > table');
					const ends = [];
					for (const past of [150, -60]) {
						view.scrollDOM.scrollTop += lastTable().getBoundingClientRect().bottom - (paneOf(view).top + past);
						await sleep(300);
						await frames(3);
						const head = deepHead()?.getBoundingClientRect();
						const one = lastBox.querySelector('.selectable-tables-copy-table table')?.rows[1]?.getBoundingClientRect();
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
					const rowOneTop = crossing()?.querySelector('.selectable-tables-copy-table table')?.rows[1]?.cells[2]?.getBoundingClientRect().top;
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
					check('Own 71: the 2,000-row table freezes 2 by 2 from Row 1\'s Column 1', view.state.doc.lineAt(big.from).text.includes('%%freeze 2 2%%'), { header: view.state.doc.lineAt(big.from).text.slice(0, 30) });
					await toRow(view, big, 520);
					big.slideToStart();
					await sleep(150);
					big.slideBy(200);
					await sleep(300);
					await frames(3);
					const bigSlid = big.sideways().scroll;
					const deepCorner = crossing()?.querySelector('.selectable-tables-corner table')?.rows[0]?.cells[1];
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

					// 60 seeded random steps on both tables: keys, presses on real cells, pinned copies and the strip, the freeze
					// commands, Undo and Redo, typing, scrolling and swipes. After each, nothing crashed and the drawing, the copies
					// and the strip included, matches the text.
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
								const cells = box ? Array.from(box.querySelectorAll(sel)).filter((el) => shows(el)) : [];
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
					}

					// --- Where the plugin's frozen table still differed from Obsidian's frozen table (STA-106), each case run with
					// the switch off first, as the bar, then on. Run alone with window.__checkOwnOnly, __checkCellsOnly,
					// __checkFrozenCellsOnly and __checkCornersOnly all true.
					{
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
						const headerLine = (v) => v.state.doc.lineAt(v.state.doc.toString().indexOf('| %%freeze')).number;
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

						// 1. ←, →, Tab and ↑ to a pinned cell of the 2,000-row table, scrolled one and three screens past its end: the
						// note comes back up to show it where Obsidian's table draws it, at the table's end, or for ↑ at its top.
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
									const shown = Array.from(v.contentDOM.querySelectorAll('.selectable-tables-cell')).find((el) => shows(el));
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

						// 2. A press where pinned cells meet, under Baseline, whose header cells are rounded: in a corner's gap it opens
						// the header cell sliding under it, as Obsidian's table does, and the note stays; a press on a frozen column's
						// cell under the header still opens it.
						const themeBefore = app.customCss.theme;
						// A theme loads in its own time, and one set right after another may not stick: each is set till it reads back.
						const useTheme = async (name) => {
							for (let i = 0; i < 10; i++) {
								if (app.customCss.theme !== name) app.customCss.setTheme(name);
								await sleep(i ? 600 : 1500);
								if (app.customCss.theme === name) break;
							}
						};
						await useTheme('Baseline');
						const corners = await both(async (on) => {
							const v = await open('Frozen tables');
							await sleep(400);
							const doc = v.state.doc.toString();
							const line = v.state.doc.lineAt(doc.indexOf('| %%freeze 1 2%%', doc.indexOf('## Tools'))).number;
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

						// 3. A right-click on a link in a cell: one menu, its items and their order as with the switch off. Obsidian
						// draws its own menus for the check.
						const config = app.vault.config;
						const hadNative = Object.hasOwn(config, 'nativeMenus');
						const nativeBefore = config.nativeMenus;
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
								const links = (text, first) => Array.from(v.contentDOM.querySelectorAll('a')).filter((a) => {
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
								const headerAt = f.state.doc.lineAt(f.state.doc.toString().indexOf('| %%freeze 2 1%%')).number;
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
						// table adds them as a section of their own at the menu's end (Own 70), after the same items as Obsidian's.
						const FREEZE_SECTION = ', -, Freeze rows up to here [selectable-tables-freeze], Freeze columns up to here [selectable-tables-freeze], Freeze rows and columns up to here [selectable-tables-freeze], Unfreeze table [selectable-tables-freeze]';
						const menuMatches = ['web link', 'note link', 'note link where it\'s pinned', 'header cell, another open'].every((what) => linkMenus.own[what]?.menus === 1 && linkMenus.off[what]?.menus === 1 && linkMenus.own[what].items === linkMenus.off[what].items + FREEZE_SECTION);
						check('Own 89: a right-click on a web link, a link to a note, a link in a pinned copy deep down, and a header cell while another is open shows one menu with the same items, in the same order, as with the switch off, then the freeze items in their own section', menuMatches, linkMenus);

						// 4. A row put in under the header and taken out again, as Sync writes the file and as a second pane edits the
						// note, while a cell of Row 1, pinned, is open: the cell stays open in Row 1 with its caret, typing goes there,
						// and what pins follows the text, deep down too. With the switch off, Obsidian's table closes the cell.
						const bigFile = app.vault.getAbstractFileByPath('Frozen table 2000 by 12.md');
						const bigOnDisk = await app.vault.read(bigFile);
						const columnsOf = bigOnDisk.split('\n').find((l) => l.startsWith('| %%freeze')).split('|').length - 2;
						const newRow = `| New row | ${Array(columnsOf - 1).fill('x').join(' | ')} |`;
						const syncs = {};
						// The note is set up and put back through its editor: a file written while the editor holds other text can be
						// saved over by the editor.
						const setText = async (v, text) => {
							await restore(v, text);
							for (let i = 0; i < 20 && (await app.vault.read(bigFile)) !== text; i++) await sleep(200);
						};
						const threeRows = bigOnDisk.replace('%%freeze 2 1%%', '%%freeze 3 1%%');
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
								for (const box of model?.boxes ?? []) {
									const r = box.isConnected ? box.getBoundingClientRect() : null;
									if (!r || r.top > pane || r.bottom <= pane) continue;
									for (const tr of box.querySelectorAll('.selectable-tables-rail .selectable-tables-copy-table tr')) {
										const first = tr.cells[0]?.textContent.trim();
										if (first) (tr.classList.contains('selectable-tables-hidden-copy') ? hidden : copies).push(first);
									}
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

						// 5. 20 switches between light and dark, and a theme and back, with a frozen column's cell open and the table
						// moved sideways: in no frame does the open cell move sideways or what pins go. Sampled after layout, before
						// each frame is painted.
						const darkBefore = document.body.classList.contains('theme-dark');
						const looks = { frames: 0, moved: 0, unpinned: 0 };
						{
							const v = await open('Frozen tables');
							await sleep(400);
							const doc = v.state.doc.toString();
							const line = v.state.doc.lineAt(doc.indexOf('| %%freeze 1 2%%', doc.indexOf('## Tools'))).number;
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
					// keys and presses through the window's debugger. Run alone with window.__checkOwnOnly, __checkCellsOnly and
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
					// The menu shown now, its Row and Column submenus' items too, read by hovering them.
					const readMenu = async () => {
						const top = menusShown()[0];
						const read = { top: titlesOf(top) };
						for (const title of ['Row', 'Column']) {
							const item = itemIn(top, title);
							if (!item) continue;
							await hover(middle(item, 10));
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
							await hover(middle(parent, 10));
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
						const offMenus = await menusFor(false);
						const onMenus = await menusFor(true);
						const tableTop = ['Row', 'Column', 'Sort by column (A to Z)', 'Sort by column (Z to A)', 'Freeze rows up to here', 'Freeze columns up to here', 'Freeze rows and columns up to here'];
						check('Own 74: a right-click on a cell that isn\'t open shows Row, Column, the two sorts, as Obsidian\'s own table does, then the freeze items', onMenus.closed.top.join() === tableTop.join() && offMenus.closed.top.join() === tableTop.slice(0, 4).join(), { on: onMenus.closed.top, off: offMenus.closed.top });
						check('Own 74: the right-clicked cell is selected as its menu shows', onMenus.selected?.row === 2 && onMenus.selected?.column === 0, onMenus.selected);
						check('Own 74: its Row and Column submenus hold Obsidian\'s items, worded and ordered as in Obsidian\'s', JSON.stringify([onMenus.closed.Row, onMenus.closed.Column]) === JSON.stringify([offMenus.closed.Row, offMenus.closed.Column]) && onMenus.closed.Row?.length === 6 && onMenus.closed.Column?.length === 8, { on: [onMenus.closed.Row, onMenus.closed.Column], off: [offMenus.closed.Row, offMenus.closed.Column] });
						// Obsidian's open cell puts the freeze items, from editor-menu, before its own table items; the plugin's cell puts
						// the table items first, then the freeze items, as on a cell that isn't open.
						const textItems = (titles) => titles.filter((title) => !tableTop.includes(title));
						const tableItemsOf = (titles) => titles.filter((title) => ['Row', 'Column', 'Sort by column (A to Z)', 'Sort by column (Z to A)'].includes(title));
						check('Own 74: over an open cell\'s text, the same text items come first as in Obsidian\'s open cell, then the table items and the freeze items', textItems(onMenus.open.top).length > 0 && textItems(onMenus.open.top).join() === textItems(offMenus.open.top).join() && onMenus.open.top.slice(onMenus.open.top.indexOf('Row')).join() === tableTop.join() && tableItemsOf(offMenus.open.top).join() === tableItemsOf(tableTop).join() && JSON.stringify(onMenus.open.Row) === JSON.stringify(offMenus.open.Row), { on: onMenus.open.top, off: offMenus.open.top, rows: [onMenus.open.Row, offMenus.open.Row] });

						// The empty space below a short cell's text in a tall row, open.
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

						// Every item, from an open cell in Seeds, against Obsidian's own: the note's text, and Undo and Redo.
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

						// The hand-spaced table: tidied on its first edit, as Obsidian's own table leaves it.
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

						// Frozen tables: the mark stays in the header, so the table stays frozen as before.
						view = await open('Frozen tables');
						await sleep(400);
						const frozenText = view.state.doc.toString();
						const headerOf = () => view.state.doc.lineAt(tableAt(view, 'Plants').from).text;
						const freezeBefore = headerOf().match(/%%freeze \d+ \d+%%/)?.[0];
						await scrollTo(view, 'Plants');
						await openCellAt(view, true, 'Plants', 0, 1);
						app.commands.executeCommandById('selectable-tables:table-row-down');
						await sleep(400);
						const downHeader = headerOf();
						await leaveAll(view);
						await scrollTo(view, 'Plants');
						const markColumn = rowCells(headerOf()).findIndex((cell) => cell.includes('%%freeze'));
						await openCellAt(view, true, 'Plants', 2, markColumn);
						app.commands.executeCommandById('selectable-tables:table-col-delete');
						await sleep(400);
						const deletedHeader = headerOf();
						const firstHas = (header) => rowCells(header)[0].startsWith(freezeBefore) && rowCells(header).filter((cell) => cell.includes('%%freeze')).length === 1;
						check('Own 80: Move row down on a frozen table\'s header keeps the mark in the new header\'s first cell, and the table frozen as before', !!freezeBefore && firstHas(downHeader) && tableAt(view, 'Plants').pins.freeze.rows > 0, { freezeBefore, downHeader: downHeader.slice(0, 60) });
						check('Own 80: Delete column on the mark\'s column moves the mark to the header\'s first cell', firstHas(deletedHeader), deletedHeader.slice(0, 60));
						await leaveAll(view);
						await restore(view, frozenText);

						// The 2,000-row table: Delete row on row 1,500, Move row down on row 100 across a seam, Sort on column 2. Each
						// writes the right text, under 1 s, and the row at the pane's bottom stays where it was.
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
					// through the window's debugger. Run alone with window.__checkOwnOnly, __checkCellsOnly and __checkDragsOnly all
					// true.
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
							for (const [name, el] of [['basil', gripOf(view, on, null, 'row', 2)], ['room', gripOf(view, on, null, 'column', 1)], ['below', widget.querySelector('.table-row-btn')], ['side', widget.querySelector('.table-col-btn')]]) {
								out[name] = { box: rel(el), resting: el && getComputedStyle(el).opacity };
								if (el) await hoverAt(centre(el));
								await sleep(200);
								out[name].hovered = el && getComputedStyle(el).opacity;
								out[name].hit = !!el && document.elementFromPoint(centre(el).x, centre(el).y)?.closest('.table-row-drag-handle, .table-col-drag-handle, .table-row-btn, .table-col-btn') === el;
								out[name].tip = el?.getAttribute('aria-label') ?? null;
							}
							await hoverAt({ x: 5, y: 5 });
							return out;
						};
						const placesOff = await placesFor(false);
						const placesOn = await placesFor(true);
						const within = (a, b) => !!a && !!b && a.every((v, i) => Math.abs(v - b[i]) <= 1);
						const named = ['basil', 'room', 'below', 'side'];
						check('Own 92: a row\'s grip, a column\'s grip, the + below and the + at the side sit where Obsidian\'s own table has them, within 1 px', named.every((n) => within(placesOn[n].box, placesOff[n].box)), { on: placesOn, off: placesOff });
						check('Own 92: each is hidden at rest and shows on hover, and a press there reaches it', named.every((n) => placesOn[n].resting === '0' && placesOn[n].hovered === '1' && placesOn[n].hit), placesOn);
						check('Own 92: the + buttons say what they do, as Obsidian\'s do', placesOn.below.tip === placesOff.below.tip && placesOn.side.tip === placesOff.side.tip && !!placesOn.below.tip, { on: [placesOn.below.tip, placesOn.side.tip], off: [placesOff.below.tip, placesOff.side.tip] });

						// Own 93: dragging Cactus above Fern, then Room past Notes, against the same drags with the switch off.
						const dragsFor = async (on) => {
							preview.use(on);
							await sleep(400);
							view = await open('Two report tables');
							await sleep(300);
							await leaveAll(view);
							const text = view.state.doc.toString();
							const out = {};
							const cactus = gripOf(view, on, null, 'row', 3);
							const from = centre(cactus);
							await press(from);
							const fern = cellOf(view, on, null, 1, 0).getBoundingClientRect();
							const to = { x: from.x, y: fern.top + fern.height / 2 };
							await glide(from, to);
							const line = view.contentDOM.querySelector('.table-drag-target.mod-row');
							out.rowLine = line ? Math.round(line.getBoundingClientRect().top + line.getBoundingClientRect().height / 2 - fern.top) : null;
							out.dragging = !!view.contentDOM.querySelector('.cm-table-widget.is-dragging');
							await release(to);
							out.afterRow = view.state.doc.toString();
							out.cellAfterRow = on ? tableAt(view, null)?.cell ?? null : undefined;
							out.anchorAfterRow = on ? preview.cells(view)?.anchor ?? null : undefined;
							out.leftOver = view.contentDOM.querySelectorAll('.table-drag-target, .selectable-tables-dragged, .cm-table-widget.is-dragging').length;
							await key('z', { meta: true });
							out.undoneRow = view.state.doc.toString() === text;
							await leaveAll(view);
							const room = gripOf(view, on, null, 'column', 1);
							const start = centre(room);
							await press(start);
							const notes = cellOf(view, on, null, 0, 2).getBoundingClientRect();
							const end = { x: notes.left + notes.width / 2, y: start.y };
							await glide(start, end);
							const colLine = view.contentDOM.querySelector('.table-drag-target.mod-col');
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
						const firstTable = (text) => text.slice(text.indexOf('| Plant'), text.indexOf('A short line between'));
						check('Own 93: dragging Cactus\'s grip onto Fern puts Cactus above Fern, as Obsidian\'s own table does', dragsOn.afterRow === dragsOff.afterRow && dragsOn.afterRow !== dragsOn.text && /\| Cactus[^\n]*\n\| Fern/.test(dragsOn.afterRow), { on: firstTable(dragsOn.afterRow), off: firstTable(dragsOff.afterRow) });
						check('Own 93: dragging Room\'s grip onto Notes puts Room after Notes, as Obsidian\'s own table does', dragsOn.afterColumn === dragsOff.afterColumn && /\| Plant +\| Notes +\| Room/.test(dragsOn.afterColumn), { on: firstTable(dragsOn.afterColumn), off: firstTable(dragsOff.afterColumn) });
						check('Own 93: while dragging, Obsidian\'s blue line shows on the landing row\'s top and the landing column\'s far edge, as with the switch off', dragsOn.dragging && dragsOn.rowLine !== null && Math.abs(dragsOn.rowLine) <= 2 && dragsOn.colLine !== null && Math.abs(dragsOn.colLine) <= 2 && dragsOff.rowLine !== null && Math.abs(dragsOff.rowLine) <= 2, { on: [dragsOn.rowLine, dragsOn.colLine], off: [dragsOff.rowLine, dragsOff.colLine] });
						check('Own 93: let go, the moved row, or the moved column, is selected as a range from its first cell, and nothing of the drag is left', dragsOn.cellAfterRow?.row === 1 && dragsOn.cellAfterRow?.column === 0 && dragsOn.anchorAfterRow?.row === 1 && dragsOn.anchorAfterRow?.column === 2 && dragsOn.cellAfterColumn?.row === 0 && dragsOn.cellAfterColumn?.column === 2 && dragsOn.anchorAfterColumn?.column === 2 && dragsOn.anchorAfterColumn?.row === dragsOn.rowsAfterColumn - 1 && dragsOn.leftOver === 0, { row: [dragsOn.cellAfterRow, dragsOn.anchorAfterRow], column: [dragsOn.cellAfterColumn, dragsOn.anchorAfterColumn, dragsOn.rowsAfterColumn], leftOver: dragsOn.leftOver });
						check('Own 93: one Undo puts each back', dragsOn.undoneRow && dragsOn.undoneColumn, dragsOn);

						// Own 94: the grips' menus, right-clicked, against Obsidian's grips' menus with the switch off; a click shows none
						// and selects the row or column as a range (STA-118).
						const gripMenusFor = async (on) => {
							preview.use(on);
							await sleep(400);
							view = await open('Two report tables');
							await sleep(300);
							await leaveAll(view);
							const out = {};
							for (const [kind, index] of [['row', 2], ['column', 1]]) {
								const p = centre(gripOf(view, on, null, kind, index));
								await press(p, 'right');
								await release(p, 'right');
								await sleep(200);
								out[`${kind} right-click`] = titlesOf(menusShown()[0]);
								await closeMenus();
								await leaveAll(view);
								if (!on) continue;
								const q = centre(gripOf(view, on, null, kind, index));
								await press(q);
								await release(q);
								await sleep(200);
								out[`${kind} click`] = titlesOf(menusShown()[0]);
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
						check('Own 94: a right-click on a row\'s grip shows that row\'s items, and on a column\'s grip Sort and its items, as Obsidian\'s grips do', gripMenusOn['row right-click'].join() === gripMenusOff['row right-click'].join() && gripMenusOn['column right-click'].join() === gripMenusOff['column right-click'].join() && gripMenusOn['row right-click'].length >= 5 && gripMenusOn['column right-click'].length >= 8, { on: gripMenusOn, off: gripMenusOff });
						check('Own 94: a click on a grip without dragging shows no menu, and selects its row or its column as a range, from its first cell', gripMenusOn['row click'].length === 0 && gripMenusOn['column click'].length === 0 && gripMenusOn['row selected']?.row === 2 && gripMenusOn['row selected']?.column === 0 && gripMenusOn['row anchor']?.row === 2 && gripMenusOn['row anchor']?.column === 2 && gripMenusOn['column selected']?.column === 1 && gripMenusOn['column selected']?.row === 0 && gripMenusOn['column anchor']?.column === 1 && gripMenusOn['column anchor']?.row === gripMenusOn['column rows'] - 1, gripMenusOn);

						// Own 95: the + buttons, against Obsidian's: a row at the end, its first cell open; a column at the end, its
						// header open.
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
						check('Own 95: the + below adds a row at the table\'s end and opens its first cell, the + at the side a column and opens its header, writing what Obsidian\'s own buttons write', plusOn.row === plusOff.row && plusOn.col === plusOff.col && plusOn.row !== dragsOn.text && plusOn['row open'] === '4,0' && plusOn['col open'] === '0,3', { on: { row: firstTable(plusOn.row), col: firstTable(plusOn.col), open: [plusOn['row open'], plusOn['col open']] }, off: { row: firstTable(plusOff.row), col: firstTable(plusOff.col) } });
						check('Own 95: one Undo takes each back', plusOn['row undone'] && plusOn['col undone'], plusOn);

						// Own 96: a phone's layout: the grips show only for the selected cell's row and column, and the + buttons only
						// while a cell is selected.
						preview.use(true);
						await sleep(400);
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

						// Own 97: a drag cancelled by a change from a second pane on the same note: nothing moves, and nothing of the
						// drag is left.
						{
							const text = view.state.doc.toString();
							const grip = gripOf(view, true, null, 'row', 3);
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
							const during = view.contentDOM.querySelectorAll('.table-drag-target, .selectable-tables-dragged, .cm-table-widget.is-dragging').length;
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

						// Own 98: in Table 2000 by 12, row 3 dragged to the pane's bottom and held: the note scrolls, and let go around
						// row 300, the row lands where the blue line was. Then column 2 dragged to the table's right side: the table
						// moves sideways, and let go on column 11, the column lands there. The plugin's work per frame, timed.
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
						const rowGrip = gripOf(view, true, null, 'row', 3);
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
						const line = view.contentDOM.querySelector('.table-drag-target.mod-row');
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

						// Own 99: Frozen tables' Plants, scrolled so its header is pinned: a body row's grip moves the row, as with the
						// switch off. With the switch on, rows pin a grip's height below the pane's top (STA-116), so the pinned
						// header's column grips are in the pane: one dragged or clicked does what it does with the header at its place.
						// With the switch off, Obsidian's frozen table pins at the pane's top, its grips above it.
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
							const rowGripEl = rowIndex ? gripOf(view, on, 'Plants', 'row', rowIndex) : null;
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
						// The same past row 300 of Frozen table 2000 by 12, where a block's copy of the header is what pins: Column 2's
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
								const box = big().boxes.find((b) => {
									const r = b.isConnected && b.getBoundingClientRect();
									return r && r.top <= pin() && r.bottom > pin();
								});
								return box?.querySelector('.selectable-tables-copy-table table')?.rows[0]?.cells[column] ?? null;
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
						const frozenOff = await frozenFor(false);
						const frozenOn = await frozenFor(true);
						const plants = (text) => text?.slice(text.indexOf('## Plants'), text.indexOf('## Plants') + 900);
						check('Own 99: in Plants with its header pinned, a body row dragged up one row moves there, as with the switch off', frozenOn.pinned && frozenOn.row === frozenOff.row && frozenOn.afterRow === frozenOff.afterRow && frozenOn.afterRow !== frozenOn.text, { on: { pinned: frozenOn.pinned, row: frozenOn.row, text: plants(frozenOn.afterRow) }, off: { pinned: frozenOff.pinned, row: frozenOff.row, text: plants(frozenOff.afterRow) } });
						results.push({ name: 'Own 99 pinned header\'s column grip reachable (switch on, off)', ok: true, detail: [frozenOn.columnReachable, frozenOff.columnReachable] });
						check('Own 99: Plants\' rows pin a grip\'s height below the pane\'s top', frozenOn.pinned && frozenOn.band > 0, { on: { pinned: frozenOn.pinned, band: frozenOn.band }, off: { pinned: frozenOff.pinned } });
						check('Own 99: the pinned header\'s grip for Bed is in the pane, and dragged onto Sown it writes what the same drag writes with the header at its place', frozenOn.columnReachable && frozenOn.afterColumn === frozenOn.afterPlaceColumn, { on: { reachable: frozenOn.columnReachable, text: plants(frozenOn.afterColumn)?.slice(0, 300), place: plants(frozenOn.afterPlaceColumn)?.slice(0, 300) }, off: { reachable: frozenOff.columnReachable } });
						check('Own 99: a right-click on the pinned header\'s grip shows the same menu as at the header\'s place', frozenOn.pinnedAtClick && !!frozenOn.pinnedMenu?.length && frozenOn.pinnedMenu.join() === frozenOn.placeMenu?.join(), { pinnedAtClick: frozenOn.pinnedAtClick, pinned: frozenOn.pinnedMenu, place: frozenOn.placeMenu });
						check('Own 99: with the header at its place, Bed\'s grip dragged onto Sown puts Bed after Sown, as with the switch off', frozenOn.placeReachable && frozenOn.afterPlaceColumn === frozenOff.afterPlaceColumn && /\| Sown +\| Bed/.test(plants(frozenOn.afterPlaceColumn) ?? ''), { on: { reachable: frozenOn.placeReachable, text: plants(frozenOn.afterPlaceColumn)?.slice(0, 300) }, off: { reachable: frozenOff.placeReachable, text: plants(frozenOff.afterPlaceColumn)?.slice(0, 300) } });
						const deep = await deepGrip();
						const deepText = (text) => {
							const lines = (text ?? '').split('\n');
							const at = lines.findIndex((line) => line.includes('%%freeze'));
							return lines.slice(at, at + 4).map((line) => line.slice(0, 160));
						};
						check('Own 99: past row 300 of Frozen table 2000 by 12, the pinned header\'s grip for Column 2 is in the pane, and dragged onto Column 3 it writes what the same drag writes at the table\'s top', deep.pinned && deep.reachable && !!deep.afterDeep && deep.afterDeep !== deep.text && deep.afterDeep === deep.afterPlace, { pinned: deep.pinned, reachable: deep.reachable, deep: deepText(deep.afterDeep), place: deepText(deep.afterPlace) });
						check('Own 99: there, a right-click on it shows the same menu as at the table\'s top', deep.deepPinnedAtClick && !!deep.deepMenu?.length && deep.deepMenu.join() === deep.placeMenu?.join(), { pinnedAtClick: deep.deepPinnedAtClick, deep: deep.deepMenu, place: deep.placeMenu });
						check('Own 99: nothing crashed, and the drawing matches the text', crashed(view) === 0 && rowsRight(view).length === 0, { crashed: crashed(view), rows: rowsRight(view).slice(0, 5) });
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
					// computed styles, which follow the timelines, the joins from where each block's shadow lies inside its block,
					// the look at rest and across joins from the window's own pictures. Run alone with window.__checkOwnOnly,
					// __checkCellsOnly and __checkShadesOnly all true.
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
					// Each block's row shadow in the page: how much of it shows, its fades multiplied, where it lies down from the
					// pane's top, and the part of it its block doesn't clip.
					const rowShades = (view, model) => {
						const out = [];
						for (const block of model.blocks) {
							const parts = block?.dom.isConnected ? model.pins.parts.get(block) : null;
							const shade = parts?.rail ?? parts?.shadeRail;
							if (!shade) continue;
							const s = shade.shade.getBoundingClientRect();
							const b = block.dom.getBoundingClientRect();
							out.push({ block: block.index, shows: round(opacity(shade.fade) * opacity(shade.fade, '::after')), top: round(s.top - port(view)), from: round(Math.max(s.top, b.top) - port(view)), to: round(Math.min(s.bottom, b.bottom) - port(view)) });
						}
						return out;
					};
					// The row shadow that shows: the one its block doesn't clip.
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
						view.dispatch({ changes: { from: shedsAt.from + shedsAt.text.indexOf('Name'), insert: '%%freeze 2 2%% ' } });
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
						const crossing = big.boxes.find((b) => {
							const r = b.isConnected && b.getBoundingClientRect();
							return r && r.top <= pinAt(view) && r.bottom > pinAt(view);
						});
						const headCopy = crossing?.querySelector('.selectable-tables-copy-table table')?.rows[0]?.cells[2];
						if (headCopy) {
							const r = headCopy.getBoundingClientRect();
							await pointAt({ x: Math.round(r.right - 6), y: Math.round(r.top + r.height / 2) });
						}
						const deep = { cell: oc(view)?.cell, row: rowShade(view, big), under: round(big.pins.room.height - line) };
						await escape();
						check('Own 106: an open cell in a pinned row, in Sheds moved sideways and deep in the 2,000-row table, leaves the shadows whole at the pinned edges', shedOpen.cell?.row === 1 && shedOpen.cell.column === 0 && shedOpen.inside && near(shedOpen.row.shows, 1) && Math.abs(shedOpen.row.top - shedOpen.under) <= 1.5 && near(shedOpen.column.shows, 1) && Math.abs(shedOpen.column.gap) <= 0.5 && deep.cell?.row === 0 && near(deep.row.shows, 1) && Math.abs(deep.row.top - deep.under) <= 1.5, { shedOpen, deep });

						// The joins: with each of three seams put at points across the shadow, what shows of it is one band right under
						// the pinned rows, from whichever blocks hold it.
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

						// With the switch off, Obsidian's own frozen table has none of it.
						preview.use(false);
						await sleep(500);
						view = await open('Frozen tables');
						await sleep(500);
						check('Own 108: with the switch off, no shadow is drawn anywhere', !document.querySelector('.selectable-tables-shade-clip, .selectable-tables-shade-rail, .selectable-tables-strip'), document.querySelectorAll('.selectable-tables-shade-clip').length);
						preview.use(true);
						await sleep(500);
						view = await open('Frozen tables');
						await sleep(400);
						check('Own 109: nothing crashed, and the drawing matches the text', crashed(view) === 0 && rowsRight(view).length === 0, { crashed: crashed(view), rows: rowsRight(view).slice(0, 5) });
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
					// with window.__checkOwnOnly, __checkCellsOnly and __checkRangesOnly all true.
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
					const withoutMarks = (text) => text.replace(/%%freeze[^%]*%%\s*/g, '');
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
						// Seed trays: grown and shrunk one cell at a time, as step 1 of the test plan.
						await scrollTo(view, 'Seed trays');
						let model = named(view, 'Seed trays');
						const text = view.state.doc.toString();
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
						check('Own 113: Copy leaves the freeze mark out: otherwise the same cells and data as Obsidian\'s copy', !!stockRows && where(view) === '0,0 from 1,1' && JSON.stringify(ownRows) === withoutMarks(JSON.stringify(stockRows)) && JSON.stringify(tableCells(plants['text/plain'])) === JSON.stringify(tableCells(withoutMarks(stockPlants['text/plain']))) && !plants['text/plain'].includes('%%'), { own: plants['text/plain'], stock: stockPlants?.['text/plain'] });
						await leave(view);

						// Enter, Escape, Tab and the plain arrows on a range, as steps 3 and 4 of the test plan, on Seed trays.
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

						// Table 2000 by 12, as step 5: Shift+Cmd+↓ to the last row, Shift+Cmd+→ to the last column, every row scrolled
						// through showing the range, then Shift+Cmd+↑ to the header.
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

						// Own 119 checked Shift with an arrow on Obsidian's selected cell, which has no selected cell since the relaunch.
						view = await open('Frozen tables');
						await sleep(300);
						check('Own 120: nothing crashed, and the drawing matches the text', crashed(view) === 0 && rowsRight(view).length === 0, { crashed: crashed(view), rows: rowsRight(view).slice(0, 5) });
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
					// moves and keys through the window's debugger. Run alone with window.__checkOwnOnly, __checkCellsOnly and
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
						for (const box of model.boxes) {
							if (!box.isConnected) continue;
							for (const el of box.querySelectorAll('td, th')) {
								if (el.classList.contains('selectable-tables-filler')) continue;
								const cell = model.cellAt(el);
								if (!cell) continue;
								const inside = !!range && cell.row >= range.top && cell.row <= range.bottom && cell.column >= range.left && cell.column <= range.right;
								if (inside) {
									inRange++;
									if (el.closest('[data-selectable-tables-row], .selectable-tables-strip')) copies++;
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
						// Own 121: Basil dragged to Leave dry: the six cells between, drawn as Obsidian draws its own range, against the
						// same drag on Obsidian's table with the switch off; no cell opens, and only the table's selection is dispatched.
						view = await open('Two report tables');
						await sleep(300);
						let model = tableAt(view, null);
						const text = view.state.doc.toString();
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
						const grip = model.cellElement({ row: 3, column: 0 }).querySelector('.table-row-drag-handle');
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

						// Own 127: in Table 2000 by 12, a press on row 3 held at the pane's bottom scrolls the note and grows the range
						// as rows pass; let go past row 200 and Copy gives every row from 3 to there. Held just under the pane's top, it
						// scrolls back up and shrinks. Then column 2 held at the table's right side slides it, and the range reaches the
						// last column; held at its left side, it slides back. The plugin's work per frame while scrolling, timed.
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

						// Own 128: Frozen tables' Plants, its header rows pinned and the table slid so cells pass under Name: a drag from a
						// body cell held just under the pinned rows scrolls the note up; onto the pinned rows the range reaches them, every
						// row between included, and their copies show it; onto Name, it takes the frozen column in.
						view = await open('Frozen tables');
						await sleep(500);
						let plants = tableAt(view, 'Plants');
						await scrollToTable(view, plants, 300);
						plants.scrollSideways(150);
						await sleep(300);
						await frames(3);
						let area = plants.dragArea(400);
						const startY = area.rows ? (area.rows.bottom + area.pane.bottom) / 2 : 400;
						const columns = plants.columnLayout();
						const startX = columns.left + (columns.columns[3].start + columns.columns[3].end) / 2;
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

						// Own 129: deep in Frozen table 2000 by 12, a drag from a body cell onto the pinned header, across a seam
						// between blocks of rows; then a drag held at the pane's bottom, past two more seams.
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

						// Own 130: a change from a second pane during a drag ends it: the range stays as it was, later moves don't change it,
						// and letting go opens no cell.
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

						// Own 131: a pointer move's work during a drag across cells, without scrolling, on Table 50 by 8 and Table 2000 by 12.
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

						// Own 133: a click on a cell cut off at the pane's bottom, beside a status bar floating over the bottom of the
						// table's box: the cell clicked opens, and no range starts. The point a drag looks at is kept above the bar, a row
						// higher here. The bar is narrowed for the check, so it covers only the table's right end.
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

						view = await open('Frozen tables');
						await sleep(300);
						check('Own 132: nothing crashed, and the drawing matches the text', crashed(view) === 0 && rowsRight(view).length === 0, { crashed: crashed(view), rows: rowsRight(view).slice(0, 5) });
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
					// window.__checkOwnOnly, __checkCellsOnly and __checkCellEditsOnly all true.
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
						check('Own 140: cells pasted into an open header cell of a frozen table write over the header and the row below, keep the freeze mark, and leave the last cell pasted open', plantsMade === '2,1 from 1,0' && nameOpen === '0,0' && pasteInto.taken && plants[0][0] === '%%freeze 2 1%% Plant 1' && plants[0][1] === '**OrchardCloverMoss**' && plants[1][0] === 'Plant 2' && plants[1][1] === '**CloverFernOrchard**' && plantsOpen === '1,1' && /%%freeze 2 1%%/.test(header) && plantsUndone, { plantsMade, nameOpen, plants: plants.slice(0, 2).map((row) => row.slice(0, 2)), plantsOpen, plantsUndone });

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

						// Own 143: 60 seeded random steps on Seed trays (moves, Shift+arrows, Backspace, Delete, Cut, Paste of cells or
						// text, Undo), each against a model of Obsidian's range: the table reads back to the cells expected, the cell
						// expected is selected, the drawing matches the text, and Undo takes back exactly one step.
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
								// The table went: Undo brings it back, selected whole, and Enter selects a cell.
								kinds['Undo of the table'] = (kinds['Undo of the table'] ?? 0) + 1;
								await undo();
								const back = history.pop();
								model = back.model;
								if (view.state.doc.toString() !== back.text) fuzz.push({ step: i, what: 'undo of the table', text: false });
								await key('Enter');
								model.selected = model.selected ?? { row: 0, column: 0 };
								model.anchor = null;
								if (where(view) === '-' || !where(view).length) fuzz.push({ step: i, what: 'enter after undo', at: where(view) });
								// Enter selects the cell Escape left, or the first.
								const now = preview.cells(view)?.selected;
								if (now) model.selected = { row: now.row, column: now.column };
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
								tally(what);
								const back = history.pop();
								await undo();
								if (back) {
									const kept = model.selected;
									model = back.model;
									// The cell selected stays where the step put it, if it's still in the table.
									model.selected = kept && model.cells && kept.row < model.cells.length && kept.column < model.cells[0].length ? kept : null;
									model.anchor = null;
									if (view.state.doc.toString() !== back.text) fuzz.push({ step: i, what, undo: 'not one step' });
									if (!model.selected) {
										await key('Enter');
										const now = preview.cells(view)?.selected;
										model.selected = now ? { row: now.row, column: now.column } : { row: 0, column: 0 };
									}
								}
								continue;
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

						// Own 144: on Table 2000 by 12, Backspace on 1,000 whole rows, Cut over the whole table, and Paste of 2,000 rows'
						// cells, timed from the key or the event to the note's new text; and Backspace on a cell 1,500 rows down keeps the
						// row at the pane's top where it was.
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
						// stops here, before any key: Cmd+Shift+arrows and Backspace on the note would take its text instead.
						const selectFar = async (row) => {
							// Back to the table's start sideways: earlier checks may have slid it.
							big().scrollSideways(-big().sideways().scroll);
							big().showCell({ row, column: 0 });
							const td = await steadyCell(view, big(), row, 0);
							if (!td) throw new Error(`Own 144: row ${row} of Table 2000 by 12 wasn't drawn in the pane after 3 s (${where(view)})`);
							if (!(await selectCell(view, big(), row, 0))) throw new Error(`Own 144: row ${row}'s first cell wasn't selected (${where(view)})`);
							return true;
						};
						// The table's last row: the note's table may not end at row 2,000.
						const last = big().count;
						await selectFar(last - 999);
						await key('ArrowRight', { shift: true, meta: true });
						await key('ArrowDown', { shift: true, meta: true });
						const thousand = where(view);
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

						view = await open('Frozen tables');
						await sleep(300);
						check('Own 145: nothing crashed, and the drawing matches the text', crashed(view) === 0 && rowsRight(view).length === 0, { crashed: crashed(view), rows: rowsRight(view).slice(0, 5) });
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
					// debugger, and the palette's commands through `executeCommandById`. Run alone with window.__checkOwnOnly,
					// __checkCellsOnly and __checkFormattingOnly all true.
					preview.use(true);
					await sleep(400);
					const touched = ['Table controls', 'Frozen tables', 'Table 2000 by 12'];
					const onDiskBefore = {};
					for (const name of touched) onDiskBefore[name] = await app.vault.read(app.vault.getAbstractFileByPath(`${name}.md`));
					const putBack = async () => {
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
					];
					const ours = {};
					let view;
					try {
						// Own 146: what it relies on in Obsidian: the note's Editor has the four formatting methods, its own instance's
						// handing them over, and the borrowed cell's base editor its own Editor with them.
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
						};
						const seeds = under(view, 'Seeds');
						const apricot = seeds?.cellElement({ row: 1, column: 0 });
						if (apricot) await click(inCell(apricot));
						const borrowed = preview.openCell(view);
						const formatter = borrowed && preview.cellFormatter(borrowed.view);
						relies.cellEditor = !!formatter && names.every((name) => typeof formatter[name] === 'function');
						await leave(view);
						check('Own 146: Obsidian\'s Editor has the four formatting methods and getFormattingRanges, the note\'s editor hands them over, and an open cell\'s borrowed editor has its own Editor', Object.values(relies).every(Boolean), relies);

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
						check('Own 150: every formatting command on a range leaves each cell\'s text as Obsidian\'s own range leaves it, step by step, and the range stays selected', differ.length === 0 && ours[sequences[1].name]?.kept === ours[sequences[1].name]?.made && ours[sequences[2].name]?.kept === ours[sequences[2].name]?.made, { differ: differ.map(({ name }) => ({ name, ours: ours[name], stock: stock[name] })), made: sequences.map(({ name }) => [ours[name]?.made, ours[name]?.kept]) });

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
						check('Own 151: Bold, Comment and Clear formatting on a header cell holding the freeze mark change only its text after the mark, and the table stays frozen', frozen.selected && boldName[0] === '%%freeze 2 1%% **Name**' && commented[0] === '%%freeze 2 1%% %%**Name**%%' && /^%%freeze 2 1%% (\*\*)?Name(\*\*)?$/.test(cleared[0]) && frozen.header.every(([, rows, columns, at]) => rows === 2 && columns === 1 && at === '0,0') && frozen.back, frozen);

						// Own 152: columns stay tidy: Bold on Basil keeps Seeds written as Obsidian writes it; Bold on Hoe in Spaced by hand
						// changes only that cell (step 6).
						view = await open('Table controls');
						await sleep(300);
						await scrollTo(view, 'Seeds');
						const tidy = { basil: await selectCell(view, under(view, 'Seeds'), 4, 0) };
						await key('b', meta);
						const seedLines = tableAt(view, 'Seeds').split('\n');
						const widths = seedLines.map((line) => line.split('|')[1]?.length);
						tidy.width = widths;
						tidy.basilText = cellsAt(view, 'Seeds')[4][0];
						tidy.longest = Math.max(...cellsOf(tableAt(view, 'Seeds')).map((row) => row[0].length)) + 2;
						await leave(view);
						await undo();
						await scrollTo(view, 'Spaced by hand');
						const handBefore = tableAt(view, 'Spaced by hand');
						tidy.hoe = await selectCell(view, under(view, 'Spaced by hand'), 2, 0);
						await key('b', meta);
						tidy.hand = tableAt(view, 'Spaced by hand');
						await leave(view);
						await undo();
						tidy.back = view.state.doc.toString() === text;
						check('Own 152: Bold on Basil keeps the Seed column as wide as its longest text and two spaces on every row; Bold on Hoe in a table spaced by hand changes only its cell', tidy.basil && tidy.basilText === '**Basil**' && widths.every((width) => width === tidy.longest) && tidy.hoe && tidy.hand === handBefore.replace('|Hoe|', '|**Hoe**|') && tidy.back, tidy);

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

						// Own 154: Table 2000 by 12: Bold on the second column's 1,999 body cells, timed, and one Undo (step 8).
						view = await open('Table 2000 by 12');
						await sleep(1500);
						const bigText = view.state.doc.toString();
						const big = () => models(view)[0];
						const last = big()?.count ?? 0;
						// Shown first, back at its start sideways, and pressed in its first column, whose text holds no link.
						big().scrollSideways(-big().sideways().scroll);
						big().showCell({ row: 1, column: 0 });
						// Pressed once it's drawn in the pane and holds still for two frames, or not at all after about 3 s.
						let steady = null;
						for (let i = 0, last = null; i < 90 && !steady; i++) {
							const el = big().cellElement({ row: 1, column: 0 });
							const pane = view.scrollDOM.getBoundingClientRect();
							const r = el?.isConnected ? el.getBoundingClientRect() : null;
							const shown = !!r && r.height > 0 && r.top >= pane.top && r.bottom <= pane.bottom;
							if (shown && last && Math.abs(last.top - r.top) < 0.5 && Math.abs(last.left - r.left) < 0.5) steady = el;
							last = shown ? r : null;
							if (!steady) await frames(2);
						}
						if (!steady) throw new Error(`Own 154: row 1 of Table 2000 by 12 wasn't drawn in the pane after 3 s (${where(view)})`);
						const long = { selected: await selectCell(view, big(), 1, 0) };
						await key('ArrowRight');
						long.selected = long.selected && where(view) === '1,1';
						// Nothing more runs on a cell not selected: Cmd+B would format the note's text.
						if (!long.selected) throw new Error(`Own 154: the second column's first cell wasn't selected (${where(view)})`);
						await key('ArrowDown', { meta: true, shift: true, wait: 600 });
						long.made = where(view);
						timed['Bold on 1,999 cells'] = await changedAfter(view, () => key('b', { meta: true, wait: 400 }));
						const bolded = cellsOf(view.state.doc.sliceString(big().from, big().to)).slice(1).map((row) => row[1]);
						long.bolded = bolded.filter((cell) => /^\*\*.*\*\*$/.test(cell)).length;
						long.kept = where(view);
						long.rows = rowsRight(view).length;
						await undo();
						await sleep(400);
						long.back = view.state.doc.toString() === bigText;
						long.after = where(view);
						await leave(view);
						results.push({ name: 'Own 154 times: key or command to new text (ms)', ok: true, detail: timed });
						check('Own 154: on Table 2000 by 12, Cmd+B on a range over the second column bolds every cell, one Undo takes it back, and the range stays', long.selected && long.made === `${last},1 from 1,1` && long.bolded === last && long.kept === long.made && long.rows === 0 && long.back && long.after === long.made, long);
						check('Own 154: Bold on 1,999 cells takes at most 1 s, and the other commands at most 100 ms', timed['Bold on 1,999 cells'] !== null && timed['Bold on 1,999 cells'] <= 1000 && Object.entries(timed).filter(([name]) => name !== 'Bold on 1,999 cells').every(([, ms]) => ms !== null && ms <= 100), timed);

						// Own 155: 40 seeded random steps on Seeds and Plants: a range moved by Shift+arrows, a formatting command, Undo or
						// Redo. After each, nothing crashed, the drawing matches the text, the table keeps its shape and its freeze, the
						// range stays, and an Undo right after a command takes back exactly that command.
						let seed = 160;
						const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
						const pick = (list) => list[Math.floor(random() * list.length)];
						const ids = ['toggle-bold', 'toggle-italics', 'toggle-strikethrough', 'toggle-highlight', 'toggle-code', 'toggle-inline-math', 'toggle-comments', 'clear-formatting'];
						const fuzz = [];
						const kinds = {};
						for (const [note, heading] of [['Table controls', 'Seeds'], ['Frozen tables', 'Plants']]) {
							view = await open(note);
							await sleep(400);
							await scrollTo(view, heading);
							const shape = () => cellsAt(view, heading).map((row) => row.length).join();
							const startShape = shape();
							const header = () => tableAt(view, heading).split('\n')[0].match(/%%freeze \d+ \d+%%/)?.[0] ?? null;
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

						// Own 156: Obsidian's table has no selected cell since the relaunch, so only the plugin's is checked here.
						view = await open('Frozen tables');
						await sleep(300);
						check('Own 156: nothing crashed, and the drawing matches the text', crashed(view) === 0 && rowsRight(view).length === 0, { crashed: crashed(view), rows: rowsRight(view).slice(0, 5) });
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
					// alone with window.__checkOwnOnly, __checkCellsOnly and __checkClicksOnly all true.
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
						// Own 157 (step 1): a click on Basil selects it, with no caret in it, and the arrows move from it.
						view = await open('Two report tables');
						await sleep(300);
						let model = tableAt(view, null);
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

						// Own 162 (step 6): deep in Frozen table 2000 by 12, a click on a pinned header cell selects it where it's pinned
						// without moving the note, and a double-click opens it there; in Plants slid sideways, a double-click on Plant 4,
						// in the frozen Name column, opens it where it shows.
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

						// Own 163: a click selects a cell, always, with no setting for it (BMT-137, Brian 11/26): the settings tab has no
						// switch for clicks, and its first is Tab and Enter add a row, on by default (BMT-138); Freeze tables and its rows
						// and columns come after it (BMT-140, checked by Own 202). Obsidian 1.15 opens Settings in a popout window, which
						// would show on the screen, so the tab's own definitions are read instead. The check
						// script still has a click open a cell, through the plugin's own switch, for every section but this one: then a
						// click on Fern opens it at once, and a drag from its text onto Kitchen makes a range, as before.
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

						// Own 165: a click's own work, selecting a cell against opening it with the setting off, on Table 50 by 8 and
						// Table 2000 by 12: the press's and the click's handlers, timed from window listeners around them.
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

						view = await open('Frozen tables');
						await sleep(300);
						check('Own 166: nothing crashed, and the drawing matches the text', crashed(view) === 0 && rowsRight(view).length === 0, { crashed: crashed(view), rows: rowsRight(view).slice(0, 5) });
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
					// saved first and put back after. Run alone with window.__checkOwnOnly, __checkCellsOnly and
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
						view = await open('Cell moves');
						await sleep(300);
						const text = view.state.doc.toString();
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
						check('Own 167: inside a range, the right-click menu has Obsidian\'s range items, in its order and sections, as on Obsidian\'s own range', menuOn.at === '2,2 from 1,1' && menuOn.top.join('\n') === menuOff.top.join('\n') && menuOn.top.length >= 9 && menuOn.topIcons.join() === menuOff.topIcons.join(), { on: menuOn.top, off: menuOff.top, icons: [menuOn.topIcons, menuOff.topIcons], at: menuOn.at, range: menuOff.range });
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
						const checkMisses = Object.entries(formats).filter(([, { on, off }]) => on.after && (on.after.format.join() !== off.after?.format.join() || on.after.highlight.join() !== off.after?.highlight.join())).map(([name]) => name);
						const checkedOn = (name, title) => formats[name].on.after?.format.some((line) => line.endsWith(`: ${title} ✓`) || line.endsWith(`: ${title} ✓ ›`));
						check('Own 169: each Format item acts on every cell of the range as on Obsidian\'s range, and Undo takes it back', formatMisses.length === 0 && formattedText !== text, { misses: formatMisses, formats: Object.fromEntries(formatMisses.map((name) => [name, formats[name]])) });
						check('Own 169: once on, each shows its checkmark, as on Obsidian\'s range', checkMisses.length === 0 && checkedOn('Bold', 'Bold') && checkedOn('Italic', 'Italic') && checkedOn('Code', 'Code') && formats['Highlight › Red'].on.after?.highlight.some((line) => line.endsWith(': Red ✓')), { misses: checkMisses, bold: formats.Bold.on.after, red: formats['Highlight › Red'].on.after, redOff: formats['Highlight › Red'].off.after });

						// Own 170 (step 4): a right-click outside the range, on Tomato, ends it and shows Tomato's menu, as now.
						view = await seedTrays(true, text);
						await rangeIn(view, true, FERN.from, FERN.moves, FERN.to);
						await rightClick(inCell(cellIn(view, true, 3, 1)));
						const outside = { at: where(view), menu: shapeOf(menusShown()[0]), outlined: !!under(view, 'Seed trays').cellElement({ row: 3, column: 1 })?.classList.contains('selectable-tables-cell') };
						await closeMenus();
						await leave(view);
						const titled = (title) => outside.menu.some((line) => line.includes(`: ${title}`));
						check('Own 170: a right-click on Tomato, outside the range, ends it, selects Tomato, and shows its menu: Row, Column, Sort and the freeze items', outside.at === '3,1' && outside.outlined && titled('Row') && titled('Column') && titled('Sort by column (A to Z)') && titled('Freeze rows up to here') && !titled('Clear cells'), outside);

						// Own 171 (step 5): Two report tables' grips. A click on Basil's row grip selects the row, with no menu, and
						// Backspace deletes it; a click on Room's column grip selects the column, and Escape leaves its header; Cactus's
						// grip dragged above Fern selects its row from the press, through the drag, and after; a click elsewhere ends it.
						view = await open('Two report tables');
						await sleep(300);
						await leave(view);
						const reportText = view.state.doc.toString();
						const first = () => models(view)[0];
						const gripOf = (kind, index) => (kind === 'row' ? first().cellElement({ row: index, column: 0 }) : first().cellElement({ row: 0, column: index }))?.querySelector(`:scope > .table-${kind === 'row' ? 'row' : 'col'}-drag-handle`) ?? null;
						const grips = {};
						let at = centre(gripOf('row', 2));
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
						const cactus = centre(gripOf('row', 3));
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

						// Own 172 (step 6): in Table 2000 by 12, a click on row 3's grip, then Delete, timed from the key to the new text;
						// a right-click on a row's grip and on a column's still shows its menu; on a phone, a tap on a grip still does.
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
						await click(centre(bigGrip('row', 3)));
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
							const grip = bigGrip(kind, index);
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

						// Own 173: past row 300 of Frozen table 2000 by 12, where a block's copy of the header pins, Column 2 centered by a
						// change to the delimiter row alone, as Align or a second pane writes it: the copy draws it, and so do the rows.
						view = await open('Frozen table 2000 by 12');
						await sleep(1500);
						await leave(view);
						const frozenText = view.state.doc.toString();
						const frozen = () => models(view)[0];
						const firstLine = view.state.doc.lineAt(frozen().from).number;
						const pinAt = () => view.scrollDOM.getBoundingClientRect().top + view.scrollDOM.clientTop + (parseFloat(getComputedStyle(view.dom).getPropertyValue('--selectable-tables-band')) || 0);
						const copyCell = (column) => {
							const box = frozen().boxes.find((b) => {
								const r = b.isConnected && b.getBoundingClientRect();
								return r && r.top <= pinAt() && r.bottom > pinAt();
							});
							return box?.querySelector('.selectable-tables-copy-table table')?.rows[0]?.cells[column] ?? null;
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

						view = await open('Cell moves');
						await sleep(300);
						check('Own 174: nothing crashed, and the drawing matches the text', crashed(view) === 0 && rowsRight(view).length === 0, { crashed: crashed(view), rows: rowsRight(view).slice(0, 5) });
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
					// Run alone with window.__checkOwnOnly, __checkCellsOnly and __checkTypingOnly all true.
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
						// Own 175 (step 1): a click on Basil and Mint typed: the cell opens reading Mint, the caret after it. Escape
						// selects it, and one Cmd+Z puts Basil back, selected.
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
						const beside = { x: daysTable.right + 30, y: daysTable.top + daysTable.height / 2 };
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

						// Own 180 (step 6): in Plants, Kind typed on the header cell Name keeps the freeze mark, and the rows still pin.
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
						check('Own 180: Kind typed on the Plants header cell Name keeps the freeze mark before it, and the header and Plant 1 still pin', kind.before === '0,0' && kind.open === '0,0' && kind.note === '%%freeze 2 1%% Kind' && kind.header === '%%freeze 2 1%% Kind' && kind.pinned[0] > 0 && kind.pinned[1] === kind.pinned[0], kind);

						// Deep in Frozen table 2000 by 12, x typed on a cell of the second pinned row opens it where it's pinned, reading x,
						// and the rows on screen stay where they were.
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

						// Own 183: far from the selected cell, a key opens it emptied, and nothing is typed over the table or composed in the
						// note; an input method's first key there likewise. CodeMirror can keep the cell's block in the page a while, and
						// draws it again as the cell opens, which takes the keyboard from its editor in that same task: the key is lost
						// then, and the cell takes the keyboard back once its block is drawn (`drawn` says which it was).
						view = await open('Table 2000 by 12');
						await sleep(1500);
						const bigText = view.state.doc.toString();
						let big = models(view)[0];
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

						// Own 184: a key on a selected cell of Table 2000 by 12 against Enter there: each key's round trip through the
						// window's debugger, and the handlers' own work, from the keydown's capture on the window to its end there, and for
						// the typed key on to its input's end.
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

						view = await open('Two report tables');
						await sleep(300);
						check('Own 185: nothing crashed, and the drawing matches the text', crashed(view) === 0 && rowsRight(view).length === 0, { crashed: crashed(view), rows: rowsRight(view).slice(0, 5) });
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
					// opens. Obsidian draws its menus. Run alone with window.__checkOwnOnly, __checkCellsOnly and __checkLinksOnly
					// all true.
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
					const textBefore = {};
					try {
						let view = await open('Links in cells');
						await sleep(400);
						textBefore.links = view.state.doc.toString();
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

						// Step 7: deep in Frozen table 2000 by 12, a pinned cell's link, and the work it takes.
						view = await open('Frozen table 2000 by 12');
						await sleep(800);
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

						// --- Hovering a link (BMT-143): the pointer resting on a link in a cell of the plugin's table shows its preview only
						// with Cmd held, as a link in the note's text does, or as Page preview's Editing view switch says, and never with
						// Page preview off in Core plugins. Real pointer moves and keys through the window's debugger, in Links in cells.
						// The switch is set in memory, and the core plugin turned off and on through app.internalPlugins, not Settings,
						// which opens a window of its own; both are put back.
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
						view = await open('Links in cells');
						check('Own 200: nothing crashed, the drawing matches the text, and Links in cells is as it was', crashed(view) === 0 && rowsRight(view).length === 0 && view.state.doc.toString() === textBefore.links, { crashed: crashed(view), rows: rowsRight(view).slice(0, 5) });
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
				// --- Freeze tables by default (BMT-140): the settings tab's Freeze tables, read and set through the tab's own
				// definitions and controls, since Obsidian 1.15 opens Settings in a popout window. A table with no mark of its own
				// freezes the default; its own mark wins, %%freeze 0 0%% included; Unfreeze and Freeze rows up to here on a table the
				// default freezes write a mark of its own. Alone with window.__checkOwnOnly, __checkCellsOnly and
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
					const textBefore = {};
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
						check('Own 202: the settings tab holds Freeze tables, a toggle, off, with its description, and Freeze rows and Freeze columns, 0 to 9, hidden while it\'s off', offSetting.toggle && offSetting.desc === 'Keeps the first rows and columns of every table in view as you scroll, unless the table has a freeze of its own.' && offSetting.on === false && offSetting.rows.join() === 'Freeze rows,dropdown,0123456789,false' && offSetting.columns.join() === 'Freeze columns,dropdown,0123456789,false', offSetting);

						// Own 203: turned on with Frozen tables open: Sheds, with no mark, freezes 1 and 1; Plants and Tools keep their own.
						let view = await open('Frozen tables');
						await sleep(400);
						textBefore.frozen = view.state.doc.toString();
						const shedsOff = await frozenAt(view, 'Sheds');
						await setTo('freezeTables', true);
						const on = { shedsOff, rows: tab?.getControlValue('freezeRows'), columns: tab?.getControlValue('freezeColumns'), shown: [shows('freezeRows'), shows('freezeColumns')], sheds: await frozenAt(view, 'Sheds'), plants: await frozenAt(view, 'Plants'), tools: await frozenAt(view, 'Tools') };
						check('Own 203: turned on, Freeze rows and Freeze columns show at 1 and 1, and with Frozen tables open Sheds, which has no mark, freezes 1 and 1 at once, while Plants and Tools keep their own', shedsOff === '0 0' && on.rows === '1' && on.columns === '1' && on.shown.join() === 'true,true' && on.sheds === '1 1' && on.plants === '2 1' && on.tools === '1 2', on);

						// Own 204: Table 2000 by 12, with no mark, freezes 1 and 1, and its header pins as the note scrolls down into it.
						view = await open('Table 2000 by 12');
						await sleep(500);
						textBefore.big = view.state.doc.toString();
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

						// Own 206: Unfreeze table on it writes %%freeze 0 0%%, so it stays unfrozen; Undo takes it back.
						const atOne = await selectCell(view, null, { row: 1, column: 0 });
						const unfroze = await command('unfreeze-table');
						const unfrozen = { atOne, unfroze, header: headerAt(view, null).slice(0, 24), frozen: await frozenAt(view, null) };
						await undo();
						unfrozen.undone = { mark: headerAt(view, null).includes('%%freeze'), frozen: await frozenAt(view, null) };
						check('Own 206: Unfreeze table on a table the default freezes writes %%freeze 0 0%%, which keeps it unfrozen, and Undo takes it back', atOne === '1,0' && unfroze !== false && unfrozen.header.includes('%%freeze 0 0%%') && unfrozen.frozen === '0 0' && !unfrozen.undone.mark && unfrozen.undone.frozen === '2 1', unfrozen);

						// Own 207: Freeze rows up to here from row 3 writes a mark of its own, 4 rows and the default's 1 column, which
						// keeps it when the default changes.
						const atThree = await selectCell(view, null, { row: 3, column: 0 });
						await command('freeze-rows');
						const own = { atThree, header: headerAt(view, null).slice(0, 24), frozen: await frozenAt(view, null) };
						await setTo('freezeColumns', '3');
						own.afterDefault = await frozenAt(view, null);
						await undo();
						own.undone = { mark: headerAt(view, null).includes('%%freeze'), frozen: await frozenAt(view, null) };
						check('Own 207: Freeze rows up to here on a table the default freezes writes a mark of its own, which keeps its freeze when the default changes, and Undo takes it back to the default', atThree === '3,0' && own.header.includes('%%freeze 4 1%%') && own.frozen === '4 1' && own.afterDefault === '4 1' && !own.undone.mark && own.undone.frozen === '2 3', own);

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
						off.header = headerAt(view, 'Plants').slice(0, 24);
						off.unfrozen = await frozenAt(view, 'Plants');
						await undo();
						off.undone = await frozenAt(view, 'Plants');
						check('Own 208: turned off, Table 2000 by 12 freezes nothing, Plants keeps its own freeze, and Unfreeze table on Plants takes its mark out, as before, and Undo puts it back', off.big === '0 0' && off.plants === '2 1' && off.sheds === '0 0' && off.at === '3,1' && !off.header.includes('%%freeze') && off.unfrozen === '0 0' && off.undone === '2 1', off);

						// Own 209: nothing crashed, the drawing matches the text, and both notes are as they were.
						const frozenView = view;
						const bigText = (await app.vault.read(app.vault.getAbstractFileByPath('Table 2000 by 12.md')));
						check('Own 209: nothing crashed, the drawing matches the text, and Frozen tables and Table 2000 by 12 are as they were', crashed(frozenView) === 0 && rowsRight(frozenView).length === 0 && frozenView.state.doc.toString() === textBefore.frozen && bigText === textBefore.big, { crashed: crashed(frozenView), rows: rowsRight(frozenView).slice(0, 5), frozen: frozenView.state.doc.toString() === textBefore.frozen, big: bigText === textBefore.big });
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
			} finally {
				preview.skew(0);
				preview.setClickSelects(clicksWere);
				preview.use(false);
				await sleep(300);
			}
			}

			// --- Obsidian's own tables, where the plugin's doesn't draw: a canvas card and a hover preview, in editing, and
			// every note once the copy of Obsidian's language can't be made, as after an Obsidian update. They draw as
			// Obsidian draws them without the plugin: its widget, with none of the plugin's keys or freezing. Last, since
			// it turns the plugin off and on, and the plugin's table has to come back after. Alone with
			// window.__checkOwnOnly, __checkCellsOnly and __checkFallbackOnly all true.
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
				// Any step that brings a minimized window forward is named, and the window minimized again at once.
				const ownWindow = window.electron.remote.getCurrentWindow();
				const minimizedAtStart = ownWindow.isMinimized();
				const guard = (step) => {
					if (!minimizedAtStart || ownWindow.isMinimized()) return;
					ownWindow.minimize();
					// A hover preview switched to editing always does it, so there it's only noted.
					results.push({ name: `Fallback: the window came forward at ${step}, and was minimized again`, ok: step === 'the hover preview' });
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
		for (const [path, text] of notesAtStart) {
			const file = app.vault.getAbstractFileByPath(path);
			if (file && (await app.vault.read(file)) !== text) {
				await app.vault.modify(file, text);
				results.push({ name: `note put back after the run: ${path}`, ok: true });
			}
		}
	} catch (error) {
		results.push({ name: 'putting the notes back', ok: false, detail: String(error) });
	}
	if (drewAtStart) app.plugins.plugins['selectable-tables']?.debug?.use(true);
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
