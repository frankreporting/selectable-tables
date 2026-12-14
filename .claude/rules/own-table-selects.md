---
paths:
  - "src/editor/select-mark.ts"
  - "src/own-table/pills.ts"
  - "src/own-table/estimate.ts"
  - "src/own-table/metrics.ts"
---

# Select columns

A column can be a list of values, one per cell (single-select) or several (multi-select), drawn as colored pills (BMT-206, built in three parts: pills BMT-207, picking a value BMT-208, the edit window BMT-209). The product decisions are on the *Select columns* page of Better Markdown Tables decisions in Linear.

## The mark

- **Where it lives:** a comment after the column's header name, `Status %%select To Do, In Progress, Done (green)%%` or `Tags %%multiselect Meal, Snack, Vegan%%` (`select-mark.ts`). Like the freeze mark it draws as nothing and is part of the cell's text, so it moves, copies and syncs with its column. It's apart from the freeze mark, which belongs to the table: one header cell can hold both, and `withFreeze` and the freeze commands leave a select mark as it was. The first select mark in a cell counts; one inside a code span doesn't.
- **Values** are split on commas, as Obsidian splits a list property, and trimmed; a value written twice counts once. A color is optional, in parentheses at a value's end: one of Obsidian's eight (`var(--color-<name>)`, which themes set for light and dark), a CSS color name, or a hex value. Parentheses that hold no color stay part of the value (`Done (old)`). A value without a color takes Obsidian's colors by its place in the list, so coloring one value changes no other's.
- **Kept when the header cell's text is replaced** (`keptMarks` in `freeze-mark.ts`): typing over it (`typeOver` in `open-cell.ts`) keeps the select mark after the caret, so the typed name goes before the list; clearing, cutting or pasting over it (`writeOne` in `table-commands.ts`, `editCells` in `table-edits.ts`) keeps it after the new text. Text that brings a select mark of its own replaces the old one.
- **Copying a header cell keeps its select mark** (`withoutMark` drops only the freeze mark), since the list belongs to the column. Moving a column moves it; deleting the column deletes it.
- **The space beside it:** `markedCells` counts select marks too, so the header cell drops spaces (`selectable-tables-mark-cell`), and `measureCell` measures it that way.

## Pills

- **Cells:** each body cell of a select column draws its values, split on commas and with comments left out, as pills (`pills.ts`): Obsidian's `multi-select-pill`, so its look and a theme's land on it, tinted with the value's color (`--selectable-tables-pill-color`; the background and border are that color mixed with transparent, the text the theme's normal color, which keeps pills apart from tags). A pill is one element holding its text, and Obsidian's eight colors come by class (`selectable-tables-pill-red` and so on), so pills of a color share their styles; any other color is set on its pill. Two elements a pill, with the color set on each, made the browser style every pill on its own: a fast scroll through a 2,000-row table with four select columns got about 10% fewer frames than master, and opening a cell took about 12 ms longer. A value that isn't on the list, matched exactly, draws gray (`is-unlisted`). A pill's text is the value as written, not rendered Markdown.
- **Rendering:** `renderBatch` in `model.ts` gives the renderer a select column's body cells empty (`markdownOf`'s `blank`), then fills them with pills, so every place that draws rows through `render` gets them: drawn rows, the open cell's row (`patchOpen`), the pinned rows and the one header (`pins.ts`), and the frozen columns' strip, which copies drawn rows.
- **A line each, with room between lines:** a pill's text is a tag's size (`--tag-size`), and the pill reaches `--selectable-tables-pill-reach` (2 px) above and below its line, as a tag does, with negative margins, so its margin box is exactly a line tall (the cell's line, kept in px by a registered `--selectable-tables-pill-line`, since `1lh` in the pill would read its own smaller font). Lines of pills have a row gap of twice the reach plus 4 px, so they don't touch (Brian, 12/14: "look at the space around the existing tag pills"). A cell of n lines of pills is n lines plus n − 1 gaps tall: `measurePills` gives its `Words` that `gap` (`pillLineGap`, read from the probe), and `rowHeight` adds it. Pills wrap between pills, never inside one.
- **Widths** (`measurePills` in `estimate.ts`): each value is one unit, its text in the pill's font plus the pill's padding and borders (`extra.pill`), with the gap between pills (`pillGap`), all read from pills in the hidden probe table (`metrics.ts`), the pill's font scaled like the others. A column's narrowest width is its widest pill.
- **A list made, changed or taken away** draws every row again (`shape` compares the header's lists; `repadded` gives up on a header change that changes them).
- **Not drawn as pills:** header cells, Reading view and Source mode, which show the text, and Obsidian's own tables where the plugin doesn't draw.

## How the check script notices

*Selects 1* to *Selects 11*, in the `selects` section (`--only selects`), on *Select columns* and *Select table 2000 by 12*: pills against the text after edits, Undo, a moved column, a freeze command and the mark taken out and put back; each select cell as many lines as estimated; pinned rows and the frozen columns' copy deep in the long table, which freezes its first three columns (a copy is drawn only while a table slides, and the sample tables don't); typing over the header cell.
