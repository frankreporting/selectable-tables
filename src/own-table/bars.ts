import type { Align } from './shape';
import type { TextLines } from './estimate';

/**
 * Gray bars in place of a row's contents while a long table scrolls fast (BMT-217). A row of bars is its cells alone,
 * empty: the bars are the cells' background (styles.css), so the browser has half the elements to style as the row
 * comes into view, and no text to lay out. The row keeps the height the table counts it at, and takes its contents in
 * place once the scroll settles.
 */

/** On a row that shows bars. */
export const BARS_ROW_CLASS = 'selectable-tables-bars-row';
/** On a cell of such a row that has text: a bar for each of its lines. */
export const BAR_CLASS = 'selectable-tables-bars';
/** On a select cell of such a row, whose lines of pills have room between them. */
const PILL_LINES_CLASS = 'selectable-tables-bars-pills';
/** Where a cell's bars sit across it, when not at its left. */
const PLACES = { left: '', center: 'selectable-tables-bars-center', right: 'selectable-tables-bars-right' } as const;
/** How many lengths a bar can have: parts of the room its cell gives text. */
export const BAR_STEPS = 8;
/** The most lines with a class of their own (styles.css): past it, a cell says how many it has itself. */
export const BAR_LINES = 8;
/** On each of a table's blocks: where its cells' text starts, so the bars sit on it. The outer columns' own insets come last. */
export const INSET_VARIABLES = {
	left: '--selectable-tables-bars-left',
	right: '--selectable-tables-bars-right',
	top: '--selectable-tables-bars-top',
	first: '--selectable-tables-bars-first',
	last: '--selectable-tables-bars-last',
} as const;
const LINES_VARIABLE = '--selectable-tables-bars-lines';

/** Which side a cell's text starts at: by its first letter with a direction, else as its table runs. */
const RTL_LETTER = /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;
export function readsRtl(text: string, table: boolean): boolean {
	const letter = /\p{L}/u.exec(text);
	return letter ? RTL_LETTER.test(letter[0]) : table;
}

/** Where text aligned `align` sits in a cell that reads right to left or not: Obsidian's `left` is the text's start, `right` its end. */
export function barPlaceOf(align: Align, rtl: boolean): 'left' | 'center' | 'right' {
	if (align === 'center') return 'center';
	return (align === 'right') === rtl ? 'left' : 'right';
}

/** A bar's length as a class: the part of the cell's room its text takes, rounded to the nearest step. */
const step = (part: number) => Math.max(1, Math.min(BAR_STEPS, Math.round(part * BAR_STEPS)));

/**
 * The classes that draw a cell's bars: its last line's length, and with more lines, how many and the length of the
 * others, taken as long as the widest. Classes, not properties set on each cell, let cells with the same bars share
 * their styles. None for a cell with no text.
 */
export function barClasses(lines: TextLines | null, room: number, place: 'left' | 'center' | 'right', pills: boolean): string[] {
	if (!lines) return [];
	const out = [BAR_CLASS, `${BAR_CLASS}-last-${step(lines.last / Math.max(1, room))}`];
	if (lines.count > 1) out.push(`${BAR_CLASS}-wide-${step(lines.widest / Math.max(1, room))}`);
	if (lines.count > 1 && lines.count <= BAR_LINES) out.push(`${BAR_CLASS}-lines-${lines.count}`);
	if (PLACES[place]) out.push(PLACES[place]);
	if (pills && lines.count > 1) out.push(PILL_LINES_CLASS);
	return out;
}

/** A row of bars, as tall as `height`, from each cell's classes. */
export function barsRow(cells: readonly { classes: string[]; lines: number }[], height: number): HTMLTableRowElement {
	const tr = createEl('tr', { cls: BARS_ROW_CLASS });
	tr.style.height = `${height}px`;
	for (const { classes, lines } of cells) {
		const td = tr.createEl('td');
		if (classes.length) td.className = classes.join(' ');
		if (lines > BAR_LINES) td.setCssProps({ [LINES_VARIABLE]: String(lines) });
	}
	return tr;
}

/** Whether a row shows bars, waiting for its contents. */
export function showsBars(tr: Element): boolean {
	return tr.classList.contains(BARS_ROW_CLASS);
}

/**
 * Gives a row of bars its contents, moved from a row drawn with them. The row and its cells stay the ones in the page,
 * so a press on a cell still ends in a click on it. The row keeps the height it was given: a row of the table's then
 * drops it, and a copy in the strip keeps it until its row is measured, or every copy below would jump up meanwhile.
 */
export function fillBars(tr: HTMLTableRowElement, from: HTMLTableRowElement): void {
	tr.classList.remove(BARS_ROW_CLASS);
	Array.from(from.cells).forEach((cell, column) => {
		const td = tr.cells[column] ?? tr.insertCell();
		for (const { name } of Array.from(td.attributes)) td.removeAttribute(name);
		for (const { name, value } of Array.from(cell.attributes)) td.setAttribute(name, value);
		td.replaceChildren(...Array.from(cell.childNodes));
	});
}
