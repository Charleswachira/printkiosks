# PrintKiosk GitHub Pages — startup syntax fix

This is a corrected copy of the R7 project, prepared for the GitHub Pages project site at `/printkiosk/`.

## Defects corrected

1. `js/app.js`: the command-palette description `See today's shop activity` used an apostrophe inside a single-quoted JavaScript string. This stopped the entire ES module from parsing and produced `Unexpected identifier 's'`.
2. `js/pair-connect.js`: an HTML error message was assigned using a single-quoted JavaScript string containing literal line breaks. This was another syntax error in the laptop pairing module. It now uses a template literal.
3. The application asset version was advanced to `pk-20261218-r7fix1` so browsers and the service worker request the corrected files rather than reusing the old R7 cache.
4. The startup error display now includes the script filename and line number when the browser supplies them.

## Deploy to GitHub Pages

1. Download and extract this ZIP.
2. Open the repository that publishes `https://charleswachira.github.io/printkiosk/`.
3. Copy **the contents** of the extracted folder into the repository's published root. Do not upload the containing folder as a nested directory.
4. Replace the existing files when GitHub asks. Keep the repository's existing `.git` directory and repository settings untouched.
5. Commit and push the changes. Wait for the GitHub Pages deployment to finish.
6. Open `https://charleswachira.github.io/printkiosk/` and do a hard refresh (`Ctrl + Shift + R`). The new build identifier should cause the updated service-worker cache to be installed.

The archive includes the full corrected R7 website, not only the two changed JavaScript files, to keep the matching HTML, imports, asset paths and cache versions together.

## Checks run in this workspace

- All 14 JavaScript files parsed as ES modules with Node.js module syntax checking.
- All 5 inline HTML scripts parsed successfully.
- The service worker parsed successfully.
- Local script, stylesheet and image references in the root HTML pages resolve to files in this project.
- No old `pk-20261216-r7` build identifier remains.

These checks verify JavaScript parsing and local project consistency. They do not prove live Supabase login, Google OAuth configuration, pairing RPCs or physical printing; those still require the deployed site and account configuration.
