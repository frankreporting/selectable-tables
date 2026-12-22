import { ChangeSet, type Line, Text } from '@codemirror/state';

/** A range of the note's text, from its first character to its last. */
export interface Span {
	from: number;
	to: number;
}

/** A cell's place in a rendered table. The header is row 0, and the delimiter line has no row. */
export interface Cell {
	row: number;
	column: number;
}

const delimiterCell = /^\s*:?-+:?\s*$/;

/**
 * Whether a range's text is a Markdown table: a first row with a pipe, then a delimiter row such as
 * `| --- | :-: |`. This tells a rendered table from the other blocks Obsidian draws as widgets
 * (callouts, embeds, math), whose text starts differently.
 */
export function looksLikeTable(doc: Text, span: Span): boolean {
	const first = doc.lineAt(span.from);
	if (first.to >= span.to || !first.text.includes('|')) return false;
	const delimiter = doc.line(first.number + 1).text.trim().replace(/^\|/, '').replace(/\|$/, '');
	return delimiter.split('|').every((cell) => delimiterCell.test(cell));
}

/**
 * The table around `pos`, read from the text alone, for one Obsidian hasn't drawn yet: the lines with
 * pipes around it, when they read as a table. Table-like text in a code block reads as one too.
 */
export function tableInText(doc: Text, pos: number): Span | null {
	const isRow = (line: number) => doc.line(line).text.includes('|');
	const at = doc.lineAt(pos).number;
	if (!isRow(at)) return null;
	let first = at;
	while (first > 1 && isRow(first - 1)) first--;
	let last = at;
	while (last < doc.lines && isRow(last + 1)) last++;
	const span = { from: doc.line(first).from, to: doc.line(last).to };
	return looksLikeTable(doc, span) ? span : null;
}

/** The line that holds a row. A row past the table's end, which Obsidian can draw, is on its last line. */
function rowLine(doc: Text, table: Span, row: number): Line {
	const first = doc.lineAt(table.from).number;
	return doc.line(Math.min(row === 0 ? first : first + row + 1, doc.lineAt(table.to).number));
}

/** What lies between the pipes of a row, cell by cell, padding included. */
export function segmentsIn(text: string): Span[] {
	const row = text.trimEnd();
	const segments: Span[] = [];
	let from = row.length - row.trimStart().length;
	if (row[from] === '|') from++;
	for (let i = from; i < row.length; i++) {
		if (row[i] === '\\') i++;
		else if (row[i] === '|') {
			segments.push({ from, to: i });
			from = i + 1;
		}
	}
	if (from < row.length) segments.push({ from, to: row.length });
	return segments;
}

/** Where each cell of a row sits in its line: from after its pipe to the end of its text. */
function cellsIn(text: string): Span[] {
	return segmentsIn(text).map(({ from, to }) => ({ from, to: from + text.slice(from, to).trimEnd().length }));
}

/** The narrowest column Obsidian's table editor writes. */
export const MIN_COLUMN_WIDTH = 5;
/** A cell's text sits between one space on each side, and the longest text sets its column's width. */
export const CELL_PADDING = 2;
/** A row of only such cells isn't a row to Obsidian's table editor. */
const dashCell = /^\s*:?\s*-+\s*:?\s*$/;

export type Alignment = 'left' | 'center' | 'right' | null;

export function alignmentOf(delimiter: string): Alignment {
	const cell = delimiter.trim();
	if (cell.startsWith(':')) return cell.endsWith(':') ? 'center' : 'left';
	return cell.endsWith(':') ? 'right' : null;
}

/** A cell's text padded to its column's width, as Obsidian's table editor writes it. */
export function padded(text: string, width: number, alignment: Alignment): string {
	const space = width - text.length;
	const before = alignment === 'right' ? space - 1 : alignment === 'center' ? Math.floor(space / 2) : 1;
	return ' '.repeat(before) + text + ' '.repeat(space - before);
}

/** A delimiter row's cell as Obsidian's table editor writes it: dashes across the column, and colons for its alignment. */
export function delimiter(width: number, alignment: Alignment): string {
	if (alignment === 'left') return ` :${'-'.repeat(width - 3)} `;
	if (alignment === 'center') return ` :${'-'.repeat(width - 4)}: `;
	if (alignment === 'right') return ` ${'-'.repeat(width - 3)}: `;
	return ` ${'-'.repeat(width - 2)} `;
}

/** A table's lines, from its first to its last. */
function linesOf(doc: Text, table: Span): string[] {
	const lines: string[] = [];
	for (let n = doc.lineAt(table.from).number; n <= doc.lineAt(table.to).number; n++) lines.push(doc.line(n).text);
	return lines;
}

/** A table's cells as Obsidian's table editor holds them, and each column's alignment. */
interface Shape {
	rows: string[][];
	alignments: Alignment[];
}

/**
 * A table's cells, or null for a table Obsidian's table editor wouldn't write: a row with more or fewer
 * cells than the delimiter, or a row of only dashes, which its parser drops.
 */
function shapeOf(lines: string[]): Shape | null {
	const cellsOf = (line: string) => segmentsIn(line).map(({ from, to }) => line.slice(from, to));
	const alignments = cellsOf(lines[1] ?? '').map(alignmentOf);
	const rows = lines.filter((_, index) => index !== 1).map((line) => cellsOf(line).map((cell) => cell.trim()));
	if (rows.some((row) => row.length !== alignments.length || row.every((cell) => dashCell.test(cell)))) return null;
	return { rows, alignments };
}

/** Each column's width as Obsidian's table editor writes it: its longest text, padded. */
function widthsOf({ rows, alignments }: Shape): number[] {
	return alignments.map((_, column) => Math.max(MIN_COLUMN_WIDTH, ...rows.map((row) => (row[column]?.length ?? 0) + CELL_PADDING)));
}

/** A table's lines as Obsidian's table editor writes them, the delimiter included. */
function written(shape: Shape): string[] {
	const { rows, alignments } = shape;
	const widths = widthsOf(shape);
	const row = (cells: string[]) => `|${cells.join('|')}|`;
	const lines = rows.map((cells) => row(cells.map((text, column) => padded(text, widths[column] ?? 0, alignments[column] ?? null))));
	lines.splice(1, 0, row(alignments.map((alignment, column) => delimiter(widths[column] ?? 0, alignment))));
	return lines;
}

/**
 * Whether the table's rows are exactly what Obsidian's table editor writes for their cells. Only then is
 * a caret safe in a cell. Obsidian repairs a malformed table when a press opens a cell, but not for a
 * caret: then typing can eat a pipe, or never reach the note. Obsidian's own test is private, so this
 * doesn't guess at it: it rebuilds the rows and compares. The delimiter's dashes don't count, as Obsidian
 * ignores them too and rewrites that line whole.
 */
export function writtenByObsidian(doc: Text, table: Span): boolean {
	return linesWrittenByObsidian(linesOf(doc, table));
}

/** The same, for a table's lines. */
export function linesWrittenByObsidian(lines: string[]): boolean {
	const shape = shapeOf(lines);
	return shape !== null && written(shape).every((line, index) => index === 1 || line === lines[index]);
}

/**
 * A table's lines with a new header row, written again as Obsidian's table editor writes them, so that a
 * table it wrote stays that way when a cell's new text changes its column's width. Null for a table it
 * didn't write, which keeps its own spacing, or a header with another number of cells.
 */
export function rewrittenWith(doc: Text, table: Span, header: string): string[] | null {
	const lines = linesOf(doc, table);
	return linesRewritten(lines, [header, ...lines.slice(1)]);
}

/** The same, for a table's lines, `next` being those lines with any of its cells' text changed. */
export function linesRewritten(lines: string[], next: string[]): string[] | null {
	if (!linesWrittenByObsidian(lines)) return null;
	const before = shapeOf(lines);
	const after = shapeOf(next);
	if (!before || !after) return null;
	const rewritten = written(after);
	// Obsidian ignores the delimiter's dashes, so it stays as it is until a column's width changes.
	const widths = widthsOf(before);
	if (widthsOf(after).every((width, column) => width === widths[column])) rewritten[1] = lines[1] ?? '';
	return rewritten;
}

/** A row's cells, without their padding. */
export function rowCells(text: string): string[] {
	return segmentsIn(text).map(({ from, to }) => text.slice(from, to).trim());
}

/** Whether a row holds only dashes, which Obsidian's table parser drops rather than read as a row. */
export function onlyDashes(text: string): boolean {
	return rowCells(text).every((cell) => dashCell.test(cell));
}

/**
 * The cell holding a place in a table's text: its row, the delimiter line counting as the header's, and the cell
 * between whose pipes it sits, a pipe counting as the cell before it.
 */
export function cellAt(doc: Text, table: Span, pos: number): Cell {
	const line = doc.lineAt(pos);
	const index = line.number - doc.lineAt(table.from).number;
	const offset = pos - line.from;
	const segments = segmentsIn(line.text);
	const column = segments.findIndex((segment) => offset <= segment.to);
	return { row: index <= 1 ? 0 : index - 1, column: Math.max(0, column < 0 ? segments.length - 1 : column) };
}

/**
 * Where the note's selection sits while a cell is selected (BMT-159): a caret at the end of the cell's text in its row's line,
 * which `cellAt` reads back as that cell. It's in the cell's block of rows, so CodeMirror keeps only that block in the page
 * for it, and never on the table's edge, where a caret is the keys' to take.
 */
export function caretAt(doc: Text, table: Span, { row, column }: Cell): number {
	const line = rowLine(doc, table, row);
	const segments = segmentsIn(line.text);
	const segment = segments[Math.min(column, segments.length - 1)];
	const pos = line.from + (segment ? segment.to : 0);
	return Math.max(table.from + 1, Math.min(table.to - 1, pos));
}

/** Text rewritten, and the changes that rewrote it, to map places in the old text to the new. */
export interface Rewritten {
	text: string;
	changes: ChangeSet;
}

function rewrite(text: string, pattern: RegExp, replace: (match: RegExpExecArray) => { from: number; to: number; insert: string } | null): Rewritten {
	const changes: { from: number; to: number; insert: string }[] = [];
	for (const match of text.matchAll(pattern)) {
		const change = replace(match);
		if (change) changes.push(change);
	}
	const set = ChangeSet.of(changes, text.length);
	return { text: changes.length ? set.apply(Text.of(text.split('\n'))).toString() : text, changes: set };
}

/**
 * A cell's Markdown the way its editor shows it, as Obsidian's cell has it: an odd run of backslashes before a pipe
 * ends in an escaped pipe, which is a pipe, and `<br>` outside code is a line break.
 */
export function toCellEditor(source: string): Rewritten {
	const code = Array.from(source.matchAll(/(`+)[^`]+\1/g), (match) => ({ from: match.index, to: match.index + match[0].length }));
	return rewrite(source, /(\\+)\||<br>/gi, (match) => {
		const at = match.index;
		const slashes = match[1];
		if (slashes) return slashes.length % 2 === 1 ? { from: at + slashes.length - 1, to: at + slashes.length + 1, insert: '|' } : null;
		return code.some(({ from, to }) => from < at && to > at + match[0].length) ? null : { from: at, to: at + match[0].length, insert: '\n' };
	});
}

/**
 * The reverse, for writing what a cell's editor holds to the note: a pipe not already escaped is `\|`, and a line break
 * `<br>`, a carriage return alone included, which CodeMirror takes for a line break too.
 */
export function toCellSource(text: string): Rewritten {
	return rewrite(text, /\r\n?|\n|(\\*)\|/g, (match) => {
		const at = match.index;
		if (match[0].endsWith('|')) {
			const slashes = match[1] ?? '';
			return slashes.length % 2 === 1 ? null : { from: at + slashes.length, to: at + slashes.length + 1, insert: '\\|' };
		}
		return { from: at, to: at + match[0].length, insert: '<br>' };
	});
}

/** A cell's text the way its editor shows it: `\|` is a pipe, and `<br>` outside code is a line break. */
function unescaped(text: string): string {
	return toCellEditor(text).text;
}

/** A cell's Markdown, without its padding. A cell Obsidian drew to fill a short row has none. */
export function cellSource(doc: Text, table: Span, { row, column }: Cell): string {
	const { text } = rowLine(doc, table, row);
	const cell = cellsIn(text)[column];
	return cell ? unescaped(text.slice(cell.from, cell.to).trim()) : '';
}

/**
 * The end of the note's frontmatter (its closing `---`), or -1 without one. Obsidian hides this text
 * behind the properties when they show in the document.
 */
export function frontmatterEnd(doc: Text): number {
	if (doc.line(1).text !== '---') return -1;
	for (let n = 2; n <= doc.lines; n++) {
		const line = doc.line(n);
		if (line.text === '---') return line.to;
	}
	return -1;
}
