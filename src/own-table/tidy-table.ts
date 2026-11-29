import { isolateHistory } from '@codemirror/commands';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { EditorSelection, type EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { NodeProp, Tree } from '@lezer/common';
import { type Command, editorLivePreviewField } from 'obsidian';
import { looksLikeTable, type Span } from '../editor/table-text';
import { OBSIDIAN_ROW } from './hide-rows';
import { tidied } from './tidy';
import { lineClassProp } from './tree-rows';

/**
 * Tidy table (BMT-144): writes a table as Obsidian's table editor writes one, every column as wide as its longest text
 * and a space each side, the delimiter row's dashes too. Typing in a cell of the plugin's table changes only that
 * cell's line, so a table's text can run ragged in Source mode, and this lines it up when asked. It's offered only in
 * Source mode, since Live Preview draws a table from its cells' text, not their spaces, and would show no change.
 * What it writes is worked out in tidy.ts.
 */

function isRow(tree: Tree, prop: NodeProp<string>, from: number, to: number): boolean {
	let row = false;
	tree.iterate({
		from,
		to,
		enter(node) {
			const classes = node.type.prop(prop);
			// A node with no line classes holds the lines' nodes: look inside it.
			if (classes === undefined) return undefined;
			if (node.from === from && ` ${classes} `.includes(` ${OBSIDIAN_ROW} `)) row = true;
			return false;
		},
	});
	return row;
}

/** How long reading a note up to a table's end may take, for a table Obsidian hasn't read yet. */
const PARSE_MS = 200;

/**
 * The table holding the whole main selection, in Source mode: the lines Obsidian's own parser reads as one table's
 * rows, so table-like text in a code block isn't one. Null in Live Preview, where the command isn't offered.
 */
export function sourceTable(state: EditorState): Span | null {
	const prop = lineClassProp;
	if (!prop || state.field(editorLivePreviewField, false) !== false) return null;
	const { doc } = state;
	const { main } = state.selection;
	const at = doc.lineAt(main.from);
	const tree = at.to <= syntaxTree(state).length ? syntaxTree(state) : ensureSyntaxTree(state, at.to, PARSE_MS);
	if (!tree || !isRow(tree, prop, at.from, at.to)) return null;
	let first = at.number;
	while (first > 1 && isRow(tree, prop, doc.line(first - 1).from, doc.line(first - 1).to)) first--;
	// Down to where the text could still be the table, read to there if it isn't yet.
	let end = at.number;
	while (end < doc.lines && doc.line(end + 1).text.includes('|')) end++;
	const whole = doc.line(end).to <= tree.length ? tree : (ensureSyntaxTree(state, doc.line(end).to, PARSE_MS) ?? tree);
	let last = at.number;
	while (last < end && doc.line(last + 1).to <= whole.length && isRow(whole, prop, doc.line(last + 1).from, doc.line(last + 1).to)) last++;
	const span = { from: doc.line(first).from, to: doc.line(last).to };
	return main.to <= span.to && looksLikeTable(doc, span) ? span : null;
}

/** Tidies the table at the selection, in one step that Undo takes back alone. Says whether there was a table. */
function tidy(view: EditorView, checking: boolean): boolean {
	const table = sourceTable(view.state);
	if (!table) return false;
	if (checking) return true;
	const written = tidied(view.state.doc, table);
	if (!written) return true;
	const { ranges, mainIndex } = view.state.selection;
	const inTable = (pos: number) => pos >= table.from && pos <= table.to;
	const selection = EditorSelection.create(
		ranges.map((range) => (inTable(range.from) && inTable(range.to) ? EditorSelection.range(written.map(range.anchor), written.map(range.head)) : range.map(view.state.changes(written.changes)))),
		mainIndex,
	);
	view.dispatch({ changes: written.changes, selection, annotations: isolateHistory.of('full'), scrollIntoView: false });
	return true;
}

/** The Tidy table command, in the palette, with the caret in a table in Source mode. */
export function tidyCommand(): Command {
	return {
		id: 'tidy-table',
		name: 'Tidy table',
		icon: 'lucide-align-horizontal-space-around',
		editorCheckCallback(checking, editor) {
			const view = (editor as unknown as { cm?: unknown }).cm;
			return view instanceof EditorView && tidy(view, checking);
		},
	};
}
