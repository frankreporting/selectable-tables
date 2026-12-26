/**
 * A link's right-click menu in a table cell, with one Copy (BMT-211). The plugin's Copy, beside Cut and Paste, copies the
 * whole cell. Obsidian's editor adds another for the link under the pointer, of the same name, which copies only the words
 * it shows, so that one is taken out (Brian, 12/23). Everything else there stays, other plugins' items too.
 *
 * `Menu.items` is private, and so are an item's `section` and `iconEl`: where they aren't as read from 1.16.2, no Copy is
 * found and the menu stays as it is.
 */

/** What's read of a menu's item. */
interface ItemParts {
	section?: unknown;
	iconEl?: { querySelector?: (selector: string) => unknown };
}

function itemsOf(menu: object): unknown[] {
	const { items } = menu as { items?: unknown };
	return Array.isArray(items) ? items : [];
}

/** A menu's Copy items so far, known by their section and icon, since Obsidian translates their name. */
export function copyItems(menu: object): unknown[] {
	return itemsOf(menu).filter((item) => {
		const { section, iconEl } = (item ?? {}) as ItemParts;
		return section === 'clipboard' && typeof iconEl?.querySelector === 'function' && !!iconEl.querySelector('.lucide-copy');
	});
}

/**
 * Takes Obsidian's Copy for a link out of a menu that already had the plugin's, `own`. With none of the plugin's, on a
 * phone say, Obsidian's stays. Another plugin's item can look the same, so Obsidian's is told by its place: on a web link
 * it goes in before the `url-menu` event other plugins add their items from, and on a link to a note after `file-menu`.
 */
export function dropLinkCopy(menu: object, own: readonly unknown[], link: 'web' | 'note'): void {
	if (!own.length) return;
	const added = copyItems(menu).filter((item) => !own.includes(item));
	const copy = link === 'web' ? added[0] : added[added.length - 1];
	const items = itemsOf(menu);
	if (copy) items.splice(items.indexOf(copy), 1);
}
