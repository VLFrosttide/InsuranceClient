# Resizable table columns

Every table built by `renderTable` (`renderer/WorkPage/WorkPage.js`) - the
sortable tables and the plain ones alike - lets the user drag a column's right
edge to change its width. The choice is remembered in `localStorage` and applied
again on the next render (a reload, a sort, a new day, a rebuilt tab).

## How it works

- The table gets the class `col-resizable`. Each `<th>` paints an 8px grab strip
  at its right edge with `::after` (`renderer/app.css`). The strip lives inside
  the cell's right padding, so it never covers the header text, the sort arrow
  or a filter input's clear button.
- `pointerdown` on the header checks whether the pointer is within
  `RESIZE_EDGE_PX` (8px) of the header's right edge. If so the drag starts:
  - every header cell is frozen at its measured width (inline `style.width`),
    and the table switches to `table-layout: fixed` (`col-widths-fixed`), so
    only the dragged boundary moves;
  - `pointermove` resizes the dragged column, clamped to `MIN_COLUMN_WIDTH`
    (40px);
  - `pointerup` / `pointercancel` ends the drag, writes the whole layout and
    restores the normal cursor.
- The click a browser fires after the drag is swallowed by the header's click
  handler (`suppressSortClick`), so resizing never toggles the sort order. An
  ordinary click in the middle of the header still sorts.
- While dragging, `document.body` carries `col-resizing` so the resize cursor
  stays visible even when the pointer runs ahead of the column.

## Storage

`localStorage` key `tableColumnWidths` holds one JSON object:

```json
{
  "<table id>": { "<column slot>": 250, "<column slot>": 120 }
}
```

- The table id is `options.tableId` when the caller passes one; otherwise it is
  the column slots joined by `|` (plus `|__actions` when the table has an
  actions column). Callers give explicit ids where two tables share the same
  columns: `brokers`, `deletedBrokers`, `users`, `deletedUsers`,
  `cardInsurances`, `cashInsurances`, `reconMissingDb`, `reconMissingFile`,
  `reconMismatches`, `profitsByChannel`, `profitsByType`, `profitsByDuration`.
- A column slot is its `key` (or `sortKey`). Repeated keys - the users table has
  two `BrokerId` columns with different sort keys - get their position appended
  (`BrokerId:3`, `BrokerId:4`). The actions column uses `__actions`.
- On render the stored widths are applied to the header cells as inline widths
  and the table gets `col-widths-fixed` (`table-layout: fixed`) when any width
  exists. A wrapper that scrolls sideways (`.sortable-table`,
  `.brokers-table-card`) handles columns that outgrow the window.
- Unreadable JSON, a non-object value, non-numeric widths and widths below the
  40px floor are ignored; a blocked/full `localStorage` never throws and the
  drag still works for the current render.

Keyboard resizing is not offered; the drag is a pointer gesture.
