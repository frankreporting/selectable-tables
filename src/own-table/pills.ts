import { pillsOf, type SelectList } from '../editor/select-mark';
import { domOf } from './dom';

/** A select cell's pills, side by side, wrapping between pills (styles.css). */
export const PILLS_CLASS = 'selectable-tables-pills';
/** One pill, on Obsidian's `multi-select-pill`, so its look and a theme's land on it. */
export const PILL_CLASS = 'selectable-tables-pill';
/** A pill whose value isn't on its column's list: gray. */
const UNLISTED_CLASS = 'is-unlisted';

/**
 * Draws a select cell's values as pills in its box, in place of what's there (BMT-207). Each takes its value's color
 * from the column's list, and one that isn't on it draws gray, so nothing in the note is hidden. A cell with no values
 * keeps its box as it is, a line break holding a line's height.
 */
export function fillPills(box: HTMLElement, list: SelectList, text: string): void {
	const pills = pillsOf(list, text);
	if (!pills.length) return;
	const dom = domOf(box);
	const row = dom.createDiv({ cls: PILLS_CLASS });
	for (const { text: value, color } of pills) {
		const pill = dom.createSpan({ cls: ['multi-select-pill', PILL_CLASS] });
		if (color === null) pill.addClass(UNLISTED_CLASS);
		else pill.setCssProps({ '--selectable-tables-pill-color': color });
		pill.createSpan({ cls: 'multi-select-pill-content', text: value });
		row.append(pill);
	}
	box.empty();
	box.append(row);
}
