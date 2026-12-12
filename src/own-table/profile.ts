/**
 * For timing runs only: the time the plugin's own table spends in its own code, by part, while `on`. `tree` is the
 * part of `field` spent getting the syntax tree, which runs Obsidian's parser for the change when the field asks
 * first: that work is the parser's, which it does whether the plugin asks or not. `cell` is an open cell's own work:
 * what a write sends the note, and taking the note's changes, apart from the editors' updates. `drag` is a dragged
 * handle's work, or a drag across cells', on each frame and pointer move, and `frames` counts the frames it ran on.
 * `grip` is finding the row a pointer move is over and putting its handle there, `grips` counts those moves, and
 * `gripMax` is the longest. `room` is checking whether the room an editor's tables have changed, on a change of its
 * size or of a class that can set a table's width (BMT-205), `rooms` counts those checks, and `roomMax` is the longest.
 */
export const profile = { on: false, field: 0, tree: 0, editor: 0, draw: 0, measure: 0, mount: 0, cell: 0, drag: 0, frames: 0, grip: 0, grips: 0, gripMax: 0, room: 0, rooms: 0, roomMax: 0 };

type Part = 'field' | 'tree' | 'editor' | 'draw' | 'measure' | 'mount' | 'cell' | 'drag' | 'grip' | 'room';

/** Runs `work`, adding its time to `part` while profiling is on. */
export function timed<T>(part: Part, work: () => T): T {
	if (!profile.on) return work();
	const start = performance.now();
	try {
		return work();
	} finally {
		const spent = performance.now() - start;
		profile[part] += spent;
		if (part === 'grip') {
			profile.grips++;
			profile.gripMax = Math.max(profile.gripMax, spent);
		}
		if (part === 'room') {
			profile.rooms++;
			profile.roomMax = Math.max(profile.roomMax, spent);
		}
	}
}
