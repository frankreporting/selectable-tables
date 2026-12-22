import { withoutOne } from '../editor/freeze-mark';
import { markWritten, scopedMarks } from '../editor/header-marks';
import { colorOf, kindOf, OBSIDIAN_COLORS, readSelect, type SelectKind, selectSetting, splitValues, withValues, writtenValues } from '../editor/select-mark';
import { linesRewritten, linesWrittenByObsidian, onlyDashes, rowCells, toCellSource } from '../editor/table-text';
import { type CellText, obsidianWidths, writeCells } from './cell-write';

/**
 * The text side of the window that makes and edits a column's select list (BMT-209, select-window.ts):
 * what the window starts with, what a value can hold, and the table's new lines, all from the table's text alone.
 */

/** One value as the window holds it. */
export interface EditedValue {
	/** The value as the cells hold it, which a new name replaces there, or null for one added in the window. */
	was: string | null;
	value: string;
	/** Its color as the list would have it written: one of Obsidian's names, another color name or a hex value. */
	color: string;
	/** Whether the color is written after the value: it was, or it was picked here. */
	own: boolean;
}

export interface ListEdit {
	kind: SelectKind;
	values: EditedValue[];
}

/** The most values a new list starts with: a column with more is text, not a list, and its window would never end. */
export const MOST_VALUES = 100;

/** The color a value takes from its place in the list. */
const colorAt = (index: number): string => OBSIDIAN_COLORS[index % OBSIDIAN_COLORS.length]!;

/**
 * What the window starts with: the column's list, or, for a column with none, the different values its cells hold, in
 * the order they come, as a multi-select list if any cell holds several. `left` says how many were too many to list.
 */
export function startEdit(lines: readonly string[], column: number): { edit: ListEdit; left: number } {
	const list = selectSetting(rowCells(lines[0] ?? '')[column] ?? '');
	if (list) {
		const values = writtenValues(list.text).map(({ value, own, place }) => ({ was: value, value, color: own ?? colorAt(place), own: own !== null }));
		return { edit: { kind: list.kind, values }, left: 0 };
	}
	const found = new Set<string>();
	let several = false;
	for (const line of lines.slice(2)) {
		const values = splitValues(rowCells(line)[column] ?? '');
		several ||= values.length > 1;
		for (const value of values) found.add(value);
	}
	const values = [...found].slice(0, MOST_VALUES).map((value, index) => ({ was: value, value, color: colorAt(index), own: false }));
	return { edit: { kind: several ? 'multiselect' : 'select', values }, left: found.size - values.length };
}

/** A value to add at the list's end: the color its place gives it, or the first of Obsidian's no other value has. */
export function newValue(values: readonly EditedValue[]): EditedValue {
	const taken = new Set(values.map(({ color }) => color));
	const place = colorAt(values.length);
	return { was: null, value: '', color: taken.has(place) ? (OBSIDIAN_COLORS.find((color) => !taken.has(color)) ?? place) : place, own: false };
}

/** A value as a list holds it: a pipe escaped, as in any cell, and each `-` of one holding `--`, which would show the comment. */
function escaped(value: string): string {
	const text = toCellSource(value).text;
	return text.includes('--') ? text.replace(/-/g, '\\-') : text;
}

/** The values that go on the list: one added and left empty doesn't. */
const kept = (values: readonly EditedValue[]) => values.map((each) => ({ ...each, value: each.value.trim(), color: each.color.trim().toLowerCase() })).filter(({ value, was }) => value !== '' || was !== null);

/**
 * A list as its setting. A color is written when it's the value's own, or isn't the one its place gives it, so moving or
 * taking out a value changes no other's color. So is one after a value that ends as a color would, such as `Shirt (red)`,
 * which would lose its end otherwise.
 */
function settingOf({ kind, values }: ListEdit): string {
	const parts = kept(values).map(({ value, color, own }, index) => {
		const text = escaped(value);
		return own || color !== colorAt(index) || writtenValues(text)[0]?.value !== value ? `${text} (${color})` : text;
	});
	return parts.length ? `${kind} ${parts.join(', ')}` : kind;
}

/** What keeps a value off a list, for the window to say beside it, or null for nothing. */
export type Problem = 'empty' | 'comma' | 'semicolon' | 'twice' | 'color' | 'text';

export function problemWith(values: readonly EditedValue[], at: number): Problem | null {
	const { was, value: typed, color } = values[at]!;
	const value = typed.trim();
	if (!value) return was === null ? null : 'empty';
	if (value.includes(',')) return 'comma';
	if (value.includes(';')) return 'semicolon';
	if (values.some((each, index) => index < at && each.value.trim() === value)) return 'twice';
	if (colorOf(color) === null) return 'color';
	// As the cells and the list read it back: `%%` starts a comment, and `\-` reads as `-`.
	const inCell = splitValues(toCellSource(value).text);
	const inList = writtenValues(`${escaped(value)} (red)`);
	return value.includes('%%') || inCell.length !== 1 || inCell[0] !== value || inList.length !== 1 || inList[0]!.value !== value ? 'text' : null;
}

/** A header cell's Markdown with its column's list as `setting`, or without one, its other settings kept as written. */
function withSetting(cell: string, setting: string | null): string {
	const marks = scopedMarks(cell, 'column');
	const [first] = marks;
	if (!first) return setting === null ? cell : `${cell} ${markWritten('column', [setting])}`.trim();
	return [...marks]
		.reverse()
		.reduce((text, mark) => {
			const at = mark.settings.findIndex((each) => kindOf(each) !== null);
			const settings = mark.settings.filter((each) => kindOf(each) === null);
			if (mark === first && setting !== null) settings.splice(Math.max(0, at), 0, setting);
			return settings.length ? text.slice(0, mark.from) + markWritten('column', settings) + text.slice(mark.to) : withoutOne(text, mark);
		}, cell)
		.trim();
}

/**
 * A table's lines with a column's list written in its header cell, and each value that got a new name renamed in the
 * column's cells, or, with `edit` null, with the list taken out, the cells as they are. A cell's comments stay. A table
 * Obsidian wrote is padded again as it pads it, as the freeze commands do; any other keeps its spacing. Null when the
 * header row can't take it: a cell it lacks, or a list that wouldn't read back, such as one after an open code span.
 */
export function withEdit(lines: readonly string[], column: number, edit: ListEdit | null): string[] | null {
	const old = rowCells(lines[0] ?? '')[column];
	if (old === undefined) return null;
	const header = withSetting(old, edit && settingOf(edit));
	const read = readSelect(header);
	if (edit) {
		const values = kept(edit.values);
		if (read?.kind !== edit.kind || read.values.length !== values.length) return null;
		if (values.some(({ value, color }, index) => read.values[index]!.value !== value || read.values[index]!.color !== colorOf(color))) return null;
	} else if (read) return null;
	const texts: CellText[] = [{ cell: { row: 0, column }, text: header }];
	const names = new Map((edit ? kept(edit.values) : []).flatMap(({ was, value }) => (was !== null && was !== value ? [[was, value] as const] : [])));
	if (names.size) {
		lines.slice(2).forEach((line, index) => {
			const source = rowCells(line)[column] ?? '';
			const values = splitValues(source);
			if (!values.some((value) => names.has(value))) return;
			const renamed = new Set(values.map((value) => names.get(value) ?? value));
			texts.push({ cell: { row: index + 1, column }, text: toCellSource(withValues(source, [...renamed])).text });
		});
	}
	const all = [...lines];
	const written = writeCells(all, texts, obsidianWidths(all, texts.map(({ cell }) => cell)));
	const next = linesWrittenByObsidian(all) ? linesRewritten(all, written) : written;
	if (!next || next[0]!.trimStart().startsWith('<!--')) return null;
	// Every row keeps its cells, and none is left with only dashes, which Obsidian doesn't read as a row.
	const safe = next.every((line, index) => index === 1 || line === lines[index] || (rowCells(line).length === rowCells(lines[index]!).length && (!onlyDashes(line) || onlyDashes(lines[index]!))));
	return safe && rowCells(next[0]!)[column] === header ? next : null;
}
