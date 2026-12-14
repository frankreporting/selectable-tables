import { rowCells } from './table-text';

/**
 * A select column (BMT-206): a mark after its header cell's name, `%%select To Do, In Progress, Done (green)%%` or
 * `%%multiselect Meal, Snack, Vegan%%`, gives its cells a list of values, which draw as colored pills. Like the freeze
 * mark it's a comment, so it draws as nothing, and it's part of the cell's text, so it moves with its column. It's
 * apart from the freeze mark, which belongs to the whole table: one header cell can hold both.
 */

export type SelectKind = 'select' | 'multiselect';

export interface SelectValue {
	value: string;
	/** A CSS color: one of Obsidian's eight as its variable, so a theme's light and dark values apply, or as written. */
	color: string;
}

export interface SelectList {
	kind: SelectKind;
	values: SelectValue[];
}

/** One of a cell's values as it draws: its color, or null for a value that isn't on its column's list, drawn gray. */
export interface Pill {
	text: string;
	color: string | null;
}

/** Obsidian's eight colors, in the order values without a color of their own take them. */
export const OBSIDIAN_COLORS = ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink'] as const;

/** The color names CSS knows, beyond Obsidian's eight, so `(teal)` is a color and `(old)` stays part of its value. */
const CSS_COLORS = new Set(
	(
		'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blueviolet brown burlywood cadetblue ' +
		'chartreuse chocolate coral cornflowerblue cornsilk crimson darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey ' +
		'darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray ' +
		'darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen ' +
		'fuchsia gainsboro ghostwhite gold goldenrod gray grey greenyellow honeydew hotpink indianred indigo ivory khaki lavender ' +
		'lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey ' +
		'lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen ' +
		'linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue ' +
		'mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace ' +
		'olive olivedrab orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru plum ' +
		'powderblue rebeccapurple rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue ' +
		'slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke ' +
		'yellowgreen'
	).split(' '),
);

const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const codeSpan = /(`+)[^`]+\1/g;
/** The kind, then the values up to the comment's end. `%%selection%%` isn't a mark. */
const mark = /%%\s*(multiselect|select)(?=\s|%%)(.*?)%%/g;
const comment = /%%.*?%%/g;

interface Found {
	from: number;
	to: number;
	list: SelectList;
}

/** A color as CSS takes it, or null when the text isn't one. */
export function colorOf(text: string): string | null {
	const name = text.trim().toLowerCase();
	if ((OBSIDIAN_COLORS as readonly string[]).includes(name)) return `var(--color-${name})`;
	if (CSS_COLORS.has(name)) return name;
	return HEX.test(name) ? name : null;
}

/** An escaped pipe is a pipe in a cell's text. */
const unescaped = (text: string) => text.replace(/\\\|/g, '|');

/**
 * A list's values, split on commas as Obsidian splits a list property, each trimmed. A color in parentheses at a
 * value's end is its color; parentheses that don't hold one stay part of the value, as in `Done (old)`. Values
 * without a color take Obsidian's colors by their place in the list, so giving one value a color changes no other's.
 * A value written twice counts once.
 */
function listOf(kind: SelectKind, text: string): SelectList {
	const values: SelectValue[] = [];
	const seen = new Set<string>();
	splitValues(text).forEach((part, index) => {
		const colored = /^(.*?)\s*\(([^()]*)\)$/.exec(part);
		const color = colored && colored[1] ? colorOf(colored[2]!) : null;
		const value = color ? colored![1]! : part;
		if (seen.has(value)) return;
		seen.add(value);
		values.push({ value, color: color ?? `var(--color-${OBSIDIAN_COLORS[index % OBSIDIAN_COLORS.length]!})` });
	});
	return { kind, values };
}

/** The select marks in some text, in order, outside code spans: code shows its text, so a mark there is a table talking about one. */
function marksIn(text: string): Found[] {
	const code = Array.from(text.matchAll(codeSpan), (match) => ({ from: match.index, to: match.index + match[0].length }));
	const found: Found[] = [];
	for (const match of text.matchAll(mark)) {
		const from = match.index;
		const to = from + match[0].length;
		if (code.some((span) => span.from < to && span.to > from)) continue;
		found.push({ from, to, list: listOf(match[1] as SelectKind, match[2] ?? '') });
	}
	return found;
}

/** A header cell's list, from its first select mark, or null for an ordinary column. */
export function readSelect(cell: string): SelectList | null {
	return marksIn(cell)[0]?.list ?? null;
}

/** Whether some text holds a select mark. */
export function hasSelectMark(text: string): boolean {
	return marksIn(text).length > 0;
}

/** A header cell's first select mark as written, to keep it when the cell's text is replaced, or null. */
export function selectMarkText(cell: string): string | null {
	const first = marksIn(cell)[0];
	return first ? cell.slice(first.from, first.to) : null;
}

/** Each column's list, from a table's header row, null for an ordinary column. */
export function selectsOf(header: string, columns: number): (SelectList | null)[] {
	const cells = rowCells(header);
	return Array.from({ length: columns }, (_, column) => readSelect(cells[column] ?? ''));
}

/** Whether any column of a header row is a select column. */
export function hasSelects(selects: readonly (SelectList | null)[]): boolean {
	return selects.some((list) => list !== null);
}

/** A cell's values: its text split on commas, each trimmed, comments left out, as they draw as nothing. */
export function splitValues(text: string): string[] {
	return unescaped(text.replace(comment, ''))
		.split(',')
		.map((part) => part.trim())
		.filter((part) => part !== '');
}

/** A select cell's pills: each of its values, with its color from the list, or gray when it isn't on it. */
export function pillsOf(list: SelectList, text: string): Pill[] {
	return splitValues(text).map((value) => ({ text: value, color: list.values.find((each) => each.value === value)?.color ?? null }));
}
