// `foxsake doctor`: finds leftovers from Fox Sake 1.0 that are risky to keep.
// 1.0 registered a native messaging helper called "foxsake" for the add-on ID button@foxsake: a
// foxsake.json file in Mozilla's and Zen's NativeMessagingHosts folders, pointing at a launcher script in
// out/native/. Fox Sake 2 doesn't use it, but the registration stays, and button@foxsake is public: any
// add-on that installs under that ID (a fake "Fox Sake update", with signing off) could start whatever
// that launcher points at. Nothing is deleted without asking.
import { existsSync, lstatSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { OUT } from "./library.js";

const HOST_FILE = "foxsake.json";

export function nativeHostDirs(home = homedir()) {
  return [
    join(home, "Library", "Application Support", "Mozilla", "NativeMessagingHosts"),
    join(home, "Library", "Application Support", "zen", "NativeMessagingHosts"),
  ];
}

function describe(path) {
  try {
    if (lstatSync(path).isSymbolicLink()) return "a link (only the link is removed)";
    const j = JSON.parse(readFileSync(path, "utf8"));
    const who = Array.isArray(j.allowed_extensions) ? j.allowed_extensions.join(", ") : "?";
    return `starts ${j.path ?? "?"} for ${who}`;
  } catch {
    return "not readable as a helper registration";
  }
}

/** The 1.0 leftovers that exist: [{path, what}]. Read-only. */
export function findLegacyNativeHosts({ home = homedir(), out = OUT } = {}) {
  const found = [];
  for (const dir of nativeHostDirs(home)) {
    const p = join(dir, HOST_FILE);
    if (existsSync(p) || isLink(p)) found.push({ path: p, what: `Fox Sake 1.0 helper registration: ${describe(p)}` });
  }
  const native = join(out, "native");
  if (existsSync(native)) {
    let n = 0;
    try { n = readdirSync(native).length; } catch {}
    found.push({ path: native, what: `Fox Sake 1.0 helper folder (${n} file${n === 1 ? "" : "s"})` });
  }
  return found;
}

function isLink(p) {
  try { return lstatSync(p).isSymbolicLink(); } catch { return false; }
}

/** Deletes what findLegacyNativeHosts() returned. A link is removed, never what it points to. */
export function removeLegacyNativeHosts(items) {
  for (const { path } of items) rmSync(path, { recursive: !isLink(path), force: true });
}
