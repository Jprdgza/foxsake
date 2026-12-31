// FS-8: the add-on notices when a converted extension is replaced by a file it didn't install.
// FS-9: it shows which permissions an update adds.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, cpSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ID = "abcdefghijklmnopabcdefghijklmnop-0011223344556677@foxsake";
let lib;
let libDir;

/** A fake `browser` with in-memory storage and a list of installed add-ons. */
function fakeBrowser(addons, stored = {}) {
  const store = structuredClone(stored);
  const calls = [];
  const badge = {};
  globalThis.browser = {
    storage: { local: {
      get: async (keys) => {
        const list = keys == null ? Object.keys(store) : [keys].flat();
        return Object.fromEntries(list.filter((k) => k in store).map((k) => [k, structuredClone(store[k])]));
      },
      set: async (obj) => { Object.assign(store, structuredClone(obj)); },
      remove: async (keys) => { for (const k of [keys].flat()) delete store[k]; },
    } },
    management: new Proxy({
      getAll: async () => addons,
      get: async (id) => { const a = addons.find((x) => x.id === id); if (!a) throw new Error("no"); return a; },
    }, { get: (t, k) => { calls.push(k); return t[k]; } }),
    action: { setBadgeText: async ({ text }) => { badge.text = text; }, setBadgeBackgroundColor: async () => {} },
    runtime: { getURL: (p) => `moz-extension://fox/${p}` },
  };
  return { store, calls, badge };
}

before(async () => {
  // The add-on's layout (app/ next to lib/core/), copied to its own folder so other test files that
  // rebuild out/addon at the same time can't interfere.
  const dir = libDir = mkdtempSync(join(tmpdir(), "foxsake-addon-"));
  mkdirSync(join(dir, "app"));
  mkdirSync(join(dir, "lib", "core"), { recursive: true });
  cpSync(join(ROOT, "addon", "app", "library.js"), join(dir, "app", "library.js"));
  for (const f of readdirSync(join(ROOT, "src", "core")).filter((f) => f.endsWith(".js"))) {
    cpSync(join(ROOT, "src", "core", f), join(dir, "lib", "core", f));
  }
  lib = await import(join(dir, "app", "library.js"));
});

after(() => rmSync(libDir, { recursive: true, force: true }));

const tracked = { reports: { [ID]: {} } };
const v = (version) => ({ id: ID, name: "Victim", version, type: "extension", enabled: true });

test("a foreign install of a converted add-on's ID is flagged", async () => {
  const { store, calls, badge } = fakeBrowser([v("5.0")], tracked);
  assert.equal(await lib.noteInstalled(v("5.0")), "foreign");
  assert.equal(store.flagged[ID].version, "5.0");
  assert.equal(badge.text, "!");
  assert.deepEqual((await lib.replacedAddons()).map((a) => a.id), [ID]);
  assert.equal(await lib.noteInstalled(v("5.0")), "flagged", "the same event twice opens one warning");
  assert.ok(!calls.includes("setEnabled") && !calls.includes("uninstall"), "nothing is changed automatically");
});

/** What the page does: a token when the conversion finishes, armed in the Install click. */
async function install(meta, nonce = null, now = Date.now()) {
  return lib.armInstall(await lib.prepareInstall({ geckoId: ID, ...meta }, nonce, now), now);
}

test("Fox Sake's own install and update aren't flagged", async () => {
  const { store } = fakeBrowser([v("5.0")], tracked);
  await install({ version: "5.0", packageSha256: "a".repeat(64), permissions: ["storage"] }, "n1");
  assert.equal(await lib.noteInstalled(v("5.0")), "ours");
  assert.equal(await lib.noteInstalled(v("5.0"), Date.now(), null, { ask: async () => "n1" }), "ours", "the page and the background can both see the event");
  assert.deepEqual(store.installs[ID], { version: "5.0", sha256: "a".repeat(64), permissions: ["storage"], permissionsFormat: null, nonce: "n1" });
  assert.equal(store[`pending:${ID}`], undefined, "the token is used up");
  await install({ version: "5.1", packageSha256: "b".repeat(64), permissions: ["storage"] }, "n2");
  assert.equal(await lib.noteInstalled(v("5.1")), "ours");
  assert.equal(store.flagged, undefined);
});

test("the Install click arms the token synchronously; the page's own copy also counts", async () => {
  const { store } = fakeBrowser([v("5.0")], tracked);
  const token = await lib.prepareInstall({ geckoId: ID, version: "5.0" }, "n1");
  assert.equal(token.expires, null);
  assert.equal(await lib.noteInstalled(v("5.0")), "foreign", "an unarmed token doesn't count");
  delete store.flagged;
  const armed = lib.armInstall(token);
  assert.ok(store[`pending:${ID}`].expires > Date.now(), "written in the click, before anything is awaited");
  delete store[`pending:${ID}`]; // as if the write hadn't landed yet
  assert.equal(await lib.noteInstalled(v("5.0"), Date.now(), armed), "ours");
});

test("a token is only good for its version, for 5 minutes, and once", async () => {
  fakeBrowser([v("6.6")], tracked);
  await install({ version: "5.1" });
  assert.equal(await lib.noteInstalled(v("6.6")), "foreign", "wrong version");
  fakeBrowser([v("5.1")], tracked);
  await install({ version: "5.1" });
  assert.equal(await lib.noteInstalled(v("5.1"), Date.now() + 6 * 60 * 1000), "foreign", "expired");
  // Used up: a second install of the same version, after the short "seen" window, is foreign.
  const { store } = fakeBrowser([v("5.1")], tracked);
  const now = Date.now();
  await install({ version: "5.1" }, null, now);
  assert.equal(await lib.noteInstalled(v("5.1"), now + 1000), "ours");
  assert.equal(await lib.noteInstalled(v("5.1"), now + 30 * 1000), "ours", "the same event, seen by the other listener");
  assert.equal(await lib.noteInstalled(v("5.1"), now + 2 * 60 * 1000), "foreign", "a later install of the same version");
  assert.equal(store.flagged[ID].version, "5.1");
});

test("add-ons that aren't Fox Sake conversions are ignored", async () => {
  const { store } = fakeBrowser([], tracked);
  assert.equal(await lib.noteInstalled({ id: "pw@example", version: "1" }), null);
  assert.equal(await lib.noteInstalled({ id: "button@foxsake", version: "9" }), null);
  assert.equal(store.flagged, undefined);
});

test("version changes made while Fox Sake was asleep are caught later", async () => {
  // First look: no record yet, so the current version becomes the baseline.
  let fake = fakeBrowser([v("5.0")], tracked);
  assert.deepEqual(await lib.checkReplacements(), []);
  assert.equal(fake.store.installs[ID].version, "5.0");
  // Someone installs 5.0.1 while nothing is listening.
  fake = fakeBrowser([v("5.0.1")], { ...tracked, installs: fake.store.installs });
  assert.deepEqual(await lib.checkReplacements(), [ID]);
  assert.deepEqual(await lib.checkReplacements(), [], "flagged once");
  // Fox Sake's own update, finished after the page was closed: the token covers it.
  fake = fakeBrowser([v("5.2")], { ...tracked, installs: { [ID]: { version: "5.0" } } });
  await install({ version: "5.2", packageSha256: "c".repeat(64) });
  assert.deepEqual(await lib.checkReplacements(), []);
  assert.equal(fake.store.installs[ID].sha256, "c".repeat(64));
  assert.equal(fake.store[`pending:${ID}`], undefined, "used up");
});

test("'I installed it myself' clears the warning; uninstalling forgets it", async () => {
  const { store, badge } = fakeBrowser([v("5.0.1")], { ...tracked, installs: { [ID]: { version: "5.0" } } });
  await lib.checkReplacements();
  assert.equal(badge.text, "!");
  await lib.trustReplacement(ID);
  assert.deepEqual(store.flagged, {});
  assert.equal(store.installs[ID].version, "5.0.1");
  assert.equal(badge.text, "");
  assert.equal(store.installs[ID].nonce, null, "the user's own build: no nonce to check");
  await lib.forgetAddon(ID);
  assert.equal(store.installs[ID], undefined);
});

// Review 2026-12, finding 4: a same-version swap is caught by the build's nonce.
test("a same-version swap is caught by asking for the build's nonce", async () => {
  const rec = { [ID]: { version: "5.0", sha256: null, permissions: null, nonce: "n1" } };
  const asks = [];
  const ask = (answers) => async (id) => { asks.push(id); return answers.shift(); };

  let fake = fakeBrowser([v("5.0")], { ...tracked, installs: rec });
  assert.deepEqual(await lib.checkReplacements(Date.now(), { ask: ask(["n1"]), retryMs: 0 }), [], "the right answer");
  assert.equal(fake.store.flagged, undefined);

  fake = fakeBrowser([v("5.0")], { ...tracked, installs: rec });
  assert.deepEqual(await lib.checkReplacements(Date.now(), { ask: ask(["guess"]), retryMs: 0 }), [ID], "a wrong answer");
  assert.match(fake.store.flagged[ID].reason, /wrong answer/);
  assert.equal(fake.badge.text, "!");

  fake = fakeBrowser([v("5.0")], { ...tracked, installs: rec });
  assert.deepEqual(await lib.checkReplacements(Date.now(), { ask: ask([null, "n1"]), retryMs: 0 }), [], "one missed answer is retried");
  assert.deepEqual(await lib.checkReplacements(Date.now(), { ask: ask([null, null]), retryMs: 0 }), [ID], "no answer twice");
  assert.match(fake.store.flagged[ID].reason, /doesn't answer/);

  asks.length = 0;
  fakeBrowser([{ ...v("5.0"), enabled: false }], { ...tracked, installs: rec });
  assert.deepEqual(await lib.checkReplacements(Date.now(), { ask: ask([]), retryMs: 0 }), [], "disabled: can't answer, checked later");
  fakeBrowser([v("5.0")], { ...tracked, installs: { [ID]: { version: "5.0", nonce: null } } });
  assert.deepEqual(await lib.checkReplacements(Date.now(), { ask: ask([]), retryMs: 0 }), [], "no nonce on record (converted before 2.0.6)");
  assert.deepEqual(asks, []);

  // Fox Sake's own reinstall of the same version (a new build, so a new nonce) that no listener saw.
  fake = fakeBrowser([v("5.0")], { ...tracked, installs: rec });
  await install({ version: "5.0" }, "n2");
  assert.deepEqual(await lib.checkReplacements(Date.now(), { ask: ask(["n2"]), retryMs: 0 }), []);
  assert.equal(fake.store.installs[ID].nonce, "n2");
});

test("the library and update checks understand both ID forms", async () => {
  const legacy = "ponmlkjihgfedcbaponmlkjihgfedcba@foxsake";
  fakeBrowser([v("1"), { id: legacy, name: "Old", version: "1", type: "extension", enabled: true }],
    { reports: { [ID]: {}, [legacy]: {} }, ids: { "local-0123456789abcdef": "local-0123456789abcdef-8899aabbccddeeff@foxsake" } });
  const list = await lib.convertedAddons();
  assert.deepEqual(list.map((a) => a.chromeId).sort(), ["abcdefghijklmnopabcdefghijklmnop", "ponmlkjihgfedcbaponmlkjihgfedcba"]);
  assert.deepEqual(await lib.idsForConversion(), {
    "local-0123456789abcdef": "local-0123456789abcdef-8899aabbccddeeff@foxsake",
    abcdefghijklmnopabcdefghijklmnop: ID,
    ponmlkjihgfedcbaponmlkjihgfedcba: legacy,
  });
});

test("an update shows the permissions it adds (FS-9)", () => {
  const next = ["<all_urls>", "cookies", "storage", "tabs (optional)"];
  assert.deepEqual(lib.addedPermissions(next, ["storage", "tabs (optional)"], null), ["<all_urls>", "cookies"]);
  assert.deepEqual(lib.addedPermissions(["storage"], ["storage (optional)"], null), ["storage (now required)"], "optional → required");
  assert.deepEqual(lib.addedPermissions(["storage (optional)"], ["storage"], null), [], "required → optional isn't new");
  // No record of what the installed version declared: compare with what the browser reports it has.
  const installed = { permissions: ["storage", "cookies"], hostPermissions: [] };
  assert.deepEqual(lib.addedPermissions(next, null, installed), ["<all_urls>"]);
});

// Review 2026-12, finding 1: an add-on someone planted with a converted extension's ID isn't adopted.
test("a planted <id>-0000000000000000@foxsake not in reports isn't reused", async () => {
  const { convert } = await import("../src/core/convert.js");
  const { makeZip, makeCrx3, signingKey, idFromKey } = await import("./helpers.js");
  const k = signingKey();
  const base = idFromKey(k.der);
  const planted = `${base}-0000000000000000@foxsake`;
  const addon = { id: planted, name: "Planted", version: "9", type: "extension", enabled: true };
  const crx = makeCrx3(makeZip({ "manifest.json": JSON.stringify({ manifest_version: 3, name: "x", version: "10" }) }), k);

  fakeBrowser([addon], { reports: {} });
  assert.deepEqual(await lib.idsForConversion(), {});
  assert.deepEqual(await lib.unrecordedAddon(base), { id: planted, name: "Planted", version: "9" });
  const fresh = await convert(crx, { targetVersion: "140.0", knownIds: await lib.idsForConversion() });
  assert.equal(fresh.meta.newId, true);
  assert.notEqual(fresh.meta.geckoId, planted);

  // The same ID, recorded as Fox Sake's (a report), is reused.
  fakeBrowser([addon], { reports: { [planted]: {} } });
  assert.deepEqual(await lib.idsForConversion(), { [base]: planted });
  assert.equal(await lib.unrecordedAddon(base), null);
  const update = await convert(crx, { targetVersion: "140.0", knownIds: await lib.idsForConversion() });
  assert.equal(update.meta.geckoId, planted);
  fakeBrowser([addon], { ids: { [base]: planted } });
  assert.deepEqual(await lib.idsForConversion(), { [base]: planted }, "or an ID Fox Sake picked");
});

// Review 2026-12, finding 2: Fox Sake checks its own files against the list its build made.
test("the self-integrity check flags a changed or missing file", async () => {
  const { createHash } = await import("node:crypto");
  const enc = (t) => new TextEncoder().encode(t);
  const sha = (t) => createHash("sha256").update(enc(t)).digest("hex");
  const good = { "background.js": "console.log(1)", "app/app.js": "run()" };
  const list = enc(JSON.stringify({ files: Object.fromEntries(Object.entries(good).map(([p, t]) => [p, sha(t)])) }));
  const fakeFetch = (served) => async (url) => {
    const path = url.replace("moz-extension://fox/", "");
    if (path === "integrity.json") return new Response(list);
    if (!(path in served)) throw new TypeError("NetworkError");
    return new Response(enc(served[path]));
  };

  let fake = fakeBrowser([]);
  const ok = await lib.checkIntegrity(fakeFetch(good));
  assert.equal(ok.ok, true);
  assert.equal(ok.fingerprint, createHash("sha256").update(list).digest("hex"));
  assert.equal(fake.badge.text, "");

  fake = fakeBrowser([]);
  const bad = await lib.checkIntegrity(fakeFetch({ "background.js": "steal()" }));
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.problems, ["background.js was changed", "app/app.js is missing"]);
  assert.equal(fake.store.integrity.ok, false);
  assert.equal(fake.badge.text, "!", "a mismatch sets the red badge");

  fake = fakeBrowser([]);
  const none = await lib.checkIntegrity(async () => { throw new TypeError("NetworkError"); });
  assert.equal(none.ok, false, "a missing integrity.json counts as tampering");
});

// Mozilla's signing re-spaces manifest.json, which 2.0.7 took for tampering in every copy from addons.mozilla.org.
test("the self-integrity check accepts a re-spaced manifest.json, but not a changed one", async () => {
  const { createHash } = await import("node:crypto");
  const { comparableBytes } = await import("../src/core/integrity.js");
  const enc = (t) => new TextEncoder().encode(t);
  const sha = (p, t) => createHash("sha256").update(comparableBytes(p, enc(t))).digest("hex");
  const built = '{\n  "name": "Fox Sake",\n  "permissions": ["storage", "alarms"]\n}\n';
  const files = { "manifest.json": built, "data.json": '{"a": 1}' };
  const list = JSON.stringify({ files: Object.fromEntries(Object.entries(files).map(([p, t]) => [p, sha(p, t)])) });
  const check = (served) => lib.checkIntegrity(async (url) => new Response(enc({ "integrity.json": list, ...files, ...served }[url.replace("moz-extension://fox/", "")])));

  let fake = fakeBrowser([], { integrity: { ok: false, problems: ["manifest.json was changed"] } });
  assert.equal((await check({ "manifest.json": JSON.stringify(JSON.parse(built), null, 4) })).ok, true);
  assert.equal(fake.store.integrity.ok, true, "the false alarm saved by 2.0.7 is cleared");
  assert.equal(fake.badge.text, "");

  fake = fakeBrowser([]);
  assert.deepEqual((await check({ "manifest.json": built.replace('"alarms"', '"alarms", "tabs"') })).problems, ["manifest.json was changed"]);
  assert.deepEqual((await check({ "manifest.json": "not json" })).problems, ["manifest.json was changed"]);
  assert.deepEqual((await check({ "data.json": '{"a":1}' })).problems, ["data.json was changed"], "other files stay byte for byte");
});

// Review 2026-12, finding 5: "This update adds" lists content-script sites and optional → required.
test("an update that adds an <all_urls> content script, or makes <all_urls> required, says so", async () => {
  const { convert } = await import("../src/core/convert.js");
  const { makeZip } = await import("./helpers.js");
  const build = async (m) => (await convert(makeZip({ "manifest.json": JSON.stringify({ manifest_version: 3, name: "x", version: "1", ...m }), "a.js": "1" }), { targetVersion: "140.0" })).meta;
  const v1 = await build({ permissions: ["storage"], optional_host_permissions: ["<all_urls>"] });
  const v2 = await build({ permissions: ["storage"], content_scripts: [{ matches: ["<all_urls>"], js: ["a.js"] }] });
  const v3 = await build({ permissions: ["storage"], host_permissions: ["<all_urls>"] });
  assert.deepEqual(lib.addedPermissions(v2.permissions, v1.permissions, null, v1.permissionsFormat), ["<all_urls> (now required)"]);
  const plain = await build({ permissions: ["storage"] });
  assert.deepEqual(lib.addedPermissions(v2.permissions, plain.permissions, null, plain.permissionsFormat), ["<all_urls>"], "a new <all_urls> content script");
  assert.deepEqual(lib.addedPermissions(v3.permissions, v1.permissions, null, v1.permissionsFormat), ["<all_urls> (now required)"]);
  // A list recorded before 2.0.6 has no content-script sites: what the browser granted fills the gap.
  assert.deepEqual(lib.addedPermissions(v2.permissions, ["storage"], { hostPermissions: ["<all_urls>"] }, 1), []);
  // The CLI reads the installed manifest from the profile and compares the same way.
  const { addedPermissions } = await import("../src/node/pipeline.js");
  assert.deepEqual(addedPermissions(v2.permissions, v1.permissions), ["<all_urls> (now required)"]);
  assert.deepEqual(addedPermissions(v2.permissions, plain.permissions), ["<all_urls>"]);
});

// Found in a real Zen test: a same-version swap moments after Fox Sake's own install fell inside the
// "seen" window. Inside that window the add-on must now give the nonce just recorded.
test("a swap right after Fox Sake's own install is caught at once", async () => {
  const { store } = fakeBrowser([v("5.1")], tracked);
  const now = Date.now();
  await install({ version: "5.1" }, "n1", now);
  assert.equal(await lib.noteInstalled(v("5.1"), now + 1000), "ours");
  const ask = (answers) => async () => answers.shift();
  assert.equal(await lib.noteInstalled(v("5.1"), now + 2000, null, { ask: ask(["n1"]), retryMs: 0 }), "ours", "the same build answers correctly");
  assert.equal(await lib.noteInstalled(v("5.1"), now + 3000, null, { ask: ask([null, "n1"]), retryMs: 0 }), "ours", "a slow start is retried");
  assert.equal(await lib.noteInstalled(v("5.1"), now + 4000, null, { ask: ask(["n2"]), retryMs: 0 }), "foreign", "a swapped build");
  assert.match(store.flagged[ID].reason, /wrong answer/);
});
