import { hasSelectMark, selectMarkText } from './select-mark';
import { rowCells } from './table-text';

/** How many of a table's first rows and columns stay in view as it scrolls. */
export interface Freeze {
	rows: number;
	columns: number;
}

/** The most columns a table can freeze. styles.css has a rule for each count, up to this. */
export const MAX_FROZEN_COLUMNS = 9;

const NOTHING_FROZEN: Freeze = { rows: 0, columns: 0 };

const codeSpan = /(`+)[^`]+\1/g;
const mark = /%%\s*freeze\s+(\d+)\s+(\d+)\s*%%/g;
const space = /[ \t]/;

interface Found {
	from: number;
	to: number;
	freeze: Freeze;
}

/** The marks in a line of text, in order. Code shows its text, so a mark in a code span is a table talking about the mark. */
function marksIn(text: string): Found[] {
	const code = Array.from(text.matchAll(codeSpan), (match) => ({ from: match.index, to: match.index + match[0].length }));
	const found: Found[] = [];
	for (const match of text.matchAll(mark)) {
		const from = match.index;
		const to = from + match[0].length;
		if (code.some((span) => span.from < to && span.to > from)) continue;
		found.push({ from, to, freeze: { rows: Number(match[1]), columns: Math.min(Number(match[2]), MAX_FROZEN_COLUMNS) } });
	}
	return found;
}

/**
 * What a table's header row freezes. `%%freeze 2 1%%` in any of its cells is 2 rows and 1 column: a comment
 * draws as nothing, and it's part of the cell's text, which Obsidian writes back when it rewrites the table.
 * This is the only place a freeze is stored, so nothing can disagree with it. The first mark counts. Rows are
 * clamped by whoever knows the table's size.
 */
export function readFreeze(header: string): Freeze {
	return marksIn(header)[0]?.freeze ?? NOTHING_FROZEN;
}

/** Whether a header row holds a mark, even one that freezes nothing. */
export function hasMark(header: string): boolean {
	return marksIn(header).length > 0;
}

/**
 * What a table with no mark of its own freezes: the setting *Freeze tables*, or nothing while it's off (BMT-140). Nothing
 * is written into the note for it; the plugin draws such a table as if it had this mark.
 */
let tableDefault: Freeze | null = null;

/** Sets what a table with no mark of its own freezes, or null for nothing. */
export function setDefaultFreeze(freeze: Freeze | null): void {
	tableDefault = freeze && (freeze.rows || freeze.columns) ? { rows: freeze.rows, columns: Math.min(freeze.columns, MAX_FROZEN_COLUMNS) } : null;
}

/** What a table with no mark of its own freezes now, or null for nothing. */
export function defaultFreeze(): Freeze | null {
	return tableDefault;
}

/**
 * What a table freezes, from its header row: its own mark, which always wins, `%%freeze 0 0%%` included, which keeps it
 * unfrozen; else the default, while the setting is on.
 */
export function freezeOf(header: string): Freeze {
	return hasMark(header) ? readFreeze(header) : (tableDefault ?? NOTHING_FROZEN);
}

/** Whether a header cell holds a mark of either kind: the freeze mark, or a select column's (`select-mark.ts`). */
export function hasAnyMark(cell: string): boolean {
	return hasMark(cell) || hasSelectMark(cell);
}

/**
 * The header cells holding a mark, the freeze mark or a select mark, by column. A mark draws nothing, but the space
 * typed beside it stays in its cell, and Obsidian's cells keep every space, so styles.css has these cells drop it.
 */
export function markedCells(header: string): number[] {
	return rowCells(header).flatMap((cell, column) => (hasAnyMark(cell) ? [column] : []));
}

/**
 * A header cell's marks to keep when its text is replaced, by typing over it, a paste or a clear: its freeze mark,
 * which goes before the new text, and its select mark (BMT-207), which goes after it, where a column's list is
 * written, after its name. New text holding a select mark of its own brings its list in place of the old one.
 */
export function keptMarks(old: string, text = ''): { before: string; after: string } {
	return { before: hasMark(old) ? markText(readFreeze(old)) : '', after: (!hasSelectMark(text) && selectMarkText(old)) || '' };
}

/** New text for a header cell, with the marks its old text keeps (`keptMarks`), each set apart by a space. */
export function withKeptMarks(old: string, text: string): string {
	const { before, after } = keptMarks(old, text);
	return [before, text, after].filter((part) => part !== '').join(' ');
}

/** The mark as the commands write it. */
export function markText({ rows, columns }: Freeze): string {
	return `%%freeze ${rows} ${columns}%%`;
}

/** Takes a mark out of a line, with the spaces after it, or else the spaces before it. */
function withoutOne(text: string, { from, to }: Found): string {
	let start = from;
	let end = to;
	while (end < text.length && space.test(text.charAt(end))) end++;
	if (end === to) while (start > 0 && space.test(text.charAt(start - 1))) start--;
	return text.slice(0, start) + text.slice(end);
}

/** Takes the marks out of a line, last first, so the positions of those before stay as they were. */
function withoutMarks(text: string, marks: Found[] = marksIn(text)): string {
	return [...marks].reverse().reduce(withoutOne, text);
}

/** A cell's text without its marks, for copying a header cell: the mark belongs to the table, not to the cell. */
export function withoutMark(text: string): string {
	return withoutMarks(text).trim();
}

/**
 * Where a mark goes in a header row with none: the start of the first cell's text, or its padding when it has
 * none. A line starting with `%%` is a comment, not a table, so a row with no leading pipe takes it after the
 * first cell's text.
 */
function firstCell(text: string): number {
	const lead = text.length - text.trimStart().length;
	const piped = text.charAt(lead) === '|';
	const start = piped ? lead + 1 : lead;
	const inside = text.slice(start, pipeAfter(text, start));
	if (!piped) return start + inside.trimEnd().length;
	if (!inside.trim()) return start + Math.min(1, inside.length);
	return start + inside.length - inside.trimStart().length;
}

/** The first pipe from `from` that ends a cell, or the line's end: `\|` is a pipe in the cell's text. */
function pipeAfter(text: string, from: number): number {
	for (let i = from; i < text.length; i++) {
		if (text[i] === '\\') i++;
		else if (text[i] === '|') return i;
	}
	return text.length;
}

/**
 * A table's header row with a new freeze. The first mark is written over, just its own text, and any other
 * goes, so the one written is the one that counts. With no mark, one goes at the start of the first cell's
 * text, with a space on each side: commands write it there because the first column is the least likely to be
 * deleted, which would end the freeze. Freezing nothing takes every mark out, unless `keep` says to write
 * `%%freeze 0 0%%`, which keeps the table unfrozen while a default freezes tables with no mark.
 */
export function withFreeze(header: string, freeze: Freeze, keep = false): string {
	const [first, ...others] = marksIn(header);
	if (!freeze.rows && !freeze.columns && !keep) return withoutMarks(header);
	if (first) {
		const text = withoutMarks(header, others);
		return text.slice(0, first.from) + markText(freeze) + text.slice(first.to);
	}
	const pos = firstCell(header);
	const before = pos > 0 && !space.test(header.charAt(pos - 1)) ? ' ' : '';
	const after = pos < header.length && !space.test(header.charAt(pos)) ? ' ' : '';
	return header.slice(0, pos) + before + markText(freeze) + after + header.slice(pos);
}
