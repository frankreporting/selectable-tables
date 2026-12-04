/**
 * The sums for dragging a row or a column by its handle, as Obsidian's table drags them (read from 1.15.1's
 * `createDragHandle` and its edge-scroll helper): plain numbers, so they're tested without a page.
 */

/** How far the pointer moves before a press on a handle is a drag: a press that moves less is a click, which shows its menu. */
export const DRAG_START = 4;

/** Obsidian's edge-scroll speed, in pixels per millisecond at the very edge. */
const SPEED = 2;

/** A box on the screen. */
export interface Box {
	top: number;
	bottom: number;
	left: number;
	right: number;
}

/**
 * How far to scroll a box this frame, with the pointer at `x`, `y`, `dt` ms after the last frame: within a band at each
 * edge, a third of the box at most, it scrolls toward that edge, faster the deeper the pointer is, as Obsidian scrolls
 * a note or a table while a handle is dragged. The band is 16 CSS pixels a device pixel ratio, as Obsidian has it.
 */
export function edgeScroll(box: Box, x: number, y: number, dt: number, ratio: number): { dx: number; dy: number } {
	const zone = 16 * ratio;
	const high = Math.min((box.bottom - box.top) / 3, zone);
	const wide = Math.min((box.right - box.left) / 3, zone);
	let dy = 0;
	let dx = 0;
	if (high > 0 && y < box.top + high) dy = (-SPEED * dt * (box.top + high - y)) / high;
	else if (high > 0 && y > box.bottom - high) dy = (SPEED * dt * (y - (box.bottom - high))) / high;
	if (wide > 0 && x < box.left + wide) dx = (-SPEED * dt * (box.left + wide - x)) / wide;
	else if (wide > 0 && x > box.right - wide) dx = (SPEED * dt * (x - (box.right - wide))) / wide;
	return { dx, dy };
}

/** A row's or a column's place along the table, from the table's start: its top, or its left on the screen. */
export interface Extent {
	index: number;
	start: number;
	end: number;
}

/**
 * Where a dragged handle lands: the row or column its middle is over, `at` along the table, kept within the table, as
 * Obsidian has it. The first extent holding it wins. In the space between two cells, where a theme spaces them, the
 * nearer one.
 */
export function landing(extents: readonly Extent[], at: number, size: number): Extent | null {
	const clamped = Math.max(0, Math.min(size, at));
	let nearest: Extent | null = null;
	let away = Infinity;
	for (const extent of extents) {
		if (clamped >= extent.start && clamped <= extent.end) return extent;
		const gap = clamped < extent.start ? extent.start - clamped : clamped - extent.end;
		if (gap < away) {
			nearest = extent;
			away = gap;
		}
	}
	return nearest;
}

/**
 * Where a dragged row's handle goes, from the table's top: centered on `middle`, kept within the table of `height`, and
 * the height whose row it's put in, the row under its bottom edge. A long table's blocks each have their own frozen
 * column, and a later block's is drawn over the block before, so in the row under its middle the handle was cut off
 * where it crossed into the next block (BMT-188).
 */
export function rowHandle(height: number, middle: number, length: number): { top: number; hostAt: number } {
	const top = Math.max(0, Math.min(height - length, middle - length / 2));
	return { top, hostAt: Math.max(top, Math.min(height, top + length) - 0.5) };
}

/**
 * Where the blue line goes for a landing: on the landing row's or column's near edge, toward where the handle came from,
 * as Obsidian draws it, or nowhere when the handle is let go where it started.
 */
export function targetEdge(land: Extent, origin: number): number | null {
	if (land.index === origin) return null;
	return land.index < origin ? land.start : land.end;
}

/** The columns of a table, from its left, given their widths, the borders' room at its ends, and the space between cells. */
export function columnExtents(widths: readonly number[], border: number, spacing: number, width: number, rtl: boolean): Extent[] {
	const out: Extent[] = [];
	let x = border / 2 + spacing;
	widths.forEach((w, index) => {
		out.push(rtl ? { index, start: width - x - w, end: width - x } : { index, start: x, end: x + w });
		x += w + spacing;
	});
	return rtl ? out.reverse() : out;
}

/**
 * Where a table and what pins it lie on the screen, for a drag across its cells (cell-drag.ts). `pane` is the note's pane,
 * its bottom above the status bar where that floats over it; `table` the table as laid out, its top and bottom where its
 * rows run without pinning, its sides where its slide puts them; `box` the box that clips it sideways. `rows` is where the
 * pinned rows cover the pane, from where rows pin to their bottom, only while they're pinned, and `strip` the frozen
 * columns' inner edge, only while they pin.
 */
export interface DragArea {
	pane: Box;
	table: Box;
	box: { left: number; right: number };
	rows: { top: number; bottom: number } | null;
	strip: number | null;
	rtl: boolean;
}

/**
 * Where to look for the cell under the pointer: the pointer kept a pixel inside the part of the table on the screen, so a
 * pointer past the table's edge takes the nearest cell in its row or column, and one above the pinned rows, in the band
 * left for their grips, takes the pinned header.
 */
export function lookAt(area: DragArea, x: number, y: number): { x: number; y: number } {
	const { pane, table, box, rows } = area;
	const top = Math.max(table.top, pane.top, rows?.top ?? -Infinity) + 1;
	const bottom = Math.min(table.bottom, pane.bottom) - 1;
	const left = Math.max(table.left, box.left, pane.left) + 1;
	const right = Math.min(table.right, box.right, pane.right) - 1;
	return { x: Math.max(left, Math.min(right, x)), y: top > bottom ? top : Math.max(top, Math.min(bottom, y)) };
}

/**
 * Where a dragged handle's line goes in a table where rows or columns pin, drawn over them (drag.ts, BMT-180): a drag
 * across cells' `DragArea`, with `inner`, the box the table moves sideways in, inside its borders, which clips the line
 * as it clips the table; `rest`, the table's left as laid out, before its sideways move, where the frozen columns' strip
 * starts; and `bar`, the top of the table's scrollbar, which lies over the table's rows while the table crosses the
 * pane's bottom.
 */
export interface LineArea extends DragArea {
	inner: { left: number; right: number };
	rest: number;
	bar: number | null;
	/** How many rows and columns the table freezes, where they pin: their drawn cells host a handle's copy over them. */
	frozen: { rows: number; columns: number };
}

/** How far a line may lie inside what pins and still show: what's measured differs by a fraction of a pixel. */
const SLACK = 1;

/** Whether the table has moved sideways from its start: then its frozen columns' strip lies over other columns. */
export function slid(area: LineArea): boolean {
	return Math.abs(area.table.left - area.rest) > SLACK;
}

/**
 * Whether a dragged handle's middle, `at` along the drag on the screen, is on what pins over other rows or columns
 * (BMT-183): the pinned rows, the band above them included, while the table's top is past where they pin; or the frozen
 * columns' strip while the table has moved sideways. A handle there lands nowhere, as Brian decided on 12/3: it would
 * land on a row or column hidden under them, where no line can show. At the table's top, or its start, what's frozen is
 * in its own place, and a handle lands there as in Obsidian's table.
 */
export function onPinned(area: LineArea, kind: 'row' | 'column', at: number): boolean {
	if (kind === 'row') return !!area.rows && at < area.rows.bottom;
	const { strip, rtl } = area;
	return strip !== null && slid(area) && (rtl ? at > strip : at < strip);
}

/** The least speed a handle on what pins scrolls at, a share of the speed at the very edge, so it never seems stuck. */
const LEAST = 1 / 8;

/**
 * How far to scroll this frame while a dragged handle's middle is on what pins (`onPinned`), toward the table's top or
 * its start: the whole of the pinned rows, the band above them included, or of the strip, is the zone, from an eighth
 * of the speed at the very edge where it meets the table's other rows or columns to all of it at the pane's top or the
 * box's side. The note stops a pixel past where the table's top reaches where rows pin, so they stop pinning and the
 * handle lands again. Negative scrolls up, or left; zero where the handle isn't on what pins.
 */
export function pinnedScroll(area: LineArea, kind: 'row' | 'column', at: number, dt: number): number {
	if (!onPinned(area, kind, at)) return 0;
	const speed = (zone: number, depth: number) => SPEED * dt * Math.max(LEAST, Math.min(1, zone > 0 ? depth / zone : 1));
	if (kind === 'row') {
		const { rows, pane, table } = area;
		return Math.max(-speed(rows!.bottom - pane.top, rows!.bottom - at), table.top - rows!.top - SLACK);
	}
	// The last step takes the rest of the way and a pixel more, which the table's slide stops at its start: one that left
	// a pixel to go stopped there, the table then counting as at its start.
	const { strip, inner, rtl, table, rest } = area;
	const away = Math.abs(table.left - rest);
	const step = rtl ? speed(inner.right - strip!, at - strip!) : speed(strip! - inner.left, strip! - at);
	const by = away - step <= SLACK ? away + SLACK : step;
	return rtl ? by : -by;
}

/**
 * A dragged row's line, its edge at `y` on the screen: across the table's part beside the frozen columns, from the
 * table's start as laid out, so it never runs into the margin where the moved handle is, to its far end where its slide
 * puts it; and `y`, kept to the pinned rows' bottom, where a row the handle lands on runs on under them.
 */
export function rowLine(area: LineArea, y: number): { left: number; right: number; y: number } {
	const { rows, table, rest, rtl } = area;
	const at = rows ? Math.max(y, rows.bottom) : y;
	return rtl ? { left: table.left, right: rest + table.right - table.left, y: at } : { left: rest, right: table.right, y: at };
}

/**
 * A dragged column's line, its edge at `x` on the screen: from the header's top, or the pinned header's while rows pin,
 * so it stays out of the band above it where the moved handle is, to the table's end, or to its scrollbar where that lies
 * over the rows; and `x`, kept to the strip's edge while the table has moved sideways, where a column the handle lands
 * on runs on under it. At the table's start the strip lies over the frozen columns themselves, so a line on them shows,
 * over it. Null where the table's end is above where rows pin.
 */
export function columnLine(area: LineArea, x: number): { top: number; bottom: number; x: number } | null {
	const { strip, rtl, rows, table, bar } = area;
	const at = strip === null || !slid(area) ? x : rtl ? Math.min(x, strip) : Math.max(x, strip);
	const top = rows ? rows.top : table.top;
	const bottom = Math.min(table.bottom, bar ?? Infinity);
	return bottom > top ? { top, bottom, x: at } : null;
}

/** Whether a place is on what pins: the pinned rows, or the frozen columns' strip. */
export function overPinned(area: DragArea, x: number, y: number): boolean {
	const { rows, strip, rtl } = area;
	if (rows && y >= rows.top && y < rows.bottom) return true;
	return strip !== null && (rtl ? x > strip : x < strip);
}

/**
 * How far a drag across cells scrolls this frame: the note near the pane's bottom, or just under the pinned rows (the pane's
 * top with none pinned), and the table near its box's sides, or just beside the frozen columns, at the speeds a dragged
 * handle scrolls at (`edgeScroll`), the fastest once the pointer is past the edge. A pointer on what pins scrolls nothing
 * that way, and the note scrolls only while there are rows of the table beyond the pane that way.
 */
export function zoneScroll(area: DragArea, x: number, y: number, dt: number, ratio: number): { dx: number; dy: number } {
	const { pane, table, box, rows, strip, rtl } = area;
	const top = rows ? rows.bottom : pane.top;
	let dy = 0;
	if (!(rows && y < rows.bottom)) {
		const at = Math.max(top, Math.min(pane.bottom, y));
		dy = edgeScroll({ top, bottom: pane.bottom, left: 0, right: 0 }, 0, at, dt, ratio).dy;
		if (dy > 0 && table.bottom <= pane.bottom) dy = 0;
		if (dy < 0 && !rows && table.top >= pane.top) dy = 0;
	}
	const left = !rtl && strip !== null ? strip : box.left;
	const right = rtl && strip !== null ? strip : box.right;
	const onStrip = strip !== null && (rtl ? x > strip : x < strip);
	const dx = onStrip ? 0 : edgeScroll({ top: 0, bottom: 0, left, right }, Math.max(left, Math.min(right, x)), 0, dt, ratio).dx;
	return { dx, dy };
}

/** What a click on a cell that's already there knows: how many quick clicks it is, and the cell's state. */
export interface CellClick {
	/** The setting *Click to select a cell*: a click selects a cell, and a double-click opens it. */
	selects: boolean;
	/** The click's count: 2 for a double-click's second. */
	count: number;
	/** The cell clicked is the open cell. */
	open: boolean;
	/** The cell clicked is the selected cell, alone, not part of a range. */
	selectedAlone: boolean;
}

/**
 * Whether a click on a cell of the plugin's table opens it, or only selects it. With the setting on, a click selects
 * the cell, and opens it only as a double-click, on the cell already selected alone (as in Numbers, which also covers
 * a slow double-click), or on the open cell, which stays open. With it off, every click opens, as in Obsidian.
 */
export function clickOpens({ selects, count, open, selectedAlone }: CellClick): boolean {
	return !selects || count > 1 || open || selectedAlone;
}
