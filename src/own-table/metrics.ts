import type { EditorView } from '@codemirror/view';
import { Platform } from 'obsidian';
import type { Measure, Metrics } from './estimate';
import { PILL_CLASS, PILLS_CLASS, SELECT_CELL_CLASS } from './pills';

/**
 * The theme's fonts and sizes for a table, read once per editor from a hidden table built as Obsidian builds its
 * own, so the plugin can lay out a table from its text before drawing it. A change of look reads them again.
 */

const metricsOf = new WeakMap<EditorView, { metrics: Metrics; look: number }>();
/**
 * Counts changes of look. Metrics read before the latest are out of date in every editor, including editors whose
 * tables are Obsidian's at the time: an editor whose tables were Obsidian's, a note opened before the plugin's table
 * took over say, would otherwise lay them out with the theme before (STA-88's hand check).
 */
let look = 0;
/** The last note's metrics, for a table laid out before its own editor has been measured. */
let latest: Metrics | null = null;

const px = (value: string) => parseFloat(value) || 0;
const fontOf = (style: CSSStyleDeclaration) => `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;

/** The cells a probe holds: three columns, since themes pad a table's first and last columns differently, and one alone. */
function probeTable(): HTMLElement {
	const probe = createDiv({ cls: 'cm-embed-block cm-table-widget markdown-rendered selectable-tables-probe' });
	const wrapper = probe.createDiv('table-wrapper');
	const cell = (row: HTMLTableRowElement, tag: 'th' | 'td', fill?: (wrap: HTMLElement) => void) => {
		const wrap = row.createEl(tag).createDiv('table-cell-wrapper');
		if (fill) fill(wrap);
		else wrap.setText('Hg');
	};
	const table = wrapper.createEl('table', { cls: 'table-editor' });
	const head = table.createEl('thead').createEl('tr');
	for (let c = 0; c < 3; c++) cell(head, 'th');
	const row = table.createEl('tbody').createEl('tr');
	cell(row, 'td', (wrap) => {
		wrap.appendText('Hg ');
		wrap.createEl('code', { text: 'x' });
		wrap.appendText(' ');
		wrap.createEl('a', { cls: 'tag', text: '#t' });
		wrap.appendText(' ');
		wrap.createEl('strong', { text: 'b' });
		wrap.appendText(' ');
		wrap.createEl('a', { cls: 'external-link', text: 'e', href: 'https://example.com' });
		wrap.appendText(' ');
		wrap.createEl('mark', { text: 'm' });
	});
	// A select cell's pills (BMT-207), as the table draws them, for their font, their padding and borders, and the gap between.
	cell(row, 'td', (wrap) => {
		wrap.parentElement?.addClass(SELECT_CELL_CLASS);
		wrap.addClass(PILLS_CLASS);
		for (const text of ['Hg', 'x']) wrap.createSpan({ cls: ['multi-select-pill', PILL_CLASS], text });
	});
	cell(row, 'td');
	const single = wrapper.createEl('table', { cls: 'table-editor' });
	cell(single.createEl('thead').createEl('tr'), 'th');
	// Three rows, for the height of one between two others.
	const rows = single.createEl('tbody');
	for (let r = 0; r < 3; r++) cell(rows.createEl('tr'), 'td');
	return probe;
}

/** A hidden stand-in for an editor's content, holding `probe`, in the page until it's removed. */
function standIn(view: EditorView, probe: HTMLElement): HTMLElement {
	const content = view.contentDOM;
	const stand = createDiv();
	stand.className = `${content.className} selectable-tables-probe-content`;
	stand.style.width = `${content.offsetWidth}px`;
	stand.appendChild(probe);
	(content.parentElement ?? view.dom).appendChild(stand);
	return stand;
}

/**
 * How narrow and how wide a cell's content can be, measured as a browser lays out a table, for a cell that holds a
 * picture or a player, whose size the text can't tell. A copy of the cell sits alone in a hidden table where a table
 * does, so a theme's rules for pictures in tables reach it: squeezed, it takes its narrowest, and given all the room
 * it wants, its widest. The room the cell takes beside its content is left out, as in `Words`. A picture that has
 * loaded measures at once in its copy, from the browser's memory.
 */
export function measureContent(view: EditorView, cell: HTMLTableCellElement, metrics: Metrics): { min: number; max: number } {
	const probe = createDiv({ cls: 'cm-embed-block cm-table-widget markdown-rendered selectable-tables-probe' });
	const wrapper = probe.createDiv('table-wrapper');
	const table = wrapper.createEl('table', { cls: 'table-editor' });
	const copy = cell.cloneNode(true) as HTMLTableCellElement;
	(cell.localName === 'th' ? table.createEl('thead') : table.createEl('tbody')).createEl('tr').appendChild(copy);
	const stand = standIn(view, probe);
	try {
		wrapper.addClass('selectable-tables-squeezed');
		const min = copy.getBoundingClientRect().width;
		wrapper.removeClass('selectable-tables-squeezed');
		wrapper.addClass('selectable-tables-spread');
		const max = copy.getBoundingClientRect().width;
		const side = metrics.side.only;
		return { min: Math.max(0, min - side), max: Math.max(0, max - side) };
	} finally {
		stand.remove();
	}
}

/** The width a probe's box gives a table: its own width less its padding. */
function roomIn(probe: HTMLElement): number {
	const box = getComputedStyle(probe);
	return probe.clientWidth - px(box.paddingLeft) - px(box.paddingRight);
}

/**
 * Reads an editor's table metrics. Its editor has to be in the page. The probe sits where a table does, in a hidden
 * stand-in for the editor's content as wide as it, with its classes, so a theme's rules for a table in the note's
 * content reach it (Typewriter's cell padding, Minimal's table width), and it takes the width a table's box has
 * there. The stand-in is beside the content, not in it, which CodeMirror would take for an edit.
 */
function read(view: EditorView): Metrics {
	const probe = probeTable();
	const stand = standIn(view, probe);
	try {
		const style = (el: Element | null) => getComputedStyle(el ?? probe);
		const th = probe.querySelector('th');
		const tds = Array.from(probe.querySelectorAll('tbody td'));
		const td = tds[0] ?? null;
		const wrap = td?.firstElementChild ?? null;
		const tableStyle = style(probe.querySelector('table'));
		const collapsed = tableStyle.borderCollapse === 'collapse';
		// Joined borders lie half in each cell beside them; a theme that keeps them apart has each cell hold its own whole.
		const sideOf = (cell: Element | undefined) => {
			if (!cell) return 0;
			const a = style(cell);
			const b = style(cell.firstElementChild);
			return px(a.paddingLeft) + px(a.paddingRight) + px(b.paddingLeft) + px(b.paddingRight) + (px(a.borderLeftWidth) + px(a.borderRightWidth)) / (collapsed ? 2 : 1);
		};
		const across = (s: CSSStyleDeclaration) => px(s.paddingLeft) + px(s.paddingRight) + px(s.borderLeftWidth) + px(s.borderRightWidth);
		const inset = (cell: Element | undefined, edge: 'paddingLeft' | 'paddingRight' | 'paddingTop') => (cell ? px(style(cell)[edge]) + px(style(cell.firstElementChild)[edge]) : 0);
		const tdStyle = style(td);
		const first = style(tds[0] ?? null);
		const last = style(tds[2] ?? null);
		const thStyle = style(th);
		const wrapStyle = style(wrap);
		const code = style(probe.querySelector('code'));
		const tag = style(probe.querySelector('.tag'));
		const mark = style(probe.querySelector('mark'));
		const external = style(probe.querySelector('.external-link'));
		const box = style(probe);
		const available = roomIn(probe);
		const pill = probe.querySelector(`.${PILL_CLASS}`);
		const pillStyle = style(pill);
		const pillsStyle = style(probe.querySelector(`.${PILLS_CLASS}`));
		const fonts = {
			body: fontOf(tdStyle),
			head: fontOf(thStyle),
			code: fontOf(code),
			tag: fontOf(tag),
			bold: fontOf(style(probe.querySelector('strong'))),
			pill: fontOf(pillStyle),
		};
		// The line between two rows, as a row between two others is laid out: a theme may draw it on the row or its cells, on
		// one side only, for all but the last row, or not at all.
		const text = (px(tdStyle.lineHeight) || px(tdStyle.fontSize) * 1.3) + px(wrapStyle.paddingTop) + px(wrapStyle.paddingBottom) + px(tdStyle.paddingTop) + px(tdStyle.paddingBottom);
		const line = (tds[4]?.parentElement?.getBoundingClientRect().height ?? 0) - text;
		const metrics: Metrics = {
			fonts,
			extra: {
				code: across(code),
				tag: across(tag),
				link: px(external.paddingLeft) + px(external.paddingRight),
				mark: across(mark) + px(mark.marginLeft) + px(mark.marginRight),
				pill: across(pillStyle),
			},
			pillGap: px(pillsStyle.columnGap),
			pillLineGap: px(pillsStyle.rowGap),
			side: { first: sideOf(tds[0]), middle: sideOf(tds[1]), last: sideOf(tds[2]), only: sideOf(tds[3]) },
			inset: { left: inset(tds[1], 'paddingLeft'), right: inset(tds[1], 'paddingRight'), top: inset(tds[1], 'paddingTop'), first: inset(tds[0], 'paddingLeft'), last: inset(tds[2], 'paddingRight') },
			padY: px(wrapStyle.paddingTop) + px(wrapStyle.paddingBottom) + px(tdStyle.paddingTop) + px(tdStyle.paddingBottom),
			// Rounded down to nothing by a hair at some sizes. A height that makes no sense is a row the theme restyles.
			border: line > -0.5 && line < 8 ? Math.max(0, Math.round(line * 10) / 10) : px(tdStyle.borderLeftWidth) || 1,
			tableBorder: px(tableStyle.borderLeftWidth) + px(tableStyle.borderRightWidth),
			// Joined, the wider of the table's and the outer cell's border wins, and half of it lies outside the columns.
			outer: (Math.max(px(tableStyle.borderLeftWidth), px(first.borderLeftWidth)) + Math.max(px(tableStyle.borderRightWidth), px(last.borderRightWidth))) / 2,
			firstExtra: (px(first.borderLeftWidth) + px(first.borderRightWidth)) / 2,
			lineHeight: px(tdStyle.lineHeight) || px(tdStyle.fontSize) * 1.3,
			headLineHeight: px(thStyle.lineHeight) || px(thStyle.fontSize) * 1.3,
			minColumn: Math.max(px(tdStyle.minWidth), px(thStyle.minWidth)),
			available,
			pad: px(box.paddingTop) + px(box.paddingBottom),
			padTop: px(box.paddingTop),
			collapsed,
			spacing: collapsed ? 0 : px(tableStyle.borderSpacing.split(' ')[0] ?? ''),
			keepSpaces: wrapStyle.whiteSpaceCollapse === 'break-spaces' || wrapStyle.whiteSpace === 'break-spaces',
			// The probe's cells are tiny, so a table as wide as the room is one the theme stretches.
			stretch: (probe.querySelector('table')?.getBoundingClientRect().width ?? 0) >= available - 1,
			// Obsidian runs in WebKit only on an iPhone or iPad.
			webkit: Platform.isIosApp,
		};
		// Read last, as the samples go in the probe's cells. Scales are kept by font, so a pill's font, most often the
		// body's, is sampled only when it's a font of its own: a theme's pill styles would otherwise set every cell's scale.
		const sampled: [string, Element | null][] = [
			[fonts.body, wrap],
			[fonts.head, th?.firstElementChild ?? null],
			[fonts.code, probe.querySelector('code')],
			[fonts.tag, probe.querySelector('.tag')],
			[fonts.bold, probe.querySelector('strong')],
		];
		if (!sampled.some(([font]) => font === fonts.pill)) sampled.push([fonts.pill, pill]);
		readScales(sampled);
		return metrics;
	} finally {
		stand.remove();
	}
}

/** Whether two editors' metrics are the same, so tables shaped with one needn't be shaped again for the other. */
function same(a: Metrics, b: Metrics): boolean {
	return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * An editor's metrics, read the first time they're asked for. An editor that isn't laid out, in a tab behind
 * another say, has no sizes to read: it gets the last note's until it is.
 */
export function metricsFor(view: EditorView): Metrics | null {
	const known = current(view);
	if (known) return known;
	if (!view.dom.isConnected || view.contentDOM.clientWidth === 0) return latest;
	const fresh = read(view);
	const metrics = latest && same(latest, fresh) ? latest : fresh;
	metricsOf.set(view, { metrics, look });
	latest = metrics;
	return metrics;
}

/** An editor's metrics if read since the last change of look. */
function current(view: EditorView): Metrics | null {
	const known = metricsOf.get(view);
	return known && known.look === look ? known.metrics : null;
}

/** An editor's metrics if read already, or the last note's. */
export function knownMetrics(view: EditorView | null): Metrics | null {
	return (view && current(view)) ?? latest;
}

/** The look changed, a theme, a font or a snippet: every editor's metrics and the text widths kept are out of date. */
export function lookChanged(): void {
	look++;
	latest = null;
	widths.clear();
	scales.clear();
}

/** Forgets an editor's metrics, after its width or the theme changed. */
export function forgetMetrics(view: EditorView): void {
	metricsOf.delete(view);
}

/**
 * Whether the width a table's box gets in an editor is no longer the one its metrics were read with, measured in the
 * same hidden table. The box can change width while the text keeps its own: a theme's table width that follows the
 * pane, as Baseline's wider widths do, with the text at its line width, or a class that sets it, a note's own
 * `cssclasses` say (BMT-205). False for an editor not measured since the last change of look, whose metrics are read
 * afresh anyway.
 */
export function boxChanged(view: EditorView): boolean {
	const known = current(view);
	if (!known || !view.dom.isConnected || view.contentDOM.clientWidth === 0) return false;
	const probe = probeTable();
	const stand = standIn(view, probe);
	try {
		return Math.abs(roomIn(probe) - known.available) >= 0.5;
	} finally {
		stand.remove();
	}
}

/** The width an editor's tables can take now, to tell whether its metrics are out of date. */
export function availableWidth(view: EditorView): number {
	const content = getComputedStyle(view.contentDOM);
	return view.contentDOM.clientWidth - px(content.paddingLeft) - px(content.paddingRight);
}

const context = createEl('canvas').getContext('2d');
const widths = new Map<string, number>();
/**
 * How much wider the page lays out each font's text than the canvas measures it, read with the metrics. At most sizes
 * the two agree to a hundredth of a pixel, but at some fractional ones the page's text is wider throughout: at
 * Baseline's 14.928 px by about 0.04%, a tenth of a pixel on a long word. A column as narrow as its widest word was then
 * too narrow for it, which the drawn cell lets run over unseen, but an open cell's editor, which wraps a word too wide
 * for its column, wrapped onto a line more, and the row grew as the cell opened (BMT-174).
 */
const scales = new Map<string, number>();
/** Every letter and digit, so the page's and the canvas's widths of single glyphs even out. */
const SAMPLE = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

/** A text's width as the canvas measures it. */
function canvasWidth(font: string, text: string): number {
	if (!context) return text.length * 8;
	context.font = font;
	return context.measureText(text).width;
}

/**
 * Text widths from a canvas, as wide as the page lays the text out in its font, kept by font and word: the same words
 * come back in every row.
 */
export const measure: Measure = (font, text) => {
	const key = `${font}\u0001${text}`;
	let width = widths.get(key);
	if (width === undefined) {
		width = canvasWidth(font, text) * (scales.get(font) ?? 1);
		if (widths.size > 50000) widths.clear();
		widths.set(key, width);
	}
	return width;
};

/**
 * Reads how much wider the page lays out each font's text than the canvas measures it, from a sample in each element
 * that holds the font in a probe, so a theme's spacing of letters counts too. One layout for them all. A change of
 * scale forgets the widths kept.
 */
function readScales(fonts: [string, Element | null][]): void {
	const samples = fonts.map(([font, el]) => [font, el?.createSpan({ cls: 'selectable-tables-sample', text: SAMPLE }) ?? null] as const);
	const pages = samples.map(([, sample]) => sample?.getBoundingClientRect().width ?? 0);
	for (const [, sample] of samples) sample?.remove();
	let changed = false;
	samples.forEach(([font], i) => {
		const canvas = canvasWidth(font, SAMPLE);
		const scale = canvas > 0 ? pages[i]! / canvas : 0;
		// Anything far from 1 is a sample the theme hides or restyles, not the font's own width.
		if (!(scale > 0.98 && scale < 1.02) || scales.get(font) === scale) return;
		scales.set(font, scale);
		changed = true;
	});
	if (changed) widths.clear();
}
