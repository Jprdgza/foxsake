#!/usr/bin/env node
// Fox Sake CLI: run Chrome Web Store extensions in Zen Browser.
import { createWriteStream } from "node:fs";
import { join, resolve, basename } from "node:path";
import { parseArgs } from "node:util";
import { convert } from "../src/core/convert.js";
import { renderFindings } from "../src/core/report.js";
import { compareVersions } from "../src/core/webstore.js";
import { readZip } from "../src/core/archive.js";
import { latestVersion } from "../src/node/fetch-crx.js";
import { obtain, doConvert, installAndWait, readMetaFromXpi, packageError } from "../src/node/pipeline.js";
import { OUT, loadRegistry, findConverted, readXpi, privateDir, tightenOut } from "../src/node/library.js";
import { unpackForRun, removeRunDir } from "../src/node/run-dir.js";
import { askInTerminal, cleanOutput, cleanValue } from "../src/node/terminal.js";
import { startWebExt } from "../src/node/web-ext.js";
import { findLegacyNativeHosts, removeLegacyNativeHosts } from "../src/node/doctor.js";
import { zenBinary, confirmZen, zenGeckoVersion, zenVersion, zenDefaultProfile, installedAddons, profileConfigSnapshot, diffProfileConfig } from "../src/node/zen.js";

const HELP = `Fox Sake: run Chrome Web Store extensions in Zen Browser

Usage:
  foxsake <web store url | extension id | file.crx | file.zip | folder>
                              Convert and install in Zen (same as "add")
  foxsake add <source>        Convert, check, and open Zen's install prompt
  foxsake convert <source>    Convert only (writes an .xpi and a report to out/)
                              A file named like an extension ID needs ./ in front
  foxsake scan <source>       Show the compatibility report without converting
  foxsake install <name|xpi>  Install a converted extension in Zen
  foxsake run <name|source>   Test in a separate test profile, with console logs saved
  foxsake list                Show converted extensions, installed versions, and shims
  foxsake update [name]       Rebuild + reinstall anything with a newer Web Store version
  foxsake doctor              Find leftovers from Fox Sake 1.0 and offer to delete them

Options:
  --force        (update) rebuild even if the version hasn't changed
  --replace      (add, install) replace an installed extension with a file that didn't come
                 straight from the Chrome Web Store, or with a different build of the same version
  --allow-downgrade
                 (add, install, update) install an older version over a newer one. Older versions
                 can have security holes, and they get all of the installed version's data
  --adopt-id     (add, convert, update) reuse the ID of an installed add-on Fox Sake has no record
                 of. Only for add-ons you installed yourself: whoever made it chose that ID
  --allow-unsandboxed
                 (add, convert, update) convert even if a page Chrome keeps isolated from the extension
                 would get all of its permissions, because this browser and Fox Sake can't isolate it
  --no-lint      skip web-ext lint
  --fresh        (run) use a brand-new blank test profile for this run
  -h, --help     show this help
`;

const say = (...a) => console.log(...a.map(cleanOutput));
const fail = (msg) => { console.error(cleanOutput(`\n✖ ${msg}`)); process.exit(1); };

async function main() {
  const { values: opts, positionals } = parseArgs({
    allowPositionals: true,
    options: { force: { type: "boolean" }, replace: { type: "boolean" }, "allow-downgrade": { type: "boolean" }, "adopt-id": { type: "boolean" }, "allow-unsandboxed": { type: "boolean" }, "no-lint": { type: "boolean" }, fresh: { type: "boolean" }, help: { type: "boolean", short: "h" }, quiet: { type: "boolean" } },
  });
  let [cmd, ...rest] = positionals;
  if (opts.help || !cmd) return say(HELP);
  const COMMANDS = { add, convert: convertCmd, scan, install, run, list, update, doctor };
  if (!COMMANDS[cmd]) { rest = [cmd, ...rest]; cmd = "add"; }
  tightenOut();
  await COMMANDS[cmd](rest, opts);
}

// ---------------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------------

async function scan([input]) {
  const { bytes, chromeId } = await obtain(input);
  // A dry-run conversion in memory (nothing is written) so statuses reflect what Fox Sake would patch.
  const r = await convert(bytes, { chromeId, targetVersion: zenGeckoVersion() ?? undefined, allowUnsandboxed: true }).catch((e) => { throw packageError(e); });
  say(`\n${cleanValue(r.meta.name)} ${cleanValue(r.meta.version)}  (Chrome ID ${r.meta.chromeId ?? "unknown"})\n`);
  say(renderFindings(r.classified).replace(/<\/?details>|<summary>.*<\/summary>/g, ""));
  say(`Would inject: ${r.meta.shims.length ? r.meta.shims.join(", ") : "nothing"}`);
  say(`\nNothing was converted. Run "foxsake convert ${input}" to convert it.`);
}

async function convertCmd([input], opts) {
  await doConvert(input, opts);
}

const replaceOpts = (opts, fromStore) => ({ fromStore, replace: !!opts.replace, allowDowngrade: !!opts["allow-downgrade"] });

async function add([input], opts) {
  const { xpiPath, meta, fromStore } = await doConvert(input, opts);
  await installAndWait(xpiPath, meta, replaceOpts(opts, fromStore));
}

async function install([target], opts) {
  const e = findConverted(target);
  if (!e) fail(`Nothing converted matches "${target}". Run "foxsake list".`);
  // The version and package fingerprint come from the file itself, not from the registry.
  const bytes = readXpi(e, warnOld(e));
  let fromFile;
  try { fromFile = readMetaFromXpi(bytes); } catch (err) { throw packageError(err); }
  const meta = { ...e, ...fromFile };
  await installAndWait(e.xpiPath, meta, replaceOpts(opts, e.sourceKind === "webstore"));
}

// Files outside the registry (given by path) were never recorded, so there's nothing to warn about.
const warnOld = (e) => (msg) => { if (e.geckoId) say(`⚠ ${msg}`); };

async function run([target], opts) {
  let entry = target ? findConverted(target) : null;
  if (!entry) {
    const r = await doConvert(target, opts);
    entry = { ...r.meta, xpiPath: r.xpiPath };
  }
  await confirmZen(askInTerminal());
  const { dir: srcDir, name } = unpackForRun(entry.xpiPath, readZip(readXpi(entry, warnOld(entry))));
  const logDir = join(OUT, "logs");
  privateDir(logDir);
  const logPath = join(logDir, `${name}-${new Date().toISOString().replace(/[:.]/g, "-")}.log`);
  const args = ["--verbose", "--no-reload",
    "--pref", "devtools.console.stdout.chrome=true", "--pref", "devtools.console.stdout.content=true",
    "--pref", "browser.dom.window.dump.enabled=true", "--pref", "extensions.webextensions.warnings-as-errors=false",
    "--start-url", "about:debugging#/runtime/this-firefox"];
  // Lets scripts/zen-driver.js automate and observe the test window (localhost only).
  if (process.env.FOXSAKE_BIDI_PORT) args.push(`--arg=--remote-debugging-port=${process.env.FOXSAKE_BIDI_PORT}`);
  // A dedicated, persistent test profile. NEVER a copy of the real one: a copy carries the
  // real profile's profile-group ID and registers itself in Zen's profile list.
  const devProfile = join(OUT, opts.fresh ? `dev-profile-fresh-${Date.now()}` : "dev-profile");
  privateDir(devProfile);
  args.push("--keep-profile-changes", "--profile-create-if-missing");
  say(`Using Fox Sake's separate test profile (out/${basename(devProfile)}). Your real Zen profile isn't used or touched.`);
  say("Logins you make in this test window stay in the test profile for next time.");
  const before = profileConfigSnapshot();
  say(`▶ Starting a test Zen window. Console output is saved to:\n  ${logPath}\nClose that Zen window (or press Ctrl+C here) to stop.`);
  const log = createWriteStream(logPath, { mode: 0o600 });
  const { child, done } = startWebExt("run", {
    paths: { "--source-dir": srcDir, "--firefox": resolve(zenBinary()), "--firefox-profile": devProfile },
    args, stdio: ["inherit", "pipe", "pipe"],
  });
  // Ctrl+C reaches web-ext too, which closes the window; stay until it has, so the check below still runs.
  const onInterrupt = () => {};
  process.on("SIGINT", onInterrupt);
  // --verbose is the only way web-ext forwards the browser's console; drop its own debug chatter.
  const keep = (line) => line && !/^\[[\w/.-]+\]\[debug\]/.test(line);
  for (const s of [child.stdout, child.stderr]) {
    let buf = "";
    s.on("data", (d) => {
      buf += d;
      const lines = buf.split("\n");
      buf = lines.pop();
      for (const line of lines.filter(keep)) { log.write(line + "\n"); if (!opts.quiet) console.log(cleanValue(line)); }
    });
  }
  const { error } = await done;
  removeRunDir(srcDir);
  process.off("SIGINT", onInterrupt);
  log.end();
  if (error) fail(`Couldn't start web-ext: ${error.message}`);
  const changed = diffProfileConfig(before, profileConfigSnapshot());
  if (changed.length) {
    console.error(`\n⚠ Zen's profile settings changed during the test run: ${changed.join(", ")}.`);
    console.error("  That should never happen. Don't restart Zen yet; ask for help restoring them.");
    process.exitCode = 2;
  } else say("✔ Zen's profile settings were left untouched.");
}

async function list() {
  const reg = loadRegistry();
  const installed = installedAddons();
  const entries = Object.values(reg.extensions);
  say(`Zen ${zenVersion() ?? "?"} (Firefox ${zenGeckoVersion() ?? "?"}) | profile: ${basename(zenDefaultProfile() ?? "?")}\n`);
  if (!entries.length) return say('Nothing converted yet. Try: foxsake "<chrome web store link>"');
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const inst = installed.get(e.geckoId);
    const state = !inst ? "not installed" : `installed ${cleanValue(inst.version)}${inst.active ? "" : " (disabled)"}${inst.location === "app-temporary" ? " (temporary)" : ""}`;
    say(`• ${cleanValue(e.name)}  [${cleanValue(e.slug)}]`);
    say(`    converted ${cleanValue(e.version)} on ${e.convertedAt.slice(0, 10)} | Zen: ${state}`);
    say(`    shims: ${e.shims.length ? e.shims.join(", ") : "none"}${e.unsupported?.length ? ` | won't work: ${e.unsupported.map(cleanValue).join("; ")}` : ""}`);
    say(`    from: ${cleanValue(e.source)}`);
  }
}

async function update([target], opts) {
  const reg = loadRegistry();
  let entries = Object.values(reg.extensions).filter((e) => e.sourceKind === "webstore" && e.chromeId);
  if (target) entries = entries.filter((e) => [e.slug, e.chromeId, e.name?.toLowerCase()].some((v) => v && String(v).toLowerCase().includes(target.toLowerCase())));
  if (!entries.length) return say("Nothing to update (only extensions converted from the Chrome Web Store can be updated).");
  let updated = 0;
  for (const e of entries) {
    let latest;
    try { latest = await latestVersion(e.chromeId); } catch (err) { say(`• ${cleanValue(e.name)}: update check failed (${cleanValue(err.message)})`); continue; }
    if (!latest) { say(`• ${cleanValue(e.name)}: no longer available on the Chrome Web Store`); continue; }
    const newer = compareVersions(latest, e.version) > 0;
    say(`• ${cleanValue(e.name)}: converted ${cleanValue(e.version)}, store has ${cleanValue(latest)}${newer ? " → updating" : opts.force ? " → rebuilding (--force)" : " (up to date)"}`);
    if (!newer && !opts.force) continue;
    const { xpiPath, meta, fromStore } = await doConvert(e.chromeId, opts);
    await installAndWait(xpiPath, meta, replaceOpts(opts, fromStore));
    updated++;
  }
  say(updated ? `\nDone: ${updated} updated.` : "\nEverything is up to date.");
}

async function doctor() {
  const found = findLegacyNativeHosts();
  if (!found.length) return say("✔ No leftovers from Fox Sake 1.0 found.");
  say("Found leftovers from Fox Sake 1.0's helper program. Fox Sake 2 doesn't use them, and they let any add-on");
  say("that installs as button@foxsake (for example a fake \"Fox Sake update\") start a program on this Mac:\n");
  for (const f of found) say(`• ${f.path}\n    ${f.what}`);
  if (!process.stdin.isTTY) return say("\nNothing was deleted. Run \"foxsake doctor\" in Terminal to choose.");
  const answer = (await askInTerminal()(`\nDelete ${found.length === 1 ? "it" : `these ${found.length}`}? Type "yes" to delete: `)).trim().toLowerCase();
  if (answer !== "yes") return say("Nothing was deleted.");
  removeLegacyNativeHosts(found);
  say("✔ Deleted.");
}

main().catch((e) => fail(e.message || String(e)));
