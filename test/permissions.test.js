// FS-05: a permission Chrome ignores must not start working after conversion.
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { createRequire } from "node:module";
import { convert } from "../src/core/convert.js";
import { FIREFOX_ONLY_PERMISSIONS } from "../src/core/manifest.js";
import { readZip, toText } from "../src/core/archive.js";
import { makeZip } from "./helpers.js";

const build = async (manifest, target = "160.0") => {
  const r = await convert(makeZip({ "manifest.json": JSON.stringify({ manifest_version: 3, name: "x", version: "1", background: { service_worker: "sw.js" }, ...manifest }), "sw.js": "", "bg.js": "" }), { targetVersion: target });
  return { r, m: r.manifest, shim: toText(readZip(r.xpi).get("foxsake/background-shim.js")) };
};

test("the list covers every permission MDN says Firefox has and Chrome doesn't (FS-05)", () => {
  const bcd = createRequire(import.meta.url)("@mdn/browser-compat-data");
  const supported = (s) => [].concat(s ?? []).some((x) => x.version_added && x.version_added !== "preview" && !x.version_removed);
  const missing = Object.entries(bcd.webextensions.manifest.permissions)
    .filter(([k, v]) => k !== "__compat" && supported(v.__compat?.support.firefox) && !supported(v.__compat?.support.chrome))
    .map(([k]) => k.replace("_", ".")) // BCD writes webRequestFilterResponse.serviceWorkerScript with a _
    .filter((k) => k !== "search") // Chrome has it (chrome.search); MDN's Chrome data is missing it
    .filter((k) => !FIREFOX_ONLY_PERMISSIONS.has(k));
  assert.deepEqual(missing, []);
});

test("MV3: webRequestBlocking, Firefox-only permissions and misplaced websites are left out and listed (FS-05)", async () => {
  const { r, m } = await build({
    permissions: ["storage", "webRequest", "webRequestBlocking", "webRequestFilterResponse", "dns", "https://a.example/*"],
    optional_permissions: ["browserSettings", "webRequestBlocking", "tabs"], host_permissions: ["https://b.example/*"],
  });
  assert.deepEqual(m.permissions, ["storage", "webRequest"]);
  assert.deepEqual(m.optional_permissions, ["tabs"]);
  assert.deepEqual(m.host_permissions, ["https://b.example/*"]);
  assert.deepEqual(r.meta.permissionsAdded, []);
  assert.deepEqual(r.meta.permissionsDropped.sort(), ["browserSettings", "dns", "https://a.example/*", "webRequestBlocking", "webRequestFilterResponse"]);
  assert.match(r.report, /Permissions left out: .*dns/);
  assert.ok(!r.meta.shims.includes("web-request-guard"));
});

test("MV2 keeps webRequestBlocking and websites, which Chrome honours there (FS-05)", async () => {
  const { m, r } = await build({ manifest_version: 2, background: { scripts: ["bg.js"] }, permissions: ["webRequest", "webRequestBlocking", "https://a.example/*", "dns"] });
  assert.deepEqual(m.permissions, ["webRequest", "webRequestBlocking", "https://a.example/*"]);
  assert.ok(!r.meta.shims.includes("web-request-guard"));
});

for (const extra of [[], ["webRequestBlocking"]]) {
  test(`login prompts work, other blocking listeners are refused (${extra.length ? "listed" : "not listed"} webRequestBlocking) (FS-05)`, async () => {
    const { m, r, shim } = await build({ permissions: ["webRequest", "webRequestAuthProvider", ...extra] });
    assert.deepEqual(m.permissions, ["webRequest", "webRequestAuthProvider", "webRequestBlocking"]);
    assert.deepEqual(r.meta.permissionsAdded, ["webRequestBlocking"]);
    assert.deepEqual(r.meta.permissionsDropped, []);
    assert.match(r.report, /Permission added: webRequestBlocking/);

    const calls = [];
    const errors = [];
    const ev = (n) => ({ addListener: (...a) => calls.push([n, ...a.slice(1)]), removeListener: (f) => calls.push([`-${n}`, f]), hasListener: () => true });
    const names = ["onBeforeRequest", "onBeforeSendHeaders", "onHeadersReceived", "onAuthRequired", "onCompleted"];
    const api = () => ({ runtime: { id: "x", getURL: () => "", onMessageExternal: ev("x") }, webRequest: { ...Object.fromEntries(names.map((n) => [n, ev(n)])), handlerBehaviorChanged() {}, ResourceType: {} } });
    const ctx = vm.createContext({ chrome: api(), browser: api(), URL, console: { ...console, error: (e) => errors.push(e), warn: (...a) => errors.push(a) } });
    vm.runInContext(shim, ctx);
    calls.length = 0;
    for (const ns of ["chrome", "browser"]) {
      const wr = ctx[ns].webRequest;
      const f = () => {};
      const filter = { urls: ["<all_urls>"] };
      for (const n of names.filter((x) => x !== "onAuthRequired")) {
        wr[n].addListener(f, filter, ["blocking"]);
        wr[n].addListener(f, filter, ["requestHeaders", "asyncBlocking"]);
        wr[n].addListener(f, filter, new Set(["blocking"]));
      }
      let reads = 0; // a list that changes between checking and using it
      wr.onBeforeRequest.addListener(f, filter, { length: 1, get 0() { return reads++ ? "blocking" : "requestBody"; } });
      assert.deepEqual(calls.map((c) => [c[0], [...(c[2] ?? [])]]), [["onBeforeRequest", ["requestBody"]]]);
      assert.equal(errors.length, 12);
      calls.length = errors.length = 0;
      wr.onAuthRequired.addListener(f, filter, ["asyncBlocking"]);
      wr.onCompleted.addListener(f, filter);
      wr.onBeforeRequest.removeListener(f);
      assert.deepEqual(calls.map((c) => c[0]), ["onAuthRequired", "onCompleted", "-onBeforeRequest"]);
      calls.length = 0;
    }
  });
}
