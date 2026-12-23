/**
 * A table's column widths and row heights, worked out from its text with the theme's fonts and sizes, so a table
 * can be laid out before its rows are drawn, and its columns hold their widths as rows come and go. The fonts and
 * sizes are read once per editor (metrics.ts); text is measured by `Measure`, a canvas in Obsidian.
 */

import { hasAnyMark } from '../editor/freeze-mark';
import { HIDDEN } from '../editor/header-marks';

/** The width of some text in a CSS font. */
export type Measure = (font: string, text: string) => number;

export interface Metrics {
	fonts: { body: string; head: string; code: string; tag: string; bold: string; pill: string };
	/**
	 * Room a styled span takes beside its text: code's, a tag's and a highlight's padding and borders, a link's icon, and
	 * a select column's pill's (BMT-207).
	 */
	extra: { code: number; tag: number; link: number; mark: number; pill: number };
	/** The room between two pills in a select cell, beside each other. */
	pillGap: number;
	/** The room between two lines of pills in a select cell, beyond the line height. */
	pillLineGap: number;
	/** Room a cell takes beside its text, by where its column sits: its padding, and half its side borders. */
	side: { first: number; middle: number; last: number; only: number };
	/** Where a cell's text starts from its borders, for the bars that stand in for it: `first` and `last` are the outer columns'. */
	inset: { left: number; right: number; top: number; first: number; last: number };
	/** Padding above and below a cell's text. */
	padY: number;
	/** The line between two rows: what a row's height holds beside its text and padding. */
	border: number;
	/** The table's own borders, at its start and end, which a theme may draw beside its cells'. */
	tableBorder: number;
	/** Joined, the halves of the table's outer borders that lie outside its columns. */
	outer: number;
	/** Drawn by its cells, the room the first column's borders take beyond what they take joined: half of each. */
	firstExtra: number;
	lineHeight: number;
	headLineHeight: number;
	/** The narrowest a column can be. */
	minColumn: number;
	/** The width a table takes before it scrolls sideways. */
	available: number;
	/** The table's box's padding above and below. */
	pad: number;
	/** The table's box's padding above alone. */
	padTop: number;
	/** The theme collapses the table's borders. */
	collapsed: boolean;
	/** The space a theme that keeps borders apart puts between cells, and around them. */
	spacing: number;
	/** The theme keeps every space in a cell (`break-spaces`), so spaces take room and lines break only after them. */
	keepSpaces: boolean;
	/** The theme makes every table as wide as the room it has, as Typewriter and Baseline do. */
	stretch: boolean;
	/** Obsidian runs in WebKit, on an iPhone or iPad, which shares a table's room by its own rule. */
	webkit: boolean;
}

/** A cell's text as it will show: its words, with their widths. */
export interface Words {
	/** Each word's width then the width of the spaces after it, line by line; NaN ends a line. */
	runs: number[];
	/** Its spaces take room at a line's end, so a word that isn't last on its line needs its spaces' room too. */
	keep: boolean;
	/** It holds something that takes room only once loaded, such as a picture. */
	embed: boolean;
	/** Its widest word, and its widest line kept on one line. */
	min: number;
	max: number;
	/** Room between its lines beyond the line height, as lines of pills have. */
	gap?: number;
	/** It wraps as soon as a line is wider than its room, as pills in a flex box do, without the half pixel text gets. */
	exact?: boolean;
}

/** Markdown that changes how a cell's text measures: code, embeds, links, bold, highlights, strikethrough, tags. */
const STYLED = /(`+)(.+?)\1|!\[\[([^\]]+)\]\]|\[\[([^\]|]+)(?:\|([^\]]+))?\]\]|\[([^\]]*)\]\(([^)]*)\)|\*\*(.+?)\*\*|__(.+?)__|==(.+?)==|~~(.+?)~~|(^|\s)(#[^\s#]+)/g;
/** HTML that draws something with a size of its own. */
const PLAYER = /<(audio|video|img|iframe)\b/i;

/**
 * Measures a cell's Markdown, a header cell's in the header's font. A word runs on across styled spans until a
 * space: `**bold**,` is one word. Where the theme keeps every space (`break-spaces`, as the default theme does), each
 * space takes room and a line breaks only after its spaces, so a word not last on its line takes its spaces with it,
 * which is what sets a column's narrowest width there. A header cell holding settings drops its spaces
 * (styles.css), as a theme with `normal` does for every cell: a run of spaces is one, and none ends a line.
 */
export function measureCell(text: string, metrics: Metrics, header: boolean, measure: Measure): Words {
	const base = header ? metrics.fonts.head : metrics.fonts.body;
	const keep = metrics.keepSpaces && !(header && hasAnyMark(text));
	const runs: number[] = [];
	let embed = PLAYER.test(text);
	let min = 0;
	let max = 0;
	// A comment draws nothing: a table's settings are in some. An escaped pipe shows as a pipe.
	const shown = text.replace(HIDDEN, '').replace(/\\\|/g, '|');
	for (const line of shown.split(/<br\s*\/?>/i)) {
		const words: number[] = [];
		const gaps: number[] = [];
		/** The word being built, or -1 before the line's first word. */
		let word = -1;
		/** The room the spaces since the word being built take, waiting for the next word. */
		let gap = 0;
		let spaced = false;
		/** Adds text in one font, with room at its start and end, such as a styled span's padding. */
		const add = (part: string, font: string, start = 0, end = 0) => {
			let lead = start;
			for (const token of part.split(/( +)/)) {
				if (!token) continue;
				if (token.startsWith(' ')) {
					if (word < 0) continue;
					const space = measure(font, ' ');
					gap += keep ? space * token.length : spaced ? 0 : space;
					spaced = true;
					continue;
				}
				if (spaced) {
					words.push(word);
					gaps.push(gap);
					word = 0;
					gap = 0;
					spaced = false;
				}
				word = Math.max(0, word) + lead + measure(font, token);
				lead = 0;
			}
			if (word >= 0 && !spaced) word += lead + end;
		};
		STYLED.lastIndex = 0;
		let at = 0;
		for (let match = STYLED.exec(line); match; match = STYLED.exec(line)) {
			const before = line.slice(at, match.index) + (match[12] ?? '');
			if (before) add(before.replace(/[*_]/g, ''), base);
			const half = (extra: number) => [extra / 2, extra / 2] as const;
			if (match[2] !== undefined) add(match[2], metrics.fonts.code, ...half(metrics.extra.code));
			else if (match[3] !== undefined) embed = true;
			else if (match[4] !== undefined) add(match[5] ?? match[4], base);
			else if (match[6] !== undefined) add(match[6], base, 0, /^[a-z][a-z0-9+.-]*:/i.test(match[7] ?? '') ? metrics.extra.link : 0);
			else if (match[8] !== undefined || match[9] !== undefined) add(match[8] ?? match[9] ?? '', header ? base : metrics.fonts.bold);
			else if (match[10] !== undefined) add(match[10], base, ...half(metrics.extra.mark));
			else if (match[11] !== undefined) add(match[11], base);
			else if (match[13] !== undefined) add(match[13], metrics.fonts.tag, ...half(metrics.extra.tag));
			at = match.index + match[0].length;
		}
		if (at < line.length) add(line.slice(at).replace(/[*_]/g, ''), base);
		if (word >= 0) {
			words.push(word);
			gaps.push(gap);
		}
		let width = 0;
		words.forEach((w, i) => {
			const last = i === words.length - 1;
			width += w + (last ? 0 : gaps[i]!);
			min = Math.max(min, w + (keep && !last ? gaps[i]! : 0));
			runs.push(w, gaps[i]!);
		});
		max = Math.max(max, width);
		runs.push(NaN);
	}
	if (embed) {
		min = Math.max(min, EMBED_WIDTH);
		max = Math.max(max, EMBED_WIDTH);
	}
	return { runs, keep, embed, min, max };
}

/**
 * Measures a select cell's values, each drawn as a pill (BMT-207): its text in the pill's font plus the pill's padding
 * and borders, with the gap between pills. A pill wraps whole, never inside, so the cell's narrowest width is its
 * widest pill. Each line of pills takes a line's height, and the room between two lines of pills more (styles.css).
 */
export function measurePills(values: readonly string[], metrics: Metrics, measure: Measure): Words {
	const runs: number[] = [];
	let min = 0;
	let max = 0;
	values.forEach((value, i) => {
		const width = measure(metrics.fonts.pill, value) + metrics.extra.pill;
		min = Math.max(min, width);
		max += width + (i ? metrics.pillGap : 0);
		runs.push(width, metrics.pillGap);
	});
	runs.push(NaN);
	return { runs, keep: false, embed: false, min, max, gap: metrics.pillLineGap, exact: true };
}

/** Room taken by something that loads later, until it does. */
const EMBED_WIDTH = 40;
/** Lines added for something that loads later. */
const EMBED_LINES = 2;

/** How a cell's text sits in its lines: how many, the widest one's width, and the last one's. */
export interface TextLines {
	count: number;
	widest: number;
	last: number;
}

/** Wraps a cell's text at spaces, at a width, telling `each` every line's width, and says how many lines it takes. */
function wrap(words: Words, width: number, each?: (width: number) => void): number {
	let lines = 0;
	let used = 0;
	let wrapped = 1;
	let space = 0;
	const { runs, keep } = words;
	// Widths are the page's to a few hundredths of a pixel; half a pixel's leave took a line too few now and then (BMT-217).
	const slack = words.exact ? 0 : 0.1;
	for (let i = 0; i < runs.length; i += 2) {
		const w = runs[i]!;
		if (Number.isNaN(w)) {
			lines += wrapped;
			each?.(used);
			used = 0;
			wrapped = 1;
			i--;
			continue;
		}
		// Where spaces take room, a word that isn't last on its line breaks only after its spaces.
		const need = w + (keep && !Number.isNaN(runs[i + 2]!) ? runs[i + 1]! : 0);
		if (used && used + space + need > width + slack) {
			wrapped++;
			each?.(used);
			used = w;
		} else used += (used ? space : 0) + w;
		space = runs[i + 1]!;
	}
	return Math.max(1, lines) + (words.embed ? EMBED_LINES : 0);
}

/** How many lines a cell's text takes at a width, wrapping at spaces. */
export function linesAt(words: Words, width: number): number {
	return wrap(words, width);
}

/** A cell's lines at a width, for the bars that stand in for them (BMT-217), or null for a cell that shows nothing. */
export function textLines(words: Words, width: number): TextLines | null {
	if (!(words.max > 0)) return null;
	let widest = 0;
	let last = 0;
	const count = wrap(words, width, (line) => {
		widest = Math.max(widest, line);
		last = line;
	});
	// Something that loads later counts as wide as it's taken to be.
	if (words.embed) widest = last = Math.max(widest, words.min);
	return { count, widest, last };
}

/** The room a column's cells take beside their text. */
export function sideOf(column: number, columns: number, metrics: Metrics): number {
	const { side } = metrics;
	if (columns === 1) return side.only;
	if (column === 0) return side.first;
	return column === columns - 1 ? side.last : side.middle;
}

/**
 * Column widths for a table, much as a browser lays out a table on its own: every column as wide as its longest
 * line when that fits, as narrow as its widest word when even that doesn't, and in between the room shared out by
 * how much more each column wants. To a 64th of a pixel, as a browser lays out a table: whole pixels moved
 * the lines after each column, by up to a pixel a column.
 */
export function fitColumns(mins: readonly number[], maxs: readonly number[], metrics: Metrics): number[] {
	const count = mins.length;
	// A word the page lays out can still be up to about a 128th of a pixel wider than measured (`measure` in
	// metrics.ts): a column as narrow as its widest word takes that much more, so the word fits it in an open cell's
	// editor too, which wraps a word too wide for its column (BMT-174).
	const least = mins.map((min, c) => Math.max(metrics.minColumn, (min > 0 ? min + 1 / 128 : 0) + sideOf(c, count, metrics)));
	const most = maxs.map((max, c) => Math.max(least[c]!, max + sideOf(c, count, metrics)));
	const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
	const sumLeast = sum(least);
	const sumMost = sum(most);
	// Joined, a table's outer borders lie half outside its columns; apart, its own borders and the space between cells do.
	const room = metrics.available - (metrics.collapsed ? metrics.outer : metrics.tableBorder + metrics.spacing * (count + 1));
	let widths: number[];
	// A table the theme stretches shares the room left over by how much each column wants, as a browser does.
	if (sumMost <= room) widths = metrics.stretch ? most.map((w) => w + ((room - sumMost) * w) / Math.max(1, sumMost)) : most;
	else if (sumLeast >= room) widths = least;
	else if (metrics.webkit) widths = shareAsWebKit(least, most, room);
	else widths = least.map((w, c) => w + ((room - sumLeast) * (most[c]! - w)) / Math.max(1, sumMost - sumLeast));
	return widths.map((w) => Math.ceil(w * 64) / 64);
}

/**
 * WebKit's share of a table's room, between its columns' narrowest and widest (AutoTableLayout): column by column,
 * each its part of the room left by how wide it wants to be, but no narrower than it can be; then what that gave
 * beyond the room is taken back from the last columns first, by how far each is above its narrowest.
 */
function shareAsWebKit(least: readonly number[], most: readonly number[], room: number): number[] {
	const widths = [...least];
	let left = room;
	let wanted = most.reduce((total, value) => total + value, 0);
	most.forEach((want, c) => {
		const width = Math.max(least[c]!, wanted > 0 ? (left * want) / wanted : 0);
		left -= width;
		wanted -= want;
		widths[c] = width;
	});
	let beyond = widths.reduce((total, width, c) => total + width - least[c]!, 0);
	for (let c = widths.length - 1; c >= 0 && left < 0; c--) {
		const above = widths[c]! - least[c]!;
		if (above <= 0 || beyond <= 0) continue;
		const back = (left * above) / beyond;
		widths[c]! += back;
		left -= back;
		beyond -= above;
	}
	return widths;
}

/** A row's height, from its cells at the columns' widths. */
export function rowHeight(cells: readonly Words[], widths: readonly number[], metrics: Metrics, header: boolean): number {
	const lineHeight = header ? metrics.headLineHeight : metrics.lineHeight;
	let content = lineHeight;
	cells.forEach((words, c) => {
		const lines = linesAt(words, (widths[c] ?? 0) - sideOf(c, widths.length, metrics));
		content = Math.max(content, lines * lineHeight + (lines - 1) * (words.gap ?? 0));
	});
	return content + metrics.padY + metrics.border;
}
