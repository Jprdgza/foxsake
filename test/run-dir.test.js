// FS-09: `foxsake run` unpacks into its own new folder and never deletes anything else in out/.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isStrictlyInside, removeRunDir, unpackForRun } from "../src/node/run-dir.js";
import { readZip } from "../src/core/archive.js";
import { makeZip } from "./helpers.js";

const snapshot = (dir) => readdirSync(dir, { recursive: true }).sort();

test("files named ...xpi, ..xpi and .xpi leave the rest of out/ alone (FS-09)", () => {
  const out = mkdtempSync(join(tmpdir(), "foxsake-run-"));
  try {
    mkdirSync(join(out, "run", "other"), { recursive: true });
    mkdirSync(join(out, "originals"));
    for (const f of ["registry.json", "ids.json", "originals/a.crx", "run/other/keep.txt"]) writeFileSync(join(out, f), "keep");
    const before = snapshot(out);
    const files = readZip(makeZip({ "manifest.json": "{}", "a/b.js": "1", "..foo/c.js": "2" }));
    for (const name of ["...xpi", "..xpi", ".xpi", "normal.xpi"]) {
      const { dir, name: shown } = unpackForRun(join(out, name), files, out);
      assert.ok(isStrictlyInside(join(out, "run"), dir));
      assert.match(shown, /^[\w][\w.-]*$/, "safe in a log file name");
      assert.equal(readFileSync(join(dir, "a/b.js"), "utf8"), "1");
      assert.ok(existsSync(join(dir, "..foo/c.js")), "a name that only starts with .. is fine");
      removeRunDir(dir, out);
      assert.deepEqual(snapshot(out), before, name);
    }
    symlinkSync(join(out, "originals"), join(out, "run", "link"));
    for (const bad of [out, join(out, "run"), join(out, "run", ".."), join(out, "originals"), join(out, "run", "link")]) {
      assert.throws(() => removeRunDir(bad, out), /isn't inside/, bad);
    }
    assert.ok(existsSync(join(out, "originals/a.crx")));
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
