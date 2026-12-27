import { OBSIDIAN_COLORS, type Pill, pillsOf, type SelectList } from '../editor/select-mark';
import { type DomHelpers, domOf } from './dom';

/** A select column's body cell, which keeps its line as a length for its pills (styles.css). */
export const SELECT_CELL_CLASS = 'selectable-tables-select-cell';
/** On a select cell's box holding its pills, side by side, wrapping between pills (styles.css). */
export const PILLS_CLASS = 'selectable-tables-pills';
/** One pill, on Obsidian's `multi-select-pill`, so its look and a theme's land on it. */
export const PILL_CLASS = 'selectable-tables-pill';
/** A pill whose value isn't on its column's list: gray. */
const UNLISTED_CLASS = 'is-unlisted';
/** A pill's own color, for one that isn't among Obsidian's eight. */
const COLOR_VARIABLE = '--selectable-tables-pill-color';
/** One of Obsidian's eight colors as select-mark.ts gives it, which a class of its own in styles.css draws. */
const NAMED = new Map<string, string>(OBSIDIAN_COLORS.map((name) => [`var(--color-${name})`, `${PILL_CLASS}-${name}`]));

/** A value's pill, in its color, or gray with none: in a cell, or in its column's list (value-list.ts). */
export function makePill(dom: DomHelpers, { text, color }: Pill): HTMLSpanElement {
	const named = classOf(color);
	const pill = dom.createSpan({ cls: named ? ['multi-select-pill', PILL_CLASS, named] : ['multi-select-pill', PILL_CLASS], text });
	if (color !== null && !named) pill.setCssProps({ [COLOR_VARIABLE]: color });
	return pill;
}

/** The class that draws a pill's color, or undefined for a color set on the pill itself. */
const classOf = (color: string | null) => (color === null ? UNLISTED_CLASS : NAMED.get(color));

/**
 * Gives a drawn select cell's pills the colors its column's changed list gives them, in place, touching only those whose
 * color changed (BMT-222): the same values draw as wide and as tall in any color, so nothing is laid out or measured again.
 */
export function recolorPills(cell: HTMLElement, pills: readonly Pill[]): void {
	const drawn = cell.querySelectorAll<HTMLElement>(`.${PILL_CLASS}`);
	if (drawn.length !== pills.length) return;
	pills.forEach(({ color }, index) => {
		const pill = drawn[index]!;
		const named = classOf(color);
		if (named ? pill.hasClass(named) : pill.style.getPropertyValue(COLOR_VARIABLE) === color) return;
		pill.removeClass(UNLISTED_CLASS, ...NAMED.values());
		pill.style.removeProperty(COLOR_VARIABLE);
		if (named) pill.addClass(named);
		else pill.setCssProps({ [COLOR_VARIABLE]: color! });
	});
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
	box.addClass(PILLS_CLASS);
	box.append(...made);
}
