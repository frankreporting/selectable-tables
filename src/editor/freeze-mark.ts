import { columnMarkText, hasColumnMark, type Mark, markWritten, marksIn, nameOf, scopedMarks } from './header-marks';
import { rowCells } from './table-text';

/** How many of a table's first rows and columns stay in view as it scrolls. */
export interface Freeze {
	rows: number;
	columns: number;
}

/** The most columns a table can freeze. styles.css has a rule for each count, up to this. */
export const MAX_FROZEN_COLUMNS = 9;

const NOTHING_FROZEN: Freeze = { rows: 0, columns: 0 };

const space = /[ \t]/;

/**
 * A freeze setting's rows and columns, or null when the setting isn't a freeze or can't be read. It reads loosely:
 * `freeze 2 rows, 1 column`, the other way round, `1 row`, `rows` after 1, capitals, `and` between them, `freeze none`,
 * and the numbers alone, rows then columns, as the old mark has them. Columns past the limit are clamped.
 */
function freezeIn(setting: string): Freeze | null {
	if (nameOf(setting) !== 'freeze') return null;
	const value = setting.slice('freeze'.length).trim().toLowerCase();
	if (value === 'none') return NOTHING_FROZEN;
	const numbers = /^(\d+)\s+(\d+)$/.exec(value);
	if (numbers) return { rows: Number(numbers[1]), columns: Math.min(Number(numbers[2]), MAX_FROZEN_COLUMNS) };
	let rows: number | null = null;
	let columns: number | null = null;
	let twice = false;
	const rest = value.replace(/(\d+)\s*(rows?|columns?|cols?)\b/g, (_, count: string, unit: string) => {
		if (unit.startsWith('r')) {
			twice ||= rows !== null;
			rows = Number(count);
		} else {
			twice ||= columns !== null;
			columns = Number(count);
		}
		return ' ';
	});
	if (twice || (rows === null && columns === null) || rest.replace(/,|\band\b/g, ' ').trim() !== '') return null;
	return { rows: rows ?? 0, columns: Math.min(columns ?? 0, MAX_FROZEN_COLUMNS) };
}

/** A freeze as the plugin writes it: `freeze 2 rows, 1 column`, `freeze 1 row`, `freeze 3 columns`, or `freeze none`. */
export function freezeSetting({ rows, columns }: Freeze): string {
	const parts = [];
	if (rows) parts.push(`${rows} ${rows === 1 ? 'row' : 'rows'}`);
	if (columns) parts.push(`${columns} ${columns === 1 ? 'column' : 'columns'}`);
	return `freeze ${parts.length ? parts.join(', ') : 'none'}`;
}

/** A table mark's freeze: its first freeze setting that reads, or null for none. */
function freezeOfMark(mark: Mark | undefined): Freeze | null {
	for (const setting of mark?.settings ?? []) {
		const freeze = freezeIn(setting);
		if (freeze) return freeze;
	}
	return null;
}

/**
 * What a table's header row freezes: the freeze in its table mark, `<!-- table: freeze 2 rows, 1 column -->` or the old
 * `%%freeze 2 1%%`, from any of its cells (`header-marks.ts`). This is the only place a freeze is stored, so nothing can
 * disagree with it. The first table mark counts. Rows are clamped by whoever knows the table's size.
 */
export function readFreeze(header: string): Freeze {
	return freezeOfMark(scopedMarks(header, 'table')[0]) ?? NOTHING_FROZEN;
}

/** Whether a header row has a freeze of its own, even one of nothing, `freeze none`. */
export function hasOwnFreeze(header: string): boolean {
	return freezeOfMark(scopedMarks(header, 'table')[0]) !== null;
}

/** Whether some text holds a table's settings. */
export function hasTableMark(text: string): boolean {
	return scopedMarks(text, 'table').length > 0;
}

/**
 * What a table with no freeze of its own freezes: the setting *Freeze tables*, or nothing while it's off (BMT-140).
 * Nothing is written into the note for it; the plugin draws such a table as if it had this freeze.
 */
let tableDefault: Freeze | null = null;

/** Sets what a table with no freeze of its own freezes, or null for nothing. */
export function setDefaultFreeze(freeze: Freeze | null): void {
	tableDefault = freeze && (freeze.rows || freeze.columns) ? { rows: freeze.rows, columns: Math.min(freeze.columns, MAX_FROZEN_COLUMNS) } : null;
}

/** What a table with no freeze of its own freezes now, or null for nothing. */
export function defaultFreeze(): Freeze | null {
	return tableDefault;
}

/**
 * What a table freezes, from its header row: its own freeze, which always wins, `freeze none` included, which keeps it
 * unfrozen; else the default, while the setting is on.
 */
export function freezeOf(header: string): Freeze {
	return hasOwnFreeze(header) ? readFreeze(header) : (tableDefault ?? NOTHING_FROZEN);
}

/** Whether a header cell holds settings of either kind: the table's or its column's. */
export function hasAnyMark(cell: string): boolean {
	return marksIn(cell).length > 0;
}

/**
 * The header cells holding settings, the table's or a column's, by column. A mark draws nothing, but the space typed
 * beside it stays in its cell, and Obsidian's cells keep every space, so styles.css has these cells drop it.
 */
export function markedCells(header: string): number[] {
	return rowCells(header).flatMap((cell, column) => (hasAnyMark(cell) ? [column] : []));
}

/** A table mark's settings as the plugin writes them: its freeze in the plugin's words, any other as written. */
function settingsWritten(mark: Mark): string[] {
	return mark.settings.map((setting) => {
		const freeze = freezeIn(setting);
		return freeze ? freezeSetting(freeze) : setting;
	});
}

/**
 * The table's settings in some text, from its first table mark, as the plugin writes them, to keep them when the text
 * is written again, or null for none. An old freeze mark takes the new form here.
 */
export function tableMarkText(text: string): string | null {
	const first = scopedMarks(text, 'table')[0];
	return first ? markWritten('table', settingsWritten(first)) : null;
}

/**
 * A header cell's settings to keep when its text is replaced, by typing over it, a paste or a clear: the table's, which
 * go before the new text, and its column's, which go after it, where a column's settings are written, after its name.
 * New text holding column settings of its own brings them in place of the old ones.
 */
export function keptMarks(old: string, text = ''): { before: string; after: string } {
	return { before: tableMarkText(old) ?? '', after: (!hasColumnMark(text) && columnMarkText(old)) || '' };
}

/** New text for a header cell, with the settings its old text keeps (`keptMarks`), each set apart by a space. */
export function withKeptMarks(old: string, text: string): string {
	const { before, after } = keptMarks(old, text);
	return [before, text, after].filter((part) => part !== '').join(' ');
}

/** Takes a mark out of a line, with the spaces after it, or else the spaces before it. */
export function withoutOne(text: string, { from, to }: Mark): string {
	let start = from;
	let end = to;
	while (end < text.length && space.test(text.charAt(end))) end++;
	if (end === to) while (start > 0 && space.test(text.charAt(start - 1))) start--;
	return text.slice(0, start) + text.slice(end);
}

/** Takes marks out of a line, last first, so the positions of those before stay as they were. */
function withoutMarks(text: string, marks: Mark[]): string {
	return [...marks].reverse().reduce(withoutOne, text);
}

/** A cell's text without the table's settings, for copying a header cell: they belong to the table, not to the cell. */
export function withoutMark(text: string): string {
	return withoutMarks(text, scopedMarks(text, 'table')).trim();
}

/** Where the first cell's text starts: after the leading pipe, or at the line's start in a row with none. */
function firstStart(text: string): number {
	const lead = text.length - text.trimStart().length;
	return text.charAt(lead) === '|' ? lead + 1 : lead;
}

/**
 * Where the table's settings go in a header row with none: the start of the first cell's text, or its padding when it
 * has none. A line starting with `<!--` or `%%` is a comment, not a table, so a row with no leading pipe takes them
 * after the first cell's text.
 */
function firstCell(text: string): number {
	const lead = text.length - text.trimStart().length;
	const piped = text.charAt(lead) === '|';
	const start = firstStart(text);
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
 * A table's header row with a new freeze. The table's settings stay in its first cell: a table mark there is written
 * over, just its own text, with the freeze in place of its first freeze setting, or first when it has none, and every
 * other setting kept as written. Any other table mark goes, so the one written is the one that counts. With none in the
 * first cell, the mark goes at the start of its text, with a space on each side: the first column is the least likely to
 * be deleted, which would end the freeze, and it's where the table's settings are written. Freezing nothing takes the
 * freeze out, and the mark with it when nothing else is in it, unless `keep` says to write `freeze none`, which keeps the
 * table unfrozen while a default freezes tables with no freeze of their own.
 */
export function withFreeze(header: string, freeze: Freeze, keep = false): string {
	const marks = scopedMarks(header, 'table');
	const [first] = marks;
	const end = pipeAfter(header, firstStart(header));
	const settings = first ? settingsWritten(first) : [];
	const at = settings.findIndex((setting) => nameOf(setting) === 'freeze');
	// Every setting but a second freeze: the first is where the new freeze goes, at the same place among them.
	const rest = settings.filter((setting, index) => index === at || nameOf(setting) !== 'freeze');
	const written = freezeSetting(freeze);
	const unfreezes = !freeze.rows && !freeze.columns && !keep;
	const kept = unfreezes ? rest.filter((_, index) => index !== at) : at < 0 ? [written, ...rest] : rest.map((setting, index) => (index === at ? written : setting));
	if (!kept.length) return withoutMarks(header, marks);
	if (first && first.from < end) {
		const text = withoutMarks(header, marks.slice(1));
		return text.slice(0, first.from) + markWritten('table', kept) + text.slice(first.to);
	}
	const text = withoutMarks(header, marks);
	const pos = firstCell(text);
	const before = pos > 0 && !space.test(text.charAt(pos - 1)) ? ' ' : '';
	const after = pos < text.length && !space.test(text.charAt(pos)) ? ' ' : '';
	return text.slice(0, pos) + before + markWritten('table', kept) + after + text.slice(pos);
}
