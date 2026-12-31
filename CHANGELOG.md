# Changelog

Notable changes to Fox Sake. Versions follow [semver](https://semver.org). Since 2.0.0 the add-on
and the CLI share one version number.

## 2.0.8 — 2026-12-31

### Fixed

- **No more false "Fox Sake's own files don't match its build" warning.** Mozilla changes the spacing in
  `manifest.json` when it signs an add-on, and Fox Sake took that for tampering in every copy from
  addons.mozilla.org. That file is now compared by its content. All other files are still compared byte for byte.
- Fox Sake's page and the README now name addons.mozilla.org as a place its updates come from.

## 2.0.7 — 2026-12-28

Security fixes from the second December 2026 review.

### Security

- **The CLI no longer runs `web-ext` config files from the folder you start it in (FS-01).** `web-ext` looks
  for files such as `web-ext-config.mjs` in the current folder and runs them, so converting something from a
  folder with a planted file (Downloads, say) could run that file. Fox Sake now turns this off and starts
  `web-ext` in an empty temporary folder. It also no longer checks npm for `web-ext` updates.
- **Websites can't read a converted add-on's ID or check value (FS-02).** Extensions that let websites load `*`,
  `*.json` or `*.js` also exposed the files Fox Sake adds. Those patterns are now replaced with the exact
  files of the original extension, and a conversion that would still expose them is refused. The docs no
  longer call the ID secret: extensions can reveal it themselves, and the check value is the real proof.
- **Other extensions can only message a converted one if its manifest allows it (FS-04).** Firefox ignores
  `externally_connectable.ids` and lets every add-on in. Fox Sake now enforces Chrome's rule for messages and
  connections. Listed extensions are recognized by the exact ID Fox Sake gave them; others are blocked and the
  report names them.
- **Sandboxed pages stay isolated on Firefox before 154 (FS-03).** Older versions ignore the manifest's
  `sandbox` key, so those pages ran with all of the extension's permissions. Fox Sake now shows them in a
  sandboxed frame. If a page can't be isolated, the conversion stops unless you confirm a red warning (command
  line: `--allow-unsandboxed`).
- **Permissions Chrome ignores no longer switch on in Firefox (FS-05).** Things like `webRequestBlocking` in
  Manifest V3 or Firefox-only permissions are left out and listed. Extensions that answer login prompts still get
  `webRequestBlocking`, which Firefox needs, but a shim refuses it for anything else, and the report says it was added.
- **Reports no longer leak parts of the private ID or your folder names (FS-06).** Long values were shortened
  before the ID was hidden, which could leave part of it. The source is now only the file or folder name.
- **A crafted package can't freeze the converter (FS-07).** Two searches got extremely slow on repeated text;
  they now read each part once. The Fox Sake page also has a Cancel button and stops after 5 minutes.
- **The command line can't pick up the wrong package (FS-08).** A store ID or link always means the store, even if a
  file in the current folder has that name (write `./name` for the file). Converted files now have the extension's ID
  in their name, and Fox Sake refuses to install or run one that changed after it was made.
- **`foxsake run` only deletes its own folder (FS-09).** A file with a name like `...xpi` could make it delete other
  things in `out/`. It now unpacks into a new folder each time and checks the location before deleting it.
- **The check before replacing an add-on also reads the old `applications` key (FS-10).** Firefox still accepts an ID
  there, so an older version using it could slip past the downgrade check. Files with no ID or two IDs are refused.
- **Package text can't control your terminal (FS-11).** Names, versions and error messages from a package are printed
  without control characters and text-direction tricks.
- **Archives with two files for the same path are refused (FS-12).** Programs disagree on which one counts, so what was
  checked could differ from what runs. Names that only differ in upper and lower case count as the same.
- **The command line's files are private (FS-13).** `out/` holds the private IDs of your converted extensions. Only
  your account can read it now, existing files included, and its records can't be left half-written.
- Updated the command line's dependencies (`web-ext`, `parse5`, `css-what`, `semver`, `minimatch`). It now needs Node.js
  20.19 or later, and the install steps use `npm ci` (FS-14).
- Builds are identical in every time zone (FS-15).
- Store downloads must carry the Chrome Web Store's own signature, as Chrome requires. A `.crx` file from elsewhere
  is labeled, and unclear signature headers are refused (FS-16).
- The developer test driver only accepts requests addressed to `127.0.0.1` or `localhost` (FS-16).
- The command line asks before starting a Zen app outside the Applications folders (FS-16).
- The Fox Sake page notices when an extension is installed, updated or removed while a conversion is on screen, and
  updates what the Install button says and warns about (FS-16).
- Fox Sake's own pages have a strict content policy: only their own files, and only Google's download servers (FS-16).

## 2.0.6 — 2026-12-05

Security fixes from the December 2026 review of 2.0.5.

### Changed

- The README now describes accurately what the random ID protects against and when a replacement is
  noticed, including the remaining blind spots.
- Every converted extension now gets Fox Sake's small background script (the check described below), even
  if it needs no other patches. An extension with no background of its own gets one that only holds it.

### Security

- **Fox Sake only reuses add-on IDs it created.** Before, any installed add-on with an ID shaped like
  `<chromeId>-<16 hex>@foxsake` was taken as Fox Sake's, so someone who got you to install a file with such
  an ID chose the "secret" ID your next real conversion would install over. Now an ID is only reused if
  Fox Sake recorded it. Otherwise the conversion gets a new ID and installs separately, and the page shows a
  red notice with a separate button (it asks twice) to use that ID anyway. The CLI needs `--adopt-id`.
- **Fox Sake checks its own files.** The build lists the SHA-256 of every file in `integrity.json` and
  prints the `.xpi`'s SHA-256. At startup Fox Sake compares its files with that list and shows a red warning
  and badge if they differ. This only catches careless tampering.
- **The page says where Fox Sake updates come from** (its GitHub releases page), warns never to install a
  Fox Sake `.xpi` someone sends you, and shows this copy's version, install date and build fingerprint.
- **`foxsake doctor`** finds the native helper registration Fox Sake 1.0 left behind and offers to delete it.
- **Reports and CLI output hide the private part of each add-on's ID** (`<chromeId>-…@foxsake`), including
  the after-manifest in the report, so sharing a report no longer gives away the ID. "Save .xpi" is now
  "Save private backup (.xpi)", with a note that the file contains the private ID.
- **Tighter install tokens.** The token that marks an install as Fox Sake's is saved when the conversion
  finishes and armed by the Install click itself (no unawaited write before the page navigates). It lasts
  5 minutes instead of 15 and is used up by its first match, so a second install of the same version isn't
  taken as Fox Sake's. Within a minute of Fox Sake's own install, the extension also has to give the right
  private value (below), so a swap right after a real install is caught at once.
- **Same-version swaps are caught.** Every converted extension now carries a private random value, new for
  each build, that it gives only to Fox Sake when asked. Fox Sake asks at startup and every 15 minutes and
  warns if the answer is wrong or missing. A file built elsewhere can't know the value. (Something that can
  read your profile folder can, so this isn't a complete guarantee.)
- **"This update adds" is complete.** It now includes the sites an extension's content scripts run on (and
  the website-bridge sites Fox Sake adds), and permissions that move from optional to required
  ("now required"). Without an install record, it compares with the last conversion of the installed version.
- **The full Public Suffix List decides which `externally_connectable` patterns are too broad.** Before, a
  short built-in list let patterns such as `https://*.s3.amazonaws.com/*`, `*://*.eu.org/*` or
  `https://*.ngrok.app/*` through, so after conversion any page on those hosts could message the extension.
  Chrome ignores them. The list is vendored with its SHA-256 and date recorded in `scripts/build-assets.js`.
- **Reports can't be hijacked by an extension's name or files.** Names, file paths and manifest values are
  escaped, and the manifests are fenced with more backticks than any run inside them, so a name containing
  backticks or HTML can't break out of its place in a shared report.
- **Permission and key names like `hasOwnProperty` are treated as unknown** instead of matching built-in
  JavaScript properties in Fox Sake's lookup tables.
- **Hidden buttons stay hidden.** The page's button style overrode the browser's "hidden" setting, so
  buttons Fox Sake meant to hide (for example the normal Install button on a downgrade) still showed. They
  did nothing when clicked, but they were misleading. (Present since 2.0.4.)
- **Dependencies:** `npm audit fix` updated `cross-spawn` and `node-forge` (both only used by the CLI's
  `web-ext`, and neither reachable on macOS). `npm audit` reports no vulnerabilities.

## 2.0.5 — 2026-11-19

Security fixes from the final review.

### Security

- **Converted extensions get IDs nobody can guess.** New conversions are installed as
  `<chromeId>-<random>@foxsake`, and Fox Sake reuses that ID for every update, so data is kept. Before, the
  ID was `<chromeId>@foxsake`, which anyone could compute. With signing off, someone could send a ready-made
  `.xpi` with that ID, and Zen would install it as an update that gets all of the extension's saved data.
  Extensions converted before 2.0.5 keep their old ID, so they don't lose their data.
- **Fox Sake notices replacements it didn't make.** If a converted extension is installed or updated
  without going through Fox Sake, the toolbar badge turns into a red "!" and Fox Sake opens a warning asking
  you to remove it unless you installed it yourself. Zen doesn't let one add-on turn off or remove another,
  so Fox Sake can't do that for you.
- **Updates show the permissions they add,** in red above the Install button.

### Changed

- The README says never to install `.xpi` files someone sends you in the profile where signing is off.
- The CLI keeps each extension's ID in `out/ids.json`. An update installed with the CLI of an extension the
  add-on also manages shows up as a foreign replacement there; confirm it with **I installed it myself**.

## 2.0.4 — 2026-11-19

Security fixes from a second review.

### Security

- **No more downgrades by default.** Fox Sake won't install an older version over a newer one, even when the
  older one is genuinely signed or comes from the Chrome Web Store: old releases can have security holes,
  and the replacement gets all of the installed extension's data. The add-on page has a separate
  **Install older version** button that asks twice; the CLI needs `--allow-downgrade`.
- **Same version, different contents gets a warning.** If a file has the installed version number but isn't
  the same build, the page says so and asks twice; the CLI needs `--replace`. Converted add-ons now record
  which package they were built from (`foxsake/source.json`).
- **CRX2 files are refused.** They're signed with SHA-1, and Chrome stopped accepting them in 2019.
- **The converter page warns about a shared profile.** It lists other installed add-ons that can run
  programs on your computer or read every website, such as password managers, and recommends a separate
  profile for converted extensions. It only reads the list; it never changes those add-ons.

### Changed

- The CLI no longer replaces an installed extension with a local file without `--replace`.
- Same-version files can't be compared with add-ons converted before 2.0.4, because those carry no record.
  Fox Sake asks before replacing them with a local file; a fresh store download of the same version still
  reinstalls normally.

## 2.0.3 — 2026-11-18

Security fixes from a review of 2.0.2.

### Security

- **CRX signatures are checked.** Fox Sake now verifies CRX3 signatures (RSA and ECDSA P-256) and CRX2
  signatures (RSA) before converting. A `.crx` with a forged or broken signature is refused. Before, a
  forged package that included a real extension's public key got that extension's ID, so installing it
  replaced the real extension and inherited its saved data.
- **IDs only come from verified packages.** `manifest.key` is ignored. Unsigned `.zip` files and folders get
  `local-<hash of the package>@foxsake` instead of `local-<name>@foxsake`, so a file can't take over another
  extension's ID by reusing its name. Store downloads must be signed by the extension that was asked for.
- **A second click before a local file replaces an installed extension,** with a warning that the file gets
  all of that extension's saved data.
- `externally_connectable` patterns that Chrome rejects (`<all_urls>`, `*://*/*`, `*.com`, `*.co.uk`,
  `*.github.io`, …) are dropped and listed in the report, instead of letting every website message the extension.
- The offscreen shim only loads pages packaged with the extension, as Chrome does.
- The **Converted extensions** list only shows add-ons this Fox Sake converted, not every `@foxsake` ID.

### Changed

- The README recommends a separate Zen profile for converted extensions: turning off signature checks also
  turns them off for the add-ons you already have.
- Unsigned local packages now get a new ID whenever their contents change, so a changed `.zip` or folder
  installs as a separate add-on and starts with empty settings.
- Extensions installed with the command-line version, or with Fox Sake before 2.0.3 without a saved report,
  no longer appear in the add-on's list. Convert them again from the add-on (for example with **Add to Zen**
  on their store page) to bring them back.

## 2.0.2 — 2026-11-16

### Changed

- The fox icon has eyes now.

## 2.0.1 — 2026-11-16

### Fixed

- The **Add to Zen** button now appears when you move between extensions inside the store. Before, you
  had to refresh: the store keeps earlier pages in the page, hidden, and the button attached itself to one of them.
- "Couldn't reach the Chrome Web Store" when Firefox hadn't granted access to Google's download servers.
  That happens after updating from 1.0, or if the access is turned off in the add-on's settings. Fox Sake
  now notices and shows an **Allow access** button, then carries on with the download.

### Changed

- A simpler fox icon. `docs/icon-128.png` is the PNG version for store listings.

## 2.0.0 — 2026-11-15

Fox Sake is now a browser add-on that does everything by itself: no Terminal, Node.js, or helper program.

### Added

- **Converter in the add-on.** Click **Add to Zen** on a Chrome Web Store page, review what was patched
  and what can't work, then click **Install**. The same converter as the CLI; the output is byte-identical.
- **Fox Sake page** (toolbar button): convert from a store link or ID, a `.crx`/`.zip` file, or an
  unpacked folder; list converted extensions; update them.
- Daily update check with a toolbar badge.
- `npm run build:addon` builds the add-on from source; `--source` writes the archive AMO asks for.

### Changed

- The button says "Add to Zen" in Zen and "Add to Firefox" elsewhere.
- Download code moved into the shared core and now rejects non-string IDs.

### Removed

- The native messaging helper and `foxsake button install|uninstall`. If you set up 1.0, you can delete
  `foxsake.json` from `~/Library/Application Support/Mozilla/NativeMessagingHosts/` and
  `~/Library/Application Support/zen/NativeMessagingHosts/`.

## 1.0.0 — 2026-11-15

First release.

### Converter

- Takes a Chrome Web Store URL, extension ID, `.crx` (v2 or v3), `.zip` or unpacked folder.
- Rewrites the manifest for Firefox: Gecko ID `<chromeId>@foxsake`, service worker →
  event page (static `importScripts` followed), `side_panel` → `sidebar_action`.
  Unsupported keys and permissions are dropped based on `@mdn/browser-compat-data`
  for the installed Zen's Gecko version.
- Shims for `offscreen`, `sidePanel`, external messaging from websites, service-worker
  globals, `tts`, `identity`, `declarativeContent`, `storage.managed` and port errors.
  Each is injected only when the scan says the extension needs it.
- Code rewrites for `chrome-extension://` URLs and `Function("return this")()`
  (fixes lodash-based content scripts under Firefox's CSP).
- A Markdown report per extension: findings with file and line, shims and why,
  manifest diff, `web-ext lint` results.
- Refuses to hand Zen a package whose `manifest.json` fails lint, instead of letting
  Zen reject it as "corrupt".

### CLI

- `foxsake <source>`, `scan`, `convert`, `install`, `list`, `update`, `run`, `button`.
- Installs into Zen permanently (unsigned) and waits until the add-on shows up in the profile.
- `run` uses its own test profile in `out/dev-profile` and checks that Zen's profile
  files weren't touched.

### "Add to Zen" button (add-on 1.0.1)

- Adds an **Add to Zen** button to Chrome Web Store pages, backed by a local
  native messaging helper (`foxsake button install`).
- The helper only accepts a 32-letter extension ID, from this add-on only.

### Hardening

- Downloads are streamed with a 300 MB cap; ZIPs are limited to 20,000 entries and
  512 MB, checked against the real decompressed size.
- Package-supplied values (like `version`) are sanitized before being used in file names.
- Folder input never follows symlinks.
- The website bridge trusts Firefox's `sender.url`, not URLs inside messages.

### Tested with

uBlock Origin Lite, Dark Reader, Grammarly, LastPass, Honey, Adobe Acrobat, React DevTools,
Vimium, Tampermonkey, Loom, Momentum, Google Translate, Volume Master, ChatGPT search and
QuillBot all install in Zen 1.24 (Gecko 160). See [docs/design.md](docs/design.md) for known gaps.
