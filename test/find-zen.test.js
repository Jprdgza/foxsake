// FS-16: a "Zen" that only Spotlight knows isn't started without asking.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DIR = mkdtempSync(join(tmpdir(), "foxsake-zen-"));
after(() => rmSync(DIR, { recursive: true, force: true }));
const app = join(DIR, "Downloads/Zen.app");
mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
writeFileSync(join(app, "Contents/MacOS/zen"), "");
const { confirmZen, locateZen, where, zenBinary } = await import("../src/node/zen.js");

test("an app named with FOXSAKE_ZEN_APP needs no question (FS-16)", async () => {
  process.env.FOXSAKE_ZEN_APP = app;
  assert.deepEqual(locateZen(), { path: app, trusted: true });
  await confirmZen(null);
  delete process.env.FOXSAKE_ZEN_APP;
});

test("an app only Spotlight knows is started after a yes, and only then (FS-16)", async (t) => {
  const real = { ...where };
  t.after(() => Object.assign(where, real));
  Object.assign(where, { standard: () => [join(DIR, "nowhere")], spotlight: () => `${app}\n` });
  assert.deepEqual(locateZen(), { path: app, trusted: false });
  assert.throws(() => zenBinary(), /wasn't confirmed/);
  await assert.rejects(confirmZen(null), /doesn't start it without asking/);
  await assert.rejects(confirmZen(async () => "no"), /Not starting/);
  await confirmZen(async (q) => { assert.ok(q.includes(app)); return "yes"; });
  assert.equal(zenBinary(), join(app, "Contents/MacOS/zen"));
});
