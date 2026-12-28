// web_accessible_resources: which packaged files websites may load.
//
// Extensions often list "*" or "*.js". Applied to the converted package that would also cover the files Fox
// Sake adds and the rewritten manifest.json, which hold the add-on's Firefox ID and its build's nonce. So
// patterns are expanded into the exact files of the original package before anything is added to it.
import { findPath, toText } from "./archive.js";

/**
 * Matcher for one pattern, by Firefox's rule: anchored at the package root, and `*` also matches "/"
 * (nothing else is special). Plain string searches, so no pattern can make it slow.
 * @returns {(path: string) => boolean}
 */
export function globMatcher(pattern) {
  const parts = String(pattern).replace(/^\/+/, "").split("*");
  if (parts.length === 1) return (path) => path === parts[0];
  const first = parts[0];
  const last = parts[parts.length - 1];
  const middle = parts.slice(1, -1).filter(Boolean);
  return (path) => {
    if (path.length < first.length + last.length || !path.startsWith(first) || !path.endsWith(last)) return false;
    const end = path.length - last.length;
    let at = first.length;
    for (const part of middle) {
      const i = path.indexOf(part, at);
      if (i === -1 || i + part.length > end) return false;
      at = i + part.length;
    }
    return true;
  };
}

/** Files that must never be readable by websites, whatever the extension lists. */
const isPrivate = (path) => /^manifest\.json$/i.test(path) || /^foxsake(\/|$)/i.test(path);

/**
 * How `path` can appear in a request: Firefox compares patterns with the URL's path, where characters such
 * as spaces are percent-encoded. Both forms are listed so files with such names stay accessible.
 */
function urlForms(path) {
  const forms = new Set([path]);
  try { forms.add(encodeURI(path)); } catch { /* lone surrogate: can't be in a URL */ }
  try { forms.add(new URL(`http://x/${path.replace(/[%?#]/g, encodeURIComponent)}`).pathname.slice(1)); } catch { /* same */ }
  return forms;
}

function expandList(list, paths, files) {
  const out = new Set();
  for (const entry of list) {
    if (typeof entry !== "string") continue;
    let matched;
    if (entry.includes("*")) {
      matched = paths.filter(globMatcher(entry));
    } else {
      let p = findPath(files, entry);
      if (!p) { try { p = findPath(files, decodeURIComponent(entry)); } catch { /* not percent-encoded */ } }
      matched = p ? [p] : [];
    }
    // A file whose own name contains "*" would act as a pattern again, so it's left out.
    for (const p of matched) if (!isPrivate(p) && !p.includes("*")) for (const f of urlForms(p)) out.add(f);
  }
  return [...out].sort();
}

/**
 * Replaces every web_accessible_resources entry with the exact files it covers in `files` (the original
 * package). Handles MV2 lists and MV3 objects; entries that cover nothing are dropped.
 * @param {(path: string, action: string, reason: string, before?: any, after?: any) => void} log
 */
export function expandWebAccessible(manifest, files, log) {
  const war = manifest.web_accessible_resources;
  if (war === undefined) return;
  const paths = [...files.keys()];
  const reason = "Lists the extension's own files one by one instead of using patterns, so websites can't read the files Fox Sake adds or manifest.json, which contain this add-on's Firefox ID and private check value.";
  const nothing = "Covers no file websites may load (nothing in the package matches it, or only manifest.json does).";
  const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify(b);
  const kept = [];
  const mv2 = [];
  (Array.isArray(war) ? war : []).forEach((entry, i) => {
    if (typeof entry === "string") { mv2.push(entry); return; }
    const list = Array.isArray(entry?.resources) ? entry.resources : [];
    const resources = expandList(list, paths, files);
    const where = `web_accessible_resources[${i}]`;
    if (!resources.length) { log(where, "removed", nothing, entry); return; }
    if (!same(list, resources)) log(`${where}.resources`, "changed", reason, list, resources);
    kept.push({ ...entry, resources });
  });
  if (mv2.length) {
    const resources = expandList(mv2, paths, files);
    if (!resources.length) log("web_accessible_resources", "removed", nothing, mv2);
    else if (!same(mv2, resources)) log("web_accessible_resources", "changed", reason, mv2, resources);
    kept.push(...resources);
  }
  if (kept.length) manifest.web_accessible_resources = kept;
  else delete manifest.web_accessible_resources;
}

/**
 * Last check on the finished package: throws if a file websites can load contains one of `secrets` (the
 * add-on's Firefox ID, its random part, the build's nonce).
 */
export function assertNothingPrivateAccessible(manifest, files, secrets) {
  const patterns = (manifest.web_accessible_resources ?? []).flatMap((e) => (typeof e === "string" ? [e] : e?.resources ?? [])).map(globMatcher);
  if (!patterns.length) return;
  const needles = secrets.filter(Boolean).map((s) => String(s).toLowerCase());
  for (const [path, bytes] of files) {
    if (!patterns.some((matches) => [...urlForms(path)].some(matches))) continue;
    const text = isPrivate(path) ? null : toText(bytes).toLowerCase();
    if (text === null || needles.some((n) => text.includes(n))) {
      throw new Error(`Internal error: websites could read this add-on's private ID or check value from ${path}. Not converting it.`);
    }
  }
}
