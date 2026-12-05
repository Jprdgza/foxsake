// Review 2026-12, finding 4: every converted add-on carries a background shim that answers Fox Sake's
// replacement check with its build's nonce, and only Fox Sake gets that answer.
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { convert } from "../src/core/convert.js";
import { readZip, toText } from "../src/core/archive.js";
import { makeZip } from "./helpers.js";

const opts = { targetVersion: "140.0" };
const zip = (manifest, extra = {}) => makeZip({ "manifest.json": JSON.stringify({ manifest_version: 3, name: "x", version: "1", ...manifest }), ...extra });

/** Runs the background shim against a fake `browser`, returning a way to deliver external messages. */
function runShim(source) {
  const listeners = [];
  const event = { addListener: (f) => listeners.push(f), removeListener: () => {}, hasListener: () => false };
  const browser = { runtime: { id: "me@foxsake", onMessageExternal: event, onMessage: { addListener() {} } } };
  const ctx = vm.createContext({ browser, console, Promise, URL });
  vm.runInContext(source, ctx);
  const deliver = (msg, sender) => listeners.map((f) => f(msg, sender)).filter((r) => r !== undefined);
  return { browser, deliver };
}

test("the check shim is always added, even without a background or any other shim", async () => {
  const r = await convert(zip({}), opts);
  assert.deepEqual(r.manifest.background, { scripts: ["foxsake/background-shim.js"] });
  assert.ok(r.meta.shims.includes("foxsake-check"));
  const withBg = await convert(zip({ background: { service_worker: "sw.js" } }, { "sw.js": "1" }), opts);
  assert.deepEqual(withBg.manifest.background.scripts, ["foxsake/background-shim.js", "sw.js"]);
  const a = await convert(zip({}), opts);
  assert.notEqual(a.nonce, r.nonce, "a new nonce for every build");
  assert.doesNotMatch(r.report, new RegExp(r.nonce), "never in the report");
  assert.ok(!JSON.stringify(r.meta).includes(r.nonce), "never in meta (which is saved with the report)");
});

test("the shim answers only Fox Sake, and hides the check from the extension's own listeners", async () => {
  const r = await convert(zip({}), { ...opts, nonce: "0123456789abcdef0123456789abcdef" });
  const source = toText(readZip(r.xpi).get("foxsake/background-shim.js"));
  const { browser, deliver } = runShim(source);
  const seen = [];
  browser.runtime.onMessageExternal.addListener((msg) => { seen.push(msg); return Promise.resolve("extension's own answer"); });

  const fromFoxSake = deliver({ type: "foxsake-check" }, { id: "button@foxsake" });
  assert.equal(fromFoxSake.length, 1, "only the shim answers");
  assert.equal((await fromFoxSake[0]).foxsakeNonce, "0123456789abcdef0123456789abcdef");
  assert.deepEqual(seen, [], "the extension never sees Fox Sake's check");

  const fromOther = deliver({ type: "foxsake-check" }, { id: "evil@example" });
  assert.equal(fromOther.length, 1);
  assert.equal(await fromOther[0], "extension's own answer", "anyone else gets no nonce");
});

test("the nonce is only in the background shim and foxsake/source.json", async () => {
  const r = await convert(zip({ content_scripts: [{ matches: ["https://a.example/*"], js: ["cs.js"] }], action: { default_popup: "p.html" }, storage: { managed_schema: "s.json" } },
    { "cs.js": "chrome.storage.managed.get()", "p.html": "<html><head></head></html>", "s.json": "{}" }), opts);
  const files = readZip(r.xpi);
  const holders = [...files].filter(([, b]) => toText(b).includes(r.nonce)).map(([p]) => p).sort();
  assert.deepEqual(holders, ["foxsake/background-shim.js", "foxsake/source.json"]);
  assert.ok(files.has("foxsake/content-shim.js") && files.has("foxsake/page-shim.js"));
});
