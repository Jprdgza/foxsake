// Review 2026-12, finding 3: the random part of a converted add-on's ID never appears in output a
// person might share (the report, the CLI's terminal output).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { convert } from "../src/core/convert.js";
import { redactId } from "../src/core/ids.js";
import { makeZip, makeCrx3, signingKey } from "./helpers.js";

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
  process.env.FOXSAKE_OUT = join(dir, "out");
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
    delete process.env.FOXSAKE_OUT;
    rmSync(dir, { recursive: true, force: true });
  }
});
