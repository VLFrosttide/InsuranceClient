# Insurance

Electron desktop client for the insurance agency: worker login, the daily
dashboard (insurances, cash, brokers, emails, broker notifications,
reconciliation), the walk-in policy form, the admin tools, and the desktop
helpers for scanning, printing and the Bulins portal.

The UI is Bulgarian with an English translation layer, and every page talks to
the `InsuranceServer` API (`https://bulsig.online`).

## Requirements

- Node.js 20 or newer and npm (the test suite is run under Node 24).
- Windows. The app targets Windows: desktop scanning uses the Windows OCR
  engine, PDF printing goes through the shell, and the installer is an NSIS
  package.
- For the server-side tests, a checkout of the API repository at
  `../InsuranceServer` (next to this repository). Point `INSURANCE_SERVER_DIR`
  at it if it lives elsewhere.

## Layout

| Path | Contents |
| --- | --- |
| `src/` | Main-process code: the Electron entry point, configuration, the outbox, the Bulins browser view, scans/OCR, PDF field reading and the Desktop PDF watcher. |
| `renderer/` | Renderer process: `LoginPage/`, `WorkPage/` (dashboard), `AddInsurance/` (walk-in form), `AdminInsurance/`, plus the shared classic scripts (`common.js`, `dateField.js`, `diag.js`, `presence.js`, …) and the styles. |
| `test/` | Node test suite (no test framework). `test/client/` covers the renderer and main-process modules, `test/server/` loads the real `InsuranceServer` files, and the OCR test generates its sample image at runtime (no customer documents are stored). |
| `tools/` | One-off engineering scripts: the WebSocket prober/diagnostic, the PC 403 diagnostic and the scan orientation/crop runner (`scanfix.cjs`). |
| `docs/` | Engineering notes: the Bulins flow (`bulins-flow.md`), the autonomous kiosk (`autonomous-mode.md`), the scan orientation and crop workflow (`scan-orientation.md`), the certificate's panel fields and how they are read (`scan-fields.md`), the office-blanc borrowing exception (`blanc-borrowers.md`), the blancs loaded in the kiosk's printer and how the kiosk's form numbers them (`blanc-stack.md`), form drafts and attachment windows (`form-drafts-and-viewers.md`), mail cards, Gmail quota, annulment workflow, resizable table columns (`table-column-widths.md`), and how the client diagnoses intermittent 403s. |
| `Icons/` | Application icon used by the installer (`frosttide23.ico`). |
| `dist/` | Build output of `electron-builder` (not committed). |

Nothing here touches the database directly: the schema, the repair scripts and
the one-off upgrades live in the `InsuranceServer` repository (`db/setup.js` and
the scripts next to it).

## Commands

```bash
npm install          # install dependencies
npm start            # run the app with Electron
npm test             # run the whole Node test suite
npm run pack         # build an unpacked app into dist/ (no installer)
npm run dist         # build the NSIS installer and publish the release
npm run release      # same as dist
```

The client never reads `.env`. The only secret used while building is
`GH_TOKEN`, which `electron-builder` reads from the shell when publishing. Keep
it **outside this repository folder** (for example
`%USERPROFILE%\.insurance-secrets\client.env`) and load it only for
`npm run dist`:

```powershell
$env:GH_TOKEN = (Get-Content "$env:USERPROFILE\.insurance-secrets\client.env" |
  Where-Object { $_ -match '^GH_TOKEN=' } | Select-Object -First 1).Split('=', 2)[1]
npm run dist
```

Do not leave a real `.env` in the project folder: it is ignored by git, but
anyone who copies the folder (ZIP, backup, remote desktop) gets it.

`npm start` runs an unpackaged build, so it uses its own profile
(`%APPDATA%\Insurance (dev)`) and can run next to the installed app without the
two fighting over the same Chromium cache, outbox and diagnostic files. Set
`INSURANCE_USER_DATA_DIR` to point a run at another profile. Only one copy of a
build runs at a time: launching it again brings the open window to the front.

## Tests

The suite is plain Node — each file is a script that prints `PASS`/`FAIL` lines
and exits non-zero on failure, so no framework is involved. `npm test` runs all
of them in sequence (client, then server) and stops at the first failure; the
runner accepts filters:

```bash
npm test                           # everything
node test/run-all.cjs broker       # only paths containing "broker"
node test/run-all.cjs server       # only test/server
node test/client/dateField.test.cjs   # a single file
```

- `test/client/` tests the code the app actually runs (renderer scripts are
  loaded into a `vm` with a minimal DOM, main-process modules are imported
  directly).
- `test/server/` loads the real files from the sibling `InsuranceServer`
  checkout (`test/serverPath.cjs`) inside a `vm` with stubbed requires and an
  in-memory fake MySQL, so the assertions are about the queries that really run
  in production.
- The tests are self-contained: no sample business documents are kept in the
  repository. Excel reading/writing is covered by round-tripping a generated
  workbook (`insuranceExport.test.cjs`), and the daily-report layout is
  reproduced in memory (`reconcile.test.cjs`).
