---
paths:
  - "src/own-table/bars.ts"
  - "src/own-table/model.ts"
  - "src/own-table/pins.ts"
  - "src/own-table/heights.ts"
  - "src/own-table/index.ts"
  - "styles.css"
---

# Bars while a table scrolls fast

In a table of more than `WHOLE` (100) rows, rows that `draw` brings in while the note scrolls fast (`Speed` in `heights.ts`) show gray bars, a bar per line of each cell's text, and their contents all arrive once the scroll slows or stops (BMT-217). A row of bars is empty cells, with nothing to render or lay out, so a fast scroll runs smoother and runs past the drawn rows less.

- **Which scrolls:** only the person's own (Brian, 12/15): one that starts within `INPUT_LEAD` (200 ms) of a wheel, trackpad or touch input over the note (`input`, from `index.ts`'s wheel and touch listeners), or while a button pressed on the note is held, and stays theirs, momentum included, until the note stops. A held press covers a drag of the scrollbar, which sends the page only its press and its release, and on a Mac lies over the note and takes no room, so a press on it can't be told from one on the text. The window's release listeners are added on the press and removed on the release, a move with the button up, a blur, or the editor's end. A jump (Cmd+↓, a Find match, a key showing a cell, a link to a heading) draws contents: CodeMirror lands a jump in steps a few frames apart, which read as 28,000 px/s when the note opened at a long table.
- **How fast:** in a table with select columns, past `FAST` (3,000 px/s). In one without, past `FAST_TEXT` (7,000 px/s), read over `FAST_TEXT_SPAN` (150 ms), and then until it slows to `FAST`: bars are only for a scroll too fast for text to keep up (Brian, 12/22). Under Baseline its text kept 45 to 60 frames a second with at most 0.1 s blank up to 7,000 px/s, against 0.6 s blank at 8,000. With one line at 3,000, a scroll at 3,500 swapped bars and text 9 to 19 times. `.dev/measure/bmt107/run217mid.zsh` times these speeds.
- **The speed** is read at each draw a real scroll event asks for (`scrolled`; CodeMirror's height and viewport updates only redraw), against a draw at least 50 ms before in the same scroll. A draw that didn't move the pane says nothing, and a frame with no scroll (`watchPause`) is a pause, after which the next scroll starts afresh.
- **When contents arrive:** at the first draw under the speed, or once the note hasn't scrolled for `SETTLE` (120 ms; 60 ms drew contents mid-scroll after a slow frame, BMT-219), or at once from `fillNow`: a press on a cell, the selected cell's row being marked, a cell about to open. A press on the scrollbar isn't on a cell, so a drag keeps its bars.
- **In place:** the renderer's row gives its contents to the row of bars in the page (`fillBars`), whose `tr` and `td`s stay, so a press keeps its target and its click lands. The strip's copies fill the same way in `mirror`, and keep the height they were given until their rows are measured: without it, every copy below jumped up for a frame, and a click on a frozen cell landed on another row.
- **Always drawn whole:** the kept row (the selected cell's), a row about to open, a row that showed its contents and changed (`changedRows`), pinned rows and the one header. Rows of bars never go to `spare`, and Find's marks and the measuring of heights skip them.
- **How a bar is drawn:** two gradients in the cell's background, one for the last line and one for those above it, over the stripe's color in the strip. Its length is an eighth step of the cell's room (`bars-last-n`, `bars-wide-n`) and its lines a class up to eight, so cells share their styles; more lines go in a variable on the cell. The text's place (`bars-center`, `bars-right`, by the column's alignment and which way the cell reads) and the cells' padding (`Metrics.inset`, set on each block) are the drawn text's.
- **Rows keep their heights:** a row of bars is as tall as the row is counted (`estimatedHeight`), so any miss in the estimate moves the rows below as contents arrive. `border` in `Metrics` is therefore measured, from a row between two others in the probe: some themes (Blue Topaz, Sanctum) have no line between rows, and others draw it where the cell's own borders don't tell. And text wraps in the estimate within 0.1 px of the page. What still misses: a row with inline code is up to 2 px taller under ITS Theme, and a Hebrew or Arabic cell's bar in Minimal's last column sits 10 px off its text.

`.dev/themes/bmt217/bars.cjs` compares the bars with the contents that replace them, headless, theme by theme (`all.sh` for all 22), and with `CLICK=1` presses a cell mid-scroll. *Selects 12* to *17* and *30* to *32* are the checks (`own-table-selects.md`), and `.dev/measure/bmt107/run217.zsh` the timing.
