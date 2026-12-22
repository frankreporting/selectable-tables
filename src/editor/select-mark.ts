import { HIDDEN, markWritten, nameOf, scopedMarks } from './header-marks';
import { rowCells, toCellSource } from './table-text';

/**
 * A select column (BMT-206): a setting in its column's settings, after its header cell's name (`header-marks.ts`),
 * `<!-- column: select To Do, In Progress, Done (green) -->` or `<!-- column: multiselect Meal, Snack, Vegan -->`, gives
 * its cells a list of values, which draw as colored pills. It's a comment, so it draws as nothing, and it's part of the
 * cell's text, so it moves with its column. It's apart from the table's settings, which the first cell holds too.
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
 * In a list, `\-` is a `-` (BMT-208): a value holding `--` is written so, since a comment holding `--` shows as text.
 */
const dashed = (text: string) => text.replace(/\\-/g, '-');

/** The color a value with none of its own takes, by its place in its list. */
const placeColor = (index: number) => `var(--color-${OBSIDIAN_COLORS[index % OBSIDIAN_COLORS.length]!})`;

/** A list's value with its color as written after it, in lower case, or null for one that takes its color from its place. */
export interface WrittenValue extends SelectValue {
	own: string | null;
	/** The color's place among Obsidian's eight, for a value with none of its own. */
	place: number;
}

/**
 * A list's values, split on commas as Obsidian splits a list property, each trimmed. A color in parentheses at a
 * value's end is its color; parentheses that don't hold one stay part of the value, as in `Done (old)`. Values
 * without a color take Obsidian's colors by their place in the list, so giving one value a color changes no other's.
 * A value written twice counts once.
 */
export function writtenValues(text: string): WrittenValue[] {
	const values: WrittenValue[] = [];
	const seen = new Set<string>();
	splitValues(text).forEach((part, index) => {
		const colored = /^(.*?)\s*\(([^()]*)\)$/.exec(part);
		const color = colored && colored[1] ? colorOf(colored[2]!) : null;
		const value = dashed(color ? colored![1]! : part);
		if (seen.has(value)) return;
		seen.add(value);
		values.push({ value, color: color ?? placeColor(index), own: color ? colored![2]!.trim().toLowerCase() : null, place: index % OBSIDIAN_COLORS.length });
	});
	return values;
}

function listOf(kind: SelectKind, text: string): SelectList {
	return { kind, values: writtenValues(text).map(({ value, color }) => ({ value, color })) };
}

/**
 * A header cell's list, from the first select setting in its first column mark, `select` or `multiselect` and then its
 * values, or null for an ordinary column.
 */
export function readSelect(cell: string): SelectList | null {
	const found = selectSetting(cell);
	return found && listOf(found.kind, found.text);
}

/** The setting `readSelect` reads: its kind, and its values as written. */
export function selectSetting(cell: string): { kind: SelectKind; text: string } | null {
	for (const setting of scopedMarks(cell, 'column')[0]?.settings ?? []) {
		const kind = kindOf(setting);
		if (kind) return { kind, text: setting.slice(kind.length) };
	}
	return null;
}

/** Which kind of list a setting makes, or null for another setting. */
export function kindOf(setting: string): SelectKind | null {
	const name = nameOf(setting);
	return name === 'select' || name === 'multiselect' ? name : null;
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
	return unescaped(text.replace(HIDDEN, ''))
		.split(',')
		.map((part) => part.trim())
		.filter((part) => part !== '');
}

/** A select cell's pills: each of its values, with its color from the list, or gray when it isn't on it. */
export function pillsOf(list: SelectList, text: string): Pill[] {
	return splitValues(text).map((value) => ({ text: value, color: list.values.find((each) => each.value === value)?.color ?? null }));
}

// Picking a value (BMT-208) ----------------------------------------------------------------------------------------------

/** A value typed to be added to a column's list, and how the list holds it. */
interface TypedValue {
	value: string;
	written: string;
}

/**
 * What typed text adds to a list, or null when it can't be a value. A comma splits values and a semicolon settings, so
 * each becomes a space, and runs of spaces one. A pipe is escaped, as in any cell, and a value holding `--` has each `-`
 * escaped, which keeps the list's comment hidden. A color in parentheses after it is its color, as in the list. Text a
 * cell wouldn't show as that value isn't one, such as `%%draft%%`, which draws as nothing.
 */
export function typedValue(text: string): TypedValue | null {
	const clean = toCellSource(text.replace(/[\s,;]+/g, ' ').trim()).text;
	const written = clean.includes('--') ? clean.replace(/-/g, '\\-') : clean;
	const value = listOf('select', written).values[0]?.value;
	if (value === undefined) return null;
	const read = splitValues(toCellSource(value).text);
	return read.length === 1 && read[0] === value ? { value, written } : null;
}

/**
 * A header cell's Markdown with a value added at the end of its column's list, every other setting in the comment kept
 * as written, and the list's own values too. Null when the cell has no list, or the value wouldn't read back from it.
 */
export function withValue(cell: string, { value, written }: TypedValue): string | null {
	const mark = scopedMarks(cell, 'column')[0];
	const at = mark ? mark.settings.findIndex((setting) => kindOf(setting) !== null) : -1;
	if (!mark || at < 0) return null;
	const settings = [...mark.settings];
	const list = settings[at]!.replace(/[\s,]+$/, '');
	settings[at] = `${list}${kindOf(list) === list.toLowerCase() ? ' ' : ', '}${written}`;
	const next = cell.slice(0, mark.from) + markWritten('column', settings) + cell.slice(mark.to);
	return readSelect(next)?.values.some((each) => each.value === value) ? next : null;
}

/** A select cell's new text: its values with commas between them, and any comment its old text held, which draws as nothing. */
export function withValues(text: string, values: readonly string[]): string {
	return [values.join(', '), ...(text.match(HIDDEN) ?? [])].filter((part) => part !== '').join(' ');
}

/** One thing a column's list offers: a value on it, or typed text to add to it. */
export interface Choice {
	value: string;
	color: string | null;
	/** Whether the cell holds it. */
	on: boolean;
	/** The header cell's new Markdown, for typed text to add to the list, or null for a value on it. */
	header: string | null;
}

/** What a column's list offers as it's typed into, and which choice Enter picks: -1 for none. */
export interface Choices {
	items: Choice[];
	at: number;
}

/**
 * What the list in a header cell offers for what's typed: its values holding that text, in the list's order, upper and
 * lower case alike, and last, when none of them is that text, to add it. Enter picks the value the text names, or else
 * the first. With nothing typed, that's the cell's value in a single-select list, so Enter changes nothing, or the first
 * for an empty cell; a multi-select list has none until an arrow key moves, so Enter there closes it rather than turn
 * its first value off.
 */
export function choicesOf(header: string, values: readonly string[], typed: string): Choices {
	const list = readSelect(header);
	if (!list) return { items: [], at: -1 };
	const query = typed.trim().toLowerCase();
	const items: Choice[] = list.values
		.filter(({ value }) => value.toLowerCase().includes(query))
		.map(({ value, color }) => ({ value, color, on: values.includes(value), header: null }));
	if (!query) return { items, at: list.kind === 'multiselect' || !items.length ? -1 : Math.max(0, items.findIndex(({ on }) => on)) };
	const add = typedValue(typed);
	const name = (add?.value ?? query).toLowerCase();
	const exact = items.findIndex(({ value }) => value.toLowerCase() === name);
	const next = add && !list.values.some(({ value }) => value.toLowerCase() === name) ? withValue(header, add) : null;
	if (add && next !== null) items.push({ value: add.value, color: null, on: values.includes(add.value), header: next });
	return { items, at: items.length ? Math.max(0, exact) : -1 };
}

/** A cell's values after a pick: the one picked alone in a single-select cell; turned on, or off, in a multi-select one. */
export function afterPick(kind: SelectKind, values: readonly string[], { value, on, header }: Choice): string[] {
	if (kind === 'select') return [value];
	if (!on) return [...values, value];
	// A gray value of the cell's added to the list stays in the cell.
	return header !== null ? [...values] : values.filter((each) => each !== value);
}
