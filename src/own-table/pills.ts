import { OBSIDIAN_COLORS, type Pill, pillsOf, type SelectList } from '../editor/select-mark';
import { type DomHelpers, domOf } from './dom';

/** A select column's body cell, which keeps its line as a length for its pills or plain words (styles.css). */
export const SELECT_CELL_CLASS = 'selectable-tables-select-cell';
/** On a select cell's box holding its pills, side by side, wrapping between pills (styles.css). */
export const PILLS_CLASS = 'selectable-tables-pills';
/** On a select cell's box holding its values as plain words, while a long table scrolls fast (BMT-215). */
export const PLAIN_CLASS = 'selectable-tables-plain-pills';
/** One pill, on Obsidian's `multi-select-pill`, so its look and a theme's land on it. */
export const PILL_CLASS = 'selectable-tables-pill';
/** A pill whose value isn't on its column's list: gray. */
const UNLISTED_CLASS = 'is-unlisted';
/** One of Obsidian's eight colors as select-mark.ts gives it, which a class of its own in styles.css draws. */
const NAMED = new Map<string, string>(OBSIDIAN_COLORS.map((name) => [`var(--color-${name})`, `${PILL_CLASS}-${name}`]));
/** How many lines a cell's pills take, set on its plain words when more than one, which keep that height (styles.css). */
const LINES_VARIABLE = '--selectable-tables-pill-lines';

/** A value's pill, in its color, or gray with none: in a cell, or in its column's list (value-list.ts). */
export function makePill(dom: DomHelpers, { text, color }: Pill): HTMLSpanElement {
	const named = color === null ? UNLISTED_CLASS : NAMED.get(color);
	const pill = dom.createSpan({ cls: named ? ['multi-select-pill', PILL_CLASS, named] : ['multi-select-pill', PILL_CLASS], text });
	if (color !== null && !named) pill.setCssProps({ '--selectable-tables-pill-color': color });
	return pill;
}

/**
 * Draws a select cell's values as pills in its box, in place of what's there (BMT-207). Each takes its value's color
 * from the column's list, and one that isn't on it draws gray, so nothing in the note is hidden. A cell with no values
 * keeps its box as it is, a line break holding a line's height.
 *
 * A pill is one element holding its text, and Obsidian's eight colors come by class: pills of the same color then
 * share their styles, where a color set on each pill had the browser style every pill on its own, which slowed a
 * fast scroll through a long table. Any other color is set on its pill. The box lays the pills out itself, with no
 * holder between, one element fewer a cell (BMT-215).
 */
export function fillPills(box: HTMLElement, list: SelectList, text: string): void {
	const pills = pillsOf(list, text);
	if (!pills.length) return;
	const dom = domOf(box);
	const made = pills.map((pill) => makePill(dom, pill));
	box.empty();
	if (box.hasClass(PLAIN_CLASS)) {
		box.removeClass(PLAIN_CLASS);
		box.style.removeProperty(LINES_VARIABLE);
	}
	box.addClass(PILLS_CLASS);
	box.append(...made);
}

/**
 * Draws a select cell's values as plain words, `Meal, Vegan`, while a long table scrolls fast (BMT-215): one piece of
 * text in the pills' font, where pills are an element each for the browser to style as their row comes into view. The
 * box keeps the height its pills take, `lines` of them, so nothing moves when they arrive (`fillPills`, in place). In
 * the pills' font, plain words never take more lines than the pills: each value with its comma is narrower than its
 * pill, and lines fill the same way.
 */
export function fillPlain(box: HTMLElement, list: SelectList, text: string, lines: number): void {
	const pills = pillsOf(list, text);
	if (!pills.length) return;
	box.empty();
	box.addClass(PLAIN_CLASS);
	if (lines > 1) box.setCssProps({ [LINES_VARIABLE]: String(lines) });
	box.appendText(pills.map((pill) => pill.text).join(', '));
}

/** Whether a select cell's box holds plain words, waiting for its pills. */
export function holdsPlain(box: Element): boolean {
	return box.classList.contains(PLAIN_CLASS);
}
