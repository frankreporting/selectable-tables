import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitColumns, linesAt, measureCell, type Metrics, rowHeight } from '../src/own-table/estimate';
import { covers, Heights, keptDrawn, TURN, wanted, Way } from '../src/own-table/heights';
import { hidingRows, ROW_CLASS } from '../src/own-table/hide-rows';
import { alignOf, cellsOf, columnAt, markdownOf, narrowedRows, rowSplices } from '../src/own-table/shape';

/** Invented sizes: every character 10 px wide, a space 5, and simple padding. */
const metrics: Metrics = {
	fonts: { body: 'body', head: 'head', code: 'code', tag: 'tag', bold: 'bold', pill: 'pill' },
	extra: { code: 4, tag: 6, link: 12, mark: 2, pill: 16 },
	pillGap: 6,
	pillLineGap: 8,
	side: { first: 20, middle: 20, last: 20, only: 20 },
	inset: { left: 8, right: 8, top: 4, first: 8, last: 8 },
	padY: 8,
	border: 1,
	tableBorder: 0,
	outer: 1,
	firstExtra: 1,
	lineHeight: 24,
	headLineHeight: 24,
	minColumn: 30,
	available: 600,
	pad: 32,
	padTop: 16,
	collapsed: true,
	spacing: 0,
	keepSpaces: false,
	stretch: false,
	webkit: false,
};
const measure = (font: string, text: string) => (text === ' ' ? 5 : text.length * 10);

test("a cell's words measure without their Markdown, and styled spans take their extra room", () => {
	const plain = measureCell('two words', metrics, false, measure);
	assert.equal(plain.min, 50);
	assert.equal(plain.max, 30 + 5 + 50);
	assert.equal(measureCell('`code`', metrics, false, measure).max, 40 + 4);
	assert.equal(measureCell('**bold** text', metrics, false, measure).max, 40 + 5 + 40);
	assert.equal(measureCell('[[Note|alias]]', metrics, false, measure).max, 50);
	assert.equal(measureCell('[[Note\\|alias]]', metrics, false, measure).max, 50);
	assert.equal(measureCell('#tag', metrics, false, measure).max, 40 + 6);
});

test('a word runs on across styled text until a space', () => {
	const joined = measureCell('**ab**, cd', metrics, false, measure);
	assert.equal(joined.min, 30);
	assert.equal(joined.max, 30 + 5 + 20);
});

test('where the theme keeps every space, a word not last on its line takes its space with it', () => {
	const keeping = { ...metrics, keepSpaces: true };
	assert.equal(measureCell('aa bb', keeping, false, measure).min, 25);
	assert.equal(measureCell('aa bb', metrics, false, measure).min, 20);
	assert.equal(linesAt(measureCell('aa bb cc dd', metrics, false, measure), 47), 2);
	assert.equal(linesAt(measureCell('aa bb cc dd', keeping, false, measure), 47), 3);
	// A header cell holding settings drops its spaces, whatever the theme keeps.
	assert.equal(measureCell('%%freeze 1 1%% aa bb', keeping, true, measure).min, 20);
	assert.equal(measureCell('<!-- table: freeze 1 row --> aa bb', keeping, true, measure).min, 20);
	assert.equal(measureCell('aa bb <!-- column: select A -->', keeping, true, measure).min, 20);
});

test('settings, in comments, draw nothing and take no room', () => {
	assert.equal(measureCell('%%freeze 2 1%% Name', metrics, true, measure).max, 40);
	assert.equal(measureCell('<!-- table: freeze 2 rows --> Name <!-- column: width 100 -->', metrics, true, measure).max, 40);
	assert.equal(measureCell('Name<!-- a note -->', metrics, false, measure).max, 40);
});

test('an HTML comment holding -- isn\'t one to Obsidian, so it shows and takes room', () => {
	assert.ok(measureCell('Name <!-- a--b -->', metrics, false, measure).max > 40);
});

test('a line break starts a new line, and an embed takes room until it loads', () => {
	const broken = measureCell('first<br>second line', metrics, false, measure);
	assert.equal(broken.max, 60 + 5 + 40);
	assert.equal(linesAt(broken, 1000), 2);
	const embed = measureCell('![[picture.png]]', metrics, false, measure);
	assert.equal(embed.embed, true);
	assert.equal(linesAt(embed, 1000), 3);
});

test('text wraps at spaces to the width it has', () => {
	const words = measureCell('aaaa bbbb cccc', metrics, false, measure);
	assert.equal(linesAt(words, 140), 1);
	assert.equal(linesAt(words, 100), 2);
	assert.equal(linesAt(words, 40), 3);
	assert.equal(linesAt(measureCell('', metrics, false, measure), 40), 1);
});

test('columns take their longest line when it fits, and their widest word when nothing fits', () => {
	assert.deepEqual(fitColumns([40, 50], [100, 120], metrics), [120, 140]);
	// As narrow as its widest word, a column takes a 128th more, as the page lays a word out a hair wider than measured,
	// then up to the next 64th.
	const up = (width: number) => Math.ceil(width * 64) / 64;
	assert.deepEqual(fitColumns([300, 400], [900, 900], metrics), [up(320 + 1 / 128), up(420 + 1 / 128)]);
	const shared = fitColumns([40, 40], [400, 800], metrics);
	assert.ok(shared[0]! >= 60 && shared[1]! > shared[0]! && shared[0]! + shared[1]! <= 601);
	assert.deepEqual(fitColumns([0], [0], metrics), [30]);
});

test('WebKit shares the room by how wide each column wants to be, in order, and takes back any excess from the end', () => {
	const webkit = { ...metrics, webkit: true };
	// Room 599: the first column gets 599 * 400 / 1000, and the second what's left.
	const [a, b] = fitColumns([40, 40], [380, 580], webkit);
	assert.ok(Math.abs(a! - 239.6) < 0.05 && Math.abs(b! - 359.4) < 0.05, `${a} ${b}`);
	// The second column can't be narrower than 220, so the first gives back what that takes beyond the room.
	const [c, d] = fitColumns([30, 200], [300, 210], { ...webkit, available: 300 });
	assert.ok(Math.abs(c! - 79) < 0.05 && d === Math.ceil((220 + 1 / 128) * 64) / 64, `${c} ${d}`);
});

test("a row is as tall as its tallest cell's lines", () => {
	const cells = [measureCell('a', metrics, false, measure), measureCell('aaaa bbbb cccc', metrics, false, measure)];
	assert.equal(rowHeight(cells, [100, 120], metrics, false), 2 * 24 + 8 + 1);
});

test("heights give each row's top, the row at a height, and take splices", () => {
	const heights = new Heights([10, 20, 30, 40]);
	assert.equal(heights.top(2), 30);
	assert.equal(heights.total(), 100);
	assert.equal(heights.rowAt(0), 0);
	assert.equal(heights.rowAt(29.9), 1);
	assert.equal(heights.rowAt(30), 2);
	assert.equal(heights.rowAt(5000), 3);
	assert.equal(heights.set(1, 25, true), true);
	assert.equal(heights.measured(1), true);
	assert.equal(heights.top(2), 35);
	heights.splice(1, 2, [5, 5, 5]);
	assert.equal(heights.count, 5);
	assert.equal(heights.total(), 10 + 15 + 40);
	assert.equal(heights.measured(1), false);
});

test('the rows wanted reach past the pane both ways, and are drawn again only when they fall short', () => {
	const heights = new Heights(Array.from({ length: 100 }, () => 10));
	const rows = wanted(heights, { top: 500, bottom: 600 }, { above: 100, below: 100 });
	assert.deepEqual(rows, { first: 40, end: 71 });
	assert.equal(covers(heights, rows, { top: 500, bottom: 600 }, { above: 90, below: 90 }), true);
	assert.equal(covers(heights, rows, { top: 650, bottom: 750 }, { above: 90, below: 90 }), false);
	assert.deepEqual(wanted(new Heights(), { top: 0, bottom: 100 }, { above: 100, below: 100 }), { first: 0, end: 0 });
});

test('the rows wanted reach farther one way than the other, each side drawn again when it falls short', () => {
	const heights = new Heights(Array.from({ length: 1000 }, () => 10));
	const pane = { top: 5000, bottom: 5600 };
	// Ahead down: 750 below, 300 above.
	const down = wanted(heights, pane, { above: 300, below: 750 });
	assert.deepEqual(down, { first: 470, end: 636 });
	const margin = { above: 200, below: 600 };
	assert.equal(covers(heights, down, pane, margin), true);
	// 140 px on down, the rows still reach 620 below; 170, only 590.
	assert.equal(covers(heights, down, { top: 5140, bottom: 5740 }, margin), true);
	assert.equal(covers(heights, down, { top: 5170, bottom: 5770 }, margin), false);
	// 90 px back up, 210 above; 110, only 190.
	assert.equal(covers(heights, down, { top: 4910, bottom: 5510 }, margin), true);
	assert.equal(covers(heights, down, { top: 4890, bottom: 5490 }, margin), false);
	// Ahead up: the other way round.
	assert.deepEqual(wanted(heights, pane, { above: 750, below: 300 }), { first: 425, end: 591 });
	// At the table's ends, the rows reach as far as it goes.
	assert.deepEqual(wanted(heights, { top: 0, bottom: 600 }, { above: 300, below: 750 }), { first: 0, end: 136 });
	assert.deepEqual(wanted(heights, { top: 9400, bottom: 10000 }, { above: 300, below: 750 }), { first: 910, end: 1000 });
	assert.equal(covers(heights, { first: 0, end: 136 }, { top: 0, bottom: 600 }, margin), true);
	assert.equal(covers(heights, { first: 910, end: 1000 }, { top: 9400, bottom: 10000 }, margin), true);
});

test('while a cell is open, rows already drawn are kept out to 1,500 px past the pane, and none drawn there', () => {
	const heights = new Heights(Array.from({ length: 1000 }, () => 10));
	const pane = { top: 5000, bottom: 5600 };
	const want = wanted(heights, pane, { above: 300, below: 750 });
	assert.deepEqual(want, { first: 470, end: 636 });
	// Scrolled down from 4,000: the rows drawn behind stay out to 1,500 above, those farther go.
	assert.deepEqual(keptDrawn(heights, { first: 370, end: 536 }, want, pane, 1500), { first: 370, end: 636 });
	assert.deepEqual(keptDrawn(heights, { first: 200, end: 536 }, want, pane, 1500), { first: 350, end: 636 });
	// Turned back up: the rows drawn ahead below stay the same way.
	assert.deepEqual(keptDrawn(heights, { first: 520, end: 760 }, want, pane, 1500), { first: 470, end: 711 });
	// None drawn beyond what's wanted: nothing more.
	assert.deepEqual(keptDrawn(heights, { first: 480, end: 600 }, want, pane, 1500), want);
	// Rows drawn far away, not touching those wanted, aren't kept: rows between them would have to be drawn.
	assert.deepEqual(keptDrawn(heights, { first: 100, end: 200 }, want, pane, 1500), want);
	assert.deepEqual(keptDrawn(heights, { first: 0, end: 0 }, want, pane, 1500), want);
	// The table's top: kept as far as it goes.
	assert.deepEqual(keptDrawn(heights, { first: 0, end: 200 }, wanted(heights, { top: 1000, bottom: 1600 }, { above: 300, below: 750 }), { top: 1000, bottom: 1600 }, 1500), { first: 0, end: 236 });
});

test('the way a table scrolls is down until it scrolls, and turns only once the pane goes a little way back', () => {
	const heights = new Heights(Array.from({ length: 1000 }, () => 10));
	const way = new Way();
	assert.equal(way.at(heights, 5000), 1);
	assert.equal(way.at(heights, 5400), 1);
	// Back up, less than TURN from the farthest it reached: still down.
	assert.equal(way.at(heights, 5400 - TURN + 1), 1);
	assert.equal(way.at(heights, 5420), 1);
	assert.equal(way.at(heights, 5420 - TURN + 1), 1);
	// TURN back from 5420: up.
	assert.equal(way.at(heights, 5420 - TURN), -1);
	assert.equal(way.at(heights, 3000), -1);
	assert.equal(way.at(heights, 3000 + TURN - 1), -1);
	assert.equal(way.at(heights, 3000 + TURN), 1);
	assert.equal(way.at(new Heights(), 0), 1);
});

test("rows above the pane taking their real heights don't turn the way it scrolls", () => {
	const heights = new Heights(Array.from({ length: 1000 }, () => 10));
	const way = new Way();
	way.at(heights, 5000);
	assert.equal(way.at(heights, 4000), -1);
	// Rows above the pane's top come out 300 px taller in all: the table moves under the still pane, so its top is 300
	// further down the body, though it didn't scroll.
	for (let row = 300; row < 330; row++) heights.set(row, 20, true);
	assert.equal(way.at(heights, 4300), -1);
	// Rows put in move the mark: it starts again where the pane is, the same way.
	heights.splice(0, 0, Array.from({ length: 50 }, () => 10));
	assert.equal(way.at(heights, 4800), -1);
	assert.equal(way.at(heights, 4800 - 100), -1);
	assert.equal(way.at(heights, 4700 + TURN), 1);
});

test('cells and alignments come from the row and delimiter text', () => {
	assert.deepEqual(cellsOf('| a | b \\| c |', 3), ['a', 'b \\| c', '']);
	assert.deepEqual(cellsOf('a | b | c', 2), ['a', 'b']);
	assert.deepEqual(['---', ':--', '--:', ':-:'].map(alignOf), [null, 'left', 'right', 'center']);
});

test("the Markdown rendered for a table under a list item starts at the line's start, with every row as wide", () => {
	assert.equal(markdownOf('\t| Col | Val |', ['\t| x |'], 2, [null, 'right']), '| Col | Val |\n| - | -: |\n| x |  |');
});

test('a place in a row is in the cell between its pipes', () => {
	const row = '| ab | cd \\| e | f |';
	assert.equal(columnAt(row, 0), 0);
	assert.equal(columnAt(row, 3), 0);
	assert.equal(columnAt(row, 6), 1);
	assert.equal(columnAt(row, 12), 1);
	assert.equal(columnAt(row, 17), 2);
	assert.equal(columnAt('a | b', 4), 1);
});

test('a change in one row replaces that row, and rows before and after keep what was known', () => {
	// Header on line 3, rows on lines 5 to 14; row 4 (line 9) changed.
	assert.deepEqual(rowSplices({ header: 3, count: 10 }, { header: 3, count: 10 }, { oldFirst: 9, oldLast: 9, first: 9, last: 9 }), [{ at: 4, removed: 1, added: 1 }]);
	// A row added after row 4.
	assert.deepEqual(rowSplices({ header: 3, count: 10 }, { header: 3, count: 11 }, { oldFirst: 9, oldLast: 9, first: 9, last: 10 }), [{ at: 4, removed: 1, added: 2 }]);
	// A row typed on the line after the table.
	assert.deepEqual(rowSplices({ header: 3, count: 10 }, { header: 3, count: 11 }, { oldFirst: 15, oldLast: 15, first: 15, last: 15 }), [{ at: 10, removed: 0, added: 1 }]);
	// The lines above moved the table down, and a row changed.
	assert.deepEqual(rowSplices({ header: 3, count: 10 }, { header: 5, count: 10 }, { oldFirst: 9, oldLast: 9, first: 11, last: 11 }), [{ at: 4, removed: 1, added: 1 }]);
	// The table joined the one below it: the changed line, then the rows past it, are new.
	assert.deepEqual(rowSplices({ header: 3, count: 10 }, { header: 3, count: 14 }, { oldFirst: 15, oldLast: 15, first: 15, last: 15 }), [
		{ at: 10, removed: 0, added: 1 },
		{ at: 11, removed: 0, added: 3 },
	]);
	// The header changed: every row is read again.
	assert.equal(rowSplices({ header: 3, count: 10 }, { header: 3, count: 10 }, { oldFirst: 3, oldLast: 3, first: 3, last: 3 }), null);
});

test('a row as wide as the table made narrower or taken out may take a column away, and only then are old rows read', () => {
	// Invented body rows of a 3-column table that row 2 widened to 4.
	const old = ['| a | b | c |', '| d | e | f |', '| g | h | i | x |', '| j | k | l |'];
	const read: number[] = [];
	const oldRow = (row: number) => {
		read.push(row);
		return old[row]!;
	};
	// Row 2's extra cell taken out.
	assert.equal(narrowedRows(4, [{ at: 2, removed: 1, added: 1 }], [[3]], oldRow), true);
	// Row 2 taken out whole.
	assert.equal(narrowedRows(4, [{ at: 2, removed: 1, added: 0 }], [[]], oldRow), true);
	// A row as narrow as the rest typed in: its old text had three cells too.
	read.length = 0;
	assert.equal(narrowedRows(4, [{ at: 1, removed: 1, added: 1 }], [[3]], oldRow), false);
	assert.deepEqual(read, [1]);
	// A key typed in the wide row keeps it wide: no old row is read.
	read.length = 0;
	assert.equal(narrowedRows(4, [{ at: 2, removed: 1, added: 1 }], [[4]], oldRow), false);
	assert.deepEqual(read, []);
	// The wide row moved down a row: it's taken out and put back as wide.
	assert.equal(narrowedRows(4, [{ at: 2, removed: 2, added: 2 }], [[3, 4]], oldRow), false);
	// A second splice reads the old rows past what the first added: a row put in above, then the wide row emptied.
	read.length = 0;
	const twice = [
		{ at: 0, removed: 0, added: 1 },
		{ at: 3, removed: 1, added: 1 },
	];
	assert.equal(narrowedRows(4, twice, [[3], [3]], oldRow), true);
	assert.deepEqual(read, [2]);
});

test("the language copy's rows carry only the plugin's class, and lines outside tables keep their styles", () => {
	type State = { hmdTable: number };
	const styles: Record<string, string> = { header: 'line-HyperMD-table-1 line-HyperMD-table-row line-HyperMD-table-row-0 line-parse-next strong', cell: 'hmd-table-sep', text: 'em' };
	const mode = {
		startState: () => ({ hmdTable: 0 }),
		token(stream: unknown, state: State) {
			const kind = stream as string;
			if (kind === 'header') state.hmdTable = 2;
			if (kind === 'text') state.hmdTable = 0;
			return styles[kind] ?? null;
		},
	};
	const copy = hidingRows<State, typeof mode>(mode);
	const state = copy.startState();
	assert.equal(copy.token('header', state), `line-${ROW_CLASS}`);
	assert.equal(copy.token('cell', state), null);
	assert.equal(copy.token('text', state), 'em');
	assert.equal(state.hmdTable, 0);
});
