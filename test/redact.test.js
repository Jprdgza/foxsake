// Review 2026-12, finding 3: the random part of a converted add-on's ID never appears in output a
// person might share (the report, the CLI's terminal output).
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { convert } from "../src/core/convert.js";
import { redactId, redactText } from "../src/core/ids.js";
import { sourceName } from "../src/core/report.js";
import { makeZip, makeCrx3, signingKey } from "./helpers.js";

// Set before anything loads src/node/library.js, which reads it once.
const OUT_DIR = mkdtempSync(join(tmpdir(), "foxsake-redact-out-"));
process.env.FOXSAKE_OUT = OUT_DIR;
after(() => rmSync(OUT_DIR, { recursive: true, force: true }));

const RANDOM_SUFFIX = /-[0-9a-f]{16}@foxsake/;

function pkg() {
  const manifest = {
    manifest_version: 3, name: "Leaky", version: "1.0",
    externally_connectable: { ids: ["abcdefghijklmnopabcdefghijklmnop"], matches: ["https://example.com/*"] },
  };
  return makeCrx3(makeZip({ "manifest.json": JSON.stringify(manifest), "bg.js": "chrome.runtime.onMessageExternal.addListener(() => {});" }), signingKey());
}

test("redactId hides only the random part", () => {
  const A = "abcdefghijklmnopabcdefghijklmnop";
  assert.equal(redactId(`${A}-0011223344556677@foxsake`), `${A}-…@foxsake`);
  assert.equal(redactId(`${A}@foxsake`), `${A}@foxsake`, "a legacy ID has nothing secret");
  assert.equal(redactId("local-0123456789abcdef-8899aabbccddeeff@foxsake"), "local-0123456789abcdef-…@foxsake");
});

test("the report has no random ID suffix, not even in the after-manifest", async () => {
  const r = await convert(pkg(), { targetVersion: "140.0" });
  assert.match(r.meta.geckoId, RANDOM_SUFFIX);
  assert.doesNotMatch(r.report, RANDOM_SUFFIX);
  assert.ok(!r.report.includes(r.meta.geckoId.split("-")[1].slice(0, 16)));
  assert.ok(r.report.includes(`${r.meta.idBase}-…@foxsake`));
  assert.match(r.report, /"id": "[a-p]{32}-…@foxsake"/, "the after-manifest is redacted too");
  // The package itself keeps the real ID (it has to).
  assert.equal(r.manifest.browser_specific_settings.gecko.id, r.meta.geckoId);
});

test("the CLI's output and saved report have no random ID suffix", async () => {
  const dir = mkdtempSync(join(tmpdir(), "foxsake-redact-"));
  try {
    const input = join(dir, "leaky.crx");
    writeFileSync(input, pkg());
    const { doConvert, output } = await import("../src/node/pipeline.js");
    const said = [];
    output.say = (...a) => said.push(a.join(" "));
    const { meta, reportPath } = await doConvert(input, { "no-lint": true });
    assert.match(meta.geckoId, RANDOM_SUFFIX);
    const text = said.join("\n");
    assert.match(text, /Firefox ID: [a-p]{32}-…@foxsake/);
    assert.doesNotMatch(text, RANDOM_SUFFIX);
    assert.doesNotMatch(readFileSync(reportPath, "utf8"), RANDOM_SUFFIX);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("wherever long values are cut, no piece of the random part follows the base ID (FS-06)", async () => {
  const base = "abcdefghijklmnopabcdefghijklmnop";
  const random = "9f8e7d6c5b4a3921";
  const key = signingKey();
  const chromeId = (await convert(makeCrx3(makeZip({ "manifest.json": '{"manifest_version":3,"name":"x","version":"1"}' }), key), {})).meta.chromeId;
  const pieces = Array.from({ length: 13 }, (_, i) => random.slice(i, i + 4));
  for (let pad = 0; pad <= 200; pad++) {
    // The old block goes through the "before" column, the new one through "after".
    const gecko = { pad: "x".repeat(pad), id: `${chromeId}-${random}@foxsake` };
    const r = await convert(makeCrx3(makeZip({ "manifest.json": JSON.stringify({ manifest_version: 3, name: "x", version: "1", browser_specific_settings: { gecko } }) }), key),
      { knownIds: { [chromeId]: gecko.id } });
    assert.equal(r.meta.geckoId, gecko.id);
    for (const p of pieces) assert.ok(!r.report.includes(p), `pad ${pad}: "${p}" is in the report`);
  }
  assert.equal(redactText(`a ${base}-9f8e b 5b4a3921@foxsake c ${random} d`, `${base}-${random}@foxsake`), `a ${base}-… b …@foxsake c … d`);
});

test("the report names the file or folder, never the path to it (FS-06)", async () => {
  assert.equal(sourceName("/Users/someone/Secret Project/ext.zip"), "ext.zip");
  assert.equal(sourceName("C:\\Users\\someone\\ext\\"), "ext");
  assert.equal(sourceName("https://chromewebstore.google.com/detail/abc"), "https://chromewebstore.google.com/detail/abc");
  const r = await convert(pkg(), { source: "/Users/someone/Secret Project/ext.zip" });
  assert.match(r.report, /\| Source \| `ext\.zip`/);
  assert.doesNotMatch(r.report, /someone|Secret Project/);
  const dir = mkdtempSync(join(tmpdir(), "foxsake-source-"));
  const { doConvert, output } = await import("../src/node/pipeline.js");
  output.say = () => {};
  const input = join(dir, "leaky.crx");
  writeFileSync(input, pkg());
  const { reportPath } = await doConvert(input, {}); // with lint, whose messages could quote paths
  const report = readFileSync(reportPath, "utf8");
  for (const p of [dir, homedir(), tmpdir()]) assert.ok(!report.includes(p), p);
  rmSync(dir, { recursive: true });
});
