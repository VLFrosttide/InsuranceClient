# Reading the certificate's panels: the fields

The registration certificate is printed as two panels: the vehicle's data on the
left and the owner / notary / document number on the right (split at the blue
spine, see `docs/scan-orientation.md`). This note records **where each input of
the Bulins form is read from** - the left panel, then the owner rows of the
right panel - and the tests that read them.

The reading now lives in `src/scanPanels.js` and runs inside the client's scan
flow: the straightened page is cut into its two clean panels (`panelCrops` in
`src/scanSplit.js`, outer border cut and the whole spine band dropped) and each
panel is read in **one pass** - a 5x upscaled greyscale copy with the levels
stretched (`--passes 1 --scale 5` below), the best single pass measured here.
`tools/scanleft.cjs` and `tools/scanright.cjs` stay as the evaluation bench
(two-pass experiment included); `test/client/scanPanels.test.cjs` drives the
module with synthetic panels.

## The left panel's grid

The left (vehicle) panel is a fixed printed grid of **14 field rows** closed by
13 horizontal rules, about 38 px apart on the trimmed panel (`tools/scanline.cjs`
finds them: 13/13 on all 46 panels). Rows 7 and 8 (MOTOR NO, ŞASE NO) and the
header (row 1) run the **full width**; the other 11 rows are printed in **two
cells** split by a vertical rule about 180 px in (it is not the middle of the
panel - the divider is found per row).

Every cell prints its label - the code and the name, e.g. `(A) PLAKA` - in the
top left of the box, with the value below it (centred) or, when the label is
short and the value long, on the label's own line to its right (row 6's `(D.5)
CİNSİ` does that).

## The mapping (left panel)

| Row | Cell  | Printed label                     | Bulgarian input (Bulins)                 | Form key             |
| --- | ----- | --------------------------------- | ---------------------------------------- | -------------------- |
| 1   | full  | `(Y.1) VERİLDİĞİ İL/İLÇE`         | *ignored* (the notary office, header)    | -                    |
| 2   | left  | `(A) PLAKA`                       | Регистрационен номер (ДКН)               | `CarNumber`          |
| 2   | right | `(B) İLK TESCİL TARİHİ`           | Дата на първоначална регистрация          | `RegistrationDate`   |
| 3   | left  | `(Y.2) TESCİL SIRA NO`            | Номер на свидетелство за регистрация на МПС | `RegistrationNumber` |
| 3   | right | `(I) TESCİL TARİHİ`               | *ignored*                                | -                    |
| 4   | left  | `(D.1) MARKASI`                   | Марка                                     | `Make`               |
| 4   | right | `(D.2) TİPİ`                      | Модел                                     | `Model`              |
| 5   | left  | `(D.3) TİCARİ ADI`                | Модел (when `(D.2)` is too short) / Купе  | `Model` / `Coupe`    |
| 5   | right | `(D.4) MODEL YILI` / `(J) ARAÇ SINIFI` | *ignored*                           | -                    |
| 6   | left  | `(D.5) CİNSİ`                     | Вид МПС                                   | `VehicleKind`        |
| 6   | right | `(R) RENGİ`                       | Цвят                                      | `Colour`             |
| 7   | full  | `(P.5) MOTOR NO`                  | Номер на двигател                         | `EngineNumber`       |
| 8   | full  | `(E) ŞASE NO`                     | Рама                                      | `Vin`                |
| 9   | full  | `(G.1) NET AĞIRLIĞI` / `(E.1) AZAMİ YÜKLÜ AĞIRLIĞI` | *ignored*               | -                    |
| 10  | full  | `(K) KATAR AĞIRLIĞI` / `(G.2) RÖMORK AZAMİ YÜKLÜ AĞIRLIĞI` | *ignored*        | -                    |
| 11  | left  | `(S.1) KOLTUK SAYISI (Sür.Dahil)` | Брой места (a number)                     | `Seats`              |
| 11  | right | `(S.2) AYAKTA YOLCU SAYISI`       | *ignored*                                 | -                    |
| 12  | left  | `(P.1) SİLİNDİR HACMİ`            | Обем на двигателя (a number)              | `EngineCapacity`     |
| 12  | right | `(P.2) MOTOR GÜCÜ`                | Мощност KW (a number)                     | `Power`              |
| 13  | left  | `(P.3) YAKIT CİNSİ`               | Гориво                                    | `Fuel`               |
| 13  | right | `(Q) GÜÇ AĞIRLIK ORANI`           | *ignored*                                 | -                    |
| 14  | left  | `(Y.3) KULLANIM AMACI`            | Предназначение                            | `Purpose`            |
| 14  | right | `(K) TİP ONAY NO`                 | *ignored*                                 | -                    |

Notes:

- `(D.3) TİCARİ ADI` is the second source of the model (the certificate's full
  trade name) when `(D.2) TİPİ` is too short, and it also carries the body type
  (Купе).
- `(D.5) CİNSİ` prints the vehicle kind (`OTOMOBİL (AF...)`, `KAMYONET (...)`)
  and feeds Вид МПС.
- `(Y.3) KULLANIM AMACI` prints a Turkish value (`YOLCU NAKLİ - HUSUSİ`,
  `YÜK NAKLİ - HUSUSİ`) that has to be **translated** to the Bulgarian option
  (e.g. Лични нужди); the typed value is translated where the table knows the
  option (see `PURPOSE_BG` / `FUEL_BG` below).
- `Power` is typed through the portal's "Мощност KW" field (added to
  `src/bulinsFields.js` `FILL_TARGETS`).
- The form keys are the Bulins form's own (see `src/bulinsFields.js`).

## How one panel is read

`tools/scanleft.cjs` (test bench, plain pixels + `src/scans.js` `recognizeFile`):

1. **OCR the panel once**, the panel's own bytes passed in memory. The engine
   reads a small page at twice its pixel size (`READ_LONG` / `READ_SCALE` in
   `src/scans.js`), so word rectangles come back in the doubled picture and are
   halved.
2. **Place every OCR word into the grid**: the row is the one its centre falls
   in between the 13 rule centres (row 1 runs from the top edge to the first
   rule, row 14 from the last rule to the bottom edge); a split row's word goes
   to the cell left or right of that row's divider. The engine's own reading
   order is not used - it mixes the columns.
3. **Read the cell's value**: the words of one cell are grouped into printed
   lines (overlap of at least half the smaller word height). The top line is
   the printed label; it is matched word by word against the cell's known label
   (Turkish letters folded to ASCII; a 3+ letter word may miss a quarter of its
   letters or be a cut-short prefix, a 2-char code or word may miss one letter,
   a 1-char code must be exact). When the matched words cover at least a
   quarter of the label's letters (min 3), everything up to the last match is
   the label and dropped, and the rest of that line (a value beside a short
   label) plus the lines below are the value. When OCR did not read the label
   at all, the whole cell is taken as the value - the reader does not guess.
4. Values are written as OCR read them (no correction, no translation). The
   *typed* value (what the form would get) is picked out of the OCR text by
   the field's own shape - see the next section.

## What is typed: the field's shape cleans the OCR text

The OCR text of a cell is kept as it was read (the `OCR value` column of the
`.txt` file, the `value` of `plans.json`). Alongside it every cell gets its
**typed** value - the text that would be typed into the form
(`cleanValue` in `tools/scanleft.cjs`): the field's printed shape picks the
value out of the messy OCR text, dropping a scrap of the label or an OCR slip.
When nothing in the cell has the field's shape, nothing is typed and the
worker fills the field in.

| Field | Shape picked out of the cell text | Example OCR text -> typed |
| --- | --- | --- |
| `(A) PLAKA` | groups joined; Turkish shape `dd L{1,3} d{2,5}` first, else any 6-9 letters+digits; a leading `I` before a digit tried as `1` | `35 GD 3795` -> `35GD3795`, `16.JEY54` -> `16JEY54` |
| `(B) İLK TESCİL TARİHİ` | first `dd?[-/.]mm?[-/.]yyyy` with a real day, month and year -> `dd-mm-yyyy` | `11 20-07-2010` -> `20-07-2010` |
| `(Y.2) TESCİL SIRA NO` | one 10-20 digit run | `il 202007171346208102` -> `202007171346208102` |
| `(E) ŞASE NO` | the 17-character VIN (O read as 0, I/Q as 1) carrying at least one letter; one token or groups | `VFIKW98C5S4872176` -> `VF1KW98C5S4872176` |
| | *a run of digits alone is never a VIN* (`(Y.2)` 10-20 digits) | `201006071536465691` -> `` |
| `(S.1) KOLTUK SAYISI` | last one/two-digit token (1-20) | `(S.l) KOLTUK SAYISI 5` -> `5` |
| `(P.1) SİLİNDİR HACMİ` | 3-5 digit token (300-8000) | `(P.I)S K 1461` -> `1461` |
| `(P.2) MOTOR GÜCÜ` | first 2-3 digit number (30-500), a date dropped first | `G CU 55.1 kW` -> `55` |
| `(P.3) YAKIT CİNSİ` | from the first fuel word (`DIZEL`, `BENZINLI`, `LPG`...) | `C N BENZİNLİ` -> `BENZINLI` |
| `(Y.3) KULLANIM AMACI` | from the first usage word up to `HUSUSİ` | `AM -ı Yoku Nakli - HUSUSİ` -> `YOKU NAKLI - HUSUSI` |
| free text (`(D.1)`, `(D.2)`, `(D.3)`, `(D.5)`, `(R)`, `(P.5)`) | typed as read, its own label's scraps trimmed off the ends (a token with a bracket/apostrophe, a label word or its cut tail, a trailing junk token) | `(1)-9 ciN8TOMOBİL (AA Sedan)` -> `ciN8TOMOBİL (AA Sedan)`, `KASI` -> `` |

The Turkish fuel, purpose and colour values are also translated where the table
knows the Bulgarian option (`FUEL_BG`, `PURPOSE_BG`, `COLOUR_BG`): `DIZEL ->
Дизел`, `BENZINLI -> Бензин`, `YOLCU NAKLI - HUSUSI -> Лични нужди`,
`BEYAZ (Buz) -> Бял`, `GRİ (GÜMÜŞ) -> Сив`; the other options' Bulgarian texts
are not known yet and stay Turkish (the `.txt` shows `typed => translated` when
a translation was made).

The colour is the one dropdown that relies on this: the certificate prints it in
Turkish while the portal's Цвят list is Bulgarian, so an untranslated reading
matched no option at all and the field kept the office's `Бял` default however
clearly the cell was read. `COLOUR_BG` translates the base colour only - the
paint's own name in brackets (`(Buz)`, `(GÜMÜŞ)`, `(Sedef)`) is not part of the
portal's list - and every pattern is matched on the folded text
(`GRİ (GÜMÜŞ)` -> `GRI (GUMUS)`). A translated value still falls back to a
partial option match, so `Сив` reaches a list that only offers `Сив металик`.

## Two passes, merged per field

The default read now runs the panel through the engine **twice** - its own
bytes ("plain") and the prepared copy ("scaled": upscaled 5x, grayscale with the
levels stretched) - and merges the two readings per field:

- the same typed value from both passes -> typed (`agree`);
- a typed value only one pass found -> typed, tagged `(plain)` / `(scaled)`;
- two different typed values -> a **conflict**: nothing is typed and both
  readings are shown (`?? plain | scaled`) for the worker.

## Translation learning in the client

Only colour `(R)`, vehicle kind `(D.5)`, fuel `(P.3)` and purpose `(Y.3)`
are eligible. Model needs no translation. Open inputs (including seats with
a picker), names, addresses, plates, VINs, dates and all other identifiers are
never looked up or stored. A vote must be an employee's actual change to a
non-placeholder `<select>` on a scan-based visit that was issued. Defaults,
scraped records, programmatic fills and cancelled visits cannot vote.

The key is the exact folded OCR phrase within that field, not a fuzzy match.
Vehicle kind requires the power group (up to 120 kW or above); missing power
does not generate a key. Two votes and at least 85% agreement enable a learned
selection. A conflict below that threshold suppresses the fill and office
default; the field's warning tooltip shows the choices and counts. Selecting
manually clears that field warning. Built-in translations remain available.

The v2 table in `userData/scans-learned.json` replaces v1, whose votes were
not restricted to manual choices. The evaluation tool uses the same reader
and voting rules with an explicitly supplied answers file.

### Historical prototype results (not current client behaviour)

What OCR cannot settle - a faded value, an option whose Bulgarian text is not
known - the employee fills in by hand in the form. The script learns from
that: the employee's submitted values come back as an **answers file**

```json
{
  "viber_image_2026-12-16_08-13-24-286_fixed_left.jpg": {
    "(Y.2)": "2025090909480316363",
    "(E)": "WVWZZZ9NZ4Y132322",
    "(Y.3)": "Лични нужди"
  }
}
```

(picture name or stem -> field code -> the submitted value), and every answer
is matched to the OCR text the cell carried. The pair is kept in the **learned
table** (`learned.json`, next to the output; in the app the profile folder):

```
"(E)"   -> "WVWZZZ9XZ4Y132322" -> { value: "WVWZZZ9NZ4Y132322", seen: 1 }
"(Y.3)" -> "YOLCU NAKLI • HUSUSI" -> { value: "Лични нужди", seen: 1 }
```

- **The key** is the cell's cleaned OCR text (`typed`) or, where nothing of the
  field's shape was read, the folded raw OCR text - so the same Turkish word,
  colour or repeated OCR slip is the same key on every picture. A later read
  also takes a near match (0.85 similarity).
- **Applying it**: a dropdown field - the form's own `<select>`s: Цвят `(R)`,
  Модел `(D.2)`/`(D.3)`, Вид МПС `(D.5)`, Предназначение `(Y.3)`, Гориво
  `(P.3)` (`OPTION_FIELDS` in the tool; Марка is an input and Брой места a
  numeric one, so those stay value fields) - takes the learned answer as the
  option the employee chose; that is the value the form gets. Any other field
  takes it as a correction of what OCR read - it replaces a wrong value and
  resolves a conflict (`(learned)` in the `.txt`).
- **Repeats vote**: each answer is counted (`values`, `seen`); if employees
  ever disagree, the majority value is the one applied.
- An answer for a cell where OCR read no text at all has no key and is only
  counted (`no OCR text to key on`).

```
--answers FILE   the employees' filled values to learn from
--learned FILE   the learned table (default <output>/learned.json)
```

The table is read before the read and rewritten after learning. On the 46
pictures, a sample answers file of 5 pictures / 10 answers taught 10 entries;
the next read resolved with them (29 cells, all marked `(learned)`):
`(Y.2)` `20'5090909480316363` -> `2025090909480316363`, `(E)`
`WVWZZZ9XZ4Y132322` -> `WVWZZZ9NZ4Y132322`, `(P.5)` `BBV524557` ->
`BBY524557`, the `(D.2)`/`(D.3)` model readings, the dropdowns `(Y.3)`
(`OLCU NAKLI • HUSUSI` / `YOLCU NAKLI • HUSUSI` -> `Лични нужди`, 16 cells),
`(R)` `BEYAZ (Mineral)` -> `Бял` (2 cells) and `(D.5)` `OTOMOBİL (AC
Steyşın)` -> `Лек автомобил до 120 Kw` (3 cells, one a near match of a
garbled key). The sample answers are in `taloni/left-answers.sample.json`.

## Trying to improve the OCR itself

`tools/scanleft.cjs` can hand the engine a prepared picture instead of the
panel's own bytes (the engine's own limit is `MaxImageDimension = 10000`, and a
page under 2000 px per long side is doubled by `Read-Frame`, so a ~380x540 panel
is normally read at 760x1080):

```
--passes 1|2     two passes (default): the panel's own bytes + the prepared copy
--scale N        upscale the prepared panel N times (default 5)
--gray/--no-gray grayscale + levels stretch (2 %..98 % luminance) (default on)
--png            PNG bytes instead of JPEG
--mode cells     crop each mapped cell and read it as its own picture
--cell-scale N   the crop upscale in cells mode (default 4)
```

The single-pass runs behind the choice of the prepared copy, over the 46
panels, counted as OCR values read and typed values (of 690 field instances):

| Run | Read | Typed | Time |
| --- | --- | --- | --- |
| plain panel (baseline) | 515 | 468 | 9 s |
| `--passes 1 --scale 2` | 537 | 478 | 15 s |
| `--passes 1 --scale 3` (engine doubles -> 6x) | 556 | 489 | - |
| `--passes 1 --scale 4` | 537 | 471 | 17 s |
| `--passes 1 --scale 4 --no-gray` | 546 | 478 | 17 s |
| `--passes 1 --scale 5` | 551 | **492** | 22 s |
| `--passes 1 --scale 6` | 548 | 484 | 28 s |
| `--passes 1 --scale 6 --png` | 555 | 485 | 72 s |
| `--mode cells --cell-scale 2` | 523 | 466 | 40 s |
| `--mode cells --cell-scale 3` | 553 | 474 | 44 s |
| `--mode cells --cell-scale 4` | 551 | 469 | 49 s |

What the numbers said:

- **Upscale + levels helps, modestly**: 3x-5x with the grayscale stretch adds
  ~25-40 OCR values and ~20-25 typed values. Whole-panel reading beats per-cell
  crops and is 2-3x faster; PNG (lossless) brings nothing and is slowest.
- **No setting dominates**. The plain read is better on the date `(B)` and the
  VIN `(E)`; the upscale is better on `(P.2)`, `(Y.3)`, `(D.2)`, `(D.3)`, `(R)`
  (it reads `PEUGEOT`, `GRİ (GÜMÜŞ)` correctly, but can turn a slash in a date
  into `1`: `25/1212003`).
- **Two passes** (the default now) therefore run both and keep the readings
  where they agree; where they disagree both are kept as a conflict.

## The improved read: the outcome

The default run (two passes: plain + scale 5 gray, the shape cleaning, the
free-text debris trim and the translations), 46 panels, 690 field instances:

- **586 cells got an OCR value** (was 515 with the plain read);
- **408 typed automatically**: 315 where both passes agree, 93 where only one
  pass found a typed value (59 scaled, 34 plain);
- **98 conflicts**: the two passes read different typed values - nothing is
  typed, both are shown (`?? plain | scaled`) for the worker;
- **184 empty** (nothing of the field's shape was read).

(Those are the numbers before any learned table; with the sample answers
learned - see the section above - the same run becomes 423 typed / 84
conflicts, 29 cells using a learned answer. `typed` counts what the form gets:
a value field's shape-cleaned value or a dropdown's option.)

| Field | Read | Typed | Conflict | Field | Read | Typed | Conflict |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `(A) PLAKA` | 41 | 36 | 3 | `(E) ŞASE NO` | 41 | 32 | 5 |
| `(B) İLK TESCİL TARİHİ` | 41 | 29 | 0 | `(S.1) KOLTUK SAYISI` | 40 | 31 | 0 |
| `(Y.2) TESCİL SIRA NO` | 38 | 17 | 14 | `(P.1) SİLİNDİR HACMİ` | 38 | 29 | 0 |
| `(D.1) MARKASI` | 38 | 33 | 1 | `(P.2) MOTOR GÜCÜ` | 41 | 34 | 0 |
| `(D.2) TİPİ` | 40 | 21 | 12 | `(P.3) YAKIT CİNSİ` | 34 | 29 | 1 |
| `(D.3) TİCARİ ADI` | 30 | 16 | 12 | `(Y.3) KULLANIM AMACI` | 36 | 18 | 13 |
| `(D.5) CİNSİ` | 44 | 18 | 21 | `(R) RENGİ` | 39 | 31 | 5 |
| `(P.5) MOTOR NO` | 45 | 34 | 11 | | | | |

The shaped fields are steady: `(B)`, `(S.1)`, `(P.1)` and `(P.2)` have **no
conflicts** (both passes that read them read the same number); the conflicts
sit mostly in the free-text cells (their garbled readings differ pass to pass,
e.g. `(D.5)` `KAMYONET (B Van) | KAMYONET (BB Van)`), where the two readings
let the worker pick. Still open: faded photos (values barely legible at all)
and the Bulgarian option lists for the Purpose/Fuel translations.

## Running the test over the folder

```
npx electron tools/scanleft.cjs taloni/left taloni/left-text
```

- `left-text/<name>.txt` - one file per picture: the 15 mapped cells in reading
  order (cell, printed label, Bulgarian input, OCR value -> typed value), then
  what OCR read in each of those cells (label line and value together) so the
  reading can be checked against the picture. `(plain)` / `(scaled)` marks a
  value only that pass found; `?? a | b` is a conflict (plain | scaled).
- `left-text/report.md` - per picture: rules on grid, dividers, how many of
  the 15 fields got an OCR value, a typed value and a conflict; then how often
  each field got read / typed / conflicted across the folder.
- `left-text/plans.json` - the grid, the dividers, every field's label, OCR
  value, typed value, translation, state (`agree` / `plain` / `scaled` /
  `conflict` / `empty`) and every cell's raw OCR lines.

## Reading of the old plain run, for comparison

All 46: rules 13/13, dividers 11/11. Fields read / typed (of 46 pictures):

| Field | Read | Typed | Field | Read | Typed |
| --- | --- | --- | --- | --- | --- |
| `(A) PLAKA` | 40 | 34 | `(E) ŞASE NO` | 39 | 34 |
| `(B) İLK TESCİL TARİHİ` | 37 | 29 | `(S.1) KOLTUK SAYISI` | 38 | 28 |
| `(Y.2) TESCİL SIRA NO` | 32 | 30 | `(P.1) SİLİNDİR HACMİ` | 30 | 26 |
| `(D.1) MARKASI` | 35 | 35 | `(P.2) MOTOR GÜCÜ` | 31 | 27 |
| `(D.2) TİPİ` | 30 | 30 | `(P.3) YAKIT CİNSİ` | 29 | 25 |
| `(D.3) TİCARİ ADI` | 26 | 26 | `(Y.3) KULLANIM AMACI` | 32 | 28 |
| `(D.5) CİNSİ` | 41 | 41 | `(R) RENGİ` | 35 | 35 |
| `(P.5) MOTOR NO` | 40 | 40 | | | |

Totals: **515 of 690 cells got an OCR value, 468 a typed value**. Before the
shape cleaning only 131 of the 247 shape-checked values passed their shape
(plate/date/serial/VIN/seats/cc/kW); the typed count of those fields went
from 131 to 208 (e.g. `(E)` 16 -> 34, `(S.1)` 16 -> 28, `(P.2)` 13 -> 27,
`(B)` 15 -> 29, `(P.1)` 17 -> 26).

What the misses are, from the text files:

- **Faded / smeared photos**: on some pictures the engine reads only the labels
  and none of the values (one page scored 2/15, another 4/15) - the values are
  barely legible to the eye too.
- **OCR letter errors**: `SO` for the type `SD`, `G V` for `79`, `WOLOAH` for
  the VIN, `OTOMOBİL (AC Steyşın)` for `OTOMOBİL (ÇOK AMAÇLI)`.
- **A label the engine mangles into the value** stays visible in the value
  (e.g. `(P.I)S K 1461`); the raw cell line in the text file shows why.
- A value that runs on beside a short label (`(D.5) CİNSİ OTOMOBİL ...`) is
  read correctly.

## The right panel's rows (the owner)

The right (owner) panel's **first four field rows** are closed by four
horizontal rules printed in a fixed pattern (`tools/scanrows.cjs`): rows 1-3 are
the same height and the address row below them (two lines of print) is twice as
tall, so the rules sit at `r1`, `r1 + s`, `r1 + 2s`, `r1 + 4s` (s is about 38 px
on these panels). Nothing is cut vertically: every row is read across the whole
panel.

| Row | Printed label | Mapped to | Form key |
| --- | --- | --- | --- |
| 1 | `(Y.4) T.C. KİMLİK NO / VERGİ NO` | *skipped* | - |
| 2 | `(C.1.1) SOYADI / TİCARİ UNVANI` | Family name (part of Име) | - |
| 3 | `(C.1.2) ADI` | First name (part of Име) | - |
| 4 | `(C.1.3) ADRESİ` | Адрес | `OwnerAddress` |
| 3 + 2 | `(C.1.2) ADI` + `(C.1.1) SOYADI` | Име (first name, then family name) | `OwnerName` |

`tools/scanright.cjs` (test bench, the same OCR engine and two-pass merge as
`tools/scanleft.cjs`) reads them:

1. **Grid.** The four rules are found on the panel's own pixels (the rule/step
   fit of `tools/scanrows.cjs`) and the OCR words are placed into the rows by
   their rectangles: a word's centre falls between two rule centres
   (`[0, r1, r2, r3, r4]`); a word below the fourth rule is not one of the four
   rows and is dropped.
2. **The label goes.** The label is printed in the **left column** of its row
   (its words end under about a quarter of the panel's width); the name rows'
   values are printed to the right of it and the address starts on the lines
   below its label.
   - Rows 2 and 3 (names): every word whose middle is in the left quarter is
     the label - even when OCR garbled or merged its words (`IC.1.2)AD1`,
     `«;.1.2' ADI`, `IC.ı.2p ADI`) - and the rest is the value.
   - Row 4 (address): the label is the top line of the row in the left quarter;
     the lines up to the last one carrying a label word are dropped and the
     lines below are the address. If no label word was read at all, the whole
     row is taken as the value - the reader does not guess.
   - A word counts as a label word when it matches one of the printed label's
     words (the left panel's match: Turkish letters folded, edit distance, a
     cut-short prefix; the code `(C.1.2)` reads `C12`, so `«;.1.2'` matches).
3. **The value's lines.** The value's words are read as printed lines - words
   whose middles are within half the median word height belong to the same line
   - so a tall OCR box (`İÇ` is 34 px where the rest is 22) does not swallow
   the line under it and drag the address' second line into the first.
4. **What is typed.** Names and the address are typed as read; a token with no
   letter (a slash, a bullet) is dropped and an address loses a lone lowercase
   letter (the printed `/` read as `ı`); `MAH.`, `NO:`, `701/6` and
   `FIRAT(160)` stay.
5. **Two passes, merged per row** (as on the left): both agree -> typed; one
   pass -> typed, tagged `(plain)` / `(scaled)`; different -> a **conflict**
   (`?? plain | scaled`), nothing typed. **Име** is only typed when both names
   were read: a part in conflict makes the whole name a conflict (both combined
   readings shown), and a missing part says which name is missing
   (`(not filled: first name missing)`).

### Running the right panel's read

```
npx electron tools/scanright.cjs taloni/right taloni/right-text
```

- `right-text/<name>.txt` - one file per picture: the skipped row 1 and the
  mapped fields (row 2, row 3, row 4, then the combined Име) with the printed
  label, the Bulgarian input, the OCR value -> typed value; then what OCR read
  in each of the first four rows (label line and value together).
- `right-text/report.md` - per picture: rules on the pattern, how many of the 4
  mapped fields got an OCR value, a typed value and a conflict; then how often
  each field got read / typed / conflicted across the folder.
- `right-text/plans.json` - the grid, every field's label, OCR value, typed
  value and state, the skipped row 1 and the raw OCR lines of the four rows.

### The dry run over the 46 panels (two passes, 43 s)

All 46: rules 4/4. Fields read / typed / conflict (of 46 pictures):

| Field | Read | Typed | Conflict |
| --- | --- | --- | --- |
| `(C.1.1) SOYADI / TİCARİ UNVANI` | 35 | 28 | 6 |
| `(C.1.2) ADI` | 28 | 24 | 4 |
| `(C.1.3) ADRESİ` | 45 | 1 | 44 |
| `(C.1.2) + (C.1.1) ADI + SOYADI` | 38 | 21 | 9 |

- **The names come out cleanly**: `ORHAN AVCI`, `HAYRİYE KAHVECİ`,
  `ZEKİR DÖNMEZ`, `BAHADIR ÇOKBASKIN`, `SEZİN AYDIN` - the Име is the first
  name followed by the family name. Where OCR read no name at all (the faded
  photos: 12 family names and 18 first names stayed empty) the Име is left for
  the worker and says which name is missing; a name the two passes read
  differently (`HUSEYİN GÜNEY | HÜSEYİN GÜNEY`, `AKET LU | PAKETOGLU`) is a
  conflict showing both readings.
- **The address is nearly always a conflict** (44/46): both passes do read it
  (45 of 46), but each misses or misreads a different word or letter
  (`GOLCUKLER MAH 701/6 SK NO 28 ... | GÖLCÜKLER MAH. 701/6 SK. No: 28 ...`),
  so both readings are shown for the worker; one picture had the two passes
  agree and one no address at all.
- **Row 1** (the identity / tax number) is read into the text file but skipped:
  it is mapped to no field.

## In the client

- `src/scanPanels.js` holds the left and right panel readers: rule/divider
  detection on the panel pixels, word placement by rectangles, label dropping,
  the shape cleaners and translations, the single-pass reads and the learned
  table. `src/scanSplit.js` `panelCrops` produces the clean panels the readers
  were tuned on (outer blue border cut with margin -3, whole spine band dropped);
  `PrepareScanPicture` in `src/main.js` runs it on the straightened crop.
- Each panel is handed to the OCR engine in **one pass**: greyscale with the
  levels stretched, upscaled 5x, JPEG 95 - all in memory. The word rectangles
  are mapped back through `engineScale` (5x of a ~380x540 panel is over the
  engine's 2000 px doubling threshold, so the engine reads it as it is).
- The QR code chooses the way up when it can be read. When it cannot, the engine
  reads the left panel both ways up (one 5x pass each, one child process) and
  the read that finds the certificate's printed words wins; that page is kept,
  so the chosen left panel is not read a second time.
- `scanRecord(pages, { panel })` in `src/scans.js` maps the panel fields onto
  the form's keys: only a value the field's shape (or a learned answer) settled
  is typed; `(D.2)` TİPİ is used as the model when it has 3+ characters, else
  `(D.3)` TİCARİ ADI; the other reading stays in the hint rows. Every mapped
  field can carry diagnostic information internally. No OCR list appears on
  the portal and the client disables the raw OCR text export.
- **Learning**: only confirmed dropdown translations, as described above.
- **Grid confidence**: three real or recovered rules on the left and two on
  the right suffice when the fitted positions are complete. An empty cell is
  not an error. Invalid calendar dates are withheld.
- A side whose grid was not found, a single-page document (no spine) and PDFs /
  TIFFs keep the old label mapping in `scanRecord` (`legacyScanRecord`).

Still to do: the full Bulgarian option lists for Purpose/Fuel/Colour/Vehicle
kind (the learned table collects them as employees submit them); mapping the
body type (`Купе`) out of `(D.5) CİNSİ`.
