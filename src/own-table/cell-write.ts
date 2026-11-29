import type { Text } from '@codemirror/state';
import { type Alignment, alignmentOf, CELL_PADDING, type Cell, delimiter, linesWrittenByObsidian, MIN_COLUMN_WIDTH, padded, segmentsIn, type Span } from '../editor/table-text';

/**
 * What an open cell writes to the note, worked out from the text alone: the cell's text between its pipes, padded as
 * Obsidian's own cell pads it (read from 1.15.1's `updateCell`) while it fits its column. Only the cell's row changes:
 * Obsidian's cell also pads the column again on every row when its width changes (`updateWidth`, `makeAlignmentRow`),
 * which this leaves to Tidy table and the row and column edits (BMT-144). A table Obsidian didn't write keeps its spacing.
 */

/** Where a cell's text is in the note. */
export interface CellPlace {
	/** The row's line. */
	line: { from: number; text: string };
	/** The cell's padded text between its pipes, in the line, or null for a cell a short row lacks. */
	segment: Span | null;
	/** Where its text starts in the note, padding left out, and its Markdown, trimmed. */
	from: number;
	source: string;
}

/** The line a row is on, or null past the table's end: the header is row 0, and the delimiter line has no row. */
function rowLine(doc: Text, table: Span, row: number): { from: number; text: string; number: number } | null {
	const first = doc.lineAt(table.from).number;
	const number = row === 0 ? first : first + row + 1;
	return number <= doc.lineAt(table.to).number ? doc.line(number) : null;
}

/** Where a cell's text is in the note, or null for a row the table doesn't have. */
export function cellPlace(doc: Text, table: Span, { row, column }: Cell): CellPlace | null {
	const line = rowLine(doc, table, row);
	if (!line) return null;
	const segment = segmentsIn(line.text)[column] ?? null;
	if (!segment) return { line, segment: null, from: line.from + line.text.trimEnd().length, source: '' };
	const raw = line.text.slice(segment.from, segment.to);
	const source = raw.trim();
	const lead = source ? raw.length - raw.trimStart().length : Math.min(1, raw.length);
	return { line, segment, from: line.from + segment.from + lead, source };
}

/** A row's line with the spaces beside its pipes taken out and runs of spaces as one: what's left are its cells. */
const unpadded = (line: string) => line.replace(/ *\| */g, '|').replace(/ {2,}/g, ' ').trim();

/**
 * The row a body row's line went to in a change that wrote it again: Sync and a second pane send rows put in or taken
 * out above it as one change rewriting its line along with them, and a new row wider than a column pads the table
 * again. It's the row nearest its old place, within `reach` rows, whose cells read as they did; with none, or for the
 * header, the same row.
 */
export function movedRow(before: Text, was: Span, doc: Text, table: Span, row: number, reach = 200): number {
	const old = row > 0 ? rowLine(before, was, row) : null;
	if (!old) return row;
	const cells = unpadded(old.text);
	const first = doc.lineAt(table.from).number;
	const rows = doc.lineAt(table.to).number - first - 1;
	const reads = (at: number) => at >= 1 && at <= rows && unpadded(doc.line(first + at + 1).text) === cells;
	for (let step = 0; step <= reach; step++) {
		if (reads(row + step)) return row + step;
		if (step && reads(row - step)) return row - step;
	}
	return row;
}

/** How a cell's column is padded: Obsidian's way or the table's own, and how wide its other rows have it. */
export interface Padding {
	obsidian: boolean;
	align: Alignment;
	/** The column's width in the table's other rows, its padding included. */
	width: number;
}

/**
 * How a cell's column is padded now, read once as the cell opens, and again after a change from elsewhere. The width is
 * read from another row than the cell's: the header, or the first row under it for a header cell, and the delimiter row
 * for a table with no other. A table counts as Obsidian's when Obsidian wrote it, and also when it would have but for
 * this cell, whose text has outgrown its column since: typing leaves a table so, and shortening the text lines it up
 * again.
 */
export function paddingFor(doc: Text, table: Span, { row, column }: Cell): Padding {
	const lines: string[] = [];
	for (let number = doc.lineAt(table.from).number; number <= doc.lineAt(table.to).number; number++) lines.push(doc.line(number).text);
	const align = lines.length > 1 ? alignmentOf(segmentText(lines[1]!, column) ?? '') : null;
	const own = row === 0 ? 0 : row + 1;
	const other = row === 0 ? (lines.length > 2 ? 2 : 1) : 0;
	const mine = segmentsIn(lines[own] ?? '')[column];
	const sample = segmentsIn(lines[other] ?? '')[column] ?? mine;
	const width = sample ? sample.to - sample.from : 0;
	let obsidian = linesWrittenByObsidian(lines);
	if (!obsidian && mine && other !== 1 && width >= CELL_PADDING) {
		const line = lines[own]!;
		const text = line.slice(mine.from, mine.to).trim();
		if (text.length + CELL_PADDING > width && line.slice(mine.from, mine.to) === ` ${text} `) {
			// The table with a text in the cell that just fits its column: Obsidian's, when only this cell's line runs long.
			const fitting = [...lines];
			fitting[own] = line.slice(0, mine.from) + padded('x'.repeat(width - CELL_PADDING), width, align) + line.slice(mine.to);
			obsidian = linesWrittenByObsidian(fitting);
		}
	}
	return { obsidian, align, width };
}

function segmentText(line: string, column: number): string | null {
	const segment = segmentsIn(line)[column];
	return segment ? line.slice(segment.from, segment.to) : null;
}

/** One change to the note's text. */
export interface Change {
	from: number;
	to: number;
	insert: string;
}

/** Only the characters that differ between `before` and `after`, at `at` in the note, or null for none. */
export function difference(before: string, after: string, at: number): Change | null {
	if (before === after) return null;
	let start = 0;
	while (start < before.length && start < after.length && before[start] === after[start]) start++;
	let end = 0;
	while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
	return { from: at + start, to: at + before.length - end, insert: after.slice(start, after.length - end) };
}

/** What a write changes, and where the cell's text starts once it's in. */
export interface Written {
	changes: Change[];
	from: number;
	padding: Padding;
}

const leadOf = (text: string) => text.length - text.trimStart().length;

/**
 * A cell's new text between its pipes, in a table spaced by hand: the spaces before it kept, and those after it taking up
 * what the text gained or lost, so the pipes stay where they were while it fits; at the start instead, aligned right.
 * Also how many spaces come before it.
 */
function respaced(old: string, text: string, align: Alignment): { next: string; before: number } {
	const trimmed = old.trim();
	const lead = trimmed ? leadOf(old) : Math.min(1, old.length);
	const trail = old.length - lead - trimmed.length;
	const right = align === 'right';
	const room = old.length - text.length;
	// A backslash at the text's end would escape the pipe after it, and the row would lose a cell: a space keeps it apart.
	const apart = /(^|[^\\])(\\\\)*\\$/.test(text) ? 1 : 0;
	const before = right ? Math.max(lead ? 1 : 0, room - trail) : lead;
	const after = Math.max(apart, right ? trail : Math.max(trail ? 1 : 0, room - lead));
	return { next: ' '.repeat(before) + text + ' '.repeat(after), before };
}

/**
 * The changes that make a cell's Markdown `text`, as typed, untrimmed. Only the cell's line changes, however long the
 * text gets (BMT-144). In a table Obsidian wrote, the cell is padded to its column's width while the text fits, so the
 * pipes stay lined up, and past that the line runs longer than the others, until the text is shorter again or the
 * table is written whole: Obsidian's own cell pads the column again on every row, which costs a long table tens of
 * milliseconds a key. Any other table keeps its spacing, the cell's pipes where they were while the text fits. A short
 * row gets the cells it lacks.
 */
export function writeCell(doc: Text, table: Span, cell: Cell, text: string, padding: Padding): Written | null {
	const place = cellPlace(doc, table, cell);
	if (!place) return null;
	const { line, segment } = place;
	if (!segment) return appendCell(doc, table, cell, text, padding, place);
	const old = line.text.slice(segment.from, segment.to);
	if (!padding.obsidian) {
		const { next, before } = respaced(old, text, padding.align);
		const change = difference(old, next, line.from + segment.from);
		return { changes: change ? [change] : [], from: line.from + segment.from + before, padding };
	}
	const next = padded(text, Math.max(MIN_COLUMN_WIDTH, padding.width, text.length + CELL_PADDING), padding.align);
	const change = difference(old, next, line.from + segment.from);
	return { changes: change ? [change] : [], from: line.from + segment.from + leadOf(next), padding };
}

/** A cell a short row lacks: the row gets its missing cells, each padded as wide as the header's, and the text goes in its own. */
function appendCell(doc: Text, table: Span, { column }: Cell, text: string, padding: Padding, place: CellPlace): Written {
	const { line } = place;
	const row = line.text.trimEnd();
	const segments = segmentsIn(line.text);
	const closed = row.endsWith('|') && !row.endsWith('\\|') && (segments.length === 0 || segments[segments.length - 1]!.to < row.length);
	const header = segmentsIn(doc.lineAt(table.from).text);
	let insert = '';
	let from = line.from + row.length;
	for (let index = segments.length; index <= column; index++) {
		const content = index === column ? text : '';
		const above = header[index];
		const width = above ? above.to - above.from : content.length + CELL_PADDING;
		const piece = ` ${content}`.padEnd(Math.max(width, content.length + CELL_PADDING), ' ');
		if (!closed) insert += '|';
		if (index === column) from += insert.length + 1;
		insert += piece;
		if (closed) insert += '|';
	}
	return { changes: [{ from: line.from + row.length, to: line.from + row.length, insert }], from, padding };
}

/** A cell's new Markdown, trimmed. */
export interface CellText {
	cell: Cell;
	text: string;
}

/**
 * A table's lines with several cells' new Markdown, written as an open cell writes each (`writeCell`), all at once: a
 * table Obsidian wrote (`obsidian`) has each column holding a new text as wide as its longest text and two spaces, and
 * when that changes, every row's cell in it and the delimiter row padded again; any other table keeps its spacing,
 * and only the cells change. Rows are as the plugin's table draws them, the header being 0. A cell a row lacks is
 * left out: only empty cells are missing, and no write here empties one.
 */
export function writeCells(lines: readonly string[], texts: readonly CellText[], obsidian: boolean): string[] {
	const next = [...lines];
	const lineOf = (row: number) => (row === 0 ? 0 : row + 1);
	const byLine = new Map<number, Map<number, string>>();
	for (const { cell, text } of texts) {
		const index = lineOf(cell.row);
		if (index >= lines.length || index === 1) continue;
		let cells = byLine.get(index);
		if (!cells) byLine.set(index, (cells = new Map<number, string>()));
		cells.set(cell.column, text);
	}
	const aligns = segmentsIn(lines[1] ?? '').map(({ from, to }) => alignmentOf(lines[1]!.slice(from, to)));
	/** A line with some of its cells' padded text replaced, last first, so the places of those before stay. */
	const replaced = (line: string, cells: Map<number, (old: string) => string>) => {
		const segments = segmentsIn(line);
		let out = line;
		for (let column = segments.length - 1; column >= 0; column--) {
			const write = cells.get(column);
			const { from, to } = segments[column]!;
			if (write) out = out.slice(0, from) + write(out.slice(from, to)) + out.slice(to);
		}
		return out;
	};
	if (!obsidian) {
		for (const [index, cells] of byLine) {
			const writes = new Map([...cells].map(([column, text]) => [column, (old: string) => respaced(old, text, aligns[column] ?? null).next] as const));
			next[index] = replaced(lines[index]!, writes);
		}
		return next;
	}
	// Each column holding a new text: its width from every row's text, the new ones included.
	const header = segmentsIn(lines[0] ?? '');
	const widths = new Map<number, number>();
	for (const cells of byLine.values()) for (const column of cells.keys()) widths.set(column, MIN_COLUMN_WIDTH);
	lines.forEach((line, index) => {
		if (index === 1) return;
		const segments = segmentsIn(line);
		for (const [column, width] of widths) {
			const segment = segments[column];
			const text = byLine.get(index)?.get(column) ?? (segment ? line.slice(segment.from, segment.to).trim() : '');
			widths.set(column, Math.max(width, text.length + CELL_PADDING));
		}
	});
	const widened = [...widths].filter(([column, width]) => width !== (header[column] ? header[column].to - header[column].from : width));
	lines.forEach((line, index) => {
		const writes = new Map<number, (old: string) => string>();
		if (index === 1) {
			if (!widened.length) return;
			// The delimiter row written again, as Obsidian writes it once a column's width changes: from the header's widths.
			const all = header.map(({ from, to }, column) => widths.get(column) ?? to - from);
			next[1] = `|${all.map((width, column) => delimiter(width, aligns[column] ?? null)).join('|')}|`;
			return;
		}
		for (const [column, width] of widths) {
			const text = byLine.get(index)?.get(column);
			const changed = widened.some(([each]) => each === column);
			if (text !== undefined || changed) writes.set(column, (old) => padded(text ?? old.trim(), width, aligns[column] ?? null));
		}
		if (writes.size) next[index] = replaced(line, writes);
	});
	return next;
}
