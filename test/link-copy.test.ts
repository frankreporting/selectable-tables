import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyItems, dropLinkCopy } from '../src/editor/link-copy';

const item = (name: string, section: string, icon: string) => ({ name, section, iconEl: { querySelector: (selector: string) => (selector === `.${icon}` ? {} : null) } });
const copy = (name: string) => item(name, 'clipboard', 'lucide-copy');
const own = copy('the plugin\'s');
const obsidian = copy('Obsidian\'s');
const other = copy('another plugin\'s');
const cut = item('Cut', 'clipboard', 'lucide-scissors');
const url = item('Copy URL', 'info', 'lucide-link');
const names = (menu: { items: { name: string }[] }) => menu.items.map(({ name }) => name);

test('a link\'s menu loses Obsidian\'s Copy and nothing else', () => {
	for (const link of ['web', 'note'] as const) {
		const menu = { items: [cut, own, obsidian, url] };
		dropLinkCopy(menu, [own], link);
		assert.deepEqual(names(menu), ['Cut', 'the plugin\'s', 'Copy URL']);
	}
});

test('another plugin\'s item that looks like Copy stays, where its event puts it', () => {
	const web = { items: [own, obsidian, url, other] };
	dropLinkCopy(web, [own], 'web');
	assert.deepEqual(names(web), ['the plugin\'s', 'Copy URL', 'another plugin\'s']);
	const note = { items: [own, other, obsidian] };
	dropLinkCopy(note, [own], 'note');
	assert.deepEqual(names(note), ['the plugin\'s', 'another plugin\'s']);
});

test('with no Copy of the plugin\'s, Obsidian\'s stays', () => {
	const menu = { items: [obsidian, url] };
	dropLinkCopy(menu, [], 'web');
	assert.deepEqual(names(menu), ['Obsidian\'s', 'Copy URL']);
});

test('a menu or an item of another shape is left as it is', () => {
	assert.deepEqual(copyItems({}), []);
	assert.deepEqual(copyItems({ items: 'none' }), []);
	const menu = { items: [null, { section: 'clipboard' }, { section: 'clipboard', iconEl: {} }] };
	assert.deepEqual(copyItems(menu), []);
	dropLinkCopy(menu, [own], 'note');
	assert.equal(menu.items.length, 3);
});
