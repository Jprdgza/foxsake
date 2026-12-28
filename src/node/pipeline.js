// The CLI's conversion pipeline:
// get the package → convert → save xpi/report/original → lint → record → (optionally) install.
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve, relative } from "node:path";
import { convert, SOURCE_FILE, declaredPermissions } from "../core/convert.js";
import { parseExtensionId } from "../core/webstore.js";
import { readZip, writeZip, safePath, safeFilePart } from "../core/archive.js";
import { downloadCrx, readLocal } from "./fetch-crx.js";
import { sourceName } from "../core/report.js";
import { askInTerminal, cleanOutput, cleanValue } from "./terminal.js";
import { lintXpi, renderLint } from "./lint.js";
import { OUT, ORIGINALS, ensureDirs, readXpi, sha256, writePrivate, recordConversion, loadIds, saveId, loadRegistry } from "./library.js";
import { reusableIds, redactId, redactText } from "../core/ids.js";
import { zenGeckoVersion, installedAddons, openInZen, confirmZen, addonFileMtime, installedPackageSha256, installedPermissions } from "./zen.js";
import { checkReplacement, newPermissions } from "../core/replace.js";

/** Where progress messages go (printed by default; tests can redirect them). */
export const output = { say: (...a) => console.log(...a) };
const say = (...a) => output.say(...a.map(cleanOutput));
/** Error messages can quote the package (file names, broken JSON). */
export const packageError = (e) => Object.assign(new Error(cleanValue(e.message ?? e)), { code: e.code });
const fail = (msg) => { throw new Error(msg); };


/**
 * Turns user input into package bytes. Downloaded content is treated as data only. A store ID or link always
 * means the store, even if the current folder has a file with that name (someone may have put it there);
 * such a file needs ./ or its full path.
 */
export async function obtain(input) {
  if (!input) fail("Tell me what to convert: a Chrome Web Store link, an extension ID, or a .crx/.zip file.");
  const id = parseExtensionId(input);
  if (!id) {
    const asPath = resolve(input);
    if (!existsSync(asPath)) fail(`"${input}" isn't a file, a Chrome Web Store link, or a 32-letter extension ID.`);
    const bytes = statSync(asPath).isDirectory() ? zipFolder(asPath) : readLocal(asPath);
    return { bytes, source: asPath, chromeId: null, downloaded: false };
  }
  say(`↓ Downloading ${id} from the Chrome Web Store…`);
  const bytes = await downloadCrx(id);
  say(`  ${(bytes.length / 1024).toFixed(0)} KB`);
  return { bytes, source: `https://chromewebstore.google.com/detail/${id}`, chromeId: id, downloaded: true };
}

function zipFolder(dir) {
  const files = new Map();
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const full = join(d, name);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) continue; // never follow links out of the folder
      if (st.isDirectory()) walk(full);
      else files.set(safePath(relative(dir, full)), new Uint8Array(readFileSync(full)));
    }
  };
  walk(dir);
  return writeZip(files);
}

/**
 * Which Firefox IDs a CLI conversion may reuse. Only IDs Fox Sake recorded count: the values of
 * out/ids.json and the keys of out/registry.json. An installed add-on with an @foxsake ID that isn't
 * recorded (someone may have planted it) is only reused with --adopt-id (`adopt`).
 * @returns {{known: Object<string, string>, unrecorded: Object<string, string>}}
 */
export function idsForCli({ installed = [], saved = loadIds(), registry = Object.keys(loadRegistry().extensions ?? {}), adopt = false } = {}) {
  return reusableIds(installed, saved, registry, { adopt });
}

/** Converts and writes out/<slug>-<ID base>-<version>.xpi + out/<slug>-<ID base>.report.md. Returns paths + meta. */
export async function doConvert(input, opts = {}) {
  const pkg = await obtain(input);
  ensureDirs();
  const gecko = zenGeckoVersion();
  say("⚙ Converting…");
  // Updates reuse the extension's Firefox ID (installed in Zen, or picked on an earlier run), but
  // only if Fox Sake recorded it as its own.
  const installed = [...installedAddons().keys()];
  const ids = idsForCli({ installed, adopt: !!opts["adopt-id"] });
  const result = await convert(pkg.bytes, { chromeId: pkg.chromeId, targetVersion: gecko ?? undefined, source: sourceName(pkg.source), knownIds: ids.known, recordedIds: idsForCli({ installed }).known, allowUnsandboxed: !!opts["allow-unsandboxed"] })
    .catch((e) => { throw e.code === "unsandboxed" ? new Error(`${cleanValue(e.message)}\nIf you trust this extension and accept that, run the same command with --allow-unsandboxed.`) : packageError(e); });
  const { meta } = result;
  const other = ids.unrecorded[meta.idBase];
  if (other && other === meta.geckoId) {
    say(`⚠ Using the ID of an installed add-on Fox Sake has no record of (--adopt-id). It will be updated in place and keep its data.`);
  } else if (other) {
    say(`⚠ An add-on Fox Sake has no record of already uses this extension's ID (${redactId(other)}).`);
    say(`  Fox Sake didn't install it, so someone may have planted it to receive this extension's updates and data.`);
    say(`  This conversion gets a new ID and installs as a separate add-on. If you installed that add-on yourself,`);
    say(`  run the same command with --adopt-id to update it instead. Otherwise remove it in Zen (about:addons).`);
  }
  saveId(meta);
  if (pkg.downloaded) writePrivate(join(ORIGINALS, `${safeFilePart(meta.chromeId)}-${safeFilePart(meta.version)}.crx`), pkg.bytes);

  // The version comes from the (untrusted) package, so it's sanitized before going into a path.
  // The ID base keeps two packages with the same name and version from overwriting each other.
  const fileBase = `${safeFilePart(meta.slug)}-${meta.idBase}`;
  const xpiPath = join(OUT, `${fileBase}-${safeFilePart(meta.version)}.xpi`);
  writePrivate(xpiPath, result.xpi);
  meta.xpiSha256 = sha256(result.xpi);
  let report = result.report;
  if (!opts["no-lint"]) {
    say("🔎 Running web-ext lint…");
    const lint = await lintXpi(result.xpi);
    report += "\n" + renderLint(lint);
    // Errors in manifest.json make Firefox reject the add-on as "corrupt", so they block installing.
    // Exception: name/short_name length limits only apply on addons.mozilla.org (verified: Zen
    // installs Grammarly, whose name is longer than 45 characters).
    const amoOnly = (e) => /^\/(name|short_name)$/.test(e.instancePath ?? "") || /"\/(name|short_name)" must NOT have more than/.test(e.message ?? "");
    const blocking = lint.errors.filter((e) => (!e.file || e.file === "manifest.json") && !amoOnly(e)).map((e) => `${e.code}: ${e.message}`);
    meta.lint = { errors: lint.errors.length, warnings: lint.warnings.length, blocking };
  }
  const reportPath = join(OUT, `${fileBase}.report.md`);
  writePrivate(reportPath, redactText(report, meta.geckoId)); // the lint part could quote the ID
  recordConversion(meta, { xpiPath, reportPath, source: pkg.source, sourceKind: pkg.downloaded ? "webstore" : "file" });

  say(`\n✔ ${cleanValue(meta.name)} ${cleanValue(meta.version)} → ${relative(process.cwd(), xpiPath) || xpiPath}`);
  say(`  Firefox ID: ${redactId(meta.geckoId)} (the random part is private; it's in out/ids.json)`);
  if (meta.unsandboxed.length) say(`  ⚠ Not isolated (--allow-unsandboxed): ${meta.unsandboxed.map(cleanValue).join(", ")} run with all of the extension's permissions.`);
  if (meta.format === "crx3" && !meta.webstoreSigned) say("  ⚠ This .crx isn't signed by the Chrome Web Store: it was packed somewhere else.");
  if (meta.permissionsAdded.length) say(`  Permission added: ${meta.permissionsAdded.join(", ")} (Firefox needs it for login prompts; blocked for anything else)`);
  if (meta.permissionsDropped.length) say(`  Permissions left out, because Chrome ignores them: ${meta.permissionsDropped.map(cleanValue).join(", ")}`);
  say(`  Shims: ${meta.shims.length ? meta.shims.join(", ") : "none needed"}`);
  if (meta.unsupported.length) say(`  ⚠ Won't work in Firefox: ${meta.unsupported.join("; ")}`);
  if (meta.lint) say(`  Lint: ${meta.lint.errors} error(s), ${meta.lint.warnings} warning(s)`);
  say(`  Report: ${relative(process.cwd(), reportPath) || reportPath}`);
  return { xpiPath, reportPath, meta, fromStore: pkg.downloaded };
}

/**
 * What an .xpi says about itself. The ID decides which installed add-on it replaces, so it has to be clear:
 * Firefox also reads it from the old `applications` key, and a file with two different IDs, or none, is refused.
 */
export function readMetaFromXpi(bytes) {
  const files = readZip(bytes);
  const text = (p) => new TextDecoder().decode(files.get(p));
  const m = JSON.parse(text("manifest.json"));
  const ids = [m.browser_specific_settings, m.applications].map((s) => s?.gecko?.id).filter((id) => id !== undefined);
  if (!ids.length || ids.some((id) => typeof id !== "string" || !id)) {
    throw new Error("Not installing: this file has no Firefox ID in its manifest, so Fox Sake can't tell what it would replace.");
  }
  if (new Set(ids).size > 1) throw new Error("Not installing: this file's manifest has two different Firefox IDs, so it isn't clear which add-on it would replace.");
  let packageSha256 = null;
  try { packageSha256 = JSON.parse(text(SOURCE_FILE)).packageSha256 ?? null; } catch { /* converted before 2.0.4 */ }
  return { geckoId: ids[0], version: m.version, packageSha256, permissions: declaredPermissions(m) };
}

/** Throws (with a plain-English reason) if Firefox would reject this package. */
export function assertInstallable(meta) {
  const b = meta.lint?.blocking ?? [];
  if (b.length) {
    throw new Error(`Not opening Zen's install prompt: Firefox would reject this add-on as "corrupt" because of a manifest problem Fox Sake doesn't fix yet:\n  ${b.map(cleanValue).join("\n  ")}\nThe report has details.`);
  }
}

/**
 * Throws (with a plain-English reason) if installing would replace the installed add-on with an older
 * version, a different build of the same version, or a file that didn't come from the store, unless
 * the matching option was given. The replacement would get all of the installed add-on's saved data.
 * `installed` is {version, sha256} or null; `meta` needs version and packageSha256.
 */
export function assertReplaceable(meta, installed, { fromStore = false, allowDowngrade = false, replace = false } = {}) {
  const check = checkReplacement({ installed, incoming: { version: meta.version, sha256: meta.packageSha256 ?? null }, fromStore });
  const name = cleanValue(meta.name ?? redactId(meta.geckoId));
  meta = { ...meta, version: cleanValue(meta.version) };
  if (installed) installed = { ...installed, version: cleanValue(installed.version) };
  if (check.kind === "downgrade" && !allowDowngrade) {
    throw new Error(`Not installing: ${name} ${installed.version} is installed and this is the older ${meta.version}. ` +
      `Older versions can have security holes that were fixed later, and this one would get all of the installed version's ` +
      `settings, logins and other saved data. If you really need the older version, run the same command with --allow-downgrade.`);
  }
  if (check.kind !== "downgrade" && check.confirm && !replace) {
    const why = {
      "different-build": `it is version ${meta.version}, the same as the installed one, but it isn't the same build: its contents differ`,
      "unknown-build": `it is version ${meta.version}, the same as the installed one, and Fox Sake can't confirm it's the same build`,
      upgrade: "it didn't come straight from the Chrome Web Store",
    }[check.kind];
    throw new Error(`Not installing: this would replace the installed ${name} ${installed.version} and get all of its settings, ` +
      `logins and other saved data, and ${why}. If you trust where it came from, run the same command with --replace.`);
  }
  return check;
}

/**
 * Permissions in `next` that `before` (what the installed version's manifest declares, read from the
 * profile, or null if unknown) doesn't have. Optional → required shows as "(now required)".
 */
export function addedPermissions(next, before) {
  if (!before) return [];
  return newPermissions(next, before);
}

export async function installAndWait(xpiPath, meta, opts = {}) {
  assertInstallable(meta);
  const before = installedAddons().get(meta.geckoId);
  const installedSha = before && installedPackageSha256(meta.geckoId);
  const check = assertReplaceable(meta, before ? { version: before.version, sha256: installedSha } : null, opts);
  if (check.kind === "downgrade") say(`⚠ Installing the older ${cleanValue(meta.version)} over ${cleanValue(before.version)} (--allow-downgrade).`);
  const added = before && meta.permissions ? addedPermissions(meta.permissions, installedPermissions(meta.geckoId)) : [];
  if (added.length) say(`⚠ This update adds: ${added.map(cleanValue).join(", ")}`);
  await confirmZen(askInTerminal());
  const beforeMtime = addonFileMtime(meta.geckoId);
  say(`\n🦊 Opening Zen's install prompt. In Zen, click "Add" (and "Okay" if asked).`);
  if (before && check.kind !== "downgrade") say(`  (Replacing ${cleanValue(before.version)} with ${cleanValue(meta.version)}. Saved data and logins are kept: same Firefox ID.)`);
  if (meta.xpiSha256) readXpi({ xpiPath, xpiSha256: meta.xpiSha256 }); // still the file Fox Sake made
  openInZen(xpiPath);
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2000));
    const now = installedAddons().get(meta.geckoId);
    if (now && now.version === meta.version && addonFileMtime(meta.geckoId) !== beforeMtime) {
      if (now.location === "app-temporary") say("⚠ Installed only temporarily (it will disappear on restart).");
      else say(`✔ Installed permanently in Zen (${now.active ? "enabled" : "disabled"}).`);
      return true;
    }
  }
  say("… I didn't see the install finish within 2 minutes. If you clicked Add, run `foxsake list` to check.");
  return false;
}

