// The folder `foxsake run` unpacks a converted package into: always a new one, strictly inside out/run/.
// Package and file names never decide where it is.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { safeFilePart } from "../core/archive.js";
import { OUT, privateDir } from "./library.js";

/** True if `child` is somewhere below `parent`, and not `parent` itself. */
export function isStrictlyInside(parent, child) {
  const rel = relative(parent, child);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** Writes `files` (from readZip) to a new folder in out/run/. `name` is only for display and log names. */
export function unpackForRun(xpiPath, files, out = OUT) {
  const runRoot = join(out, "run");
  privateDir(out);
  privateDir(runRoot);
  const dir = mkdtempSync(join(runRoot, "run-"));
  for (const [p, data] of files) {
    const full = join(dir, p);
    if (!isStrictlyInside(dir, full)) throw new Error(`Unsafe path in the package: ${p}`);
    mkdirSync(dirname(full), { recursive: true, mode: 0o700 });
    writeFileSync(full, data, { mode: 0o600 });
  }
  return { dir, name: safeFilePart(basename(xpiPath).replace(/\.xpi$/i, ""), "package") };
}

/** Deletes a folder unpackForRun() made. Refuses anything that isn't strictly inside out/run/. */
export function removeRunDir(dir, out = OUT) {
  const root = realpathSync(join(out, "run"));
  if (!isStrictlyInside(root, realpathSync(dir))) throw new Error(`Not deleting ${dir}: it isn't inside ${root}.`);
  rmSync(dir, { recursive: true, force: true });
}
