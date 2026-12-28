// FS-13: only the user's account can read out/, and records are replaced in one step.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeZip } from "./helpers.js";

const DIR = mkdtempSync(join(tmpdir(), "foxsake-private-"));
after(() => rmSync(DIR, { recursive: true, force: true }));
const OUT = join(DIR, "out");
process.env.FOXSAKE_OUT = OUT;
const { saveRegistry, loadRegistry, tightenOut, writePrivate } = await import("../src/node/library.js");
const mode = (p) => (statSync(p).mode & 0o777).toString(8);

test("everything a conversion writes is private (FS-13)", () => {
  writeFileSync(join(DIR, "a.zip"), makeZip({ "manifest.json": '{"manifest_version":3,"name":"x","version":"1"}' }));
  mkdirSync(join(DIR, "Zen.app/Contents/MacOS"), { recursive: true });
  writeFileSync(join(DIR, "Zen.app/Contents/MacOS/zen"), "");
  const r = spawnSync("/bin/sh", ["-c", 'umask 000; exec "$@"', "sh", process.execPath, fileURLToPath(new URL("../bin/foxsake.js", import.meta.url)), "convert", join(DIR, "a.zip"), "--no-lint"],
    { encoding: "utf8", timeout: 30_000, env: { ...process.env, HOME: DIR, FOXSAKE_ZEN_APP: join(DIR, "Zen.app") } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(mode(OUT), "700");
  const names = readdirSync(OUT);
  assert.ok(names.includes("registry.json") && names.includes("ids.json") && names.some((n) => n.endsWith(".xpi")) && !names.some((n) => n.endsWith(".tmp")));
  for (const n of names) assert.equal(mode(join(OUT, n)), n === "originals" ? "700" : "600", n);
});

test("files from earlier versions are tightened; links and other files aren't touched (FS-13)", () => {
  const out = join(DIR, "old");
  mkdirSync(join(out, "originals"), { recursive: true });
  mkdirSync(join(out, "logs"));
  const outside = join(DIR, "outside.xpi");
  for (const f of [outside, join(out, "registry.json"), join(out, "x.xpi"), join(out, "notes.txt"), join(out, "originals/a.crx"), join(out, "logs/a.log")]) { writeFileSync(f, "x"); chmodSync(f, 0o644); }
  for (const d of [out, join(out, "originals"), join(out, "logs")]) chmodSync(d, 0o755);
  symlinkSync(outside, join(out, "link.xpi"));
  tightenOut(out);
  for (const d of ["", "originals", "logs"]) assert.equal(mode(join(out, d)), "700", d);
  for (const f of ["registry.json", "x.xpi", "originals/a.crx", "logs/a.log"]) assert.equal(mode(join(out, f)), "600", f);
  assert.equal(mode(outside), "644");
  assert.equal(mode(join(out, "notes.txt")), "644", "not Fox Sake's");
  tightenOut(join(DIR, "missing"));
});

test("a failed write leaves the old registry and no leftovers (FS-13)", () => {
  saveRegistry({ extensions: { a: 1 } });
  assert.throws(() => writePrivate(join(OUT, "registry.json"), Symbol("not writable")));
  assert.deepEqual(loadRegistry(), { extensions: { a: 1 } });
  assert.ok(!readdirSync(OUT).some((n) => n.endsWith(".tmp")));
  // A link in its place is replaced, not written through.
  writeFileSync(join(DIR, "target"), "untouched");
  symlinkSync(join(DIR, "target"), join(OUT, "ln"));
  writePrivate(join(OUT, "ln"), "new");
  assert.equal(readFileSync(join(DIR, "target"), "utf8"), "untouched");
});
