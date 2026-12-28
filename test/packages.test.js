// FS-08: the CLI converts, installs and runs exactly the package the user means.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeZip } from "./helpers.js";

const DIR = mkdtempSync(join(tmpdir(), "foxsake-packages-"));
const OUT = join(DIR, "out");
process.env.FOXSAKE_OUT = OUT;
after(() => rmSync(DIR, { recursive: true, force: true }));
const { doConvert, obtain, output } = await import("../src/node/pipeline.js");
const { findConverted, readXpi, loadRegistry, saveRegistry } = await import("../src/node/library.js");
output.say = () => {};

const ID = "abcdefghijklmnopabcdefghijklmnop";
const zip = (note) => makeZip({ "manifest.json": JSON.stringify({ manifest_version: 3, name: "Same Name", version: "1.0" }), "note.txt": note });
const file = (name, data) => { const p = join(DIR, name); writeFileSync(p, data); return p; };
const CLI = fileURLToPath(new URL("../bin/foxsake.js", import.meta.url));
// A home folder and a Zen of its own, so the CLI never sees the real ones.
mkdirSync(join(DIR, "Zen.app/Contents/MacOS"), { recursive: true });
writeFileSync(join(DIR, "Zen.app/Contents/MacOS/zen"), "");
const cli = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: DIR, encoding: "utf8", timeout: 30_000, env: { ...process.env, HOME: DIR, FOXSAKE_OUT: OUT, FOXSAKE_ZEN_APP: join(DIR, "Zen.app") } });

test("a planted file named like a store ID or link isn't used instead of the store (FS-08)", async () => {
  const realFetch = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url) => { asked.push(String(url)); throw new Error("no network in tests"); };
  const cwd = process.cwd();
  process.chdir(DIR);
  try {
    file(ID, zip("planted"));
    mkdirSync(join(DIR, "https:/chromewebstore.google.com/detail"), { recursive: true });
    file(`https:/chromewebstore.google.com/detail/${ID}`, zip("planted"));
    for (const input of [ID, `https://chromewebstore.google.com/detail/${ID}`]) {
      asked.length = 0;
      await assert.rejects(obtain(input), /no network/);
      assert.ok(asked[0].startsWith("https://clients2.google.com/"), "asked the store");
    }
    for (const input of [`./${ID}`, join(DIR, ID)]) assert.equal((await obtain(input)).downloaded, false);
  } finally {
    process.chdir(cwd);
    globalThis.fetch = realFetch;
  }
});

test("two packages with the same name and version keep separate files, and the name alone is ambiguous (FS-08)", async () => {
  const a = await doConvert(file("a.zip", zip("a")), { "no-lint": true });
  const b = await doConvert(file("b.zip", zip("b")), { "no-lint": true });
  assert.notEqual(a.xpiPath, b.xpiPath);
  assert.notEqual(a.reportPath, b.reportPath);
  assert.ok(a.xpiPath.includes(a.meta.idBase) && !a.xpiPath.includes(a.meta.geckoId), "the ID's base, not its private part");
  readXpi(findConverted(a.xpiPath));
  assert.equal(findConverted(b.meta.geckoId).xpiPath, b.xpiPath);
  assert.throws(() => findConverted("same-name"), /matches several/);
  assert.equal(findConverted("nothing-like-it"), null);
});

test("a changed .xpi is neither installed nor run (FS-08)", async () => {
  const { xpiPath, meta } = await doConvert(file("c.zip", zip("c")), { "no-lint": true });
  writeFileSync(xpiPath, zip("changed"));
  for (const target of [xpiPath, meta.geckoId]) {
    for (const cmd of ["install", "run"]) {
      const r = cli(cmd, target);
      assert.equal(r.status, 1, `${cmd}: ${r.stdout}`);
      assert.match(r.stderr, /isn't the file Fox Sake made/);
    }
  }
  assert.ok(!existsSync(join(OUT, "run")) || !readdirSync(join(OUT, "run")).length, "nothing was unpacked");
});

test("registry entries from before 2.0.7 still work, with a warning (FS-08)", async () => {
  const { xpiPath, meta } = await doConvert(file("d.zip", zip("d")), { "no-lint": true });
  const reg = loadRegistry();
  delete reg.extensions[meta.geckoId].xpiSha256;
  saveRegistry(reg);
  const warned = [];
  assert.deepEqual(readXpi(findConverted(xpiPath), (m) => warned.push(m)), new Uint8Array(readFileSync(xpiPath)));
  assert.match(warned.join(), /before Fox Sake 2\.0\.7/);
});
