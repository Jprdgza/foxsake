# Design notes

## Installing unsigned add-ons

Zen release builds ship with `MOZ_REQUIRE_SIGNING = false` (see `AppConstants.sys.mjs` in
`omni.ja`), so `xpinstall.signatures.required = false` works and unsigned add-ons install
permanently: `extensions.json` records them as `location: "app-profile"`. If that ever
changes, the fallback is AMO unlisted signing (`web-ext sign --channel=unlisted`).

To open the install prompt, Fox Sake runs `zen --new-tab file:///…/x.xpi`. On macOS,
`open -a Zen x.xpi` silently does nothing.

## Pipeline

```
input (URL | ID | .crx | .zip | dir)
  → download (Google update service, redirect=crx)
  → unwrap CRX3 (CRX2 is refused) → read ZIP
  → scan JS for Chrome-only usage
  → rewrite manifest (BCD-driven)
  → inject shims + rewrite code
  → write .xpi → web-ext lint → report → registry
  → open Zen's install prompt
```

Everything up to "write .xpi" lives in `src/core/` and has no Node dependencies.

## CRX parsing

CRX3: `"Cr24"`, uint32 version, uint32 header length, protobuf `CrxFileHeader`, then the ZIP.
CRX2 (version 2) is refused outright. Its signatures use SHA-1, and Chrome stopped installing it in 2019,
so a CRX2 file is always an old package from somewhere other than the store. The download URLs ask Google
for CRX3 only.
The parser bounds-checks every offset and requires the payload to start with a ZIP signature.
ZIP entries with `..` or absolute paths are rejected, and entry count and total size are capped.
Fox Sake never executes downloaded code.

Signatures are checked with WebCrypto, so the CLI and the add-on run the same code:

- CRX3 signs `"CRX3 SignedData\0"`, the uint32 LE length of `signed_header_data`, `signed_header_data`
  and the ZIP. Proofs can be RSASSA-PKCS1-v1_5/SHA-256 (header field 2) or ECDSA P-256/SHA-256
  (field 3, DER signatures). Every proof must verify, as in Chrome, and `crx_id` must be the
  SHA-256 prefix of one of the keys that signed. Store downloads carry two proofs: the developer's key
  and the Web Store's publisher key. A store download without the publisher's (`WEBSTORE_PUBLISHER_KEY_SHA256`,
  from Chromium) is refused, as in Chrome; a local `.crx` without it is converted, and the report says so.
  A header with more than one `signed_header_data` or `crx_id` is refused.

## Add-on IDs

The Firefox ID decides which installed add-on a conversion replaces, and so whose saved data
(`storage`, IndexedDB, granted permissions) the new code inherits. It only comes from a verified signature:

- Store downloads: the base is the Chrome ID, and the download has to be signed by the extension that was asked for.
- A signed `.crx` file: the Chrome ID of the key whose signature verified.
- Unsigned packages (`.zip`, folders): `local-<first 16 hex of SHA-256 of the package>`. `manifest.key`
  is ignored because it's a public key anyone can copy. A changed file gets a new base, so it installs
  alongside the old one instead of taking over its data.

The Firefox ID is `<base>-<16 random hex>@foxsake` (`src/core/ids.js`). The random part is picked the first
time an extension is converted and saved (`storage.local.ids` in the add-on, `out/ids.json` in the CLI), and
every later conversion reuses the ID of the installed copy, so updates keep its data.

An installed ID is only reused if Fox Sake recorded it as its own (`reusableIds()` in `src/core/ids.js`):
in the add-on, a value of `storage.local.ids` or a key of `storage.local.reports`; in the CLI, a value of
`out/ids.json` or a key of `out/registry.json`. Anyone can install an `.xpi` called
`<chromeId>-0000000000000000@foxsake`; if Fox Sake adopted every installed ID of the right shape, that
person would choose the ID, and the user's next real conversion would install over their add-on as
a plain "Update". An unrecorded add-on with the same base doesn't lend its ID: the conversion gets a fresh
random ID and installs next to it. The page shows a red notice ("An add-on Fox Sake has no record of
already uses this extension's ID") with a separate button that asks twice before adopting that ID anyway;
the CLI prints the same explanation and only adopts it with `--adopt-id`. Add-ons converted before 2.0.5
(`<chromeId>@foxsake`) keep working as long as they are in `reports` or the registry.

The random part is not a secret an extension keeps. Extension code can read `runtime.id` and send it
anywhere, on purpose or by accident (in a URL, a message to a page, a log). It only keeps out someone who
knows nothing but which extension is used. The real check that an installed add-on is Fox Sake's build is the
per-build nonce (below). The random part is still hidden wherever a person might share it (`redactId()` /
`redactText()`): the report shows `<base>-…@foxsake` everywhere, the after-manifest and the manifest-changes
table included, and so does the CLI's terminal output. The full ID stays in Fox Sake's own storage
(`storage.local`, `out/ids.json`, `out/registry.json`) and in the `.xpi`, which the page offers as
"Save private backup (.xpi)" with a note not to share it. It has to be random:
with signing off, Firefox installs any `.xpi` that carries an existing ID as an update of that add-on, data
included, and a Chrome ID is public. Add-ons converted before 2.0.5 keep `<base>@foxsake`, since a new ID
would mean starting with empty storage; the watcher below covers them.

Neither the ID nor the nonce may be readable by websites. Extensions often list `*` or `*.js` in
`web_accessible_resources`, which after conversion would also cover the rewritten `manifest.json` and
`foxsake/`. `expandWebAccessible()` (`src/core/war.js`) therefore replaces every entry with the exact files it
matches in the original package, before anything is added (Firefox's rule: anchored at the root, `*` crosses
folders). `manifest.json` and `foxsake/` are left out even when listed by name, files whose own name contains
`*` too (they would act as patterns), and entries that cover nothing are dropped. After the build,
`assertNothingPrivateAccessible()` searches every file websites can load for the ID, its random part and the
nonce, and refuses the conversion if it finds one.

### Replacements Fox Sake didn't make

Fox Sake can't stop someone from installing a ready-made `.xpi` with a converted add-on's ID, and it can't
undo it either: `management.setEnabled` only works on themes (and on add-ons installed by enterprise policy),
and there is no way for one add-on to uninstall another. So it detects and tells:

- **Install tokens.** When a conversion finishes, the page saves an unarmed token
  `{version, sha256, permissions, nonce}` under `storage.local["pending:<id>"]`. The Install click arms it
  (`expires` = 5 minutes later) with a single storage write issued synchronously in the click, before the
  page navigates to the install blob; nothing is read first, so nothing is left waiting. The page also keeps
  its own copy of the armed token.
- `management.onInstalled`, in the background and on the page, accepts an install of a converted add-on
  only with an armed, unexpired token for that version, and uses the token up on its first match. A
  "seen" marker (`storage.local.seen`, 60 seconds) lets the other listener, which sees the same event,
  agree, but only if the add-on then answers with the nonce just recorded: a second install of the same
  version moments later (a swap) looks identical otherwise. A test in Zen showed exactly that before the
  check was added. The install is recorded in `installs` (with the build's nonce). Anything else goes into `flagged`:
  the badge turns into a red "!" and the background opens the page, whose red card tells the user to remove
  the add-on in `about:addons` unless they installed it themselves. "I installed it myself" asks twice.
- The browser doesn't promise to wake an idle event page for other add-ons' installs, so the background also
  checks at startup and every 15 minutes (`checkReplacements()`). An add-on seen for the first time is taken
  as it is.
  - A version change without an armed token is flagged.
  - **Same-version swaps.** Every converted package carries a random 128-bit nonce, new for every build, in
    `foxsake/source.json` and in the background shim (`src/shims/piece-foxsake-check.js`, added to every
    conversion; an extension without a background gets one that only holds the shims). The shim answers a
    `runtime.sendMessage` from sender ID `button@foxsake` with the nonce and hides that message from the
    extension's own `onMessageExternal` listeners. Fox Sake keeps the nonce in `installs`, never in the
    report or in `reports[...].meta`. `checkReplacements()` asks each tracked, enabled add-on; a wrong
    answer, or no answer twice in a row (5 seconds apart), is flagged. A file built elsewhere can't know the
    nonce. (A self-reported hash would prove nothing: the swapped add-on controls its own answer.)
- **Limits.** Anything that can read the profile folder (a local program, a backup) can copy the nonce
  from the installed `.xpi` or Fox Sake's storage and build a swap that answers correctly. So can whoever
  has the add-on's "private backup" `.xpi`. Add-ons converted before 2.0.6, and ones the user confirmed
  with "I installed it myself", have no nonce on record and only get the version check until Fox Sake
  installs them again. Disabled add-ons can't answer and are checked once they're enabled. An extension
  page that answers external messages itself before the background does could cause a false warning.
- Installs made with the CLI aren't seen by the add-on, so they're flagged if the add-on also tracks that
  extension, including a same-version reinstall (it has a new nonce). "I installed it myself" clears it.

## Replacing an installed add-on

A valid signature only proves who made a package, not that it's the release you should have. An old
release with a known hole is still genuinely signed, and installing it over the current one gives it all of
that extension's data. `checkReplacement()` (`src/core/replace.js`) decides what happens, and the add-on
page and the CLI both use it:

| Incoming vs. installed | Add-on page | CLI |
|---|---|---|
| Not installed | Install | installs |
| Newer, fresh store download | Update | installs |
| Newer, local file | "Replace …" asks twice | needs `--replace` |
| Same version, same build | Reinstall | installs |
| Same version, different build | "Replace …" asks twice, says it isn't the same build | needs `--replace` |
| Same version, installed build unknown | store: Reinstall; file: asks twice | store: installs; file: needs `--replace` |
| Older (any source, the store too) | no Install button; a separate "Install older version…" asks twice | needs `--allow-downgrade` |

Versions are compared numerically (`1.2.10` > `1.2.9`). The "build" is `packageSha256`, the SHA-256 of
the extension's ZIP (inside a CRX, the ZIP after the header), so a re-signed copy of the same files still
matches. Each converted add-on carries it in `foxsake/source.json`; the CLI reads it back from
`<profile>/extensions/<id>.xpi`. The add-on page can't read other add-ons' files, so it saves
`{version, sha256}` in `storage.local.installs` when `management.onInstalled` reports an install it
started, and forgets it on uninstall. Add-ons converted before 2.0.4 have no record ("unknown").

## Manifest rewriting

- `browser_specific_settings.gecko.id` (see "Add-on IDs"), `strict_min_version = "128.0"`
  (the first release with MAIN-world content scripts).
- `background.service_worker` → `background.scripts`; `type: "module"` is preserved. Static
  `importScripts()` calls are followed recursively and placed ahead of the worker. Their
  paths resolve against the worker's URL, as in a real worker.
- `side_panel.default_path` → `sidebar_action.default_panel` (`open_at_install: false`).
- Removed: `update_url`, `key`, `minimum_chrome_version`, `oauth2`, `storage.managed_schema`,
  `use_dynamic_url`, `import`/`export`, permissions without Firefox support, and any
  top-level key BCD doesn't know.
- Paths written with a leading slash (`"/js/background.js"`) are resolved from the package root.
- `webRequestAuthProvider` also gets `webRequestBlocking`, which Firefox requires for blocking listeners.
- `author` objects become strings. A remote `search_provider.favicon_url` becomes a packaged
  icon (Firefox MV3 rejects the whole package otherwise).

## Shims

Shim sources live in `src/shims/`. `scripts/build-assets.js` bundles them with a compact
BCD table into `src/core/generated/assets.js`. Each context (background, extension pages,
isolated content scripts) gets one generated file: the selected pieces, each wrapped in a
`try` so one failing piece can't break the others, and loaded before the extension's own code.

Notable details:

- **offscreen**: the iframe lives in the background page. `runtime.getContexts` and
  `clients.matchAll` both report it, since extensions use either to check whether it exists.
  Firefox suspends idle event pages, and the iframe goes with it, which matches Chrome
  closing offscreen documents. As in Chrome, `createDocument` only accepts a page inside the
  extension; other URLs are refused.
- **sidePanel**: `sidebarAction.open()`/`toggle()` must run synchronously inside a user
  gesture, so those wrappers deliberately avoid `await`.
- **external messaging**: the main-world script chains to any existing
  `chrome.runtime.sendMessage`, so several converted extensions can share a page. The
  background hides bridged messages from ordinary `onMessage` listeners. Patterns Chrome
  refuses (`<all_urls>`, a `*` host, or `*.` followed by a public suffix such as `com`, `co.uk` or
  `github.io`) are dropped and listed in the report. The suffix check uses the full Public Suffix List,
  ICANN and private sections, with its wildcard and exception rules, as Chromium does
  (`INCLUDE_PRIVATE_REGISTRIES` in `externally_connectable.cc`). The list is vendored in
  `vendor/public_suffix_list.dat`; `scripts/build-assets.js` checks it against the SHA-256 and date recorded
  there and compiles it into `generated/assets.js`. Fox Sake also drops a few shared hosts that aren't on the
  list (`amazonaws.com`, `glitch.me`, `blogspot.<suffix>`), which is stricter than Chrome.
- **Sandbox pages** (`src/core/sandbox.js`, not a shim piece): pages in `sandbox.pages` run in Chrome without
  extension APIs. Firefox has the key from 154. The list is read from the original manifest and matched to the
  real file names; those pages never get a shim. For 154 and later the key is kept and `strict_min_version`
  becomes 154.0, because an older Firefox would ignore it. For older targets the page moves to
  `<name>.foxsake-sandboxed.html` and a wrapper at the old path shows it in `<iframe sandbox="allow-scripts">`
  and relays messages, checking `event.source` in both directions. The manifest's sandbox policy goes into a
  `<meta>` tag. Tested in Firefox ESR 153: no `chrome`/`browser` object, opaque origin, `eval` works.
  A page that can't be wrapped (not HTML) stops the conversion unless the user confirms.
- **external-guard**: Firefox delivers `onMessageExternal` and `onConnectExternal` from every installed add-on.
  Chrome's rule is: no `externally_connectable` key, all extensions may connect; with the key, only those in
  `ids` (`"*"` means all; missing or empty means none). When the key is there and doesn't allow all, this piece
  wraps both events in the background and in extension pages, before extension code runs: messages from other
  senders are dropped, their ports disconnected. `ids` holds Chrome IDs, and anyone can name an add-on
  `<chromeId>-…@foxsake`, so a listed extension is only accepted under the exact Firefox ID Fox Sake has on
  record for it (`recordedIds`, which never includes IDs taken over with `--adopt-id`). Listed extensions Fox
  Sake doesn't know are blocked, and the report says so. The piece loads right after `foxsake-check`, whose own
  listener is already on the real event, and the website bridge uses `onMessage`, so neither is affected.
- **web-request-guard**: Manifest V3 in Chrome ignores `webRequestBlocking`, but Firefox grants it. It's dropped,
  like every permission only Firefox knows (`FIREFOX_ONLY_PERMISSIONS`) and websites listed in MV3 `permissions`.
  `webRequestAuthProvider` still needs it for `onAuthRequired` (LastPass), so it's added back there, and this
  piece refuses `"blocking"` on every other `webRequest` event: an error in the console, no listener, as in Chrome.
- **foxsake-check**: added to every conversion; answers Fox Sake's replacement check (see
  "Replacements Fox Sake didn't make").

## Hardening

- Output file names use `safeFilePart()`, because `version` comes from the package and could contain `../`.
- Downloads are streamed with a 300 MB cap; ZIPs are capped at 20,000 entries and 512 MB (declared and actual).
- Folder input never follows symlinks.
- `web-ext` is only started by `src/node/web-ext.js`, always with `--no-config-discovery`, absolute paths, and
  a new empty folder as its current folder. Otherwise it would run JavaScript config files from the folder
  Fox Sake was started in, or from the extracted package. `NO_UPDATE_NOTIFIER` turns off its npm version check.
- The add-on's background only accepts `{type: "foxsake-add", id: <string of 32 a–p letters>}` from Web Store pages, and its pages never build HTML from strings.
- The website bridge trusts Firefox's `sender.url`, never a URL inside the message, and re-checks it
  against the extension's `externally_connectable` patterns.
- `scripts/zen-driver.js` refuses requests that carry an `Origin` header or lack `x-foxsake-driver: 1`, or
  whose `Host` isn't `127.0.0.1` or `localhost` with its port,
  so web pages can't use it (a custom header forces a CORS preflight, which it never answers).
- Lookups in Fox Sake's own tables keyed by manifest content (the BCD support table, `KNOWN_DROPS`,
  permission notes, report titles) use `Object.hasOwn`, so a permission or key called `hasOwnProperty`,
  `constructor` or `__proto__` is treated as unknown instead of matching `Object.prototype`.
- The report escapes everything that comes from the package: names and plain text are backslash-escaped
  (Markdown punctuation and `<`, `>`), file paths, snippets and manifest values are code spans, and the
  before/after manifests are fenced with more backticks than any run inside them, so a name containing
  `` ``` `` can't close the fence. The CLI's lint section does the same.
- Dependencies: `web-ext` is only used by the CLI and brings in many packages. `overrides` in `package.json` moves
  `parse5`, `css-what` and `minimatch` to versions without known holes where a package still asks for an old one.
  Run `npm audit` for the current state. On 2026-12-28 one advisory was left: `domutils` (through `cheerio` in the
  linter) is slow on deeply nested HTML, and the fixed version breaks `cheerio`. A hostile package could only make
  the lint step slow, and that is stopped after 3 minutes. The add-on doesn't contain any of these packages.
- The CLI's `web-ext` would contact npm to look for a newer version; Fox Sake turns that off.

## Compatibility testing

16 popular extensions (uBlock Origin Lite, Dark Reader, Grammarly, LastPass, Honey, Adobe Acrobat,
React DevTools, Vimium, Tampermonkey, Loom, Momentum, Google Translate, Volume Master, ChatGPT search,
QuillBot, Bitwarden) were converted and installed into a headless Zen 1.24 / Gecko 160 via WebDriver BiDi
(`webExtension.install`). All that the store served (15) were accepted. Background startup errors were then read
over the remote debugging protocol; that pass found the `webRequestBlocking`, `storageManaged` and
`portLastError` issues.

Known gap: bundlers that load background code with `importScripts()` at runtime (webpack's
`importScripts` chunk loading, e.g. LastPass) can't be made synchronous in an event page. Those
code paths fail, and the report flags them.

## Test runs

`foxsake run` uses a dedicated, persistent profile in `out/dev-profile`. Don't give
web-ext a copy of a real profile. A copy keeps `toolkit.profiles.storeID`, and on startup it
registers itself in the original's profile group, rewriting `profiles.ini`, `installs.ini`
and `Profile Groups/<id>.sqlite`. `run` snapshots those files before and after each run and
warns if anything changed.

Pages under automation report `navigator.webdriver`, so Cloudflare-protected sites show a
challenge page in automated test windows.

## The add-on

The add-on bundles `src/core/` unchanged (`scripts/build-addon.js` only points its `fflate` import at the
bundled copy). The flow:

- The Web Store content script sends just the 32-letter ID to the background script, which checks that
  the sender is a `chromewebstore.google.com` page and opens `app/app.html#add=<id>`.
- The page downloads the CRX with the shared `downloadCrx()` (same 300 MB cap), then converts it in a
  module worker so large extensions don't block the page. QuillBot (27 MB) takes about 11 s, and the result
  is byte-identical to the CLI's.
- **Installing:** a blob URL of type `application/x-xpinstall` opened from the background script is
  cancelled with "missing user gesture activation". Setting `location.href` to that blob from a click on the
  extension page works: Zen shows its "install blocked" bar ("Continue to Installation", as for any
  non-AMO source), then the normal permissions prompt. The result is a permanent `app-profile` install
  that survives restarts.
- `management` lists installed add-ons and reports when an install finishes. The page only shows the ones
  this Fox Sake converted (IDs kept in `storage.local.reports`), not every `*@foxsake` ID. A daily alarm
  asks Google's update service for the latest versions and sets a badge. Update buttons only appear for
  newer versions, and a store download is still checked against the installed version, so the store can't
  roll an extension back.
- When a conversion would update an installed add-on, the page shows the permissions it adds in red
  ("This update adds: `<all_urls>`, `cookies (now required)`"). `declaredPermissions()` lists every
  permission the new manifest declares: required and optional, API and host, and content-script match
  patterns as host access (including the website-bridge patterns Fox Sake adds), since a content script on
  `<all_urls>` reads and changes every site. `newPermissions()` (`src/core/replace.js`) compares that with
  what the installed version declared: Fox Sake's install record, else the saved report of the last
  conversion of that same version, else what the browser reports it was granted. A permission that moves
  from optional to required counts as added ("now required"). Lists recorded before 2.0.6
  (`permissionsFormat` < 2) don't include content-script sites, so the granted permissions are added to
  them to avoid false alarms. The CLI prints the same line, reading the installed version's manifest from
  the profile.
- The page also lists other add-ons in the profile that aren't Fox Sake conversions and either use
  `nativeMessaging` or have host access to every site (`<all_urls>`, `*://*/*`), with a notice to use a
  separate profile: with signing off, their files could be swapped without the browser noticing. It only
  reads `management.getAll()`; it never disables or changes other add-ons.
- The store is a single-page app that keeps earlier pages in the DOM, hidden. The content script only
  anchors the button next to visible elements and re-places it when its spot gets hidden.
- Host access to Google's servers can be missing even though it's in `host_permissions` (it wasn't granted
  when updating from 1.0, and users can switch it off). The page checks `permissions.contains()` and asks
  with `permissions.request()` from a click, since Firefox only allows that inside a user action.
- Zen's `runtime.getBrowserInfo()` returns `name: "Firefox"` plus a `zen: {version}` field, which is how
  the button knows to say "Add to Zen".
- The Gecko version used for compatibility decisions comes from `rv:` in the user agent.

What the CLI does that the add-on doesn't: run `web-ext lint` (Node-only) before installing.

## Fox Sake's own ID and updates

Fox Sake's ID, `button@foxsake`, is fixed and public, and while signing is off any `.xpi` with that ID
installs as an update of Fox Sake and inherits its `storage.local`, which holds every converted
extension's private ID (`ids`, `reports`). The replacement watcher skips Fox Sake itself, so a fake
"Fox Sake update" would get all of those IDs and a trusted page for pushing replacements. The code can only
make that harder, not impossible:

- **Self-integrity check.** `scripts/build-addon.js` writes `integrity.json`, the SHA-256 of every other
  file in the add-on, and prints the `.xpi`'s SHA-256 and the "build fingerprint" (the SHA-256 of
  `integrity.json`). An add-on can't read its own files from disk, so at startup the background (and the
  page, when opened) fetches each listed file from its own `moz-extension://` URL, hashes it with WebCrypto
  and compares (`checkIntegrity()` in `app/library.js`). `manifest.json` is compared by content, because Mozilla's
  signing changes its spacing. A mismatch, a missing file or a missing list shows
  a red card and sets the red "!" badge. This only catches careless tampering: whoever replaces Fox Sake can
  replace the list and the check too.
- **Known update channels.** The page always shows where Fox Sake updates come from (its addons.mozilla.org
  page and the GitHub releases page) and says never to install a Fox Sake `.xpi` someone sends. It shows this copy's
  version and install type from `management.getSelf()`, the install or update date Fox Sake recorded in
  `runtime.onInstalled` (the browser doesn't give add-ons that date), and the start of the build fingerprint.
- **`foxsake doctor`.** Fox Sake 1.0 registered a native messaging helper (`foxsake.json` in
  `~/Library/Application Support/Mozilla/NativeMessagingHosts` and `.../zen/NativeMessagingHosts`, with a
  launcher in `out/native/`) that `button@foxsake` may start. `foxsake doctor` lists any that are left and
  deletes them only after you type "yes".

The real fix is for Fox Sake itself to be signed by Mozilla, with automatic updates, so that a file someone
sends can't install over it.

