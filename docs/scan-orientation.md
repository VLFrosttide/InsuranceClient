# Scan orientation and crop (photos of certificates)

Walk-in scans arrive as photographs of the registration certificate: sideways,
upside down and turned by up to ~20°, with the page filling only part of the
picture. The OCR engine in `src/scans.js` only fixes the quarter turn a phone
stores in EXIF, and these photos carry no EXIF (they come from printer scans /
Viber and are stored with the pixels already turned), so the text is read
slanted or upside down. This step straightens and crops the picture before the
OCR engine sees it, and gives every scan the same upright, landscape shape.

## The workflow

All on pixels, in `src/scanOrient.js` (no Electron import, so plain Node tests
drive it):

1. **Blue outline.** The certificate is printed inside a thick blue outline -
   always the thickest blue line and about the same size. A blue mask on a
   half-size copy of the picture, a 2 px dilation (a blurred outline breaks
   into pieces the dilation joins again), connected components, and only a
   component that is long (≥ 25 % of the picture's shorter side), thick (≥ 8 px)
   and heavy (≥ 5 000 px) is the outline. Blue pen ink (stamps, signatures) is
   small and thin and loses by the same rule. The outline is not optional: a
   picture with no outline is handed back untouched.
2. **Outline angle.** The smallest box around the outline's pixels gives the
   angle it sits at and its long side. The certificate is always wider than
   tall, so that side must end up horizontal; the angle is then refined from
   the boundary pixels of the outline's four edges (the smallest box can sit a
   degree or two off when a corner is smudged). This works at any angle, not
   only a slight tilt.
3. **Way up and tilt (two measurements, cross-checked).** The QR code is
   printed in the page's bottom right corner; reading it with jsQR gives the
   code's own top-left -> top-right vector, the page's x axis, which says
   which quarter turn and which way up the page is. jsQR's corners can sit a
   few pixels out on a blurred or smeared code, which is 1-3° of tilt at the
   code's size, so the QR is not trusted for the tilt: the tilt is the
   outline's fitted angle from step 2, which is good to a fraction of a degree.
   The two are checked against each other: a QR that disagrees with the
   outline's angle by more than 10° (a half turn apart counts as agreement) is
   not trusted; the difference (`qrTilt`) and how many of the outline's edges
   carried the fit (`outlineEdges`) are reported. Only when no outline edge
   could be fitted does the QR's own angle stand. Without a decode at all, the
   dense dark block the QR sits in chooses the way up (it sits at the right end
   of the upright page and the left end of an upside-down one).
4. **Crop.** The outline's outer box, turned upright, is the picture kept - one
   resample through the rotation, so the text is interpolated once. `--trim`
   drops the blue border instead of keeping it.

## Running the prototype over a folder

```
npx electron tools/scanfix.cjs taloni taloni/fixed [--trim]
```

Uses the same decode/encode path the app will use (`nativeImage`), writes
`<name>_fixed.jpg`, a table to stdout and to `<output>/report.md` (with the
full plans in `plans.json`), and checks every output:

- `land` - the crop is wider than tall (the page always is),
- `asp` - aspect within 1.30-1.65 (the certificate is about 1.46 : 1),
- `dir` - the QR landed bottom right (or the OCR vote chose the way up),
- `qt` - the QR's own tilt and the outline's angle agree within 5°,
- `re` - re-reading the output needs no turn, no tilt over 1° and no crop of its own,
- `ocr` - how many of the certificate's printed words the Windows OCR engine
  (the same engine `src/scans.js` uses) finds in the output.

## Results on 33 photographs (`taloni/`)

All 33 produced a crop that passes every check:

| | |
| --- | --- |
| way up found by | jsQR 10, QR dark block 19, OCR vote 4 |
| sizes | 815-827 x 564-574 px |
| aspect | 1.426 - 1.461 |
| tilt straightened | -14.4° to +19.1° |
| residual tilt of the output (outline edges) | at most 0.07° |

- A few pages have no readable QR code: some certificates carry no code at all
  (the "BELGE Seri" cell is empty where it would be), others have one that is
  too small and blurred for jsQR and too faint for the block test. These fall
  back to the QR's dark block, and when even that is not there the OCR engine
  votes between the two orientations: it reads the page's printed labels
  upright and only gibberish upside down (0 words found vs 1-27). In this set
  all four such pages came out upside down from the outline alone and the vote
  turned each of them over.
- The QR's own tilt was up to 2.6° off on two blurred/smeared codes (which
  left those pages askew and their crops oversized, 849x605 and 833x578). The
  outline's fitted edges give the tilt now and the QR only the way up, so those
  two come out square at 827x570 and 823x564; the disagreement is kept as
  `qrTilt` (2.59° and 1.17° here - the worst two of the set).
- The outline's blue is pale or worn at some corners after a JPEG round trip,
  so the re-read of a fixed picture can "crop" a sliver off it; the stability
  check looks for no turn, no tilt over 1°, and at least 90 % of the picture
  kept, not an exact size match.

## Splitting the page into its two panels

The certificate prints two panels side by side - the vehicle's data on the
left, the owner / notary / document number on the right - with a thick blue
spine bar between them. `src/scanSplit.js` finds that spine on the upright
crop, by the same blue rule the outline uses:

1. **Find the spine.** Only the central window of the page is searched
   (x 25-75 %, y 12-88 %), so the outer blue border never counts. Every
   column's blue coverage over the interior height is counted; a column
   belongs to the band from 20 % coverage up, and internal gaps up to 12 px are
   bridged (a bright fold stripe can fade a few columns inside the spine). The
   peak column must span at least 80 % of the rows, the band at least 8 px and
   at most 12 % of the page's width.
2. **Split at the spine's centre.** `splitScan(image)` returns `{ ok, cut,
   spine, left, right }`: the left panel is columns `[0, cut)`, the right
   panel `[cut, width)`, so the halves cover the page exactly and each keeps
   its side of the divider band. The cut is the centre of the band, not the
   geometric middle of the page.
3. **No spine, no split.** A picture with no middle spine is a single-page
   document: `{ ok: false, reason }` and no halves are made. There is no
   fallback to cutting the page in half. Single-page documents keep being read
   as one page, as before (handling them specially is left for later).

On the 33 fixed pages (`tools/scansplit.cjs` output) the spine is 22-30 px
wide and its centre sits up to 8 px (0.98 % of the width) from the page's
pixel middle; the cut is always inside the divider band.
`test/client/scanSplit.test.cjs` covers the band, the fold stripe, the
no-spine case and the rejected bands on synthetic pages.

## In the client

- `src/main.js` holds `PrepareScanPicture(file)`: it decodes the picture with
  `nativeImage`, runs `analyzeScan` + `orientScan` and encodes the crop with
  `nativeImage.toJPEG(92)` **in memory**. After the final orientation decision
  the viewer gets the whole trimmed colour certificate, spine included. If trim
  cuts too much, it gets the upright crop. The viewer uses a temporary file
  cleaned on close or the next startup. OCR panel bytes stay in memory.
- Electron's `nativeImage` only opens PNG and JPEG. `src/scanImage.js` reads the
  picture's magic number; a BMP, TIFF or other picture the native decoder does
  not open is first converted losslessly to PNG in memory through the Windows
  imaging stack (`System.Drawing`/GDI+), then decoded with `nativeImage`. The
  same normalisation is applied to the scanner's output before it is moved into
  the scans folder, so a scanner-saved BMP lands as `kiosk-*.png`. A scan that
  still cannot be decoded is logged and read by the old full-page route, and a
  visible warning travels with it to the worker (the dashboard, the in-app form
  and the Bulins page) and to the kiosk error screen - never just a silent log.
- `PrepareScanPicture` cuts the upright crop into its two clean panels with
  `panelCrops(fixed)` (`src/scanSplit.js`): the outer blue border is measured
  and cut (margin -3) and the **whole** spine band is dropped - the panels the
  grid finder and the field readers (`src/scanPanels.js`, see `scan-fields.md`)
  were tuned on. Each panel is read in one 5x greyscale pass; the words are
  placed into the printed grids by their rectangles.
- The word rectangles come back in the scaled picture: `engineScale` in
  `src/scanPanels.js` matches what the PowerShell `Read-Frame` does (a page under
  2000 px per long side is doubled, one over `MaxImageDimension` is scaled down),
  so a 5x panel (~1900x2700) is read at 5x its own pixels.
- When the QR cannot be read (or the QR check fails), `PrepareScanPicture` lets
  the OCR engine decide the way up on the left panel: the same 5x pass is made
  for both orientations in one child process and the one that finds the
  certificate's printed words (`scanWordHits`, the same vocabulary as the vote
  in `tools/scanfix.cjs`) wins; that page is kept and not read again. A picture
  with no spine (a single-page document) keeps the whole-page read and the old
  label mapping.
- `ScanWatcher` (`src/scans.js`) takes an injected `prepare` hook: it hands the
  prepared panels to `recognize(file, prepared)`, and uses the pages the prepare
  hook read when it made them itself (`prepared.pages`). A `prepare` that throws
  or returns null leaves the scan read as it always was; main logs the
  straightening and the panel grids to `logs/scans.log`.
- PDFs are skipped: they are flatbed scans and copies, already upright. A
  single-frame TIFF is normalised like a BMP; a multi-page TIFF is left to the
  OCR reader (all frames) with a visible warning that it was not straightened.
- The QR payload (`qrText` in the plan, e.g. `HE826925-59AJB847-50170510830`)
  is `certificateSerial-plate-registrationNumber`. Its middle segment is the
  plate the certificate was printed with, so it is the value the scan gives the
  form. When the OCR read a different plate, the QR plate wins, `CarNumber`
  stays marked suspicious (outlined in orange in the form and the kiosk
  wizard) and a `plate-mismatch` warning (with both plates) travels with the
  scan. That warning does not stop the kiosk: the customer can check the
  orange-outlined plate card and continue. Other scan warnings (image decode,
  preprocess, multi-page) still stop the kiosk for an employee. A matching
  plate changes nothing and raises no warning. The kiosk error screen prints
  the actual warning/error text (with its code), not only the generic "ask an
  employee" hint, so the exact reason is visible without a log.

## Reading the panels

The fields each panel gives the form - which row and cell of the left (vehicle)
panel fills which Bulgarian input - and the cell-by-cell reader
(`tools/scanleft.cjs`) are recorded in `docs/scan-fields.md`.
