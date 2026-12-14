import { OBSIDIAN_COLORS, pillsOf, type SelectList } from '../editor/select-mark';
import { domOf } from './dom';

/** A select cell's pills, side by side, wrapping between pills (styles.css). */
export const PILLS_CLASS = 'selectable-tables-pills';
/** One pill, on Obsidian's `multi-select-pill`, so its look and a theme's land on it. */
export const PILL_CLASS = 'selectable-tables-pill';
/** A pill whose value isn't on its column's list: gray. */
const UNLISTED_CLASS = 'is-unlisted';
/** One of Obsidian's eight colors as select-mark.ts gives it, which a class of its own in styles.css draws. */
const NAMED = new Map<string, string>(OBSIDIAN_COLORS.map((name) => [`var(--color-${name})`, `${PILL_CLASS}-${name}`]));

/**
 * Draws a select cell's values as pills in its box, in place of what's there (BMT-207). Each takes its value's color
 * from the column's list, and one that isn't on it draws gray, so nothing in the note is hidden. A cell with no values
 * keeps its box as it is, a line break holding a line's height.
 *
 * A pill is one element holding its text, and Obsidian's eight colors come by class: pills of the same color then
 * share their styles, where a color set on each pill had the browser style every pill on its own, which slowed a
 * fast scroll through a long table. Any other color is set on its pill.
 */
export function fillPills(box: HTMLElement, list: SelectList, text: string): void {
	const pills = pillsOf(list, text);
	if (!pills.length) return;
	const dom = domOf(box);
	const row = dom.createDiv({ cls: PILLS_CLASS });
	for (const { text: value, color } of pills) {
		const named = color === null ? UNLISTED_CLASS : NAMED.get(color);
		const pill = dom.createSpan({ cls: named ? ['multi-select-pill', PILL_CLASS, named] : ['multi-select-pill', PILL_CLASS], text: value });
		if (color !== null && !named) pill.setCssProps({ '--selectable-tables-pill-color': color });
		row.append(pill);
	}
	box.empty();
	box.append(row);
}
