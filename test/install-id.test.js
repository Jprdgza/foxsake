// FS-10: `foxsake install` finds the installed add-on whichever manifest key holds the ID.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeZip } from "./helpers.js";

const DIR = mkdtempSync(join(tmpdir(), "foxsake-install-"));
after(() => rmSync(DIR, { recursive: true, force: true }));
process.env.FOXSAKE_OUT = join(DIR, "out");
const { readMetaFromXpi } = await import("../src/node/pipeline.js");

const ID = "abcdefghijklmnopabcdefghijklmnop@foxsake";
const xpi = (extra, version = "1.0") => makeZip({ "manifest.json": JSON.stringify({ manifest_version: 2, name: "x", version, ...extra }) });
const gecko = (id) => ({ gecko: { id } });

test("the ID is read from both keys, and must be there and be the same (FS-10)", () => {
  assert.equal(readMetaFromXpi(xpi({ applications: gecko(ID) })).geckoId, ID);
  assert.equal(readMetaFromXpi(xpi({ browser_specific_settings: gecko(ID) })).geckoId, ID);
  assert.equal(readMetaFromXpi(xpi({ browser_specific_settings: gecko(ID), applications: gecko(ID) })).geckoId, ID);
  assert.throws(() => readMetaFromXpi(xpi({ browser_specific_settings: gecko("other@x"), applications: gecko(ID) })), /two different/);
  for (const none of [{}, { applications: {} }, { browser_specific_settings: gecko(5) }, { browser_specific_settings: gecko(""), applications: gecko(ID) }]) {
    assert.throws(() => readMetaFromXpi(xpi(none)), /no Firefox ID/);
  }
});

test("an older .xpi that only uses `applications` is stopped as a downgrade (FS-10)", () => {
  // A home folder with a Zen profile that has version 2.0 installed, and a stand-in for Zen.
  const profile = join(DIR, "Library/Application Support/zen/Profiles/p");
  mkdirSync(profile, { recursive: true });
  writeFileSync(join(profile, "../../profiles.ini"), "[Profile0]\nPath=Profiles/p\nDefault=1\n");
  writeFileSync(join(profile, "extensions.json"), JSON.stringify({ addons: [{ id: ID, version: "2.0", active: true, location: "app-profile" }] }));
  mkdirSync(join(DIR, "Zen.app/Contents/MacOS"), { recursive: true });
  writeFileSync(join(DIR, "Zen.app/Contents/MacOS/zen"), "");
  const old = join(DIR, "old.xpi");
  writeFileSync(old, xpi({ applications: gecko(ID) }));
  const r = spawnSync(process.execPath, [fileURLToPath(new URL("../bin/foxsake.js", import.meta.url)), "install", old],
    { encoding: "utf8", timeout: 30_000, env: { ...process.env, HOME: DIR, FOXSAKE_ZEN_APP: join(DIR, "Zen.app") } });
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /2\.0 is installed and this is the older 1\.0/);
});
