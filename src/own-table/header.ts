import type { EditorView } from '@codemirror/view';
import { BOX_CLASS } from './boxes';

/**
 * A long table's frozen rows as one header (BMT-168), outside its blocks, so a scroll that outruns a block can't take the
 * pinned header with it, as it took the copy each block drew before.
 *
 * It sits in the note's scroller, beside the note's text, where CodeMirror takes out nothing: a track as tall as the
 * table and as wide as its box, placed on the measure the table's scrollbar takes, so nothing runs as the note scrolls.
 * In the track is a stand-in for one of the table's blocks, and in that a rail and a copy of the frozen rows (pins.ts),
 * which sticks where rows pin while the track crosses that line.
 *
 * A theme reaches a table through the note's text and the table's box, so the block's stand-in sits in stand-ins for
 * those: one with the text's classes, as the plugin's measuring table has (metrics.ts), and one with the box's. Neither
 * places or clips what it holds (styles.css), so only their classes and what they pass down count.
 */

/** On the track, in the note's scroller. */
export const HEADER_CLASS = 'selectable-tables-header';
/** On the track while its table is out of the page (`hide`). */
const HIDDEN_CLASS = 'selectable-tables-header-hidden';
/** On the stand-ins for the note's text and the table's box, and on the stand-in for a block. */
const CONTENT_CLASS = 'selectable-tables-header-content';
const BOX_STAND_CLASS = 'selectable-tables-header-box';
export const ONE_CLASS = 'selectable-tables-one';
/** What the rows' timeline is read from (styles.css): a box as tall as the table, as a block's own table is. */
const SPAN_CLASS = 'selectable-tables-span';

/** Where the header's track goes, in the note's scrolling content, and where a block lies in the table's box. */
export interface HeadPlace {
	/** The table's top and its height, first row to last. */
	top: number;
	height: number;
	/** The table's box, inside its borders. */
	left: number;
	width: number;
	/** A block, inside its borders, from the box's left. */
	blockLeft: number;
	blockWidth: number;
}

const px = (value: number) => `${Math.round(value * 64) / 64}px`;

/** One table's header: the track and the stand-ins. What's drawn in it is the pins'. */
export class Header {
	readonly track: HTMLDivElement;
	/** The stand-in for a block, which takes a block's classes. */
	readonly dom: HTMLDivElement;
	private readonly content: HTMLDivElement;
	private contentClass = '';
	private written = '';
	private hidden = false;

	constructor(private readonly view: EditorView) {
		this.track = view.scrollDOM.createDiv(HEADER_CLASS);
		this.track.setAttribute('aria-hidden', 'true');
		this.content = this.track.createDiv();
		const box = this.content.createDiv({ cls: ['cm-embed-block', 'cm-table-widget', 'markdown-rendered', BOX_CLASS, BOX_STAND_CLASS] });
		this.dom = box.createDiv({ cls: ['cm-embed-block', 'cm-table-widget', 'markdown-rendered', 'selectable-tables-own', 'selectable-tables-first', ONE_CLASS] });
		this.dom.createDiv(SPAN_CLASS);
		this.dress();
	}

	/** The stand-in for the note's text takes the text's classes as they are now. A string compared. */
	dress(): void {
		const cls = this.view.contentDOM.className;
		if (cls === this.contentClass) return;
		this.contentClass = cls;
		this.content.className = `${cls} ${CONTENT_CLASS}`;
	}

	/** Puts the track where `place` says. Written only when something changed by a 64th of a pixel. */
	place(place: HeadPlace): void {
		const key = [place.top, place.height, place.left, place.width, place.blockLeft, place.blockWidth].map(px).join(' ');
		if (key === this.written) return;
		this.written = key;
		const track = this.track.style;
		if (this.hidden) {
			this.hidden = false;
			this.track.removeClass(HIDDEN_CLASS);
		}
		track.top = px(place.top);
		track.height = px(Math.max(0, place.height));
		track.left = px(place.left);
		track.width = px(place.width);
		this.dom.style.left = px(place.blockLeft);
		this.dom.style.width = px(place.blockWidth);
	}

	/** Whether the track has been placed. */
	get placed(): boolean {
		return this.written !== '';
	}

	/**
	 * Takes the track out of the note while its table is out of the page, until it's placed again. Its place is read only
	 * while a block is in the page, so it stays where it was while the note's heights change around it: after the pane
	 * changed width and the tables were laid out again, a table's header stood over the note's text, and a track wider
	 * than the narrower pane let the whole note scroll sideways (BMT-213).
	 */
	hide(): void {
		if (this.hidden) return;
		this.hidden = true;
		this.written = '';
		this.track.addClass(HIDDEN_CLASS);
	}

	destroy(): void {
		this.track.remove();
	}
}
