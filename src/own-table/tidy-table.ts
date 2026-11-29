import { isolateHistory } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import { EditorSelection, type EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { NodeProp, Tree } from '@lezer/common';
import { type Command, editorLivePreviewField } from 'obsidian';
import { type Span, tableInText } from '../editor/table-text';
import { tidied } from './tidy';
import { lineClassProp } from './tree-rows';

/**
 * Tidy table (BMT-144): writes a table as Obsidian's table editor writes one, every column as wide as its longest text
 * and a space each side, the delimiter row's dashes too. Typing in a cell of the plugin's table changes only that
 * cell's line, so a table's text can run ragged in Source mode, and this lines it up when asked. It's offered only in
 * Source mode, since Live Preview draws a table from its cells' text, not their spaces, and would show no change.
 * What it writes is worked out in tidy.ts.
 */

/** The line class Obsidian's Markdown mode puts on a code block's lines. */
const CODE_LINE = 'HyperMD-codeblock';

/** Whether Obsidian's parser has read the line at `from` as a code block's. */
function inCode(tree: Tree, prop: NodeProp<string>, from: number, to: number): boolean {
	let code = false;
	tree.iterate({
		from,
		to,
		enter(node) {
			const classes = node.type.prop(prop);
			// A node with no line classes holds the lines' nodes: look inside it.
			if (classes === undefined) return undefined;
			if (node.from === from && ` ${classes} `.includes(` ${CODE_LINE} `)) code = true;
			return false;
		},
	});
	return code;
}

/**
 * The table holding the whole main selection, in Source mode, read from the text: the lines with pipes around it, when
 * they start as a table does. Null in Live Preview, where the command isn't offered, and on a line Obsidian's parser
 * has read as a code block's. The parser's own table rows can't say where a table is here: scrolled deep into a long
 * note in Source mode it starts reading from near the screen, past the table's header, and marks no row there (seen
 * on a 2,000-row table in 1.15.1).
 */
export function sourceTable(state: EditorState): Span | null {
	if (state.field(editorLivePreviewField, false) !== false) return null;
	const { doc } = state;
	const { main } = state.selection;
	const table = tableInText(doc, main.from);
	if (!table || main.to > table.to) return null;
	const at = doc.lineAt(main.from);
	const tree = syntaxTree(state);
	return lineClassProp && at.to <= tree.length && inCode(tree, lineClassProp, at.from, at.to) ? null : table;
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
