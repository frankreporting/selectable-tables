import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// The rules before the plugin's own table's: its selected table and cell, a freeze mark's cell and its borders.
const styles = readFileSync('styles.css', 'utf8').split("/*\n * The plugin's own table, which every Live Preview note's tab gets.")[0]!;

test('styles.css changes a table\'s borders only where the plugin finds the theme collapses them', () => {
	const borders = styles.match(/border-(collapse|block-start-width|inline-start-width): [^;]+;/g) ?? [];
	assert.ok(borders.length >= 4);
	for (const block of styles.split('}').filter((rules) => /border-(collapse|block-start-width|inline-start-width):/.test(rules))) {
		assert.ok(block.includes('.selectable-tables-own-borders'), block);
	}
});

test('styles.css has only the header cells holding a mark drop their spaces, and leaves wrapping to the theme', () => {
	const rules = styles.split('}').filter((block) => block.includes('selectable-tables-mark-cell'));
	assert.equal(rules.length, 1);
	const rule = rules[0] ?? '';
	assert.ok(rule.trimEnd().endsWith('.cm-table-widget th.selectable-tables-mark-cell {\n\twhite-space-collapse: collapse;'), rule);
	// The shorthand would also set wrapping, over a theme that keeps header text on one line.
	assert.ok(!/(^|[^-])white-space:/.test(rule.split('{')[1] ?? ''), rule);
});
