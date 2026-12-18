/**
 * A table's settings, kept in its header cells as comments, which draw as nothing (BMT-218). Each starts with a label
 * that says whose settings it holds, then the settings, split by semicolons:
 *
 * - the table's, before the first column's name: `<!-- table: freeze 2 rows, 1 column -->`;
 * - a column's, after its name: `Status <!-- column: select To Do, Done -->`.
 *
 * The first column holds both, so the table's width and that column's own could each be set there:
 * `<!-- table: freeze 1 row; width full --> Name <!-- column: width 100 -->`. An HTML comment draws as nothing in almost
 * every Markdown app, GitHub's and Marked 2 included, where Obsidian's own `%%…%%` shows as text; the same labels typed
 * inside `%%…%%`, as Cmd+/ writes a comment, are read too. The plugin writes only HTML comments. The freeze mark the
 * commands wrote before, `%%freeze 2 1%%`, is read as the table's, for good. Settings are part of their cell's text, so
 * Obsidian writes them back whenever it rewrites the table, and a column's move with it.
 */

/** Whose settings a mark holds. */
export type Scope = 'table' | 'column';

/** A comment holding settings, where it is in some text. */
export interface Mark {
	from: number;
	to: number;
	scope: Scope;
	/** Each setting as written, trimmed, in order: one the plugin doesn't know yet is kept. */
	settings: string[];
}

/**
 * Read left to right, as Markdown reads them: a code span, which shows its text, so a mark in one is a table talking
 * about the mark; an HTML comment; or Obsidian's comment. Whichever starts first wins.
 */
const TOKENS = /(`+)[^`]+\1|<!--(.*?)-->|%%(.*?)%%/g;
const LABEL = /^\s*(table|column)\s*:([\s\S]*)$/i;
/** The freeze mark written before labels, `%%freeze 2 1%%`: rows, then columns. */
const OLD_FREEZE = /^\s*freeze\s+(\d+)\s+(\d+)\s*$/i;

/**
 * An HTML comment as Obsidian's Markdown reads one, CommonMark's rule, from 1.16.1: it draws as nothing. Text holding
 * `--` makes no comment, and shows as text: a mark holding it is still read, as it's still what was typed.
 */
const HTML_COMMENT = '<!--(?:-?[^>-])(?:-?[^-])*-->';

/** What draws as nothing in a cell's text: Obsidian's comments and HTML ones. */
export const HIDDEN = new RegExp(`%%.*?%%|${HTML_COMMENT}`, 'g');

/** The same, with a comment Obsidian's editor reads to the end of the text when it has no `%%` to close it. */
export const HIDDEN_TO_END = new RegExp(`%%[\\s\\S]*?(?:%%|$)|${HTML_COMMENT}`, 'g');

/** The settings in some text: one per semicolon, each trimmed, empty ones left out. */
function settingsOf(text: string): string[] {
	return text
		.split(';')
		.map((each) => each.trim())
		.filter((each) => each !== '');
}

/** The marks in a line of text, in order, outside code spans. Comments without a label aren't marks. */
export function marksIn(text: string): Mark[] {
	const found: Mark[] = [];
	for (const match of text.matchAll(TOKENS)) {
		if (match[1] !== undefined) continue;
		const html = match[2] !== undefined;
		const body = html ? match[2]! : match[3]!;
		const from = match.index;
		const to = from + match[0].length;
		const labeled = LABEL.exec(body);
		if (labeled) {
			found.push({ from, to, scope: labeled[1]!.toLowerCase() as Scope, settings: settingsOf(labeled[2]!) });
			continue;
		}
		const old = html ? null : OLD_FREEZE.exec(body);
		if (old) found.push({ from, to, scope: 'table', settings: [`freeze ${old[1]} ${old[2]}`] });
	}
	return found;
}

/** The marks in some text that hold one scope's settings, in order. */
export function scopedMarks(text: string, scope: Scope): Mark[] {
	return marksIn(text).filter((mark) => mark.scope === scope);
}

/** A setting's name: its first word, in lower case, as in `freeze` or `select`. */
export function nameOf(setting: string): string {
	return /^[^\s:]+/.exec(setting)?.[0].toLowerCase() ?? '';
}

/**
 * A mark as the plugin writes it: `<!-- table: freeze 2 rows; width full -->`. Text holding `--` can't be inside an HTML
 * comment, which would show it, so a mark holding that is written as Obsidian's comment instead, which hides it there.
 */
export function markWritten(scope: Scope, settings: readonly string[]): string {
	const body = `${scope}:${settings.length ? ` ${settings.join('; ')}` : ''}`;
	return body.includes('--') ? `%%${body}%%` : `<!-- ${body} -->`;
}

/** Whether some text holds a column's settings. */
export function hasColumnMark(text: string): boolean {
	return scopedMarks(text, 'column').length > 0;
}

/**
 * A header cell's column settings, from its first column mark, as the plugin writes them, to keep them when the cell's
 * text is replaced, or null for a cell without any.
 */
export function columnMarkText(cell: string): string | null {
	const first = scopedMarks(cell, 'column')[0];
	return first ? markWritten('column', first.settings) : null;
}
