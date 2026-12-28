// Fox Sake's local library: out/ holds converted .xpi files, reports, the untouched original
// CRX downloads, and registry.json (what has been converted, from where, with which shims).
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanValue } from "./terminal.js";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const OUT = resolve(process.env.FOXSAKE_OUT || join(ROOT, "out")); // absolute: tools started by Fox Sake run in other folders
export const ORIGINALS = join(OUT, "originals");
const REGISTRY = join(OUT, "registry.json");
const IDS = join(OUT, "ids.json");

// out/ holds the private IDs of every converted add-on, so other accounts on this Mac can't read it.
const PRIVATE_DIR = 0o700;
const PRIVATE_FILE = 0o600;

export function privateDir(dir) {
  mkdirSync(dir, { recursive: true, mode: PRIVATE_DIR });
}

/** Writes a file only this account can read. Goes through a new file and a rename, so it's never half-written. */
export function writePrivate(path, data) {
  const tmp = `${path}.${process.pid}-${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, data, { mode: PRIVATE_FILE, flag: "wx" });
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

export function ensureDirs() {
  privateDir(OUT);
  privateDir(ORIGINALS);
}

/** Makes what earlier versions left readable for others private too. Only Fox Sake's own files; never follows links. */
export function tightenOut(out = OUT) {
  const tighten = (path, mode) => {
    try {
      const st = lstatSync(path);
      if (st.isSymbolicLink() || (st.mode & 0o077) === 0) return;
      chmodSync(path, mode);
    } catch { /* gone, or someone else's: nothing to do */ }
  };
  if (!existsSync(out)) return;
  tighten(out, PRIVATE_DIR);
  const ours = /^(registry|ids)\.json$|\.xpi$|\.report\.md$/;
  for (const e of readdirSync(out, { withFileTypes: true })) {
    if (e.isFile() && ours.test(e.name)) tighten(join(out, e.name), PRIVATE_FILE);
    if (!e.isDirectory() || !/^(originals|logs|run|dev-profile.*)$/.test(e.name)) continue;
    const dir = join(out, e.name);
    tighten(dir, PRIVATE_DIR);
    if (/^(originals|logs)$/.test(e.name)) for (const f of readdirSync(dir, { withFileTypes: true })) if (f.isFile()) tighten(join(dir, f.name), PRIVATE_FILE);
  }
}

export function loadRegistry() {
  if (!existsSync(REGISTRY)) return { extensions: {} };
  try { return JSON.parse(readFileSync(REGISTRY, "utf8")); } catch { return { extensions: {} }; }
}

export function saveRegistry(reg) {
  ensureDirs();
  writePrivate(REGISTRY, JSON.stringify(reg, null, 2) + "\n");
}

/** Firefox IDs picked for each extension (base → ID), so every later run reuses the same one. */
export function loadIds() {
  try { return JSON.parse(readFileSync(IDS, "utf8")); } catch { return {}; }
}

export function saveId(meta) {
  if (!meta.newId) return;
  const ids = loadIds();
  ids[meta.idBase] = meta.geckoId;
  ensureDirs();
  writePrivate(IDS, JSON.stringify(ids, null, 2) + "\n");
}

/** Records a conversion. Keyed by Firefox ID so reconversions update the same entry. */
export function recordConversion(meta, paths) {
  const reg = loadRegistry();
  const prev = reg.extensions[meta.geckoId] ?? {};
  reg.extensions[meta.geckoId] = { ...prev, ...meta, ...paths, history: [...(prev.history ?? []), { version: meta.version, at: meta.convertedAt }].slice(-20) };
  saveRegistry(reg);
}

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/**
 * Reads a converted package, and refuses it if it isn't the file Fox Sake wrote. `entry` is a registry entry
 * ({xpiPath, xpiSha256}); entries from before 2.0.7 have no hash, so `warn` is told instead.
 */
export function readXpi(entry, warn = () => {}) {
  if (!existsSync(entry.xpiPath)) throw new Error(`The file ${entry.xpiPath} is gone; convert it again.`);
  const bytes = new Uint8Array(readFileSync(entry.xpiPath));
  if (!entry.xpiSha256) warn("This was converted before Fox Sake 2.0.7, so Fox Sake can't check whether the file was changed since. Convert it again to be sure.");
  else if (sha256(bytes) !== entry.xpiSha256) {
    throw new Error(`${entry.xpiPath} isn't the file Fox Sake made: something changed it after the conversion. Not using it. Convert the extension again.`);
  }
  return bytes;
}

/**
 * The registry entry a name, ID or .xpi path means (null if none). A path to a file outside the registry gives
 * just {xpiPath}. Throws if a name fits several extensions: guessing could install the wrong one.
 */
export function findConverted(nameOrPath, reg = loadRegistry()) {
  const entries = Object.values(reg.extensions);
  if (nameOrPath && nameOrPath.endsWith(".xpi") && existsSync(resolve(nameOrPath))) {
    const xpiPath = resolve(nameOrPath);
    return entries.find((e) => e.xpiPath && resolve(e.xpiPath) === xpiPath) ?? { xpiPath };
  }
  const q = String(nameOrPath ?? "").toLowerCase();
  const fits = (test) => entries.filter((e) => [e.slug, e.chromeId, e.geckoId, e.name].some((v) => v && test(String(v).toLowerCase())));
  const exact = fits((v) => v === q);
  const hits = exact.length ? exact : fits((v) => v.includes(q));
  if (hits.length > 1) {
    throw new Error(`"${nameOrPath}" matches several converted extensions. Use the ID or the .xpi file of the one you mean:\n` +
      hits.map((h) => `  ${cleanValue(h.slug)} ${cleanValue(h.version)}: ${h.chromeId ?? h.xpiPath}`).join("\n"));
  }
  return hits[0] ?? null;
}
