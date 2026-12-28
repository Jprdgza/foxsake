// FS-01: web-ext must never load config files (which can be JavaScript) from the folder Fox Sake is started in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { startWebExt } from "../src/node/web-ext.js";
import { makeZip } from "./helpers.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const run = promisify(execFile);

test("a conversion doesn't run web-ext config files from the current folder (FS-01)", { timeout: 120_000 }, async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "foxsake-cwd-")));
  try {
    const marker = join(dir, "MARKER");
    const js = (mod) => `${mod === "cjs" ? 'const { writeFileSync } = require("node:fs");' : 'import { writeFileSync } from "node:fs";'}
writeFileSync(${JSON.stringify(marker)}, ${JSON.stringify(mod)});
${mod === "cjs" ? "module.exports =" : "export default"} { verbose: true };\n`;
    writeFileSync(join(dir, "web-ext-config.mjs"), js("mjs"));
    writeFileSync(join(dir, ".web-ext-config.cjs"), js("cjs"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", webExt: { notAnOption: true } })); // makes web-ext fail if it's read
    writeFileSync(join(dir, "ext.zip"), makeZip({ "manifest.json": JSON.stringify({ manifest_version: 3, name: "Lint Me", version: "1" }) }));
    const env = { ...process.env, FOXSAKE_OUT: join(dir, "out"), HOME: dir };
    const { stdout } = await run(process.execPath, [join(ROOT, "bin", "foxsake.js"), "convert", "./ext.zip"], { cwd: dir, env });
    assert.match(stdout, /Lint: \d+ error/, "the real web-ext ran");
    assert.equal(existsSync(marker), false, "a config file from the current folder was run");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("web-ext gets absolute paths only, and its temporary folder is removed (FS-01)", async () => {
  assert.throws(() => startWebExt("lint", { paths: { "--source-dir": "relative" } }), /absolute/);
  const { child, done, cwd } = startWebExt("lint", { args: ["--version"] });
  const i = child.spawnargs.indexOf("--no-config-discovery");
  assert.ok(i > 0);
  assert.deepEqual(readdirSync(cwd), []);
  await done;
  assert.equal(existsSync(cwd), false);
});

test("nothing else starts web-ext (FS-01)", () => {
  for (const d of ["bin", "src/node", "src/core", "scripts"]) {
    for (const f of readdirSync(join(ROOT, d)).filter((x) => x.endsWith(".js") && x !== "web-ext.js")) {
      const src = readFileSync(join(ROOT, d, f), "utf8");
      assert.doesNotMatch(src, /["'/]web-ext["'/]/, `${d}/${f} names the web-ext program`);
    }
  }
});
