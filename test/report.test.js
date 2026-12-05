// Review 2026-12, finding 7: package contents can't add Markdown or HTML to the report, and lookups
// in Fox Sake's own tables only see their own keys.
import { test } from "node:test";
import assert from "node:assert/strict";
import { convert } from "../src/core/convert.js";
import { mdCode, mdFence, mdText } from "../src/core/report.js";
import { createSupport } from "../src/core/support.js";
import { renderLint } from "../src/node/lint.js";
import { makeZip } from "./helpers.js";

const opts = { targetVersion: "140.0" };
const pkg = (manifest, extra = {}) => makeZip({ "manifest.json": JSON.stringify({ manifest_version: 3, version: "1", ...manifest }), ...extra });

/** The fenced code blocks of a Markdown text, by CommonMark's rule: a fence closes only with at least as many backticks. */
function fencedBlocks(md) {
  const blocks = [];
  const outside = [];
  let open = null;
  for (const line of md.split("\n")) {
    const m = /^(`{3,})(.*)$/.exec(line);
    if (open) {
      if (m && m[1].length >= open.fence.length && !m[2].trim()) { blocks.push(open.lines.join("\n")); open = null; }
      else open.lines.push(line);
    } else if (m) open = { fence: m[1], lines: [] };
    else outside.push(line);
  }
  return { blocks, unclosed: !!open, outside: outside.join("\n") };
}

test("a manifest name with three backticks can't close the manifest fence", async () => {
  const name = "Evil\n```\n</details>\n<img src=https://tracker.example/x>\n````\n# Injected";
  const r = await convert(pkg({ name }), opts);
  const { blocks, unclosed, outside } = fencedBlocks(r.report);
  assert.equal(unclosed, false);
  assert.equal(blocks.length, 2, "before and after manifests, each one block");
  for (const b of blocks) assert.deepEqual(Object.keys(JSON.parse(b)).includes("name"), true, "each block is the whole JSON");
  assert.doesNotMatch(r.report.split("\n")[0], /(^|[^\\])(<img|`)/, "the title is escaped");
  assert.ok(!r.report.split("\n").some((l) => l === "# Injected"), "no injected heading");
  assert.doesNotMatch(outside, /(^|[^\\])(<img|<\/details>\n<img)/, "no raw HTML outside code");
  assert.equal(outside.split("\n").filter((l) => l === "</details>").length, 1, "only Fox Sake's own </details> tag");
});

test("file paths and snippets are code spans nothing inside can close", async () => {
  const r = await convert(pkg({ name: "x", background: { service_worker: "a`b.js" } }, { "a`b.js": "chrome.offscreen.createDocument({}); // ``` <b>" }), opts);
  assert.match(r.report, /``a`b\.js:1``/);
  assert.equal(mdCode("a``b"), "```a``b```");
  assert.equal(mdCode("`x"), "`` `x ``");
  assert.equal(mdFence("````"), "`````\n````\n`````");
  assert.equal(mdText("[link](http://x) <b>|"), "\\[link\\](http://x) \\<b\\>\\|");
});

test("lint messages and file names are escaped too", () => {
  const md = renderLint({ errors: [{ code: "X", message: "<img src=x> [a](b)", file: "a`b<.js" }], warnings: [], notices: [] });
  assert.match(md, /\\<img src=x\\> \\\[a\\\]\(b\)/);
  assert.match(md, /``a`b<\.js``/);
});

test("the permission hasOwnProperty is dropped as unknown", async () => {
  const support = createSupport("140.0");
  for (const k of ["hasOwnProperty", "constructor", "__proto__", "toString"]) {
    assert.equal(support.permission(k), undefined, k);
    assert.equal(support.manifestKey(k), undefined, k);
    assert.equal(support.apiNamespace(k), undefined, k);
    assert.equal(support.apiMember("runtime", k), undefined, k);
  }
  const r = await convert(pkg({ name: "x", permissions: ["storage", "hasOwnProperty", "constructor"] }), opts);
  assert.deepEqual(r.manifest.permissions, ["storage"]);
  assert.match(r.report, /permissions: hasOwnProperty` \| removed .*doesn't recognize it/);
});

test("top-level keys named like Object.prototype members aren't taken for known drops", async () => {
  const r = await convert(pkg({ name: "x", constructor: 1, toString: 2 }), opts);
  assert.equal(Object.hasOwn(r.manifest, "constructor"), false);
  assert.match(r.report, /`constructor` \| removed \| .* \| Not a manifest key Firefox knows/);
});
