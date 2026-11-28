import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BlockWrapper } from '@codemirror/view';
import { BOX_CLASS, BOX_ID, boxes } from '../src/own-table/boxes';

/** The attributes CodeMirror gives a box, which its types don't declare. */
const attributesOf = (wrapper: BlockWrapper) => (wrapper as unknown as { attributes: Record<string, string> }).attributes;

// CodeMirror takes off any attribute of a box its spec doesn't give it, and each change of the box's direction restyles
// the whole table, so the direction is in the spec (BMT-108).
test("the box around a table's blocks carries the table's direction in its spec", () => {
	assert.ok(boxes, 'this CodeMirror has block wrappers');
	const rtl = attributesOf(boxes.box(3, 'rtl'));
	assert.equal(rtl.dir, 'rtl');
	assert.equal(rtl[BOX_ID], '3');
	assert.ok(rtl.class?.split(' ').includes(BOX_CLASS));
	assert.equal(attributesOf(boxes.box(3, 'ltr')).dir, 'ltr');
	// A table with no direction, its first header cell holding no letter, leaves the box's direction to the note.
	assert.ok(!('dir' in attributesOf(boxes.box(3, ''))));
});

test('a box with the same direction is the same box to CodeMirror, and one that turned is a new one', () => {
	assert.ok(boxes);
	assert.ok(boxes.box(3, 'rtl').eq(boxes.box(3, 'rtl')));
	assert.ok(boxes.box(3, '').eq(boxes.box(3, '')));
	assert.ok(!boxes.box(3, 'rtl').eq(boxes.box(3, 'ltr')));
	assert.ok(!boxes.box(3, 'ltr').eq(boxes.box(3, '')));
	assert.ok(!boxes.box(3, 'ltr').eq(boxes.box(4, 'ltr')));
});
