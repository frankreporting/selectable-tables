# Table settings

Invented tables for the settings a table keeps in its header cells. The table's settings go before the first column's name, `<!-- table: … -->`, and a column's after its name, `<!-- column: … -->`. Each draws as nothing, here and in most Markdown apps.

## Old mark

Frozen by the mark the freeze commands wrote before labeled settings: its first 2 rows and first column.

| %%freeze 2 1%% Crop | Bed   | Sown    | Notes                      |
| ------------------- | ----- | ------- | -------------------------- |
| Kale                | North | March   | Net against pigeons        |
| Leeks               | North | April   | Earth up in summer         |
| Chard               | South | April   | Pick the outer leaves      |
| Beans               | South | May     | Needs canes                |
| Squash              | East  | May     | Lots of room               |
| Garlic              | East  | October | Plant cloves pointy end up |
| Onions              | West  | March   | Sets, not seed             |
| Peas                | West  | April   | Twiggy sticks              |

## New settings

The first column holds the table's settings and its own: a freeze of the header row, and widths that aren't built yet, there to show they're kept. Status is a select column.

| <!-- table: freeze 1 row; width full --> Name <!-- column: width 100 --> | Status <!-- column: select To Do, In Progress, Done (green) --> | Notes            |
| ------------------------------------------------------------------------ | --------------------------------------------------------------- | ---------------- |
| Mend the fence                                                           | Done                                                            | Two posts        |
| Clear the gutters                                                        | In Progress                                                     | Front first      |
| Prune the apple                                                          | To Do                                                           | After frost      |
| Paint the shed                                                           | To Do                                                           | Needs a dry week |
| Turn the compost                                                         | Done                                                            |                  |
| Sow the meadow                                                           | In Progress                                                     | Half done        |
| Fix the tap                                                              | To Do                                                           |                  |
| Stack the logs                                                           | Done                                                            | Under cover      |

## Typed with Cmd+/

Settings typed inside Obsidian's own comment are read too: its header row and first column freeze.

| %%table: freeze 1 row, 1 column%% Room | Wall  | Floor | Ceiling |
| -------------------------------------- | ----- | ----- | ------- |
| Kitchen                                | Sage  | Tile  | White   |
| Study                                  | Ochre | Oak   | White   |
| Hall                                   | Cream | Slate | White   |
| Attic                                  | White | Pine  | Beams   |
| Porch                                  | Blue  | Brick | Open    |
| Bath                                   | Teal  | Tile  | White   |
| Pantry                                 | Cream | Tile  | White   |
| Landing                                | Cream | Oak   | White   |
