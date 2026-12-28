// FS-03: pages in the manifest's sandbox.pages never run as normal extension pages.
import { test } from "node:test";
import assert from "node:assert/strict";
import { convert } from "../src/core/convert.js";
import { readZip, toText } from "../src/core/archive.js";
import { makeZip } from "./helpers.js";

const SECRET_PAGE = '<!DOCTYPE html>\n<html><head><script src="in.js"></script></head><body>inner</body></html>';
const build = async (pages, targetVersion, { files = {}, manifest = {}, ...opts } = {}) => {
  const r = await convert(makeZip({
    "manifest.json": JSON.stringify({
      manifest_version: 3, name: "x", version: "1", background: { service_worker: "sw.js" }, sandbox: { pages },
      side_panel: { default_path: "panel.html" }, ...manifest, // side_panel: makes sure a page shim exists
    }),
    "sw.js": "", "panel.html": "<html><head></head></html>", "Sub/Box.html": SECRET_PAGE, "Sub/in.js": "1", ...files,
  }), { targetVersion, ...opts });
  const out = readZip(r.xpi);
  return { r, out, m: JSON.parse(toText(out.get("manifest.json"))), text: (p) => toText(out.get(p)) };
};

for (const target of ["140.0", "153.0", "153.9"]) {
  for (const listed of ["Sub/Box.html", "/Sub/Box.html", "//sub/BOX.html", "sub/*", "Sub/Box.html?x=1"]) {
    test(`Firefox ${target}, "${listed}": the page is moved behind a sandboxed frame (FS-03)`, async () => {
      const { m, out, text, r } = await build([listed], target);
      assert.equal(m.sandbox, undefined);
      assert.match(text("Sub/Box.html"), /data-foxsake-page="Box\.foxsake-sandboxed\.html"><script src="\/foxsake\/sandbox-wrapper\.js">/);
      assert.doesNotMatch(text("Sub/Box.html"), /inner|in\.js|page-shim/);
      const inner = text("Sub/Box.foxsake-sandboxed.html");
      assert.match(inner, /^<!doctype html><meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-inline' 'unsafe-eval'; child-src 'self'">/);
      assert.match(inner, /inner/);
      assert.doesNotMatch(inner, /page-shim/, "no shim in the sandboxed page");
      assert.match(text("panel.html"), /page-shim/, "other pages still get theirs");
      const wrapper = text("foxsake/sandbox-wrapper.js");
      assert.match(wrapper, /setAttribute\("sandbox", "allow-scripts"\)/);
      assert.ok(out.has("Sub/in.js"));
      assert.match(r.report, /Shown in a sandboxed frame/);
      assert.equal(m.browser_specific_settings.gecko.strict_min_version, "128.0");
    });
  }
}

for (const target of ["154.0", "160.0"]) {
  test(`Firefox ${target}: the native key, exact names, and no older Firefox (FS-03)`, async () => {
    const { m, out, text } = await build(["/sub/box.HTML"], target, { manifest: { content_security_policy: { sandbox: "sandbox allow-scripts; script-src 'self'" } } });
    assert.deepEqual(m.sandbox.pages, ["Sub/Box.html"]);
    assert.equal(m.browser_specific_settings.gecko.strict_min_version, "154.0");
    assert.equal(m.content_security_policy.sandbox, "sandbox allow-scripts; script-src 'self'");
    assert.equal(text("Sub/Box.html"), SECRET_PAGE, "unchanged: no shim, no wrapper");
    assert.ok(!out.has("foxsake/sandbox-wrapper.js"));
  });
}

test("the extension's own sandbox policy is kept in the wrapped page (FS-03)", async () => {
  const { m, text } = await build(["Sub/Box.html"], "140.0", { manifest: { content_security_policy: { sandbox: 'sandbox allow-scripts; script-src "x" \'self\'; frame-ancestors *' } } });
  assert.match(text("Sub/Box.foxsake-sandboxed.html"), /content="script-src &quot;x&quot; 'self'">/);
  assert.equal(m.content_security_policy, undefined);
});

test("a wrapped page that websites may load exposes only the wrapper (FS-03, FS-02)", async () => {
  const { m } = await build(["Sub/Box.html"], "140.0", { manifest: { web_accessible_resources: [{ resources: ["Sub/*.html"], matches: ["<all_urls>"] }] } });
  assert.deepEqual(m.web_accessible_resources[0].resources, ["Sub/Box.html"]);
});

test("pages that can't be wrapped stop the conversion unless the user agrees (FS-03)", async () => {
  const files = { "box.svg": "<svg xmlns='http://www.w3.org/2000/svg'/>" };
  await assert.rejects(build(["box.svg", "Sub/Box.html"], "140.0", { files }), (e) => e.code === "unsandboxed" && /box\.svg/.test(e.message) && !/Box\.html/.test(e.message));
  const { r } = await build(["box.svg"], "140.0", { files, allowUnsandboxed: true });
  assert.deepEqual(r.meta.unsandboxed, ["box.svg"]);
  assert.match(r.report, /NOT ISOLATED: box\.svg/);
  await assert.doesNotReject(build(["box.svg"], "160.0", { files }), "native support isolates it");
});

test("the CLI needs --allow-unsandboxed for that (FS-03)", async () => {
  const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { execFileSync } = await import("node:child_process");
  const dir = mkdtempSync(join(tmpdir(), "foxsake-sbx-"));
  try {
    writeFileSync(join(dir, "e.zip"), makeZip({ "manifest.json": JSON.stringify({ manifest_version: 3, name: "x", version: "1", sandbox: { pages: ["b.svg"] } }), "b.svg": "<svg/>" }));
    // A fake Zen built on Firefox 140.
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(dir, "Zen.app/Contents/MacOS"), { recursive: true });
    mkdirSync(join(dir, "Zen.app/Contents/Resources"), { recursive: true });
    writeFileSync(join(dir, "Zen.app/Contents/MacOS/zen"), "");
    writeFileSync(join(dir, "Zen.app/Contents/Resources/application.ini"), "MaxVersion=140.0\n");
    const cli = (...a) => execFileSync(process.execPath, [new URL("../bin/foxsake.js", import.meta.url).pathname, "convert", join(dir, "e.zip"), "--no-lint", ...a],
      { encoding: "utf8", stdio: "pipe", env: { ...process.env, HOME: dir, FOXSAKE_OUT: join(dir, "out"), FOXSAKE_ZEN_APP: join(dir, "Zen.app") } });
    assert.throws(() => cli(), (e) => /--allow-unsandboxed/.test(e.stderr));
    assert.match(cli("--allow-unsandboxed"), /Not isolated/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
