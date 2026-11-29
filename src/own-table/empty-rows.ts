/**
 * Empty rows, painted on the rows that stand in for rows not drawn yet (BMT-149). A fast scroll runs past the rows
 * drawn while the page is busy, and the stand-ins were see-through, so the pane showed white there. Painted once
 * when the table's shape changes, they show the table's lines and stripes, and cost the page nothing while it
 * catches up: the text fills in on them.
 *
 * Each stand-in's cells sit in the table's columns, so the theme draws the lines between columns itself. What this
 * paints is each row's lines above and below it and its stripe, as a drawn row has them, repeating at the stand-in's
 * own average row height, its height over the rows it stands for, so both its ends meet the rows drawn beside it.
 */

/** A line across a row, above or below it, as a drawn cell has it: its width in px, and its color. */
export interface Line {
	width: number;
	color: string;
}

/** What a theme paints on a body row, as read from rows drawn. */
export interface RowLook {
	/**
	 * The colors of a cell and its row, top first, none clear, for odd and even rows, each for odd and even cells:
	 * odd and even as in the whole table, which is what themes stripe by.
	 */
	cells: readonly [odd: readonly [odd: readonly string[], even: readonly string[]], even: readonly [odd: readonly string[], even: readonly string[]]];
	/** A row's line above it. */
	top: Line;
	/** A row's line below it. */
	bottom: Line;
}

/** The body rows a stand-in stands for, [first, end), and how tall they are together. */
export interface StandIn {
	first: number;
	end: number;
	height: number;
}

/** Thousandths of a pixel: finer than the browser lays out, and the same rows always give the same text. */
const px = (value: number) => `${Math.round(value * 1000) / 1000}px`;

/**
 * The background a stand-in's cells take, in odd columns (`column` 0) or even ones (1): each row's lines over its
 * stripe, as layers, top first. Body row r is the table's (r + 1)th, so row 0 is odd. The pattern starts at the edge
 * `from` names, the one that meets the rows drawn: a stand-in ends part way into a pixel, and a line there is cut.
 */
export function emptyRows(look: RowLook, column: 0 | 1, rows: StandIn, from: 'top' | 'bottom' = 'top'): string {
	const count = rows.end - rows.first;
	if (count <= 0 || !(rows.height > 0)) return 'none';
	const each = rows.height / count;
	const up = from === 'bottom';
	const odd = (up ? rows.end - 1 : rows.first) % 2 === 0;
	const first = look.cells[odd ? 0 : 1][column];
	const second = look.cells[odd ? 1 : 0][column];
	const way = up ? 'to top, ' : '';
	const images: string[] = [];
	// Each row's lines in the order the pattern meets them.
	const [near, far] = up ? [look.bottom, look.top] : [look.top, look.bottom];
	const start = Math.min(Math.max(0, near.width), each);
	const end = Math.min(Math.max(0, far.width), each - start);
	if (start > 0 || end > 0) {
		const stops: string[] = [];
		if (start > 0) stops.push(`${near.color} 0 ${px(start)}`);
		stops.push(`transparent ${px(start)} ${px(each - end)}`);
		if (end > 0) stops.push(`${far.color} ${px(each - end)} ${px(each)}`);
		images.push(`repeating-linear-gradient(${way}${stops.join(', ')})`);
	}
	// A layer clear in one kind of row leaves the other's color alone, so the shorter stack is filled out with clear.
	for (let depth = 0; depth < Math.max(first.length, second.length); depth++) {
		const one = first[depth] ?? 'transparent';
		const other = second[depth] ?? 'transparent';
		images.push(one === other ? `linear-gradient(${one} 0 0)` : `repeating-linear-gradient(${way}${one} 0 ${px(each)}, ${other} ${px(each)} ${px(2 * each)})`);
	}
	return images.length ? images.join(', ') : 'none';
}

/** On a stand-in row: the background of its cells in odd columns, and in even ones. */
export const EMPTY_ODD = '--selectable-tables-empty-odd';
export const EMPTY_EVEN = '--selectable-tables-empty-even';
/** On a block: what's behind the table's body, for the frozen columns' copies of stand-ins, which have to be solid. */
export const EMPTY_BASE = '--selectable-tables-empty-base';
