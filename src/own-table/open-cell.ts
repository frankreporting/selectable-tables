import { cursorDocEnd, cursorDocStart, isolateHistory, redo, selectDocEnd, selectDocStart, undo } from '@codemirror/commands';
import { Annotation, EditorSelection, type EditorState, type Extension, Transaction, type TransactionSpec } from '@codemirror/state';
import { EditorView, type KeyBinding, type ViewUpdate } from '@codemirror/view';
import { type App, editorInfoField, MarkdownView, Notice, Scope } from 'obsidian';
import { writesCell, writesTable } from '../editor/decide';
import { keptMarks } from '../editor/freeze-mark';
import { type OwnCell, openCells } from '../editor/layout';
import { type Cell, type Span, toCellEditor, toCellSource } from '../editor/table-text';
import { type CellEditor, type CellHooks, makeCellEditor, suggesting } from './cell-editor';
import { cellPlace, movedRow, type Padding, paddingFor, writeCell } from './cell-write';
import { Held, PAUSE, type Stamp } from './held';
import type { Click, Model } from './model';
import { timed } from './profile';
import { openValueList } from './value-list';

/**
 * An open cell of the plugin's table: an editor in the drawn cell, holding the cell's text as Obsidian's own cell holds
 * it. Typing is held in the cell and written to the note when it pauses, and before anything else reads or changes the
 * note (BMT-163, `held.ts`): a key written to the note has a long table read and drawn again. The note's history gets
 * the steps it got from a write a key, and the note's selection is put at the cell's caret with each write, so commands
 * act there. Each change to the note from anywhere else comes back into the cell, unless typing is held, which wins.
 */

/** How long typing pauses before it's written. The check script sets 0, which writes every change at once. */
let pause = PAUSE;

/** For the check script: the pause that writes held typing, in ms, for cells opened from now on, the default with no number. */
export function holdFor(ms?: number): number {
	pause = ms ?? PAUSE;
	return pause;
}

/** Writes a cell's text to the note with nothing else: for typing held by a cell that has closed, or can't open again. */
function writeText(setup: CellSetup, note: EditorView, model: Model, cell: Cell, text: string): void {
	// Only into the table the typing was made in: the editor may hold another note by now, or the table be gone.
	if (model.view !== note || !note.dom.isConnected || setup.draws?.(note, model) === false) return;
	const { doc } = note.state;
	const written = writeCell(doc, model, cell, toCellSource(text).text, paddingFor(doc, model, cell));
	if (written?.changes.length) note.dispatch({ changes: written.changes, annotations: writesCell.of(true), scrollIntoView: false });
}

/** Where the caret goes in a cell that opens: its text's start or end, all of it, a click, or the end of it emptied for typing over. */
export type At = 'start' | 'end' | 'all' | 'replace' | Click | { note: { anchor: number; head: number } };

/** On an open cell's drawn text, hidden by styles.css while its editor shows. */
const HIDDEN_CLASS = 'selectable-tables-open-text';

/** On a change the cell takes from the note, which isn't written back. */
const fromNote = Annotation.define<boolean>();

/** What the open cell needs from the plugin: its app, its fallback's notice, and the plain editor's extensions. */
export interface CellSetup {
	app: App;
	/** Extensions the plain editor takes besides its own, as Obsidian gives the borrowed one the plugin's. */
	plain: () => Extension;
	/** Escape in the cell: closes it and selects it, in two steps back to the table. */
	escape: (view: EditorView) => void;
	/**
	 * A paste of Obsidian's table data (`obsidian/table`, its JSON) into the cell: the cells are pasted from it on, as in
	 * Obsidian's own cell. Says whether it was cells; anything else is the editor's own paste.
	 */
	pasteCells?: (cell: OwnCell, json: string) => boolean;
	/**
	 * A fresh press of Tab in the table's last cell, or of Enter on its last row: a row is added below, and its cell opens,
	 * the first one for Tab, the same column for Enter. Says whether it added one, which the settings decide.
	 */
	addRow?: (cell: OwnCell, firstColumn: boolean) => boolean;
	/** Whether a table is still one the note's editor draws now: typing held by a cell that closed is written only then. */
	draws?: (note: EditorView, model: Model) => boolean;
}

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

/** The place in a cell's editor after `count` visible characters, counting a line break between its lines. */
function placeAfter(view: EditorView, count: number): number | null {
	let left = count;
	const lines = Array.from(view.contentDOM.querySelectorAll(':scope > .cm-line'));
	for (const [index, line] of lines.entries()) {
		const walker = line.ownerDocument.createTreeWalker(line, NodeFilter.SHOW_TEXT);
		for (let text = walker.nextNode() as Text | null; text; text = walker.nextNode() as Text | null) {
			// Widgets, such as a checkbox or a picture, aren't text the drawn cell counted.
			if (text.parentElement?.closest('[contenteditable="false"]')) continue;
			if (left <= text.length) {
				try {
					return view.posAtDOM(text, left);
				} catch {
					return null;
				}
			}
			left -= text.length;
		}
		if (index < lines.length - 1) {
			if (left === 0) return view.posAtDOM(line, line.childNodes.length);
			left--;
		}
	}
	return null;
}

export class OpenCell implements OwnCell {
	readonly editor: CellEditor;
	private readonly holder: HTMLDivElement;
	private readonly shown: HTMLElement | null;
	private padding: Padding;
	private syncing = false;
	private closed = false;
	/** Closing: its held typing is being written, and a write that fails doesn't close it again. */
	private closing = false;
	/** The typing held in the cell's editor, not yet in the note, and the timer that writes it at a pause. */
	private readonly held = new Held(pause);
	private timer = 0;
	/** Takes off what the cell listens to outside its editor. */
	private readonly unhook: (() => void)[] = [];
	/** The cell's key scope, Obsidian's current one while the cell's editor has the keyboard. */
	private scope: Scope | null = null;
	private readonly owner: MarkdownView | null;
	/** Whether the key being handled is a held key's repeat, read as each key comes in, before its bindings run. */
	private repeat = false;
	/** A change from elsewhere waits while a composition runs in the cell. */
	private waiting = false;
	/**
	 * Whether the cell's editor has the keyboard, kept by its focus events: an editor whose element a rewrite took out
	 * of the page no longer says it has the focus, and the note should take it then.
	 */
	private focused = false;

	private constructor(
		private readonly setup: CellSetup,
		readonly model: Model,
		readonly note: EditorView,
		public cell: Cell,
		readonly element: HTMLTableCellElement,
	) {
		const { doc } = note.state;
		const place = cellPlace(doc, model, cell);
		const text = toCellEditor(place?.source ?? '').text;
		this.padding = paddingFor(doc, model, cell);
		this.shown = element.querySelector<HTMLElement>(':scope > .table-cell-wrapper');
		// Hidden while it's open, as Obsidian hides its own cell's drawn text. The column keeps its width: it's fixed.
		this.shown?.addClass(HIDDEN_CLASS);
		this.holder = element.createDiv('table-cell-wrapper');
		const owner = note.state.field(editorInfoField, false);
		this.owner = owner instanceof MarkdownView ? owner : null;
		const hooks: CellHooks = {
			keys: this.keys(),
			events: [
				EditorView.domEventHandlers({ paste: (event) => this.pasteCells(event) }),
				// Returning true leaves out the editor's own scroll to its caret.
				EditorView.scrollHandler.of(() => !this.closed && this.model.carriesOpen()),
			],
			plain: setup.plain(),
			onUpdate: (update) => this.onCellUpdate(update),
		};
		this.editor = makeCellEditor(setup.app, note, owner instanceof MarkdownView ? owner : null, this.holder, text, hooks, () => {
			new Notice('Better Markdown Tables: cells open in a simpler editor for now, after an Obsidian update. Markdown shows as text until you leave the cell.');
		});
		element.closest('.cm-table-widget')?.addClass('has-focus');
		const content = this.editor.view.contentDOM;
		content.addEventListener('focusin', () => {
			this.focused = true;
			this.hearKeys(true);
		});
		// Focus that goes nowhere, as when the element leaves the page, still counts as the cell's. CodeMirror can move the
		// cell's block into a new box around a table's blocks as the note scrolls, without drawing it again, which takes the
		// keyboard from the editor: it takes it back, without scrolling, if nothing else has it.
		const boxOf = () => element.closest('.cm-table-widget')?.parentElement ?? null;
		let box = boxOf();
		content.addEventListener('focusin', () => (box = boxOf()));
		content.addEventListener('focusout', (event) => {
			// Held typing is written as the cell loses the keyboard, but after this event: the plugin's table can take the
			// cell's row out of the page while it works out a change to the note, which fires this in the middle of that
			// change, where a second one would redraw the rows under it.
			queueMicrotask(() => {
				if (!this.closed) this.flush();
			});
			this.hearKeys(false);
			if (event.relatedTarget) {
				this.focused = false;
				return;
			}
			queueMicrotask(() => {
				const page = content.ownerDocument;
				const active = page.activeElement;
				const moved = boxOf() !== box;
				if (!this.closed && moved && content.isConnected && (!active || active === page.body)) content.focus({ preventScroll: true });
			});
		});
		openCells.set(note, this);
		openCells.set(this.editor.view, this);
		this.writeBeforeOthers();
		if (this.editor.view.hasFocus) this.hearKeys(true);
	}

	/**
	 * Held typing is written before anything else can read or change the note: a press or a right-click anywhere, in the
	 * cell too, where a link can open another note; the cell losing the keyboard (above); the window hidden or closing,
	 * ahead of Obsidian's own save as it quits; and a key that may be a hotkey (`hearKeys`).
	 */
	private writeBeforeOthers(): void {
		const page = this.holder.ownerDocument;
		const win = page.defaultView ?? window;
		const write = () => void this.flush();
		win.addEventListener('pointerdown', write, true);
		win.addEventListener('contextmenu', write, true);
		win.addEventListener('beforeunload', write, true);
		page.addEventListener('visibilitychange', write);
		this.unhook.push(() => {
			win.removeEventListener('pointerdown', write, true);
			win.removeEventListener('contextmenu', write, true);
			win.removeEventListener('beforeunload', write, true);
			page.removeEventListener('visibilitychange', write);
			this.hearKeys(false);
		});
	}

	/**
	 * A key with Cmd, Ctrl or Option, or a function key, may be a hotkey, whose command may read the note or close its
	 * tab: held typing is written first. Obsidian runs hotkeys from a keydown listener on the window, in the capture
	 * phase, so before the cell's editor has the key: it asks its current key scope, then that scope's parents up to the
	 * app's, where the hotkeys are (`Keymap.onKeyEvent` and `Scope.handleKey`, read from 1.15.1). So while the cell's
	 * editor has the keyboard, a scope of the cell's own is the current one, its parent the note view's scope as it is
	 * then, which Find replaces while it's open. Its one listener hears every key, and answers nothing, so the key goes on
	 * up. A scope pushed after it, as a suggestion list's is, has the keys first, and its hotkeys run unheard.
	 */
	private hearKeys(on: boolean): void {
		const { keymap, scope: root } = this.setup.app;
		if (this.scope) keymap.popScope(this.scope);
		this.scope = null;
		if (!on || this.closed) return;
		this.scope = new Scope(this.owner?.scope ?? root);
		this.scope.register(null, null, (event) => {
			if (event.metaKey || event.ctrlKey || event.altKey || /^F\d+$/.test(event.key)) this.flush();
		});
		keymap.pushScope(this.scope);
	}

	/**
	 * Opens a cell of a table, closing any other cell open in the note, with the caret `at`. The cell's row has to be
	 * drawn; one that isn't is brought into view first, and opens once it's drawn. The editor takes the focus right
	 * away, inside a tap's own handler, which is what has iOS show the keyboard.
	 */
	static open(setup: CellSetup, model: Model, cell: Cell, at: At, focus = true): OpenCell | null {
		const note = model.view;
		if (!note || cell.row > model.count || cell.column >= model.grid.columns(cell.row)) return null;
		const open = openCells.get(note);
		// One whose element left the table's row is closed and opened anew: focusing its editor would show nothing (BMT-222).
		if (open instanceof OpenCell && open.model === model && open.cell.row === cell.row && open.cell.column === cell.column && model.holdsOpen(open.element)) {
			if (focus) open.editor.view.focus();
			return open;
		}
		open?.close();
		model.fillNow();
		const element = model.cellElement(cell);
		if (!element?.isConnected) {
			model.whenDrawn(cell, () => OpenCell.open(setup, model, cell, at, focus));
			return null;
		}
		const opened = new OpenCell(setup, model, note, cell, element);
		model.holdOpen(element.parentElement as HTMLTableRowElement, cell.column);
		if (focus) opened.editor.view.focus();
		opened.place(at);
		model.showCell(cell);
		return opened;
	}

	get view(): EditorView {
		return this.editor.view;
	}

	table(): Span | null {
		return this.model.view === this.note ? { from: this.model.from, to: this.model.to } : null;
	}

	/**
	 * A change made in the note right inside the cell's text, as Obsidian's editor commands make one at the note's
	 * selection (Bold, Insert link, Insert horizontal rule), is taken as a change to the cell's text and written as the
	 * cell writes, as Obsidian's table takes it into its open cell: line breaks and pipes it put there become `<br>`
	 * and `\|`, and the column is padded again, rather than splitting the row. Null for any other transaction.
	 */
	reconcile(tr: Transaction): TransactionSpec | null {
		if (this.closed || !tr.docChanged || tr.annotation(writesCell) || tr.annotation(writesTable) || tr.annotation(Transaction.remote)) return null;
		if (['undo', 'redo', 'set', 'input.type.compose'].some((event) => tr.isUserEvent(event))) return null;
		const doc = tr.startState.doc;
		const place = cellPlace(doc, this.model, this.cell);
		if (!place?.segment) return null;
		const from = place.line.from + place.segment.from;
		const to = place.line.from + place.segment.to;
		let inside = true;
		tr.changes.iterChangedRanges((changeFrom, changeTo) => {
			if (changeFrom < from || changeTo > to) inside = false;
		});
		if (!inside) return null;
		// The cell's text after the change, as the change left it in the note: padding off, and what it typed kept.
		const newFrom = tr.changes.mapPos(from, -1);
		const raw = tr.newDoc.sliceString(newFrom, tr.changes.mapPos(to, 1));
		const lead = raw.length - raw.replace(/^[ \t]+/, '').length;
		const text = raw.replace(/^[ \t]+/, '').replace(/[ \t]+$/, '');
		const shown = toCellEditor(text);
		const source = toCellSource(shown.text);
		const written = writeCell(doc, this.model, this.cell, source.text, this.padding);
		if (!written) return null;
		const map = (pos: number) => {
			const offset = clamp(pos - newFrom - lead, 0, text.length);
			return written.from + clamp(source.changes.mapPos(shown.changes.mapPos(offset, 1), 1), 0, source.text.length);
		};
		const { ranges, mainIndex } = tr.newSelection;
		const selection = EditorSelection.create(ranges.map((range) => EditorSelection.range(map(range.anchor), map(range.head))), mainIndex);
		this.padding = written.padding;
		const event = tr.annotation(Transaction.userEvent);
		return { changes: written.changes, selection, scrollIntoView: tr.scrollIntoView, ...(event ? { userEvent: event } : {}) };
	}

	/** For the check script: the cell's text as the note has it, unescaped, and as its editor has it. */
	texts(): { note: string | null; cell: string; written: string; source: string | null } {
		const place = cellPlace(this.note.state.doc, this.model, this.cell);
		const cell = this.editor.view.state.doc.toString();
		return { note: place ? toCellEditor(place.source).text : null, cell, written: toCellSource(cell).text, source: place?.source ?? null };
	}

	holds(from: number, to: number): boolean {
		const place = this.closed ? null : this.where();
		return !!place && from >= place.from && to <= place.to;
	}

	/** Where the cell's text is in the note now, its padding around it included. */
	private where(): { from: number; to: number; text: number } | null {
		const place = cellPlace(this.note.state.doc, this.model, this.cell);
		if (!place) return null;
		if (!place.segment) return { from: place.from, to: place.from, text: place.from };
		return { from: place.line.from + place.segment.from, to: place.line.from + place.segment.to, text: place.from };
	}

	private place(at: At): void {
		const view = this.editor.view;
		const length = view.state.doc.length;
		let selection: EditorSelection;
		if (at === 'replace') {
			this.typeOver();
			return;
		}
		if (at === 'start') selection = EditorSelection.single(0);
		else if (at === 'all') selection = EditorSelection.single(0, length);
		else if (at === 'end') selection = EditorSelection.single(length);
		else if ('note' in at) selection = this.fromNote(at.note) ?? EditorSelection.single(length);
		else {
			// Where the click landed in the drawn text, counted in visible characters, and found again in the editor's drawn
			// text, where Live Preview hides the markup the same way. Else where the click is in the editor.
			const counted = at.visible === null ? null : placeAfter(view, at.visible);
			const pos = counted ?? view.posAtCoords({ x: at.x, y: at.y });
			selection = EditorSelection.single(pos ?? length);
		}
		view.dispatch({ selection, scrollIntoView: true });
	}

	/**
	 * Empties the cell for typing over, as a spreadsheet's selected cell takes a key: a header cell keeps the table's
	 * settings, with a space after them, and the caret goes at the end; and its column's (BMT-207, BMT-218), with a space
	 * before them, after the caret, so what's typed is the column's name before its settings. The caret goes to the old text's end first, which
	 * puts the note's selection there before anything changes, so Undo puts it back in the cell. The emptying starts a step
	 * of the note's history of its own, and the key's typing, right after it and touching it, joins that step, so one Undo
	 * takes both back.
	 */
	private typeOver(): void {
		const view = this.editor.view;
		const text = view.state.doc.toString();
		view.dispatch({ selection: EditorSelection.single(text.length), scrollIntoView: true });
		const marks = this.cell.row === 0 ? keptMarks(text) : { before: '', after: '' };
		const before = marks.before ? `${marks.before} ` : '';
		const kept = before + (marks.after ? ` ${marks.after}` : '');
		if (text === kept) {
			if (kept.length !== before.length) view.dispatch({ selection: EditorSelection.single(before.length) });
			return;
		}
		view.dispatch({ changes: { from: 0, to: text.length, insert: kept }, selection: EditorSelection.single(before.length), userEvent: 'delete.selection', annotations: isolateHistory.of('before'), scrollIntoView: true });
	}

	/** Where a selection in the note's text falls in the cell's, or null when it isn't in the cell. */
	private fromNote({ anchor, head }: { anchor: number; head: number }): EditorSelection | null {
		const place = cellPlace(this.note.state.doc, this.model, this.cell);
		const where = this.where();
		// Undo can restore a range whose start is past its end, so its ends are put in order before they're used.
		if (!place || !where || Math.min(anchor, head) < where.from || Math.max(anchor, head) > where.to) return null;
		const shown = toCellEditor(place.source);
		const length = this.editor.view.state.doc.length;
		const map = (pos: number) => clamp(shown.changes.mapPos(clamp(pos - place.from, 0, place.source.length), 1), 0, length);
		return EditorSelection.single(map(anchor), map(head));
	}

	// The cell's keys ---------------------------------------------------------------------------------------------------

	/**
	 * An open cell keeps the arrows and the jump keys in its text: they stop at its ends, and never leave the cell. Moving
	 * around the table is the selected cell's, after Escape. Enter goes to the cell below, and Tab and Shift+Tab to the next
	 * and previous cell, each with its text selected, as Obsidian's cell has them (read from 1.15.1). At the table's end, a
	 * fresh press of Tab or Enter adds a row, as in Obsidian, while the setting *Tab and Enter add a row* is on, its
	 * default (Brian, 11/26); a held key's repeat stays, so holding Tab to run through the cells never adds one. Shift+Tab in
	 * the first cell does nothing. Suggestions, while they show, take the keys first. A select cell they go to opens its list.
	 */
	private keys(): KeyBinding[] {
		const live = (run: (view: EditorView) => boolean) => (view: EditorView) => !this.closed && !suggesting(this.setup.app) && run(view);
		// The jump keys go to the text's start or end, where CodeMirror's own Page Up and Down would move by a page and scroll
		// the note. The plugin's own binding for them, at a higher precedence, stands aside in this cell.
		const toStart = { run: live(cursorDocStart), shift: live(selectDocStart) };
		const toEnd = { run: live(cursorDocEnd), shift: live(selectDocEnd) };
		return [
			{
				any: (_, event) => {
					this.repeat = event.repeat;
					return false;
				},
			},
			{ key: 'PageUp', ...toStart },
			{ key: 'Mod-Home', ...toStart },
			{ mac: 'Cmd-ArrowUp', ...toStart },
			{ mac: 'Ctrl-ArrowUp', ...toStart },
			{ key: 'PageDown', ...toEnd },
			{ key: 'Mod-End', ...toEnd },
			{ mac: 'Cmd-ArrowDown', ...toEnd },
			{ mac: 'Ctrl-ArrowDown', ...toEnd },
			{ key: 'Tab', run: live(() => this.step('next')), shift: live(() => this.step('previous')) },
			{ key: 'Enter', run: live(() => this.step('down')) },
			{ key: 'Escape', run: live((view) => (this.setup.escape(view), true)) },
			{ key: 'Mod-z', run: () => this.history(undo), preventDefault: true },
			{ key: 'Mod-y', mac: 'Mod-Shift-z', run: () => this.history(redo), preventDefault: true },
			{ linux: 'Ctrl-Shift-z', run: () => this.history(redo), preventDefault: true },
			{ key: 'Mod-Shift-z', run: () => this.history(redo), preventDefault: true },
		];
	}

	/** The note's Undo or Redo, after held typing is written, so Undo takes that typing back first. */
	private history(run: typeof undo): boolean {
		this.flush();
		return run(this.note);
	}

	/**
	 * To the next or previous cell, or the one below, with its text selected. At the table's end, Tab and Enter add a row
	 * (`addRow`); otherwise, and at its start, the cell stays open.
	 */
	private step(way: 'next' | 'previous' | 'down'): boolean {
		let { row, column } = this.cell;
		const rows = this.model.count;
		const columns = this.model.grid.columns(row);
		if (way === 'next') {
			if (column + 1 < columns) column++;
			else if (row < rows) [row, column] = [row + 1, 0];
			else return this.addRow(true);
		} else if (way === 'previous') {
			if (column > 0) column--;
			else if (row > 0) [row, column] = [row - 1, columns - 1];
			else return true;
		} else if (row < rows) row++;
		else return this.addRow(false);
		const cell = { row, column };
		// A select cell's list opens instead, and closes this cell (BMT-208).
		if (!openValueList(this.setup.app, this.model, cell, null, true)) OpenCell.open(this.setup, this.model, cell, 'all');
		return true;
	}

	/** A row added below the last, on a fresh press only: Tab's opens at its first cell, Enter's in the same column. */
	private addRow(firstColumn: boolean): boolean {
		if (!this.repeat) this.setup.addRow?.(this, firstColumn);
		return true;
	}

	/** Cells copied from a table, pasted from this cell on; anything else on the clipboard is left to the editor. */
	private pasteCells(event: ClipboardEvent): boolean {
		const json = event.clipboardData?.getData('obsidian/table');
		if (this.closed || !json) return false;
		// The cells are pasted over the note's text, so typing held here is written first.
		this.flush();
		return !!this.setup.pasteCells?.(this, json);
	}

	// Writing to the note -----------------------------------------------------------------------------------------------

	private onCellUpdate(update: ViewUpdate): void {
		// The borrowed editor sets its text while it's made, before the cell has it.
		if (this.closed || this.syncing || !this.editor) return;
		let added = false;
		for (const tr of update.transactions) {
			if (tr.annotation(fromNote) || tr.isUserEvent('set') || (!tr.docChanged && !tr.selection)) continue;
			// Typing waits for a pause. Anything else, a caret move included, is written at once, after the typing before it.
			if (this.held.holds(tr)) {
				if (this.held.splits(tr)) this.flush(tr.startState);
				this.held.add(tr);
				added = true;
				continue;
			}
			this.flush(tr.startState);
			this.write(tr);
			if (this.closed) return;
		}
		if (this.closed) return;
		if (added) this.wait();
		// Only a change of the cell's height moves rows: a wider line, or a caret move, doesn't.
		if (update.heightChanged) this.model.cellResized();
		if (update.docChanged || update.selectionSet) this.followCaret();
	}

	/** Writes the held typing a pause after its last change, or at once with no pause set. */
	private wait(): void {
		const win = this.holder.ownerDocument.defaultView ?? window;
		win.clearTimeout(this.timer);
		if (this.held.pause <= 0) this.flush();
		else this.timer = win.setTimeout(() => this.flush(), this.held.pause);
	}

	/** Whether typing is held that the note doesn't have yet. */
	holding(): boolean {
		return !!this.held.run;
	}

	/**
	 * Writes the held typing to the note, in one change: the cell's text as its editor has it, or as it was in `from`,
	 * before a change that's written by itself. Called wherever something else is about to read or change the note; with
	 * nothing held it does nothing. Says whether nothing is left held. Inside an update of the note's editor, which takes
	 * no change, the typing stays held and is written right after the update, if the cell is still open; a cell that
	 * closes there writes its text itself (`close`).
	 */
	flush(from: EditorState = this.editor.view.state, again = false): boolean {
		(this.holder.ownerDocument.defaultView ?? window).clearTimeout(this.timer);
		const stamp = this.held.stamp();
		if (!stamp) return true;
		const spec = timed('cell', () => this.flushing(from, stamp));
		if (!spec) {
			this.held.drop();
			if (!this.closing) this.close();
			return true;
		}
		try {
			this.note.dispatch(spec);
		} catch (error) {
			if (again) console.error('Better Markdown Tables: typing in a cell could not be written to the note', error);
			else if (!this.closing) {
				queueMicrotask(() => {
					if (!this.closed) this.flush(undefined, true);
				});
			}
			return false;
		}
		this.held.end(stamp);
		return true;
	}

	/** What a write of the held typing sends the note, or null when the cell is gone. */
	private flushing(from: EditorState, stamp: Stamp): TransactionSpec | null {
		const source = toCellSource(from.doc.toString());
		const written = writeCell(this.note.state.doc, this.model, this.cell, source.text, this.padding);
		if (!written) return null;
		this.padding = written.padding;
		const length = source.text.length;
		const map = (pos: number) => written.from + clamp(source.changes.mapPos(pos, 1), 0, length);
		const { ranges, mainIndex } = from.selection;
		const selection = EditorSelection.create(
			ranges.map((range) => EditorSelection.range(map(range.anchor), map(range.head))),
			mainIndex,
		);
		const annotations: Annotation<unknown>[] = [writesCell.of(true), Transaction.time.of(stamp.time)];
		if (stamp.event) annotations.push(Transaction.userEvent.of(stamp.event));
		if (stamp.before) annotations.push(isolateHistory.of('before'));
		return { changes: written.changes, selection, annotations, scrollIntoView: false };
	}

	/** Forgets the held typing without writing it. */
	private drop(): void {
		(this.holder.ownerDocument.defaultView ?? window).clearTimeout(this.timer);
		this.held.drop();
	}

	/**
	 * Writes one change of the cell's editor to the note at once: only the characters that changed, escaped as Obsidian's
	 * cell escapes them, padded as the table is, with the change's user event, and the note's selection put at the same
	 * place in the cell's text, without scrolling.
	 */
	private write(tr: Transaction): void {
		const spec = timed('cell', () => this.writing(tr));
		if (!spec) return;
		const sent = this.note.state.update(spec);
		this.held.saw(sent);
		this.note.dispatch(sent);
	}

	/** What a write sends the note, or null when the cell is gone and closes. */
	private writing(tr: Transaction): TransactionSpec | null {
		const { note, model, cell } = this;
		const { doc } = note.state;
		const source = toCellSource(tr.newDoc.toString());
		let changes: { from: number; to: number; insert: string }[] = [];
		let from: number;
		if (tr.docChanged) {
			const written = writeCell(doc, model, cell, source.text, this.padding);
			if (!written) {
				this.close();
				return null;
			}
			changes = written.changes;
			from = written.from;
			this.padding = written.padding;
		} else {
			const place = cellPlace(doc, model, cell);
			if (!place) return null;
			from = place.from;
		}
		const length = source.text.length;
		const map = (pos: number) => from + clamp(source.changes.mapPos(pos, 1), 0, length);
		const { ranges, mainIndex } = tr.newSelection;
		const selection = EditorSelection.create(
			ranges.map((range) => EditorSelection.range(map(range.anchor), map(range.head))),
			mainIndex,
		);
		const annotations: Annotation<unknown>[] = [writesCell.of(true)];
		const event = tr.annotation(Transaction.userEvent);
		if (event && !event.startsWith('select')) annotations.push(Transaction.userEvent.of(event));
		const isolate = tr.annotation(isolateHistory);
		if (isolate) annotations.push(isolateHistory.of(isolate));
		return { changes, selection, annotations, scrollIntoView: false };
	}

	/** Puts the note's selection where the cell's caret is, after the note's update that moved it. */
	private mirrorSoon(): void {
		queueMicrotask(() => {
			// Held typing puts the selection there itself, with its write.
			if (this.closed || this.editor.view.composing || this.held.run) return;
			const { state } = this.editor.view;
			this.write(state.update({ selection: state.selection }));
		});
	}

	/**
	 * Keeps the caret in view sideways as it moves or the text grows, since no box scrolls the table on a computer, and
	 * clear of the rows and columns that pin, which the editor's own scroll to the caret can't see.
	 */
	private followCaret(): void {
		const view = this.editor.view;
		view.requestMeasure({
			key: this,
			read: () => {
				const coords = this.closed ? null : view.coordsAtPos(view.state.selection.main.head);
				return coords ? { coords, room: this.model.caretRoom(this.cell) } : null;
			},
			write: (found) => {
				if (found && !this.closed) this.model.showCaret(this.cell, found.coords, found.room);
			},
		});
	}

	// Taking the note's changes ------------------------------------------------------------------------------------------

	/**
	 * The note changed: a change from anywhere but this cell comes into it, with the cell's caret where the note's
	 * selection is, as long as that's in the cell. A selection anywhere else closes it; in another cell of the table,
	 * the caret rule then selects that cell. A cell whose row went, in a rewrite of the table, opens again at the same
	 * row and column while those exist.
	 */
	noteUpdate(update: ViewUpdate, before: readonly Model[], after: readonly Model[]): void {
		timed('cell', () => this.taking(update, before, after));
	}

	private taking(update: ViewUpdate, before: readonly Model[], after: readonly Model[]): void {
		if (this.closed) return;
		const others = update.transactions.filter((tr) => !tr.annotation(writesCell));
		if (!others.length) return;
		for (const tr of others) this.held.saw(tr);
		// An Undo or Redo that no key of the cell's ran, with typing still held: the typing goes, as if written and undone.
		if (this.held.run && others.some((tr) => tr.isUserEvent('undo') || tr.isUserEvent('redo'))) this.drop();
		if (!after.includes(this.model)) {
			// The table was found anew: by where it starts now, or else in the same place among the note's tables.
			const from = update.changes.mapPos(this.model.from, 1);
			const index = before.indexOf(this.model);
			const found = after.find((model) => model.from === from) ?? (before.length === after.length && index >= 0 ? after[index] : undefined);
			this.reopen(found ?? null);
			return;
		}
		if (!this.element.isConnected || !this.model.holdsOpen(this.element)) {
			// Its row was drawn again: a row put in or taken out above it, as Sync and a second pane send it, rewrites its
			// line too. The cell opens again in the row its line went to.
			const { model } = this;
			const back = update.changes.invertedDesc;
			const was = { from: back.mapPos(model.from, 1), to: back.mapPos(model.to, -1) };
			this.reopen(model, movedRow(update.startState.doc, was, update.state.doc, model, this.cell.row));
			return;
		}
		const row = this.model.rowOfOpen();
		if (row !== null) this.cell = { row, column: this.cell.column };
		// Obsidian's parser sends a change with no text about 120 ms after each key: with typing held, nothing to take,
		// and nothing for a composition to wait for, whose end would take the note's older text over what it composed.
		if (this.held.run && !others.some((tr) => tr.docChanged || tr.selection)) return;
		if (this.editor.view.composing) {
			this.waitForComposition();
			return;
		}
		this.take(others.some((tr) => tr.docChanged), others.some((tr) => tr.selection));
	}

	/** Takes the note's text and selection into the cell, or closes it when the selection left it. */
	private take(text: boolean, selection: boolean): void {
		const { note, model } = this;
		const { doc } = note.state;
		const place = cellPlace(doc, model, this.cell);
		if (!place) {
			this.close(true);
			return;
		}
		const view = this.editor.view;
		if (text) this.padding = paddingFor(doc, model, this.cell);
		if (this.held.run) {
			// Typing is held: it wins over the note's text for this cell, and the cell's caret over the note's selection,
			// which is where the last write left it. A selection put outside the cell still closes it, the typing written
			// right after this update.
			const { main } = note.state.selection;
			if (selection && !this.holds(Math.min(main.anchor, main.head), Math.max(main.anchor, main.head))) this.close(true);
			return;
		}
		const shown = toCellEditor(place.source);
		const now = view.state.doc.toString();
		const own = toCellSource(now);
		// Padding and trailing spaces typed are the same to the note, and so is a line break in code, which is written
		// `<br>` and reads back as `<br>`: only a change to the text the cell writes comes in.
		const same = shown.text === now || shown.text === now.trim() || own.text.trim() === place.source;
		const changes = text && !same ? { from: 0, to: now.length, insert: shown.text } : undefined;
		const { main } = note.state.selection;
		let next: EditorSelection | undefined;
		const inside = this.holds(Math.min(main.anchor, main.head), Math.max(main.anchor, main.head));
		if (inside) {
			// Mapped into the cell's text as it will be once the note's text is in. Text the cell keeps is mapped as the cell
			// wrote it, by its own text: a space typed at its end is padding to the note, which trims it from the cell's
			// source, and a caret after that space stays after it.
			let map: (pos: number) => number;
			if (changes) map = (pos) => clamp(shown.changes.mapPos(clamp(pos - place.from, 0, place.source.length), 1), 0, shown.text.length);
			else {
				const back = own.changes.invertedDesc;
				map = (pos) => clamp(back.mapPos(clamp(pos - place.from, 0, own.text.length), 1), 0, now.length);
			}
			next = EditorSelection.single(map(main.anchor), map(main.head));
			if (!changes && next.eq(view.state.selection)) next = undefined;
		} else if (selection) {
			this.close(true);
			return;
		} else if (changes) next = EditorSelection.single(Math.min(view.state.selection.main.head, shown.text.length));
		// A change that took the note's selection out of the cell without setting one, as a rewrite of the whole table
		// does, has the note's selection put back where the cell's caret is, so commands still act there.
		if (!inside && !selection) this.mirrorSoon();
		if (!changes && !next) return;
		this.syncing = true;
		try {
			view.dispatch({ changes, selection: next, annotations: fromNote.of(true), scrollIntoView: false });
		} finally {
			this.syncing = false;
		}
	}

	/** A composition runs in the cell: a change from elsewhere comes in once it ends, and never during it. */
	private waitForComposition(): void {
		if (this.waiting) return;
		this.waiting = true;
		const done = () => {
			this.editor.view.contentDOM.removeEventListener('compositionend', done);
			// CodeMirror ends its own composition after the event: the change comes in once it has.
			window.setTimeout(() => {
				this.waiting = false;
				if (!this.closed && !this.editor.view.composing) this.take(true, true);
			}, 0);
		};
		this.editor.view.contentDOM.addEventListener('compositionend', done);
	}

	/**
	 * The cell's row went from the page, as a rewrite of the whole table takes it: the cell opens again in the same
	 * column of `row`, the row its line went to or else the same row, with the caret where the note's selection is, if
	 * the table still has them. Typing held in the cell goes with it, into the cell that opens, or else straight to the note.
	 */
	private reopen(model: Model | null, row = this.cell.row): void {
		const focused = this.editor.view.hasFocus || this.focused;
		const { setup, note } = this;
		const cell = { row, column: this.cell.column };
		const carried = this.held.run ? this.editor.view.state : null;
		this.drop();
		this.close(focused);
		if (!model || model.view !== note) return;
		queueMicrotask(() => {
			if (model.view !== note || cell.row > model.count || cell.column >= model.grid.columns(cell.row)) return;
			// The caret goes where the note's selection is, if that's in the cell.
			const { anchor, head } = note.state.selection.main;
			const opened = openCells.get(note) ? null : OpenCell.open(setup, model, cell, { note: { anchor, head } }, focused);
			if (!carried) return;
			if (opened) opened.carry(carried);
			else writeText(setup, note, model, cell, carried.doc.toString());
		});
	}

	/** Takes the typing another cell held, and its caret, into this cell's editor, where it's held again. */
	private carry(from: EditorState): void {
		const view = this.editor.view;
		const text = from.doc.toString();
		if (text === view.state.doc.toString()) return;
		const { anchor, head } = from.selection.main;
		view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: EditorSelection.single(anchor, head), scrollIntoView: false });
	}

	// Closing -----------------------------------------------------------------------------------------------------------

	/**
	 * Closes the cell. Nothing typed is lost: typing still held is written to the note first, while the cell's row is
	 * still held as it is. With `keepKeys`, the note takes the keyboard if the cell had it, so keys keep working.
	 */
	close(keepKeys = false): void {
		if (this.closed || this.closing) return;
		this.closing = true;
		try {
			if (!this.flush()) {
				// Closed inside an update of the note's editor: the text goes to the note right after it, by itself.
				const { setup, note, model, cell } = this;
				const text = this.editor.view.state.doc.toString();
				this.drop();
				queueMicrotask(() => {
					try {
						writeText(setup, note, model, cell, text);
					} catch (error) {
						console.error('Better Markdown Tables: typing in a cell could not be written to the note', error);
					}
				});
			}
		} finally {
			this.closing = false;
		}
		this.closed = true;
		for (const off of this.unhook) off();
		const hadFocus = this.editor.view.hasFocus || this.focused;
		if (openCells.get(this.note) === this) openCells.delete(this.note);
		openCells.delete(this.editor.view);
		this.editor.destroy();
		this.holder.remove();
		this.shown?.removeClass(HIDDEN_CLASS);
		this.element.closest('.cm-table-widget')?.removeClass('has-focus');
		this.model.holdOpen(null, -1);
		// Not inside the note's update, which a change of focus would start again.
		if (keepKeys && hadFocus) {
			queueMicrotask(() => {
				const active = this.note.dom.ownerDocument.activeElement;
				if (this.note.dom.isConnected && !openCells.has(this.note) && (!active || active === this.note.dom.ownerDocument.body)) this.note.contentDOM.focus({ preventScroll: true });
			});
		}
	}
}
