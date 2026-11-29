import type { Text } from '@codemirror/state';
import { segmentsIn, type Span } from '../editor/table-text';
import { type LineChange, lineChanges, readTable, writeTable } from './table-edits';

/**
 * What Tidy table writes (tidy-table.ts): the table as Obsidian's table editor writes one, every column as wide as its
 * longest text and a space each side, with only the lines that differ changed.
 */

/** What tidying a table changes, and where a place in it goes; null for a table already tidy. */
export interface Tidied {
	changes: LineChange[];
	/** A place in the table before, as a place in the note after: the same spot in the same cell's text. */
	map: (pos: number) => number;
}

/** Where a cell's text is in its line, its padding left out. */
function textIn(line: string, segment: Span): Span {
	const raw = line.slice(segment.from, segment.to);
	const text = raw.trim();
	const lead = text ? raw.length - raw.trimStart().length : Math.min(1, raw.length);
	return { from: segment.from + lead, to: segment.from + lead + text.length };
}

/** A place in a line, as the same spot of the same cell's text in the line written again. */
function placeIn(old: string, next: string, offset: number): number {
	const segments = segmentsIn(old);
	const column = segments.findIndex((segment) => offset <= segment.to);
	const before = segments[column];
	const after = segmentsIn(next)[column];
	if (!before || !after) return Math.min(offset, next.length);
	const was = textIn(old, before);
	const now = textIn(next, after);
	return Math.min(now.to, now.from + Math.max(0, offset - was.from));
}

/** The changes that tidy a table. */
export function tidied(doc: Text, table: Span): Tidied | null {
	const first = doc.lineAt(table.from).number;
	const old: string[] = [];
	for (let number = first; number <= doc.lineAt(table.to).number; number++) old.push(doc.line(number).text);
	const grid = readTable(old);
	const lines = writeTable(grid);
	// The line each new line was: the header, the delimiter, then each row Obsidian reads as one.
	const from = [0, 1, ...grid.lineOf.slice(1)];
	const { changes } = lineChanges(doc, table, lines, from);
	if (!changes.length) return null;
	const starts: number[] = [];
	let at = table.from;
	for (const line of lines) {
		starts.push(at);
		at += line.length + 1;
	}
	const map = (pos: number) => {
		const line = doc.lineAt(pos);
		const index = from.indexOf(line.number - first);
		// A line that's gone, a row of only dashes: where the line after it starts, or the table's end.
		if (index < 0) {
			const after = from.findIndex((each) => each > line.number - first);
			return after < 0 ? at - 1 : starts[after]!;
		}
		return starts[index]! + placeIn(line.text, lines[index]!, pos - line.from);
	};
	return { changes, map };
}
