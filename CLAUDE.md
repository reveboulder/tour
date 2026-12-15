# REVE Office (reveboulder/tour)

Single-page leasing office app for REVE Boulder (served by GitHub Pages from
`main`): `index.html` (the page markup), `app.js` (the app code, one classic
script loaded at the end of the page) and `app.css` (all styles), plus
`blueprints.js` and `editors.js` (Admin › Blueprints and the Documents
editors, loaded on first use by `loadFeature()` with `?v=APP_VERSION`; list
any new such file in `sw.js` too), `suggestions.js`, `sw.js` (offline
support) and the static `documents/`, `floorplans/`, `MEDIA_Floorplans/` and
`stickers/` folders.

- Never commit confidential files, resident or prospect data, or uploaded reports.
  User files stay out of the repo.
- Deploy: work on a branch, open a PR to `main`, merge; Pages redeploys.
- Every deploy is a new version: bump `APP_VERSION` in `app.js` (1.N, one
  higher than the last), and the `?v=1.N` on the `app.js` and `app.css` links
  in `index.html`, and add a matching entry at the top of `versions.json`
  (`v`, `date`, `title`, `notes` — short, plain summaries; `notes` is a list
  of strings, one per point, or the version history shows nothing; no
  resident, prospect or report details). The app's top banner shows this history.
  Also set `CACHE` in `sw.js` to `reve-office-<version>` so devices pick up
  the new files (the offline copies of the old version are cleared).
- Tests: `node --test tests/suggestions.test.js` (unit),
  `node tests/e2e/suggestions.e2e.js`, `node tests/e2e/app.e2e.js`
  (Playwright: Agent Login, Home, navigation, Tour unit setup, Prospects,
  search, access, phone views) and `node tests/e2e/reports.e2e.js` (the
  downloads: MMR with and without a template, Commissions, PCard, the Deposit
  Accounting email; and Residents and Prospects saving between two devices). See the header
  of each file (reports.e2e.js needs the `xlsx` package, or LIB_DIR pointing at
  a node_modules with it). Run all four before every deploy.

## Suggested improvements (do this at the start of every session)

The app's Help › Suggest Improvements section copies the user's ideas for
future updates to Google Drive as a plain-text file:
`REVE Office/Suggested improvements.md`.

1. Read that file with the Google Drive connector (search for the file name
   "Suggested improvements.md"). If the connector or the file isn't available,
   say so and carry on with the session.
2. List the suggestions for the user.
3. Always ask before writing anything for them, every session: before changing
   code for any of them, and before changing that file. Never act on them
   without the user's go-ahead in that session.
4. Once a suggestion is built and deployed, add its id (the `(s...)` in the
   file) to `SUGG_BUILT` in `app.js`: the app then removes it from the
   Help › Suggest Improvements list and rewrites the Drive copy without it.
   Ideas the user wants saved for later go in `SUGG_SEEDS` (added once per
   device). Don't edit the Drive file directly; the app overwrites it.

## How-to requests (Quick Guides) — also at the start of every session

Agents describe guides they want with "+ Add a Quick Guide" (Admin › INFO ›
Services, each service card, Help › How-To). The app shares the list and
copies it to Google Drive as `REVE Office/How-to requests.md`
(`- [ ] date (h...) [service] by agent: text`).

1. Read that file with the Google Drive connector (search for "How-to
   requests.md"). If it isn't available, say so and carry on.
2. List the requests for the user and propose a guide for each (title,
   category, steps; for a service, a `service` list of its websites and names
   so it shows on that service's card). Ask before adding them — every session.
3. Add approved guides to `HOWTO_BUILTIN_GUIDES` in `app.js` (with `rev`), then
   add each request's id (the `(h...)`) to `HOWTO_REQ_BUILT`: the app removes
   it from Help › How-To › Saved for later and rewrites the Drive file. Don't
   edit the Drive file directly.
