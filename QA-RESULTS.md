# PrintKiosk R7 — Local QA record

Date: 16 December 2026

## Checks completed in this workspace

| Area | Result | Method |
|---|---|---|
| JavaScript syntax | PASS | `node --check` on every file under `js/` |
| Local HTML assets | PASS | Parsed all root HTML pages and verified local script, stylesheet and image paths |
| Duplicate HTML IDs | PASS | Parsed all root HTML pages and checked ID uniqueness |
| QR creation | PASS | Generated SVGs using the bundled QR engine for pairing, printer and tracking URL shapes, rasterised them, then decoded all three with OpenCV |
| Device role detection | PASS | Unit checks for Android phone, Android desktop-mode, iPad desktop-mode, Windows touch laptop and manual laptop override |
| Service worker references | PASS | Checked that R7 stylesheet, role detector, theme controller and QR engine are precached |
| Google auth code | STATIC CHECK ONLY | Checked OAuth call path, callback/error preservation and removed duplicate browser redirect; no Google OAuth client credentials are available in this workspace |
| Settings and login UI | STATIC CHECK ONLY | Reviewed markup, handlers and stylesheet references; no authenticated live browser session was available |

## QR payload decode checks

- Staff pairing shape: `approve.html?session=<uuid>#code=<challenge>` — decoded successfully.
- Customer printer shape: `customer.html?printer=<uuid>` — decoded successfully.
- Private tracking shape: `customer.html?track=<token>` — decoded successfully.

The QR decode check validates the bundled QR encoder and the URL payloads. It does **not** prove that a live pairing session is stored or approved in the user's Supabase project.

## Not tested / still requires owner-side integration

- Google OAuth: the Google Web Client ID/Secret must be created and configured in Google Cloud and enabled in Supabase. See `GOOGLE-OAUTH-SETUP.md`.
- Pairing RPCs: the uploaded source ZIP does not define the existing database pairing RPCs. `begin_printkiosk_laptop_pairing` and the status/approval RPCs must exist with compatible arguments, grants and RLS/security rules in the live Supabase project.
- Physical laptop: no real Windows shop laptop or attached printer was available for a full approval / connector / print test.
- Browser visual QA: Chromium headless did not complete a screenshot within this workspace's runtime limit. No claim is made that every screen has been visually approved in a real browser.
- Daraja: no Sandbox STK push or callback was run.

Do not treat this build as production certified until those live integration tests pass.
