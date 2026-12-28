// FS-12: an archive can't hold two files for the same path.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readZip, writeZip, toBytes } from "../src/core/archive.js";
import { convert } from "../src/core/convert.js";

/** A ZIP whose entries are renamed in place afterwards (same length), so any names can be combined. */
function zipWith(names) {
  const placeholders = names.map((n, i) => String.fromCharCode(65 + i).repeat(n.length));
  const bytes = Buffer.from(writeZip(new Map(placeholders.map((p, i) => [p, toBytes(`content ${i}`)]))));
  placeholders.forEach((p, i) => { for (let at; (at = bytes.indexOf(p)) !== -1; ) bytes.write(names[i], at, "latin1"); });
  return new Uint8Array(bytes);
}

for (const names of [
  ["a.js", "a.js"], ["a.js", "A.JS"], ["dir/a.js", "dir\\a.js"], ["dir/a.js", "dir//a.js"], ["a.js", "./a.js"], ["d/./a.js", "d/a.js"],
  ["manifest.json", "manifest.json"], ["manifest.json", "Manifest.json"],
]) {
  test(`refuses ${names.join(" + ")} (FS-12)`, () => assert.throws(() => readZip(zipWith(names)), /two files for the same path/));
}

test("folder entries and different files are fine (FS-12)", () => {
  assert.deepEqual([...readZip(zipWith(["dir/", "DIR/", "dir/a.js", "dir/b.js", "a.js"])).keys()].sort(), ["a.js", "dir/a.js", "dir/b.js"]);
  assert.equal(readZip(zipWith(["constructor", "__proto__x"])).size, 2);
});

test("a conversion of such a package stops (FS-12)", () => assert.rejects(convert(zipWith(["manifest.json", "manifest.json"])), /two files/));
