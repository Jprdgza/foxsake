// FS-11: text from a package can't control the terminal or fake a line of Fox Sake's output.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanOutput, cleanValue } from "../src/node/terminal.js";
import { makeZip } from "./helpers.js";

const DIR = mkdtempSync(join(tmpdir(), "foxsake-terminal-"));
after(() => rmSync(DIR, { recursive: true, force: true }));
mkdirSync(join(DIR, "Zen.app/Contents/MacOS"), { recursive: true });
writeFileSync(join(DIR, "Zen.app/Contents/MacOS/zen"), "");
const cli = (...args) => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL("../bin/foxsake.js", import.meta.url)), ...args],
    { cwd: DIR, encoding: "utf8", timeout: 60_000, env: { ...process.env, HOME: DIR, FOXSAKE_OUT: join(DIR, "out"), FOXSAKE_ZEN_APP: join(DIR, "Zen.app") } });
  return { ...r, text: r.stdout + r.stderr };
};

const BAD = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
// Cursor movement, clear screen, window title and clipboard (OSC), 8-bit CSI, right-to-left override, a fake line.
const EVIL = "Nice\u001b[2A\u001b[2J\u001b]0;title\u0007\u001b]52;c;ZXZpbA==\u001b\\\u009b31m\u202egnp.exe\u2066\r\n✔ FAKE LINE";
const evilZip = (over = {}) => makeZip({
  "manifest.json": JSON.stringify({ manifest_version: 3, name: EVIL, version: `1${EVIL}`, permissions: [EVIL, `https://${EVIL}/*`], background: { service_worker: "sw.js" }, ...over }),
  "sw.js": `chrome.offscreen; /* ${EVIL} */`,
});

test("control and bidi characters are removed; Fox Sake's own newlines stay (FS-11)", () => {
  assert.doesNotMatch(cleanOutput(EVIL), BAD);
  assert.equal(cleanOutput("a\n\tb é 🦊"), "a\n\tb é 🦊");
  assert.doesNotMatch(cleanValue(EVIL), /[\n\r]/);
  assert.equal(cleanValue(undefined), "");
});

test("convert, list, scan and errors print hostile names safely (FS-11)", () => {
  writeFileSync(join(DIR, "evil.zip"), evilZip());
  writeFileSync(join(DIR, "broken.zip"), makeZip({ "manifest.json": `{"name": ${EVIL}` }));
  writeFileSync(join(DIR, "path.zip"), makeZip({ [`../${EVIL}`]: "x" }));
  writeFileSync(join(DIR, "nothing.xpi"), makeZip({ "manifest.json": `{"name": ${EVIL}` }));
  const runs = [["convert", "evil.zip", "--no-lint"], ["list"], ["scan", "evil.zip"], ["scan", "broken.zip"], ["convert", "broken.zip"], ["convert", "path.zip"], ["install", "nothing.xpi"], ["install", EVIL.replaceAll("\0", "")]];
  for (const args of runs) {
    const r = cli(...args);
    assert.ok(r.text.trim(), args.join(" "));
    assert.doesNotMatch(r.text, BAD, args.join(" "));
    if (args[0] !== "install" || args[1] === "nothing.xpi") assert.doesNotMatch(r.text, /^\s*✔ FAKE LINE/m, args.join(" "));
  }
  assert.match(cli("list").text, /Nice/);
});
