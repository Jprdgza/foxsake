// FS-02: websites must not be able to read the converted add-on's Firefox ID or nonce through
// web_accessible_resources.
import { test } from "node:test";
import assert from "node:assert/strict";
import { convert } from "../src/core/convert.js";
import { readZip, toText } from "../src/core/archive.js";
import { assertNothingPrivateAccessible, globMatcher } from "../src/core/war.js";
import { makeZip } from "./helpers.js";

const FILES = {
  "sw.js": "1", "img/a.png": "A", "img/deep/b c.png": "B", "data.json": "{}", "lib/x.js": "x", "page.html": "<html><head></head></html>",
  "foxsake/theirs.txt": "a folder of the extension's own with this name", "weird*.png": "W",
};
const build = async (mv, resources) => {
  const war = mv === 2 ? resources : [{ resources, matches: ["<all_urls>"] }];
  const bg = mv === 2 ? { scripts: ["sw.js"] } : { service_worker: "sw.js" };
  const r = await convert(makeZip({ "manifest.json": JSON.stringify({ manifest_version: mv, name: "x", version: "1", background: bg, web_accessible_resources: war }), ...FILES }), { targetVersion: "140.0" });
  const files = readZip(r.xpi);
  const m = JSON.parse(toText(files.get("manifest.json")));
  const list = (m.web_accessible_resources ?? []).flatMap((e) => (typeof e === "string" ? [e] : e.resources));
  return { r, files, m, list };
};

for (const mv of [2, 3]) {
  test(`MV${mv}: patterns become exact files of the original package (FS-02)`, async () => {
    const all = ["data.json", "img/a.png", "img/deep/b c.png", "img/deep/b%20c.png", "lib/x.js", "page.html", "sw.js"];
    const cases = [
      [["*"], all], [["/*"], all], [["**"], all],
      [["*.json"], ["data.json"]],
      [["*.js"], ["lib/x.js", "sw.js"]],
      [["img/*"], ["img/a.png", "img/deep/b c.png", "img/deep/b%20c.png"]],
      [["*.png"], ["img/a.png", "img/deep/b c.png", "img/deep/b%20c.png"]],
      [["img/a.png", "/lib/x.js"], ["img/a.png", "lib/x.js"]],
      [["page.html"], ["page.html"]],
      [["foxsake/*"], []], [["foxsake/source.json"], []], [["manifest.json"], []], [["/manifest.json"], []], [["manifest%2Ejson"], []],
      [["Manifest.JSON"], []], [["weird*.png"], []], [["missing.png"], []],
    ];
    for (const [patterns, expected] of cases) {
      const { r, files, m, list } = await build(mv, patterns);
      assert.deepEqual(list, expected, JSON.stringify(patterns));
      if (!expected.length) assert.equal(m.web_accessible_resources, undefined, "empty entries are dropped");
      for (const p of list) {
        const text = toText(files.get(decodeURIComponent(p)));
        assert.ok(!text.includes(r.nonce) && !text.includes(r.meta.geckoId), `${p} is clean`);
      }
      if (patterns[0].includes("*")) assert.match(r.report, /web_accessible_resources/, "listed in the report");
    }
  });
}

test("MV3 entries keep their matches and other settings (FS-02)", async () => {
  const r = await convert(makeZip({ "manifest.json": JSON.stringify({ manifest_version: 3, name: "x", version: "1", web_accessible_resources: [
    { resources: ["nothing/*"], matches: ["https://a.example/*"] }, { resources: ["img/*"], matches: ["https://b.example/*"] }] }), "img/a.png": "" }), { targetVersion: "140.0" });
  assert.deepEqual(r.manifest.web_accessible_resources, [{ resources: ["img/a.png"], matches: ["https://b.example/*"] }]);
});

test("a finished package that would expose the ID or nonce is refused (FS-02)", () => {
  const files = new Map([["a.js", new TextEncoder().encode("const n = 'SECRET1'")], ["manifest.json", new TextEncoder().encode("{}")]]);
  assert.throws(() => assertNothingPrivateAccessible({ web_accessible_resources: ["a.js"] }, files, ["secret1"]), /private/);
  assert.throws(() => assertNothingPrivateAccessible({ web_accessible_resources: [{ resources: ["*.json"] }] }, files, ["zzz"]), /private/);
  assert.doesNotThrow(() => assertNothingPrivateAccessible({ web_accessible_resources: ["a.js"] }, files, ["zzz", null]));
});

test("patterns follow Firefox's rule: anchored, * crosses folders, ? is literal (FS-02)", () => {
  const yes = [["*.js", "a/b.js"], ["a*b*c", "a-b-b-c"], ["a**c", "ac"], ["*", ""], ["/x", "x"], ["a.b*", "a.b"]];
  const no = [["b.js", "a/b.js"], ["a?.js", "ab.js"], ["ab*ba", "aba"], ["a*b*b", "ab"], ["a.b", "axb"]];
  for (const [g, p] of yes) assert.ok(globMatcher(g)(p), `${g} ~ ${p}`);
  for (const [g, p] of no) assert.ok(!globMatcher(g)(p), `${g} !~ ${p}`);
  const t = Date.now();
  globMatcher("*a".repeat(5000) + "*b")("a".repeat(100_000));
  assert.ok(Date.now() - t < 1000);
});
