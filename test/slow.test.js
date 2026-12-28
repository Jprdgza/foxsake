// FS-07: packages made of repeated text can't make the converter crawl.
import { test } from "node:test";
import assert from "node:assert/strict";
import { convert } from "../src/core/convert.js";
import { readZip, toText, findTag } from "../src/core/archive.js";
import { importScriptsArgs } from "../src/core/manifest.js";
import { makeZip } from "./helpers.js";

const MB5 = 5 * 1024 * 1024;
const fill = (s) => s.repeat(Math.ceil(MB5 / s.length));
const manifest = (extra = {}) => JSON.stringify({ manifest_version: 3, name: "x", version: "1", background: { service_worker: "sw.js" }, side_panel: { default_path: "p.html" }, ...extra });
const timed = async (name, fn) => {
  const t = performance.now();
  const r = await fn();
  const ms = performance.now() - t;
  assert.ok(ms < 2000, `${name} took ${Math.round(ms)} ms`);
  return r;
};

for (const s of ["importScripts(", "importScripts('", "importScripts ", "importScripts(a)", `importScripts(${"'x',".repeat(1200)}`]) {
  test(`5 MB of ${s.slice(0, 20)} is searched in under 2 seconds (FS-07)`, () => timed(s, () => { for (const _ of importScriptsArgs(fill(s))); }));
}
for (const s of ["<head", "<head ", "<html ", "<HEAD x='"]) {
  test(`5 MB of ${s} is searched in under 2 seconds (FS-07)`, () => timed(s, () => { findTag(fill(s), "head"); findTag(`${fill(s)}>`, "html"); }));
}
test("whole conversions of such packages finish in under 2 seconds too (FS-07)", async () => {
  await timed("importScripts(", () => convert(makeZip({ "manifest.json": manifest(), "sw.js": fill("importScripts("), "p.html": "" })));
  await timed("<head", () => convert(makeZip({ "manifest.json": manifest(), "sw.js": "", "p.html": fill("<head") })));
});

test("static imports are still resolved in order, nested ones first (FS-07)", async () => {
  const r = await convert(makeZip({
    "manifest.json": manifest(), "p.html": "",
    "sw.js": "ximportScripts('no.js'); importScripts ( 'a.js',\n\"/lib/b.js\" ); self.importScripts('c.js'); importScripts(dyn);",
    "a.js": "importScripts('d.js')", "lib/b.js": "", "c.js": "", "d.js": "", "no.js": "",
  }));
  assert.deepEqual(r.manifest.background.scripts.slice(1), ["d.js", "a.js", "lib/b.js", "c.js", "sw.js"]);
  assert.match(r.report, /importScripts\(dyn\)/);
});

test("an importScripts call too long to read is reported, not skipped silently (FS-07)", async () => {
  const r = await convert(makeZip({ "manifest.json": manifest(), "p.html": "", "sw.js": `importScripts(${" ".repeat(5000)}'a.js')`, "a.js": "" }));
  assert.match(r.report, /longer than 4096 characters/);
});

test("the shim's script tag goes into the real <head>, not a <header> (FS-07)", async () => {
  const page = async (html) => toText(readZip((await convert(makeZip({ "manifest.json": manifest(), "sw.js": "", "p.html": html }))).xpi).get("p.html"));
  const tag = '<script src="/foxsake/page-shim.js"></script>';
  assert.equal(await page("<html><HEAD lang=x><title></title>"), `<html><HEAD lang=x>${tag}<title></title>`);
  assert.equal(await page("<html lang=en><header class=a></header>"), `<html lang=en><head>${tag}</head><header class=a></header>`);
  assert.equal(await page("<p>x"), `${tag}<p>x`);
});
