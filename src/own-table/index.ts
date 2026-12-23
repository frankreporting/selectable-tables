import { ensureSyntaxTree, forceParsing, type Language, language, syntaxTree } from '@codemirror/language';
import { EditorState, type Extension, Prec, RangeSet, StateEffect, StateField, type Text, type Transaction } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, type PluginValue, ViewPlugin, type ViewUpdate, WidgetType } from '@codemirror/view';
import type { Tree } from '@lezer/common';
import { type App, editorEditorField, editorInfoField } from 'obsidian';
import { cellSelection } from '../editor/cells';
import { showsCellAfter } from '../editor/decide';
import { canFreeze } from '../editor/freeze';
import { inOwnCell, openCells, ownTables as ownTablesFacet } from '../editor/layout';
import { cellCaret, wholeTable } from '../editor/selected';
import { type Cell, frontmatterEnd, type Span } from '../editor/table-text';
import { endOfNextLine, findTables, type Found, lineChange, updateTables } from './find';
import { OBSIDIAN_ROW, ROW_CLASS } from './hide-rows';
import { isCopy, knownLanguages, languageCopy } from './language';
import { removeAnnouncer } from './announce';
import { BARS_CLASS, useBoxes, usesBars } from './bar';
import { CLICKS_CLASS, clickSelectsCells } from './cell-drag';
import { blockSpans } from './blocks';
import { BOX_CLASS, BOX_ID, type BoxRange, boxes, turned } from './boxes';
import { availableWidth, boxChanged, forgetMetrics, knownMetrics, lookChanged, metricsFor } from './metrics';
import { type Click, drawAhead, drawAsBefore, Model, skewEstimates } from './model';
import { profile, timed } from './profile';
import { Swipes, wheelStep } from './sideways';
import { linesOf } from './shape';
import { lineClassProp, treeRows } from './tree-rows';
import { FIND_CLASS, FLASH_CLASS, type Match } from './matches';
import { type CellSetup, holdFor, OpenCell } from './open-cell';
import { openValueList, valueLists } from './value-list';
import { forcePlain, missingPiece, plainBecause, resetFallback } from './cell-editor';

/**
 * The plugin's own table, for Live Preview notes: it draws each table Obsidian would draw, as one block, with only
 * the rows near the pane in the page, set up by tables.ts. The navigation layer (src/editor) runs on it, reading its tables through `ownTables` in layout.ts, and so do
 * the freeze commands and the freeze items of the right-click menu.
 */

/** On every editor while the plugin runs. styles.css scopes what it changes in tables to it. */
const ACTIVE_CLASS = 'selectable-tables';

/**
 * Find's matches and the Search pane's in the tables' text, from the decorations Obsidian lays over the note, which
 * the tables' blocks hide. Obsidian keeps them in a field, so they're a set of the decorations facet, not a function.
 */
function matchesIn(state: EditorState, spans: readonly Span[]): Match[][] {
	const found: Match[][] = spans.map(() => []);
	if (!spans.length) return found;
	for (const source of state.facet(EditorView.decorations)) {
		if (typeof source === 'function') continue;
		spans.forEach((span, index) => {
			source.between(span.from, span.to, (from, to, decoration) => {
				const name = (decoration.spec as { class?: unknown }).class;
				if (name === FIND_CLASS || name === FLASH_CLASS) found[index]!.push({ from, to, flash: name === FLASH_CLASS });
			});
		});
	}
	return found;
}

/**
 * The tables of one editor's state, where each was in this state, and the syntax tree they were found in. The
 * spans are kept here, not read back from the models, which follow the newest state.
 */
interface Tables {
	models: readonly Model[];
	spans: readonly Span[];
	decorations: DecorationSet;
	/** The box around each table drawn as more than one block. */
	wrappers: RangeSet<BoxRange>;
	tree: Tree | null;
}

const NO_BOXES = RangeSet.empty as RangeSet<BoxRange>;

const EMPTY: Tables = { models: [], spans: [], decorations: Decoration.none, wrappers: NO_BOXES, tree: null };

/** Asks the tables field to decorate the tables again, so CodeMirror takes their blocks' heights from their new shapes. */
const reshaped = StateEffect.define<null>();

/** Whether a transaction asks for the tables to be decorated again: new shapes, or a box's new direction. */
const redecorates = (tr: Transaction) => tr.effects.some((effect) => effect.is(reshaped) || effect.is(turned));

/** One block of a table drawn by the plugin: the whole table, or a run of its rows in a table of more than 100. */
class TableBlock extends WidgetType {
	constructor(
		readonly model: Model,
		readonly index: number,
		/** The table's shape when decorated, which gave CodeMirror the block's estimated height. */
		readonly shape: number,
	) {
		super();
	}

	eq(other: TableBlock): boolean {
		return other.model === this.model && other.index === this.index && other.shape === this.shape;
	}

	toDOM(view: EditorView): HTMLElement {
		return this.model.mount(view, metricsFor(view), this.index);
	}

	/** The same block with a new shape keeps its element: CodeMirror only takes its new height. */
	updateDOM(dom: HTMLElement): boolean {
		return this.model.isBlock(dom, this.index);
	}

	get estimatedHeight(): number {
		return this.model.shaped ? this.model.blockHeight(this.index) : -1;
	}

	/** Every event in the table is the table's: CodeMirror moves no caret for it. */
	ignoreEvent(): boolean {
		return true;
	}

	coordsAt(dom: HTMLElement, pos: number) {
		return this.model.coordsAt(this.index, pos);
	}
}

/** Whether a state's editor draws its own tables: its language is the copy, which hides them from Obsidian. */
const drawsTables = (state: EditorState) => !!lineClassProp && isCopy(state.facet(language));

/**
 * A block per table, over the same text as Obsidian's, or a block per 100 rows in a longer table, with a box around
 * them all. A table at the note's start or right below the frontmatter starts exclusively, as Obsidian's does, and
 * one at the note's end ends so. The blocks of a table come from its text, so they're right before it has a shape.
 */
function decorate(doc: Text, models: readonly Model[]): Pick<Tables, 'decorations' | 'wrappers'> {
	if (!models.length) return { decorations: Decoration.none, wrappers: NO_BOXES };
	const frontmatter = frontmatterEnd(doc);
	const ranges = [];
	const wrappers = [];
	for (const model of models) {
		const spans = blockSpans(doc, model);
		model.decoratedShape = model.shapeId;
		model.decoratedDir = model.direction;
		for (const [index, span] of spans.entries()) {
			ranges.push(
				Decoration.replace({
					widget: new TableBlock(model, index, model.shapeId),
					block: true,
					inclusiveStart: index > 0 || (model.from > 0 && model.from > frontmatter + 1),
					inclusiveEnd: span.to < doc.length,
				}).range(span.from, span.to),
			);
		}
		if (spans.length > 1) wrappers.push(boxes!.box(model.id, model.direction).range(model.from, model.to));
	}
	return { decorations: Decoration.set(ranges), wrappers: wrappers.length ? boxes!.set(wrappers) : NO_BOXES };
}

/** The runs of lines a language marks with a line class, in a text parsed whole: where it puts tables. */
function runsOf(text: string, lang: Language, lineClass: string): Span[] {
	const state = EditorState.create({ doc: text, extensions: lang });
	const tree = ensureSyntaxTree(state, state.doc.length, 20000);
	const runs: Span[] = [];
	if (!tree || !lineClassProp) return runs;
	const prop = lineClassProp;
	let last = -2;
	tree.iterate({
		enter(node) {
			const classes = node.type.prop(prop);
			if (classes === undefined) return undefined;
			if (` ${classes} `.includes(` ${lineClass} `)) {
				const line = state.doc.lineAt(node.from);
				const run = runs[runs.length - 1];
				if (run && line.number === last + 1) run.to = line.to;
				else runs.push({ from: line.from, to: line.to });
				last = line.number;
			}
			return false;
		},
	});
	return runs;
}

const spansOf = (found: readonly Found[]): Span[] => found.map(({ from, to }) => ({ from, to }));

/** Models after closing, once the update that dropped them is over. */
function retire(models: Iterable<Model>): void {
	const gone = Array.from(models);
	if (gone.length) queueMicrotask(() => gone.forEach((model) => model.destroy()));
}

/** The tables field, the editor plugin and the rest, for one copy of the plugin. */
export function ownTables(app: App, failed: () => void, cells: Omit<CellSetup, 'app'>) {
	const setup: CellSetup = { app, ...cells, draws: (note, model) => !!note.state.field(tables, false)?.models.includes(model) };
	// A select column's body cell opens its list of values under it (BMT-208); any other opens for editing.
	const open = (model: Model, cell: Cell, at: Click | 'replace' | null, focus = true) => openValueList(app, model, cell, at, focus) || OpenCell.open(setup, model, cell, at ?? 'end', focus) !== null;
	const select = (model: Model) => {
		const view = model.view;
		if (!view) return;
		if (!view.hasFocus) view.contentDOM.focus({ preventScroll: true });
		view.dispatch({ ...wholeTable({ from: model.from, to: model.to }, true), userEvent: 'select.pointer' });
	};

	const modelsFor = (state: EditorState, found: readonly Found[], before: readonly Model[]) => {
		const metrics = knownMetrics(state.field(editorEditorField, false) ?? null);
		return found.map((table) => {
			const model = table.was >= 0 ? before[table.was]! : new Model(app, table.from, table.to, select, open);
			model.from = table.from;
			model.to = table.to;
			// Shaped now, so CodeMirror has its height before it's drawn.
			model.ensureShape(state.doc, metrics);
			return model;
		});
	};

	const create = (state: EditorState): Tables => {
		if (!drawsTables(state)) return EMPTY;
		const tree = timed('tree', () => syntaxTree(state));
		const found = findTables(state.doc, treeRows(tree, lineClassProp!));
		const models = modelsFor(state, found, []);
		return { models, spans: spansOf(found), ...decorate(state.doc, models), tree };
	};

	const tables = StateField.define<Tables>({
		create: (state) => timed('field', () => create(state)),
		update: (value, tr) => timed('field', () => updateTablesField(value, tr)),
		provide: (field) => [EditorView.decorations.from(field, (value) => value.decorations), boxes ? boxes.facet.from(field, (value) => value.wrappers) : []],
	});

	/** The tables after a transaction: the same models where the tables are the same, and new ones for new tables. */
	function updateTablesField(value: Tables, tr: Transaction): Tables {
		const { state, startState } = tr;
		if (!drawsTables(state)) {
			retire(value.models);
			return EMPTY;
		}
		if (!value.tree || startState.facet(language) !== state.facet(language)) {
			retire(value.models);
			return create(state);
		}
		const tree = timed('tree', () => syntaxTree(state));
		if (!tr.docChanged && tree === value.tree) return redecorates(tr) ? { ...value, ...decorate(state.doc, value.models) } : value;
		const before = value.models;
		const found = updateTables(value.spans, tr.docChanged ? tr.changes : null, value.tree.length, startState.doc, state.doc, treeRows(tree, lineClassProp!));
		// Each table that was there before follows the change: a change in it takes the new text, row by row.
		for (const table of found) {
			if (table.was < 0) continue;
			const model = before[table.was]!;
			const old = value.spans[table.was]!;
			const change = tr.docChanged ? lineChange(tr.changes, startState.doc, state.doc, old.from, endOfNextLine(startState.doc, old.to)) : null;
			model.from = table.from;
			model.to = table.to;
			model.track(startState.doc, state.doc, linesOf(startState.doc, old), change, tr.docChanged ? tr.changes : null);
		}
		const used = new Set(found.map((table) => table.was));
		retire(before.filter((_, index) => !used.has(index)));
		const models = modelsFor(state, found, before);
		const spans = spansOf(found);
		// Mapped, a block that ends where text is inserted would take in the new text: drawn anew on any change.
		const same = !tr.docChanged && models.length === before.length && models.every((model, i) => model === before[i] && spans[i]!.from === value.spans[i]!.from && spans[i]!.to === value.spans[i]!.to);
		const drawn = same && !redecorates(tr) ? value : decorate(state.doc, models);
		return { models, spans, decorations: drawn.decorations, wrappers: drawn.wrappers, tree };
	}

	/**
	 * The table that's selected, which the table draws: the one the selection is exactly, as a press or Backspace below a
	 * table leaves it, or the one whose selected cell has the plugin's caret (BMT-159), so a table looks the same selected
	 * whole and holding a cell, as when the selection covered it then too.
	 */
	const selectedModel = (state: EditorState): Model | null => {
		const { ranges, main } = state.selection;
		if (ranges.length !== 1) return null;
		const models = state.field(tables, false)?.models;
		const caret = cellCaret(state);
		if (caret) return models?.find((model) => caret.from === model.from && caret.at >= model.from && caret.at <= model.to) ?? null;
		if (main.empty) return null;
		return models?.find((model) => main.from === model.from && main.to === model.to) ?? null;
	};

	const attributes = EditorView.editorAttributes.of((view) => ({
		class: [ACTIVE_CLASS, usesBars(view) ? BARS_CLASS : '', clickSelectsCells() ? CLICKS_CLASS : ''].filter(Boolean).join(' '),
	}));

	/**
	 * The tables, whole, for the navigation layer: its keys, its edit guard, and the selected cell, which the table
	 * draws. Typing over a table selected whole, and the guard on it, are the navigation layer's, as on Obsidian's.
	 */
	const forKeys = ownTablesFacet.of({
		spans: (state) => (drawsTables(state) ? (state.field(tables, false)?.spans ?? null) : null),
		table(view, from) {
			const value = view.state.field(tables, false);
			const index = value?.spans.findIndex((span) => span.from === from) ?? -1;
			return index >= 0 ? (value!.models[index] ?? null) : null;
		},
		pins: (view) => usesBars(view) && canFreeze(),
		cellAt(view, target) {
			const block = target.closest(`[${BOX_ID}]`);
			const id = block ? Number(block.getAttribute(BOX_ID)) : -1;
			const model = view.state.field(tables, false)?.models.find((each) => each.id === id && each.view === view);
			const cell = model?.cellAt(target);
			if (!model || !cell) return null;
			return { cell, table: () => (model.view === view && view.state.field(tables, false)?.models.includes(model) ? { from: model.from, to: model.to } : null) };
		},
	});

	/** Obsidian's commands, acting at the note's selection inside an open cell, write into the cell as it writes (open-cell.ts). */
	const cellCommands = EditorState.transactionFilter.of((tr) => {
		const view = tr.startState.field(editorEditorField, false);
		const cell = view ? openCells.get(view) : undefined;
		return cell instanceof OpenCell && cell.note === view ? (cell.reconcile(tr) ?? tr) : tr;
	});

	/**
	 * CodeMirror is about to scroll a range into view, as Undo and Redo do to the whole table: a selected cell waiting for
	 * that is shown on the measure after it, when the scroll has run. The scroll itself goes ahead, unless it's the one
	 * that puts a row held through a new layout back at the pane's top, which the table makes itself (BMT-213).
	 */
	const afterScrolls = EditorView.scrollHandler.of((view, range) => {
		let placed = false;
		for (const model of view.state.field(tables, false)?.models ?? []) {
			if (model.view !== view) continue;
			model.afterScroll();
			if (model.placeHeld(range.head)) placed = true;
		}
		return placed;
	});

	const tableEvents = EditorView.domEventHandlers({
		/**
		 * A press on the box around a table's blocks, beside the table, selects it, as a press on a table's one block
		 * does. CodeMirror would put the caret at a block's edge, in the table's text. Not on the box's scrollbar.
		 */
		mousedown(event, view) {
			const box = event.target as Node | null;
			if (event.button !== 0 || !box?.instanceOf(HTMLElement) || !box.hasClass(BOX_CLASS)) return false;
			if (event.offsetX >= box.clientWidth || event.offsetY >= box.clientHeight) return false;
			const id = Number(box.getAttribute(BOX_ID));
			const model = view.state.field(tables, false)?.models.find((each) => each.id === id);
			if (!model) return false;
			event.preventDefault();
			select(model);
			return true;
		},
	});

	const editors = new Set<Editor>();

	/** How long the room has to hold still before the tables are laid out again for it: longer than a frame, shorter than a glance. */
	const SETTLE_MS = 150;

	/** A table drawn in the editor: the room its box gives it, and the room its columns were fitted to, if they were. */
	interface Drawn {
		id: number;
		room: number;
		fit: number | null;
	}

	class Editor implements PluginValue {
		private models: readonly Model[];
		private width: number;
		/** Boxes CodeMirror puts around a table's blocks, as it puts them in the page. */
		private readonly boxes: MutationObserver;
		/** Classes that can set a table's width: a note's own `cssclasses` on its view, and a theme's on the page. */
		private readonly classes: MutationObserver;
		/** The first table drawn in the editor and the room its box gave, at the last room check; undefined before the first. */
		private drawnRoom: Drawn | null | undefined = undefined;
		/** The timer that lays the tables out again once the room has stopped changing, or 0. */
		private settle = 0;
		/** The tables' room may have changed while none was drawn: checked again when the note's drawn part moves. */
		private unsure = false;
		/** Each table's box width when it was last checked while drawn: a width already seen never lays it out again. */
		private readonly seen = new Map<number, number>();
		private redecorating = false;
		private readonly swipes = new Swipes();

		/** In an open cell's own editor, where Obsidian loads the plugin's extensions too: nothing to do. */
		private readonly inert: boolean;

		constructor(readonly view: EditorView) {
			this.inert = view.state.facet(inOwnCell);
			this.models = view.state.field(tables, false)?.models ?? [];
			this.width = -1;
			view.scrollDOM.addEventListener('scroll', this.onScroll, { passive: true });
			// Not passive, so a sideways swipe over a wide table can keep the note still. Obsidian already listens so on the
			// note's view, for Ctrl and the wheel to zoom, so a swipe's first event already waits for the page.
			view.contentDOM.addEventListener('wheel', this.onWheel, { passive: false });
			// The one header of a long table lies beside the note's text (header.ts), where that listener hears nothing.
			view.scrollDOM.addEventListener('wheel', this.onWheelBeside, { passive: false });
			// A touch starts the person's own scroll, which a long table with select columns reads for its speed (BMT-215).
			view.scrollDOM.addEventListener('touchstart', this.onInput, { passive: true });
			view.scrollDOM.addEventListener('touchmove', this.onInput, { passive: true });
			// So does a drag of the note's scrollbar, which sends the page only its press and its release (BMT-215).
			view.scrollDOM.addEventListener('pointerdown', this.onPress, { capture: true, passive: true });
			// CodeMirror makes a new box around a table's blocks whenever the first block it draws changes, and the new
			// one starts scrolled to the table's left edge: it's put back here, right after CodeMirror's update and
			// before the frame is drawn.
			this.boxes = new MutationObserver((records) => {
				for (const record of records) {
					for (const node of Array.from(record.addedNodes)) {
						if (!node.instanceOf(HTMLElement) || !node.hasClass(BOX_CLASS)) continue;
						const id = Number(node.getAttribute(BOX_ID));
						this.models.find((model) => model.id === id && model.view === view)?.placeBox(node);
					}
				}
			});
			this.boxes.observe(view.contentDOM, { childList: true });
			this.classes = new MutationObserver(() => this.checkRoom());
			if (!this.inert) {
				const note = view.dom.closest('.markdown-source-view');
				if (note) this.classes.observe(note, { attributes: true, attributeFilter: ['class'] });
				this.classes.observe(view.dom.ownerDocument.body, { attributes: true, attributeFilter: ['class'] });
			}
			editors.add(this);
		}

		private readonly onScroll = () => {
			if (this.pressed) for (const model of this.models) if (model.view === this.view) model.input(true);
			this.follow(true);
		};

		/**
		 * A button pressed on the note and not yet let go: its scrolls are the person's, whether they drag the scrollbar,
		 * which on a Mac lies over the note and takes no room, or drag text or a row past the pane's edge (BMT-215).
		 */
		private pressed = false;
		private pressWin: Window | null = null;

		private readonly onPress = (event: PointerEvent) => {
			if (event.button !== 0) return;
			this.pressed = true;
			if (this.pressWin) return;
			this.pressWin = this.view.dom.ownerDocument.defaultView ?? window;
			this.pressWin.addEventListener('pointerup', this.onRelease, true);
			this.pressWin.addEventListener('pointercancel', this.onRelease, true);
			this.pressWin.addEventListener('pointermove', this.onPressMove, true);
			this.pressWin.addEventListener('blur', this.onRelease);
		};

		/** No moves reach the page while the scrollbar is dragged, so a move with the button up means it was let go unheard. */
		private readonly onPressMove = (event: PointerEvent) => {
			if (!(event.buttons & 1)) this.onRelease();
		};

		/** For the checks: whether a press is held, and whether the window is still listened to for its release. */
		pressState(): { pressed: boolean; listening: boolean } {
			return { pressed: this.pressed, listening: this.pressWin !== null };
		}

		private readonly onRelease = () => {
			this.pressed = false;
			const win = this.pressWin;
			if (!win) return;
			this.pressWin = null;
			win.removeEventListener('pointerup', this.onRelease, true);
			win.removeEventListener('pointercancel', this.onRelease, true);
			win.removeEventListener('pointermove', this.onPressMove, true);
			win.removeEventListener('blur', this.onRelease);
		};

		/**
		 * The note scrolled, or CodeMirror changed its viewport or heights: the tables on the page draw the rows near the pane.
		 * Only a real scroll counts toward a scroll's speed (BMT-215).
		 */
		private follow(scrolled: boolean): void {
			for (const model of this.models) {
				if (model.view !== this.view) continue;
				if (!model.shown) {
					model.leftPage();
					continue;
				}
				if (scrolled) model.scrolled();
				else model.schedule();
				if (model.slides) model.placeBar();
			}
		}

		private readonly onInput = () => {
			for (const model of this.models) if (model.view === this.view) model.input();
		};

		/**
		 * A swipe over a wide table, on a computer: its sideways part moves the table, through its scrollbar, since no
		 * box scrolls it. A swipe that starts mostly sideways keeps the note still, and one that starts up or down
		 * leaves the table where it is, as in Obsidian's box, where the browser keeps a swipe to where it began.
		 */
		private readonly onWheel = (event: WheelEvent) => {
			// A scroll by the wheel or the trackpad while a new layout waits for the room to hold still: the row at the pane's
			// top then is held, not the one noted before (BMT-213).
			if (event.deltaY) {
				for (const model of this.models) {
					model.forgetLater();
					model.input();
				}
			}
			const step = wheelStep(event, this.view.scrollDOM.clientWidth);
			if (!step) return;
			const at = (event.target as Element | null)?.closest?.(`[${BOX_ID}]`);
			const id = at ? Number(at.getAttribute(BOX_ID)) : -1;
			const model = id >= 0 ? this.models.find((each) => each.id === id && each.view === this.view && each.slides) : undefined;
			const swipe = this.swipes.next(event.timeStamp, step, model ?? null, event.cancelable);
			if (swipe?.hold !== 'sideways') return;
			if (event.cancelable) event.preventDefault();
			(swipe.table as Model).slideBy(step.dx);
		};

		private readonly onWheelBeside = (event: WheelEvent) => {
			const target = event.target as Node | null;
			if (target && !this.view.contentDOM.contains(target)) this.onWheel(event);
		};

		update(update: ViewUpdate) {
			if (this.inert) return;
			const before = this.models;
			timed('editor', () => this.catchUp(update));
			// The open cell takes the note's changes from anywhere else, after the tables have taken them.
			const cell = openCells.get(update.view);
			if (cell instanceof OpenCell) cell.noteUpdate(update, before, this.models);
		}

		private catchUp(update: ViewUpdate) {
			this.models = update.state.field(tables, false)?.models ?? [];
			// The editor's own sizes, once it can be measured: a table shaped before, with another note's sizes or
			// none, in a tab behind another say, is shaped again with them.
			const metrics = this.models.length ? metricsFor(update.view) : null;
			for (const model of this.models) {
				if (model.view !== update.view) continue;
				model.ensureShape(update.state.doc, metrics);
				if (model.behind) model.refresh();
			}
			this.redecorate();
			if (update.selectionSet || update.docChanged) {
				const selected = selectedModel(update.state);
				for (const model of this.models) model.setSelected(model === selected);
			}
			// A freeze command's write, Undo or Redo that changed a table's header line: its selected cell is shown once the new
			// freeze is drawn.
			if (update.docChanged && update.transactions.some(showsCellAfter)) {
				const back = update.changes.invertedDesc;
				const old = update.startState.doc;
				for (const model of this.models) {
					if (model.view !== update.view) continue;
					const header = old.lineAt(Math.min(old.length, back.mapPos(model.from, 1)));
					if (update.changes.touchesRange(header.from, header.to)) model.showCellAfterFreeze();
				}
			}
			// Find and the Search pane mark their matches with effects; an edit moves those already in a table. Typing in a
			// cell, with no match anywhere, looks for none.
			const marked = update.transactions.some((tr) => tr.effects.length > 0);
			if (marked || (update.docChanged && this.models.some((model) => model.hasMatches))) {
				const spans = update.state.field(tables, false)?.spans ?? [];
				const matches = matchesIn(update.state, spans);
				// A table not drawn yet takes them too, for when Find's scroll brings it into view.
				this.models.forEach((model, index) => {
					if (!model.view || model.view === update.view) model.setMatches(matches[index] ?? [], update.state.doc);
				});
			}
			if (update.geometryChanged || (this.unsure && update.viewportChanged)) this.checkRoom();
			if (update.viewportChanged || update.heightChanged || update.geometryChanged) this.follow(false);
			// A row carried down with the note rides between scroll offsets that hold its place in the note: a change of
			// height above it moves that place (STA-93).
			if (update.heightChanged || update.docChanged || update.geometryChanged) for (const model of this.models) if (model.view === update.view) model.keepCarried();
		}

		/**
		 * The room the tables have may have changed, with the pane or a class: they're laid out again if the text's width
		 * changed, or the width a table's box gets, which can change alone (BMT-205). A drawn table's box is compared with
		 * the room its columns were fitted to, a read with no layout of its own. Only the first check, the first measure
		 * after a note opens in the pane, whose editor kept the last note's metrics, asks the hidden table when no table
		 * is drawn, since it costs a layout, up to 15 ms in a note with many rows drawn; later, a table that comes into view
		 * is checked then. The first check lays the tables out at once. Any other waits until the room has held still for
		 * `SETTLE_MS`: while a sidebar slides open, or a window is resized, the room changes every frame, and laying every
		 * table out again on each of them made the slide stutter.
		 */
		private checkRoom() {
			this.view.requestMeasure({
				key: this,
				read: (view) =>
					timed('room', () => {
						const width = availableWidth(view);
						const moved = this.width >= 0 && Math.abs(width - this.width) >= 1;
						const drawn = this.drawnRoomIn(view);
						const was = this.drawnRoom;
						const first = was === undefined;
						let off = false;
						if (drawn) {
							// A theme can leave a box a pixel or two off the room the hidden table reads: laid out again for a width
							// already seen, it would be laid out again after every redraw.
							const seen = this.seen.get(drawn.id);
							const changed = seen === undefined || Math.abs(drawn.room - seen) >= 0.5;
							off = changed && drawn.fit !== null && Math.abs(drawn.room - drawn.fit) >= 1;
						} else if (first && this.models.length > 0) off = boxChanged(view);
						return { width, drawn, first, refit: moved || off };
					}),
				write: ({ width, drawn, first, refit }, view) => {
					this.drawnRoom = drawn;
					if (drawn) this.seen.set(drawn.id, drawn.room);
					this.unsure = !drawn && this.models.length > 0;
					this.width = width;
					if (!refit) return;
					if (first) this.resize(view);
					else this.refitLater();
				},
			});
		}

		/**
		 * Lays the tables out again once the room has held still for `SETTLE_MS`: a change before then starts the wait again.
		 * The row at the pane's top is noted now, at the first change: until then a theme can stretch the table to its new
		 * box, and rows that wrap change height under the pane, so by the time the room holds still another row is there
		 * (BMT-213). One table holds a row at a time: a layout moves the note, and a table that CodeMirror briefly put in the
		 * page meanwhile held its own row and took the note there.
		 */
		private refitLater() {
			const mine = this.models.filter((model) => model.view === this.view);
			const holder = mine.find((model) => model.holding);
			for (const model of mine) {
				if (holder && model !== holder) model.holdNoneLater();
				else model.holdLater();
			}
			window.clearTimeout(this.settle);
			this.settle = window.setTimeout(() => {
				this.settle = 0;
				if (!this.view.dom.isConnected) {
					for (const model of this.models) model.dropLater();
					return;
				}
				this.view.requestMeasure({ key: this.settleKey, read: () => null, write: (_, view) => this.resize(view) });
			}, SETTLE_MS);
		}

		private readonly settleKey = {};

		/** The first table drawn in the editor, the room its box gives it now, and the room its columns were fitted to. */
		private drawnRoomIn(view: EditorView): Drawn | null {
			for (const model of this.models) {
				if (model.view !== view) continue;
				const room = model.boxRoom();
				if (room !== null) return { id: model.id, room, fit: model.fitRoom() };
			}
			return null;
		}

		/** The pane's width or the theme changed: every table is laid out again, once its editor can be measured. */
		resize(view: EditorView, look = false) {
			forgetMetrics(view);
			const metrics = metricsFor(view);
			for (const model of this.models) {
				model.resize(look);
				model.ensureShape(view.state.doc, metrics);
				if (model.view === view) model.refresh();
			}
			this.redecorate();
		}

		/**
		 * Tables shaped since they were decorated, before they had sizes or after the pane or the theme changed, are
		 * decorated again, after this update: CodeMirror keeps a block's height until it's drawn, and takes a block's
		 * estimated height only from a new decoration. A table laid out again for a new width holds the row at the pane's
		 * top: the same transaction scrolls it into view, so CodeMirror draws the part of the note around it, not the part
		 * the old scroll offset falls in among the new heights, and the table makes that scroll itself (`placeHeld`).
		 */
		private redecorate() {
			if (this.redecorating || !this.models.some((model) => model.shapeId !== model.decoratedShape)) return;
			this.redecorating = true;
			queueMicrotask(() => {
				this.redecorating = false;
				const doc = this.view.state.doc;
				let held: number | null = null;
				for (const model of this.models) {
					if (model.view !== this.view) continue;
					const at = model.heldPlace(doc);
					if (at === null) continue;
					if (held === null) {
						held = at;
						model.sendingHold();
					} else model.dropHold();
				}
				if (!this.view.dom.isConnected) {
					for (const model of this.models) model.dropHold();
					return;
				}
				this.view.dispatch({ effects: held === null ? reshaped.of(null) : [reshaped.of(null), EditorView.scrollIntoView(held, { y: 'start' })] });
			});
		}

		destroy() {
			const cell = openCells.get(this.view);
			if (cell instanceof OpenCell) cell.close();
			this.view.scrollDOM.removeEventListener('scroll', this.onScroll);
			this.view.contentDOM.removeEventListener('wheel', this.onWheel);
			this.view.scrollDOM.removeEventListener('wheel', this.onWheelBeside);
			this.view.scrollDOM.removeEventListener('touchstart', this.onInput);
			this.view.scrollDOM.removeEventListener('touchmove', this.onInput);
			this.view.scrollDOM.removeEventListener('pointerdown', this.onPress, true);
			this.onRelease();
			this.boxes.disconnect();
			this.classes.disconnect();
			window.clearTimeout(this.settle);
			removeAnnouncer(this.view);
			editors.delete(this);
			retire(this.models);
		}
	}

	// Without CodeMirror's boxes around blocks, in an older Obsidian, a large table can't be drawn as blocks: tables
	// stay Obsidian's, and the plugin says so once.
	const unsupported = ViewPlugin.define(() => {
		queueMicrotask(failed);
		return {};
	});

	return {
		extension: (boxes ? [Prec.highest(tables), languageCopy(failed), ViewPlugin.fromClass(Editor), valueLists, attributes, forKeys, Prec.highest(tableEvents), cellCommands, afterScrolls] : unsupported) as Extension,
		/**
		 * Obsidian's `css-change`, a new theme, font or snippet, or a font that finished loading: every table is laid
		 * out again, with text measured anew, since a font that loads measures differently under the same name.
		 */
		themeChanged() {
			lookChanged();
			for (const editor of editors) editor.resize(editor.view, true);
		},
		/**
		 * Typing held in an open cell is written to its note (BMT-163): before the plugin's table is turned off or the
		 * plugin unloads, which take the cell away inside an update of the note's editor, where nothing can be written.
		 */
		writeHeld() {
			for (const editor of editors) {
				const cell = openCells.get(editor.view);
				if (cell instanceof OpenCell) cell.flush();
			}
		},
		/** The setting *Freeze tables* changed: every table reads its freeze again, and pins what it now freezes (BMT-140). */
		freezeChanged() {
			for (const editor of editors) for (const model of editor.view.state.field(tables, false)?.models ?? []) model.refresh();
		},
		/** For the check script: an editor's tables, every table found from scratch, and where each parser puts tables. */
		debug: {
			models: (view: EditorView) => view.state.field(tables, false)?.models ?? [],
			/** The note's selected cell, and where a range of cells started, if one is selected. */
			cells: (view: EditorView) => {
				const cells = view.plugin(cellSelection);
				return cells ? { selected: cells.selected, anchor: cells.anchor } : null;
			},
			/** The note's open cell, its editor, and why cells open in the plain editor, if they do. */
			openCell: (view: EditorView) => openCells.get(view) ?? null,
			/** Whether a press on the note is held, and listened to for its release (BMT-215). */
			pressState: (view: EditorView) => Array.from(editors).find((editor) => editor.view === view)?.pressState() ?? null,
			/** The pause that writes a cell's held typing, in ms, for cells opened from now on: 0 writes every change at once, and no number puts the default back. */
			holdFor,
			plainBecause,
			forcePlain,
			resetFallback,
			missingPiece: (view: EditorView) => missingPiece(app, view.state.field(editorInfoField, false) as never),
			/** Which piece the borrowed editor would miss with this owner, as with one an Obsidian update changed. */
			missingPieceOf: (owner: object) => missingPiece(app, owner),
			scan: (state: EditorState) => (lineClassProp && drawsTables(state) ? findTables(state.doc, treeRows(syntaxTree(state), lineClassProp)) : []),
			drawsTables,
			forceParse: (view: EditorView) => forceParsing(view, view.state.doc.length, 10000),
			/** Runs of lines Obsidian's language marks as table rows, and the copy, in a text parsed whole. */
			runs: (text: string, view: EditorView) => {
				const { obsidian, copy } = knownLanguages(view);
				return { obsidian: obsidian && runsOf(text, obsidian, OBSIDIAN_ROW), copy: copy && runsOf(text, copy, ROW_CLASS) };
			},
			skew: skewEstimates,
			profile,
			/**
			 * Checks: rows are drawn only to `px` past the pane, less than 0 leaving part of it to empty rows, or as usual with
			 * null, so the empty rows that stand in for rows not drawn can be looked at with the table still (BMT-149).
			 */
			drawAhead(px: number | null) {
				drawAhead(px);
				for (const editor of editors) for (const model of editor.view.state.field(tables, false)?.models ?? []) model.schedule(true);
			},
			/** Comparing by hand and timing runs: rows drawn as before BMT-176, 1,500 px past the pane both ways, or as now. */
			drawAsBefore(on: boolean) {
				drawAsBefore(on);
				for (const editor of editors) for (const model of editor.view.state.field(tables, false)?.models ?? []) model.schedule(true);
			},
			/** Timing runs: tables scroll sideways in their box again, as before the scrollbar, to compare against. */
			boxes(on: boolean) {
				useBoxes(on);
				for (const editor of editors) {
					editor.view.dispatch({});
					for (const model of editor.view.state.field(tables, false)?.models ?? []) model.placeBar();
				}
			},
		},
	};
}
