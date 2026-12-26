import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChangeSet, EditorState, Text } from '@codemirror/state';
import { arrow, boundsOf, type Direction } from '../src/editor/decide';
import { type Cell, rowCells, toCellSource } from '../src/editor/table-text';
import { paddingFor, writeCell } from '../src/own-table/cell-write';
import { copyRange } from '../src/own-table/range';
import { editCells, lineChanges, type TableData } from '../src/own-table/table-edits';
import { layoutOf } from './notes';

/** A table Obsidian wrote, as the test vault's Seed trays has it. Invented. */
const trays = [
	'| Tray | Seed                        | Notes         |',
	'| ---- | --------------------------- | ------------- |',
	'| A1   | [[Watering schedule\\|Fern]] | **Keep damp** |',
	'| A2   | `Basil`                     |               |',
	'| B1   | Tomato                      | a \\| b        |',
	'| B2   | #seed/late                  | Water twice   |',
];

const ARROWS: Direction[] = ['up', 'down', 'left', 'right'];
const TEXTS = ['Mint', 'x | y', 'one\ntwo', '**Sage**'];
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const escaped = (text: string) => text.replace(/\r?\n/g, '<br>').replace(/(\\*)\|/g, (all, slashes: string) => (slashes.length % 2 ? all : `${slashes}\\|`));
const cellsOf = (lines: readonly string[]) => lines.filter((_, index) => index !== 1).map((line) => rowCells(line).map((cell) => cell.trim()));

/** What a table's cells and its selected cell or range are after each step, by the rules of Obsidian's own range. */
interface Model {
	cells: string[][] | null;
	selected: Cell;
	anchor: Cell | null;
}

const boundsIn = ({ selected, anchor }: Model) => {
	const other = anchor ?? selected;
	return { top: Math.min(selected.row, other.row), bottom: Math.max(selected.row, other.row), left: Math.min(selected.column, other.column), right: Math.max(selected.column, other.column) };
};

/** One cell along, stopping at the table's edges. */
function along({ cells, selected }: Model, to: Direction): Cell {
	return {
		row: clamp(selected.row + Number(to === 'down') - Number(to === 'up'), 0, cells!.length - 1),
		column: clamp(selected.column + Number(to === 'right') - Number(to === 'left'), 0, cells![0]!.length - 1),
	};
}

function modelMove(model: Model, to: Direction): void {
	const { top, bottom, left, right } = boundsIn(model);
	if (!model.anchor) model.selected = along(model, to);
	else model.selected = to === 'up' || to === 'left' ? { row: top, column: left } : { row: bottom, column: right };
	model.anchor = null;
}

function modelExtend(model: Model, to: Direction): void {
	const anchor = model.anchor ?? model.selected;
	const head = along(model, to);
	model.selected = head;
	model.anchor = anchor.row === head.row && anchor.column === head.column ? null : anchor;
}

function modelClear(model: Model, forward: boolean): void {
	const cells = model.cells!;
	const head = model.selected;
	if (!model.anchor) {
		cells[head.row]![head.column] = '';
		return;
	}
	const { top, bottom, left, right } = boundsIn(model);
	const last = cells.length - 1;
	model.anchor = null;
	if (left === 0 && right === cells[0]!.length - 1) {
		if (top === 0 && bottom === last) {
			model.cells = null;
			return;
		}
		cells.splice(top, bottom - top + 1);
		model.selected = { row: top === 0 ? 0 : bottom === last ? top - 1 : forward ? top : top - 1, column: head.column };
	} else if (top === 0 && bottom === last) {
		for (const row of cells) row.splice(left, right - left + 1);
		model.selected = { row: head.row, column: clamp(forward ? left : left - 1, 0, cells[0]!.length - 1) };
	} else {
		for (let row = top; row <= bottom; row++) for (let column = left; column <= right; column++) cells[row]![column] = '';
		model.selected = forward ? { row: bottom, column: right } : { row: top, column: left };
	}
}

function modelPaste(model: Model, { rows, alignment }: TableData): void {
	const cells = model.cells!;
	const { top, left } = boundsIn(model);
	const right = left + alignment.length - 1;
	const bottom = top + rows.length - 1;
	const width = Math.max(cells[0]!.length, right + 1);
	while (cells.length <= bottom) cells.push([]);
	for (const row of cells) while (row.length < width) row.push('');
	for (let row = top; row <= bottom; row++) for (let column = left; column <= right; column++) cells[row]![column] = escaped(rows[row - top]![column - left] ?? '');
	model.selected = { row: bottom, column: right };
	model.anchor = null;
}

/** The plugin's side: its own key decisions and edits, on a note that holds only the table. */
class Plugin {
	doc = Text.of(trays);
	selected: Cell = { row: 1, column: 0 };
	anchor: Cell | null = null;

	get lines() {
		return this.doc.toJSON();
	}

	key(to: Direction, shift: boolean): void {
		const state = EditorState.create({ doc: this.doc });
		const cells = cellsOf(this.lines);
		const grid = { rows: cells.length, columns: (row: number) => cells[row]!.length };
		const action = arrow({ state, layout: layoutOf(state), cells: { selected: this.selected, anchor: this.anchor, left: null, grid }, leavesLine: () => true }, to, shift);
		assert.ok(action?.type === 'cell' || action?.type === 'range', 'an arrow selects a cell or a range');
		this.selected = action.cell;
		this.anchor = action.type === 'range' ? action.anchor : null;
	}

	writeOne(text: string): void {
		const table = { from: 0, to: this.doc.length };
		const written = writeCell(this.doc, table, this.selected, toCellSource(text).text, paddingFor(this.doc, table, this.selected))!;
		this.doc = ChangeSet.of(written.changes, this.doc.length).apply(this.doc);
	}

	/** Whether the table is still there. */
	edit(edit: Parameters<typeof editCells>[1]): boolean {
		const edited = editCells(this.lines, edit)!;
		if (!edited.lines) return false;
		const { changes, to } = lineChanges(this.doc, { from: 0, to: this.doc.length }, edited.lines, edited.from);
		this.doc = ChangeSet.of(changes, this.doc.length).apply(this.doc);
		assert.deepEqual(this.lines, edited.lines, 'the changes write the edit\'s lines');
		assert.equal(to, this.doc.length, 'the table ends where the edit says');
		this.selected = edited.cell;
		this.anchor = null;
		return true;
	}

	clear(forward: boolean): boolean {
		if (this.anchor) return this.edit({ kind: 'delete', bounds: boundsOf(this.anchor, this.selected), head: this.selected, forward });
		this.writeOne('');
		return true;
	}
}

// The check script's Own 143 took 60 of these steps in Obsidian, until BMT-227.
test('random steps on a table, arrows, Shift+arrows, Backspace, Delete, Cut, Copy and Paste, leave the cells and the selection Obsidian\'s range would', () => {
	const kinds: Record<string, number> = {};
	for (let run = 1; run <= 40; run++) {
		let seed = run * 117;
		const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
		const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
		let plugin = new Plugin();
		let model: Model = { cells: cellsOf(trays), selected: { row: 1, column: 0 }, anchor: null };
		let clipboard = 'Seed' as TableData | string;
		const taken: string[] = [];
		const copy = () => {
			clipboard = plugin.anchor ? copyRange(plugin.lines, plugin.anchor, plugin.selected) : cellsOf(plugin.lines)[plugin.selected.row]![plugin.selected.column]!;
		};
		for (let step = 0; step < 60; step++) {
			const roll = random();
			let kind: string;
			let there = true;
			if (roll < 0.03) {
				// Every cell, as Shift with the jumps selects them: random arrows hardly ever get there.
				kind = 'every cell';
				const last = { row: model.cells!.length - 1, column: model.cells![0]!.length - 1 };
				const corner = { row: 0, column: 0 };
				for (const side of [model, plugin]) {
					side.anchor = last.row || last.column ? corner : null;
					side.selected = last;
				}
			} else if (roll < 0.4) {
				const to = pick(ARROWS);
				const shift = roll >= 0.15;
				kind = shift ? 'Shift+arrow' : 'arrow';
				(shift ? modelExtend : modelMove)(model, to);
				plugin.key(to, shift);
			} else if (roll < 0.72) {
				kind = roll < 0.52 ? 'Backspace' : roll < 0.62 ? 'Delete' : 'Cut';
				if (kind === 'Cut') copy();
				modelClear(model, kind === 'Delete');
				there = plugin.clear(kind === 'Delete');
			} else if (roll < 0.82) {
				kind = 'Copy';
				copy();
			} else {
				const data: TableData | string = random() < 0.5 ? clipboard : pick(TEXTS);
				kind = typeof data === 'string' ? 'Paste text' : 'Paste cells';
				if (typeof data !== 'string') {
					const { top, left } = boundsIn(model);
					modelPaste(model, data);
					plugin.edit({ kind: 'paste', at: { row: top, column: left }, ...data });
				} else if (!model.anchor) {
					// Text goes into one cell, and does nothing on a range.
					model.cells![model.selected.row]![model.selected.column] = escaped(data.trim());
					plugin.writeOne(data.trim());
				}
			}
			kinds[kind] = (kinds[kind] ?? 0) + 1;
			taken.push(kind);
			const where = `run ${run}, step ${step}: ${taken.slice(-5).join(', ')}`;
			assert.equal(there, model.cells !== null, `${where}: the table is there or gone`);
			if (!model.cells) {
				kinds['whole table'] = (kinds['whole table'] ?? 0) + 1;
				plugin = new Plugin();
				model = { cells: cellsOf(trays), selected: { row: 1, column: 0 }, anchor: null };
				continue;
			}
			assert.deepEqual(cellsOf(plugin.lines), model.cells, where);
			assert.deepEqual({ selected: plugin.selected, anchor: plugin.anchor }, { selected: model.selected, anchor: model.anchor }, where);
		}
	}
	// Every kind of step came up, a whole table deleted among them.
	for (const kind of ['arrow', 'Shift+arrow', 'Backspace', 'Delete', 'Cut', 'Copy', 'Paste text', 'Paste cells', 'whole table']) assert.ok(kinds[kind], `${kind}: ${JSON.stringify(kinds)}`);
});
