import type { EditorView } from '@codemirror/view';
import type { Cell } from '../editor/table-text';

/**
 * A hidden line of text a screen reader reads out as the plugin's keys move the selected cell (BMT-178): its row, its
 * column's name and its text. A long table draws only the rows near the pane, so a screen reader's own table keys stop
 * at the last row drawn, and nothing tells the page where they are; the plugin's keys draw the rows they reach, and
 * this says where they are. One line per editor, so a second pane never speaks the first one's cell. It sits in the
 * editor's element, outside the content CodeMirror watches for edits, off screen as CodeMirror's own announcements are.
 * Obsidian has no way to tell a screen reader is on, so it's there for everyone: one line of text changes per move.
 */

export const ANNOUNCE_CLASS = 'selectable-tables-announce';

/** What a screen reader hears for a cell. Rows count as `aria-rowindex` does, the header being row 1 of the table's rows. */
export function cellMessage({ row, column }: Cell, rows: number, header: string, text: string): string {
	const where = `Row ${row + 1} of ${rows}`;
	if (row === 0) return `${where}, header, Column ${column + 1}: ${text || 'blank'}`;
	return `${where}, Column ${column + 1}${header ? ` ${header}` : ''}: ${text || 'blank'}`;
}

/** Escaped punctuation stands in as a character of its own while the marks around it are taken out. */
const ESCAPED = 0xe000;
const NO_BREAK = String.fromCharCode(0xa0);
const escaped = new RegExp(`[${String.fromCharCode(ESCAPED)}-${String.fromCharCode(ESCAPED + 0x7f)}]`, 'g');
/** Around a link or a picture said with its kind, so a comma can follow it where words do. */
const OPEN = String.fromCharCode(0xe100);
const CLOSE = String.fromCharCode(0xe101);

/** What Obsidian draws as a picture, embedded. */
const PICTURE = /\.(png|jpe?g|gif|webp|svg|bmp|avif|tiff?)$/i;

/**
 * A cell's Markdown as a screen reader should hear it, close to what Obsidian's own table gives one: the text it draws,
 * with formatting, comments and HTML's tags left out, links (tags and web addresses among them) said as links, and
 * pictures as pictures. Code keeps its text as typed.
 */
export function spokenText(markdown: string): string {
	let said = '';
	let last = 0;
	for (const match of markdown.matchAll(/(`+)([^`]+?)\1(?!`)/g)) {
		said += plainText(markdown.slice(last, match.index)) + (match[2] ?? '');
		last = match.index + match[0].length;
	}
	said += plainText(markdown.slice(last));
	return said
		.replace(/\s+/g, ' ')
		.replace(new RegExp(`${CLOSE}(?= ?[\\p{L}\\p{N}${OPEN}])`, 'gu'), ',')
		.replace(new RegExp(`[${OPEN}${CLOSE}]`, 'g'), '')
		.trim();
}

const kind = (what: 'link' | 'image', text: string) => `${OPEN}${what}${text ? ` ${text}` : ''}${CLOSE}`;

/** An embed's file name, or the words given for a picture, which a size isn't. */
function embedded(target: string, alias: string | undefined): string {
	const words = alias?.split('|').map((part) => part.trim()).find((part) => part && !/^\d+(x\d+)?$/.test(part));
	const name = target.split('#')[0]?.split('/').pop()?.trim() ?? '';
	return PICTURE.test(name) ? kind('image', words || name) : name;
}

function plainText(text: string): string {
	let plain = text
		.replace(/\\([!-/:-@[-`{-~])/g, (_, mark: string) => String.fromCharCode(ESCAPED + mark.charCodeAt(0)))
		// A comment draws as nothing, a freeze mark among them.
		.replace(/%%[\s\S]*?(%%|$)/g, '')
		.replace(/(!?)\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g, (_, embed: string, target: string, alias?: string) =>
			embed ? embedded(target, alias) : kind('link', alias?.trim() || target.replace(/#\^?/g, ' > ').replace(/^ > /, '')),
		)
		.replace(/(!?)\[([^\]]*)\]\([^)]*\)/g, (_, picture: string, words: string) => kind(picture ? 'image' : 'link', words.trim()))
		.replace(/<\/?[a-z][^>]*>/gi, ' ')
		.replace(/(^|\s)(https?:\/\/[^\s<]+)/g, (_, before: string, address: string) => before + kind('link', address))
		.replace(/(^|\s)(#[\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu, (_, before: string, tag: string) => before + kind('link', tag));
	for (let before = ''; before !== plain; ) {
		before = plain;
		plain = plain.replace(/(\*\*|__|~~|==)(?=\S)(.*?\S)\1/g, '$2');
	}
	plain = plain.replace(/\*(?=\S)([^*]*?\S)\*/g, '$1').replace(/(^|[^\p{L}\p{N}_])_(?=\S)([^_]*?\S)_(?![\p{L}\p{N}_])/gu, '$1$2');
	return plain.replace(escaped, (mark) => String.fromCharCode(mark.charCodeAt(0) - ESCAPED));
}

/**
 * How long the keys must pause before the line speaks: a held key moves the cell many times a second, and a screen
 * reader queues every message, so it would go on reading rows long after the key was let go. Only where the cell stops
 * is said.
 */
const PAUSE = 300;

interface Line {
	el: HTMLElement;
	/** The table that spoke last, and what about: a cell, the table's rows, or null once that cell is let go. */
	owner: object | null;
	key: string | null;
	/** The words waiting for the keys to pause. */
	timer: number | null;
}

const lines = new WeakMap<EditorView, Line>();

function lineFor(view: EditorView): Line {
	let line = lines.get(view);
	if (line?.el.isConnected) return line;
	const el = view.dom.ownerDocument.createElement('div');
	el.className = ANNOUNCE_CLASS;
	el.setAttribute('aria-live', 'polite');
	el.setAttribute('aria-atomic', 'true');
	view.dom.appendChild(el);
	line = { el, owner: null, key: null, timer: null };
	lines.set(view, line);
	return line;
}

function cancel(view: EditorView, line: Line): void {
	if (line.timer === null) return;
	(view.dom.ownerDocument.defaultView ?? window).clearTimeout(line.timer);
	line.timer = null;
}

/**
 * Says a table's selected cell once the keys pause, unless it said that cell last: `key` names it, and `message` is
 * read only when it's new, at once, so the words are the note's as the cell was reached. The same cell selected again
 * after it was let go speaks again, though its text is the same.
 */
export function announce(view: EditorView, owner: object, key: string, message: () => string): void {
	const line = lineFor(view);
	if (line.owner === owner && line.key === key) return;
	line.owner = owner;
	line.key = key;
	const text = message();
	cancel(view, line);
	line.timer = (view.dom.ownerDocument.defaultView ?? window).setTimeout(() => {
		line.timer = null;
		// The same words again are a change all the same, so a screen reader reads them out.
		line.el.textContent = line.el.textContent === text ? `${text}${NO_BREAK}` : text;
	}, PAUSE);
}

/**
 * The table's cell is let go, or became a range: what it was about to say isn't said, so nothing speaks over an open
 * cell's editor, and the next cell it selects speaks, whichever it is.
 */
export function letGo(view: EditorView, owner: object): void {
	const line = lines.get(view);
	if (line?.owner !== owner) return;
	line.key = null;
	cancel(view, line);
}

/** Takes the editor's line out of the page, as the plugin's table leaves it. */
export function removeAnnouncer(view: EditorView): void {
	const line = lines.get(view);
	if (line) cancel(view, line);
	line?.el.remove();
	lines.delete(view);
}
