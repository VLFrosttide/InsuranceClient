# Flags (shipped)

Small (w80) country flags for the kiosk landing page and the portal wizard's
country list. Downloaded once from `https://flagcdn.com/w80/<cc>.png`
(public-domain flag artwork) so the app needs no internet for them.

- `renderer/Autonomous/Autonomous.js` and `Autonomous.html` (the kiosk page, a
  local file) load them as `../flags/<cc>.png`.
- The injected wizard (`src/bulinsFields.js`) runs inside the remote Bulins
  page, which cannot read local files: it asks for `flag://w80/<cc>.png`, served
  by the main process from this folder (`ServeFlag` in `src/main.js`).

A country added to `AUTO_COUNTRY_CODES` (`src/bulinsFields.js`) or
`START_COUNTRY_CODES` (`renderer/Autonomous/Autonomous.js`) needs its
`<cc>.png` here; `test/client/autonomousMode.test.cjs` checks that every code
has one.
