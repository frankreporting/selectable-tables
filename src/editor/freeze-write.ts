import type { Text } from '@codemirror/state';
import { Freeze, hasOwnFreeze, MAX_FROZEN_COLUMNS, readFreeze, tableMarkText, withFreeze, withoutMark } from './freeze-mark';
import { Cell, onlyDashes, rewrittenWith, rowCells, Span, writtenByObsidian } from './table-text';

/** The commands: freeze rows up to a cell, columns up to it, both, or nothing. */
export type FreezeCommand = 'rows' | 'columns' | 'both' | 'none';

/**
 * What a command freezes from a cell, given what's frozen now. Each takes the cell's own row or column in:
 * rows up to the cell's keep the frozen columns, columns up to it keep the rows, and both set both, so on a
 * table's first cell they freeze its header row and first column. `clamped` says the columns asked for were
 * more than a table can freeze.
 */
export function freezeAt(command: FreezeCommand, now: Freeze, { row, column }: Cell): { freeze: Freeze; clamped: boolean } {
	const columns = command === 'columns' || command === 'both' ? column + 1 : now.columns;
	const freeze = {
		rows: command === 'rows' || command === 'both' ? row + 1 : command === 'none' ? 0 : now.rows,
		columns: command === 'none' ? 0 : Math.min(columns, MAX_FROZEN_COLUMNS),
	};
	return { freeze, clamped: command !== 'none' && columns > MAX_FROZEN_COLUMNS };
}

/** A change to one line of a table. */
export interface LineChange {
	from: number;
	to: number;
	insert: string;
}

/**
 * A header row with a new freeze, or null when the table's settings can't go there safely. Settings that filled the
 * last cell of a row with no closing pipe leave nothing there, so the row gets that pipe, or the cell would go. Then
 * every cell has to keep its text, the table's settings aside, and the row has to read back as the freeze, with the
 * table's other settings as they were: settings taken out after a backslash would escape the pipe after them, and ones
 * written inside what reads as code wouldn't count. Nor can the row be left with only dashes, which Obsidian doesn't
 * read as a row.
 */
function headerWith(header: string, freeze: Freeze, keep: boolean): string | null {
	const cells = rowCells(header).map(withoutMark);
	let written = withFreeze(header, freeze, keep);
	if (rowCells(written).length < cells.length) written = `${written.trimEnd()} |`;
	const kept = rowCells(written).map(withoutMark);
	if (kept.length !== cells.length || kept.some((text, column) => text !== cells[column]) || onlyDashes(written)) return null;
	const { rows, columns } = readFreeze(written);
	const reads = freeze.rows || freeze.columns || keep ? rows === freeze.rows && columns === freeze.columns && hasOwnFreeze(written) : !hasOwnFreeze(written);
	return reads && othersOf(written) === othersOf(header) ? written : null;
}

/** The table's settings in a header row other than its freeze, as the plugin writes them, to see they're kept. */
function othersOf(header: string): string | null {
	return tableMarkText(withFreeze(header, { rows: 0, columns: 0 }));
}

/**
 * The changes that give a table a new freeze, one for each line that changes, and where the table ends after
 * them, or null when its header row can't take it. The table's settings widen their column, and Enter opens a cell
 * only in a table padded as Obsidian pads it, so a table Obsidian wrote is padded again that way. Any other
 * table keeps its own spacing, and only its header row changes. No changes when the header already says this.
 * `keep` writes a freeze of nothing as `freeze none` rather than taking the freeze out (`withFreeze`).
 */
export function freezeChanges(doc: Text, table: Span, freeze: Freeze, keep = false): { changes: LineChange[]; to: number } | null {
	const first = doc.lineAt(table.from);
	const header = headerWith(first.text, freeze, keep);
	if (header === null) return null;
	if (header === first.text) return { changes: [], to: table.to };
	const rewritten = rewrittenWith(doc, table, header);
	if (!rewritten && writtenByObsidian(doc, table)) return null;
	const lines = rewritten ?? [header];
	const changes: LineChange[] = [];
	let to = table.to;
	lines.forEach((text, index) => {
		const line = doc.line(first.number + index);
		if (line.text === text) return;
		changes.push({ from: line.from, to: line.to, insert: text });
		to += text.length - line.length;
	});
	return { changes, to };
}
