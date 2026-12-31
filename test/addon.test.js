import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readZip, toText } from "../src/core/archive.js";
import { FOXSAKE_VERSION } from "../src/core/convert.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const addonManifest = JSON.parse(readFileSync(join(ROOT, "addon", "manifest.json"), "utf8"));

test("CLI, converter and add-on report the same version", () => {
  assert.equal(pkg.version, FOXSAKE_VERSION);
  assert.equal(addonManifest.version, FOXSAKE_VERSION);
});

test("add-on build bundles the converter core unchanged", () => {
  execFileSync(process.execPath, [join(ROOT, "scripts", "build-addon.js")], { stdio: "pipe" });
  const files = readZip(readFileSync(join(ROOT, "out", `foxsake-${FOXSAKE_VERSION}.xpi`)));
  for (const f of readdirSync(join(ROOT, "src", "core")).filter((f) => f.endsWith(".js"))) {
    const original = readFileSync(join(ROOT, "src", "core", f), "utf8");
    const bundled = toText(files.get(`lib/core/${f}`));
    assert.equal(bundled, original.replace(/from "fflate";/g, 'from "../fflate.js";'), f);
  }
  for (const p of ["manifest.json", "background.js", "content.js", "app/app.html", "app/app.js", "app/worker.js", "lib/fflate.js", "lib/core/generated/assets.js"]) {
    assert.ok(files.has(p), p);
  }
});

test("add-on asks only for the permissions it uses", () => {
  assert.deepEqual(addonManifest.permissions.sort(), ["alarms", "management", "storage"]);
  assert.deepEqual(addonManifest.host_permissions, ["https://clients2.google.com/*", "https://clients2.googleusercontent.com/*"]);
  assert.deepEqual(addonManifest.browser_specific_settings.gecko.data_collection_permissions, { required: ["none"] });
});

test("add-on pages never build HTML from strings", () => {
  for (const f of ["background.js", "content.js", "app/app.js", "app/library.js", "app/worker.js"]) {
    const src = readFileSync(join(ROOT, "addon", f), "utf8");
    assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/, f);
  }
});

test("the library only lists add-ons this Fox Sake converted (FS-5)", async () => {
  execFileSync(process.execPath, [join(ROOT, "scripts", "build-addon.js")], { stdio: "pipe" });
  const ours = "abcdefghijklmnopabcdefghijklmnop@foxsake";
  const local = "local-0123456789abcdef@foxsake";
  const sideloaded = "ponmlkjihgfedcbaponmlkjihgfedcba@foxsake";
  globalThis.browser = {
    management: { getAll: async () => [
      { id: ours, type: "extension", name: "Ours", version: "1", enabled: true },
      { id: local, type: "extension", name: "Local", version: "1", enabled: true },
      { id: sideloaded, type: "extension", name: "Sideloaded", version: "1", enabled: true },
      { id: "button@foxsake", type: "extension", name: "Fox Sake", version: "2", enabled: true },
    ] },
    storage: { local: { get: async () => ({ reports: { [ours]: {}, [local]: {}, "gone@foxsake": {} } }) } },
  };
  try {
    const { convertedAddons } = await import(join(ROOT, "out", "addon", "app", "library.js"));
    const list = await convertedAddons();
    assert.deepEqual(list.map((a) => a.id), [local, ours]);
    assert.equal(list.find((a) => a.id === ours).chromeId, "abcdefghijklmnopabcdefghijklmnop");
    assert.equal(list.find((a) => a.id === local).chromeId, null);
  } finally {
    delete globalThis.browser;
  }
});

test("the converter page lists other add-ons worth protecting, read-only (FS-7)", async () => {
  execFileSync(process.execPath, [join(ROOT, "scripts", "build-addon.js")], { stdio: "pipe" });
  const converted = "abcdefghijklmnopabcdefghijklmnop@foxsake";
  const calls = [];
  const management = new Proxy({
    getAll: async () => [
      { id: "pw@example", type: "extension", name: "Password Manager", enabled: true, permissions: ["nativeMessaging", "storage"], hostPermissions: [] },
      { id: "bridge@example", type: "extension", name: "AI Bridge", enabled: false, permissions: [], hostPermissions: ["<all_urls>"] },
      { id: "wide@example", type: "extension", name: "Wide", enabled: true, permissions: [], hostPermissions: ["*://*/*"] },
      { id: "narrow@example", type: "extension", name: "Narrow", enabled: true, permissions: ["tabs"], hostPermissions: ["https://example.com/*", "*://*.example.com/*"] },
      { id: converted, type: "extension", name: "Converted", enabled: true, permissions: ["nativeMessaging"], hostPermissions: ["<all_urls>"] },
      { id: "button@foxsake", type: "extension", name: "Fox Sake", enabled: true, permissions: [], hostPermissions: [] },
      { id: "theme@example", type: "theme", name: "Theme", enabled: true, permissions: [], hostPermissions: ["<all_urls>"] },
    ],
  }, { get: (t, k) => { calls.push(k); return t[k]; } });
  globalThis.browser = { management, storage: { local: { get: async () => ({ reports: { [converted]: {} } }) } } };
  try {
    const { sharedProfileRisks } = await import(join(ROOT, "out", "addon", "app", "library.js") + "?fs7");
    const { risky, convertedInstalled } = await sharedProfileRisks();
    assert.deepEqual(risky.map((a) => a.id), ["bridge@example", "pw@example", "wide@example"]);
    assert.deepEqual(risky.find((a) => a.id === "pw@example").reasons, ["talks to programs on your computer"]);
    assert.deepEqual(risky.find((a) => a.id === "bridge@example").reasons, ["can read and change all websites"]);
    assert.equal(convertedInstalled, true);
    assert.deepEqual([...new Set(calls)], ["getAll"], "only reads; never calls setEnabled or uninstall");
  } finally {
    delete globalThis.browser;
  }
});

test("the converter page never changes other add-ons", () => {
  for (const f of ["background.js", "app/app.js", "app/library.js"]) {
    const src = readFileSync(join(ROOT, "addon", f), "utf8");
    assert.doesNotMatch(src, /management\.(setEnabled|uninstall)\b/, f);
  }
});

test("the add-on build lists the SHA-256 of every file in integrity.json (review 2026-12, finding 2)", async () => {
  const { createHash } = await import("node:crypto");
  const { comparableBytes } = await import("../src/core/integrity.js");
  const out = execFileSync(process.execPath, [join(ROOT, "scripts", "build-addon.js")], { encoding: "utf8" });
  const xpiBytes = readFileSync(join(ROOT, "out", `foxsake-${FOXSAKE_VERSION}.xpi`));
  assert.match(out, new RegExp(`SHA-256 of the \\.xpi: +${createHash("sha256").update(xpiBytes).digest("hex")}`));
  const files = readZip(xpiBytes);
  const { files: list } = JSON.parse(toText(files.get("integrity.json")));
  assert.deepEqual(Object.keys(list).sort(), [...files.keys()].filter((p) => p !== "integrity.json").sort());
  for (const [p, sha] of Object.entries(list)) assert.equal(createHash("sha256").update(comparableBytes(p, files.get(p))).digest("hex"), sha, p);
});

test("foxsake doctor finds Fox Sake 1.0 helper registrations (review 2026-12, finding 2)", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { findLegacyNativeHosts, removeLegacyNativeHosts, nativeHostDirs } = await import("../src/node/doctor.js");
  const home = mkdtempSync(join(tmpdir(), "foxsake-home-"));
  const out = join(home, "out");
  try {
    assert.deepEqual(findLegacyNativeHosts({ home, out }), []);
    const reg = JSON.stringify({ name: "foxsake", path: "/x/foxsake-host.sh", type: "stdio", allowed_extensions: ["button@foxsake"] });
    for (const d of nativeHostDirs(home)) {
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, "foxsake.json"), reg);
      writeFileSync(join(d, "zenbridge.json"), "{}");
    }
    mkdirSync(join(out, "native"), { recursive: true });
    writeFileSync(join(out, "native", "foxsake-host.sh"), "#!/bin/sh\n");
    const found = findLegacyNativeHosts({ home, out });
    assert.equal(found.length, 3);
    assert.match(found[0].what, /starts \/x\/foxsake-host\.sh for button@foxsake/);
    removeLegacyNativeHosts(found);
    assert.deepEqual(findLegacyNativeHosts({ home, out }), []);
    for (const d of nativeHostDirs(home)) assert.ok(existsSync(join(d, "zenbridge.json")), "other helpers are left alone");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("hidden elements stay hidden even when their style sets display (found in a Zen test, 2026-12)", () => {
  const css = readFileSync(join(ROOT, "addon", "app", "app.css"), "utf8");
  assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important;?\s*\}/);
});

test("the add-on's pages can only load their own files and reach Google's download servers (FS-16)", () => {
  const m = JSON.parse(readFileSync(new URL("../addon/manifest.json", import.meta.url), "utf8"));
  const csp = Object.fromEntries(m.content_security_policy.extension_pages.split(";").map((d) => { const [k, ...v] = d.trim().split(/\s+/); return [k, v.join(" ")]; }));
  assert.deepEqual(csp, {
    "default-src": "'none'", "script-src": "'self'", "worker-src": "'self'", "style-src": "'self'", "img-src": "'self'",
    "connect-src": "'self' https://clients2.google.com https://clients2.googleusercontent.com", "form-action": "'none'", "base-uri": "'none'",
  });
});
