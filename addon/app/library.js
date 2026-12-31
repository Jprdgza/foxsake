// Converted extensions installed in this browser, update checks against the Chrome Web Store, and
// other add-ons in the same profile worth warning about.
// Only add-ons this Fox Sake converted count: their IDs are the keys of storage.local "reports",
// written when a conversion finishes. Anything else that happens to use an @foxsake ID (a sideloaded
// add-on, or one converted with the command-line version) isn't listed or offered updates.
import { latestVersion, compareVersions } from "../lib/core/webstore.js";
import { chromeIdOf, idBase, reusableIds } from "../lib/core/ids.js";
import { comparableBytes } from "../lib/core/integrity.js";
import { newPermissions, PERMISSIONS_FORMAT } from "../lib/core/replace.js";

const OWN_ID = "button@foxsake";

export async function convertedAddons() {
  const [all, { reports = {} }] = await Promise.all([browser.management.getAll(), browser.storage.local.get("reports")]);
  const ours = new Set(Object.keys(reports));
  return all
    .filter((a) => a.type === "extension" && ours.has(a.id) && a.id !== OWN_ID)
    .map((a) => ({ id: a.id, name: a.name, version: a.version, enabled: a.enabled, chromeId: chromeIdOf(a.id) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Asks the store for each converted extension's latest version. Updates the toolbar badge. */
export async function checkUpdates() {
  const list = await convertedAddons();
  const updates = {};
  await Promise.all(list.filter((a) => a.chromeId).map(async (a) => {
    try {
      const v = await latestVersion(a.chromeId);
      if (v && compareVersions(v, a.version) > 0) updates[a.id] = v;
    } catch { /* offline or removed from the store: skip */ }
  }));
  await browser.storage.local.set({ updates: { checkedAt: Date.now(), versions: updates } });
  await updateBadge();
  return updates;
}

// Host permissions that cover every website (any scheme, any host).
const ALL_SITES = /^(<all_urls>|(\*|https?|wss?|ftp|file):\/\/\*\/.*)$/;

/**
 * Installed add-ons that Fox Sake didn't convert and that would be valuable to tamper with: they can
 * talk to programs on the computer (nativeMessaging) or read and change every website. With signing
 * off, the browser no longer notices if their files are swapped. Read-only: nothing is changed.
 * `convertedInstalled` says whether any Fox Sake conversion is installed (which means signing is off).
 */
export async function sharedProfileRisks() {
  const [all, { reports = {} }] = await Promise.all([browser.management.getAll(), browser.storage.local.get("reports")]);
  const ours = new Set(Object.keys(reports));
  const others = all.filter((a) => a.type === "extension" && a.id !== OWN_ID);
  const risky = others
    .filter((a) => !ours.has(a.id))
    .map((a) => {
      const reasons = [];
      if ((a.permissions ?? []).includes("nativeMessaging")) reasons.push("talks to programs on your computer");
      if ((a.hostPermissions ?? []).some((p) => ALL_SITES.test(p))) reasons.push("can read and change all websites");
      return { id: a.id, name: a.name, enabled: a.enabled, reasons };
    })
    .filter((a) => a.reasons.length)
    .sort((a, b) => a.name.localeCompare(b.name));
  return { risky, convertedInstalled: others.some((a) => ours.has(a.id)) };
}

// --- Firefox IDs ---------------------------------------------------------------------------------

// Only IDs Fox Sake recorded as its own are reused: the values of storage.local "ids" (IDs it picked)
// and the keys of "reports" (add-ons it converted, including ones from before 2.0.5). An installed
// add-on with an @foxsake ID that isn't recorded may have been planted, so it's never adopted silently.
async function idState() {
  const [all, { ids = {}, reports = {} }] = await Promise.all([browser.management.getAll(), browser.storage.local.get(["ids", "reports"])]);
  const installed = all.filter((a) => a.id !== OWN_ID && idBase(a.id));
  return { installed, ...reusableIds(installed.map((a) => a.id), ids, Object.keys(reports)) };
}

/** The IDs a new conversion should reuse: installed add-ons Fox Sake recorded, then IDs it picked before. */
export async function idsForConversion() {
  return (await idState()).known;
}

/**
 * The installed add-on with an @foxsake ID for `base` that Fox Sake has no record of, or null. A new
 * conversion installs next to it with its own random ID, unless the user adopts it on purpose.
 */
export async function unrecordedAddon(base) {
  const { installed, unrecorded } = await idState();
  const id = unrecorded[base];
  const a = id && installed.find((x) => x.id === id);
  return a ? { id: a.id, name: a.name, version: a.version } : null;
}

/** Remembers a newly picked ID so the next update of that extension reuses it. */
export async function saveId(meta) {
  if (!meta.newId) return;
  const { ids = {} } = await browser.storage.local.get("ids");
  ids[meta.idBase] = meta.geckoId;
  await browser.storage.local.set({ ids });
}

// --- Permissions an update adds -----------------------------------------------------------------

// Permissions the new version asks for that the installed one doesn't have (newPermissions(): an
// optional permission that becomes required shows as "(now required)"). `declaredBefore` is what the
// installed version declared: recorded when Fox Sake installed it, or from the last conversion of that
// same version. A list recorded before 2.0.6 (`format` < 2) lacks content-script sites, so the
// permissions the browser says the add-on has are added to it, to avoid false alarms. Without any
// record, the comparison is with those granted permissions alone (which leave out optional ones never
// granted, so optional entries are skipped).
export function addedPermissions(next, declaredBefore, installed, format = PERMISSIONS_FORMAT) {
  const granted = [...(installed?.permissions ?? []), ...(installed?.hostPermissions ?? [])];
  if (Array.isArray(declaredBefore)) {
    return newPermissions(next, format >= PERMISSIONS_FORMAT ? declaredBefore : [...declaredBefore, ...granted]);
  }
  return newPermissions(next.filter((p) => !p.endsWith(" (optional)")), granted);
}

// --- Replacements Fox Sake didn't make -----------------------------------------------------------
// With signing off, any .xpi that carries a converted add-on's ID installs as an update of it and gets
// its saved data. Firefox only lets add-ons turn off themes, and no add-on can remove another one, so
// the user is told to remove it; nothing is changed automatically.
//
// Install tokens: when a conversion finishes, the page saves an unarmed token for it under
// "pending:<id>" (version, package fingerprint, permissions, nonce). The Install click arms it
// synchronously, right before navigating (one storage write, issued in the click; no read first). An
// install of a converted add-on counts as Fox Sake's only with an armed, unexpired token for that
// version, and the token is used up by its first match. A short-lived "seen" marker lets the page and
// the background, which can both see the same event, agree. Anything else is flagged.
//
// Same-version swaps: every converted package carries a random nonce, new for every build (in
// foxsake/source.json and in the background shim). The shim answers Fox Sake's runtime.sendMessage
// (sender ID button@foxsake) with it, and checkReplacements() asks each tracked add-on. A file built
// elsewhere can't know the nonce, so it gives a wrong answer or none. A self-reported hash wouldn't help:
// the swapped add-on controls its own answer.

const PENDING_MS = 5 * 60 * 1000; // from the Install click: enough for the browser's two prompts
const UNARMED_MS = 24 * 60 * 60 * 1000; // an unarmed token is only kept this long
const SEEN_MS = 60 * 1000; // after a token is used, the same event still counts as Fox Sake's
const pendingKey = (id) => `pending:${id}`;
const CHECK = { type: "foxsake-check" };

const installRecord = (t) => ({
  version: t.version, sha256: t.sha256 ?? null, permissions: t.permissions ?? null,
  permissionsFormat: t.permissionsFormat ?? null, nonce: t.nonce ?? null,
});

/** When a conversion finishes: saves an unarmed install token for it. Returns the token. */
export async function prepareInstall(meta, nonce, now = Date.now()) {
  const token = {
    id: meta.geckoId, version: meta.version, sha256: meta.packageSha256 ?? null,
    permissions: meta.permissions ?? null, permissionsFormat: meta.permissionsFormat ?? null,
    nonce: nonce ?? null, created: now, expires: null,
  };
  await browser.storage.local.set({ [pendingKey(meta.geckoId)]: token });
  return token;
}

/**
 * Called synchronously in the Install click, before navigating: arms the token. The storage write is
 * issued here (nothing is read first); the armed token is also returned so the page can use it directly.
 */
export function armInstall(token, now = Date.now()) {
  const armed = { ...token, expires: now + PENDING_MS };
  browser.storage.local.set({ [pendingKey(token.id)]: armed }).catch(() => {});
  return armed;
}

const armedFor = (t, id, version, now) =>
  t && t.id === id && t.version === version && typeof t.expires === "number" && t.expires > now ? t : null;

/** Uses up a matched token: records the install and leaves a short-lived "seen" marker. */
async function useToken(token, info, now) {
  const { installs = {}, seen = {} } = await browser.storage.local.get(["installs", "seen"]);
  installs[info.id] = installRecord(token);
  seen[info.id] = { version: info.version, until: now + SEEN_MS };
  await browser.storage.local.set({ installs, seen });
  await browser.storage.local.remove(pendingKey(info.id));
}

const seenRecently = (seen, info, now) => seen?.[info.id]?.version === info.version && seen[info.id].until > now;

/**
 * Handles management.onInstalled (from the background or the page; both may see the same event).
 * `armed` is the page's own copy of the token it armed. Returns "ours", "foreign" (newly flagged),
 * "flagged" (already flagged) or null (not a converted add-on).
 */
export async function noteInstalled(info, now = Date.now(), armed = null, { ask = askNonce, retryMs = 2000 } = {}) {
  const key = pendingKey(info.id);
  const st = await browser.storage.local.get(["reports", "seen", "installs", key]);
  if (!st.reports?.[info.id] || info.id === OWN_ID) return null;
  const token = armedFor(st[key], info.id, info.version, now) ?? armedFor(armed, info.id, info.version, now);
  if (token) { await useToken(token, info, now); return "ours"; }
  if (seenRecently(st.seen, info, now)) {
    // Probably the same event the other listener already handled, but a second install of the same
    // version moments later would look identical: the add-on has to give the nonce just recorded.
    const expected = st.installs?.[info.id]?.nonce;
    if (!expected) return "ours";
    let answer = await ask(info.id);
    if (answer === null && retryMs >= 0) {
      await new Promise((r) => setTimeout(r, retryMs)); // its background may still be starting
      answer = await ask(info.id);
    }
    if (answer === expected) return "ours";
    const reason = answer === null ? "doesn't answer Fox Sake's check" : "gave the wrong answer to Fox Sake's check";
    return (await flagReplaced(info, now, reason)) ? "foreign" : "flagged";
  }
  return (await flagReplaced(info, now)) ? "foreign" : "flagged";
}

/** Asks a converted add-on for its build's nonce. Returns the nonce, "" for a wrong-shaped answer, or null for none. */
export async function askNonce(id, timeoutMs = 10_000) {
  let timer;
  try {
    const reply = await Promise.race([
      browser.runtime.sendMessage(id, CHECK),
      new Promise((resolve) => { timer = setTimeout(() => resolve(undefined), timeoutMs); }),
    ]);
    if (reply === undefined || reply === null) return null;
    return typeof reply.foxsakeNonce === "string" ? reply.foxsakeNonce : "";
  } catch {
    return null; // not running, or no listener
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Checks installed converted add-ons for changes that happened while nothing was listening (Fox Sake's
 * background sleeps when idle, and the browser doesn't wake it for other add-ons' installs):
 * - a version change without an armed token;
 * - a same-version swap: the add-on doesn't answer with its build's nonce (asked twice, `retryMs`
 *   apart, before a missing answer counts). Disabled add-ons can't answer and are checked later.
 * Add-ons with no record yet are taken as they are now. Returns the newly flagged IDs.
 */
export async function checkReplacements(now = Date.now(), { ask = askNonce, retryMs = 5000 } = {}) {
  const [all, base] = await Promise.all([
    browser.management.getAll(),
    browser.storage.local.get(["reports", "installs", "flagged", "pending"]),
  ]);
  const { reports = {}, installs = {}, flagged = {} } = base;
  const tracked = all.filter((a) => reports[a.id] && a.id !== OWN_ID);
  const tokens = await browser.storage.local.get(tracked.map((a) => pendingKey(a.id)));
  let changed = false;
  const newlyFlagged = [];
  const drop = [];
  if (base.pending) drop.push("pending"); // the single token list used before 2.0.6
  for (const a of tracked) {
    const t = tokens[pendingKey(a.id)];
    if (t && (typeof t.expires === "number" ? t.expires <= now : !(t.created > now - UNARMED_MS))) drop.push(pendingKey(a.id));
    if (flagged[a.id]) continue;
    const rec = installs[a.id];
    if (!rec) { installs[a.id] = { version: a.version, sha256: null, permissions: null, nonce: null }; changed = true; continue; }
    const token = armedFor(t, a.id, a.version, now);
    if (rec.version !== a.version) {
      if (token) { installs[a.id] = installRecord(token); drop.push(pendingKey(a.id)); changed = true; }
      else if (await flagReplaced(a, now)) newlyFlagged.push(a.id);
      continue;
    }
    if (!rec.nonce || !a.enabled) continue; // converted before 2.0.6, confirmed by the user, or can't answer
    let answer = await ask(a.id);
    if (answer === null && retryMs >= 0) {
      await new Promise((r) => setTimeout(r, retryMs));
      answer = await ask(a.id);
    }
    if (answer === rec.nonce) continue;
    // Fox Sake's own reinstall of the same version (new build, new nonce) that no listener saw.
    if (token && answer === token.nonce) { installs[a.id] = installRecord(token); drop.push(pendingKey(a.id)); changed = true; continue; }
    const reason = answer === null ? "doesn't answer Fox Sake's check" : "gave the wrong answer to Fox Sake's check";
    if (await flagReplaced(a, now, reason)) newlyFlagged.push(a.id);
  }
  if (changed) await browser.storage.local.set({ installs });
  if (drop.length) await browser.storage.local.remove([...new Set(drop)]);
  return newlyFlagged;
}

async function flagReplaced(info, now, reason = null) {
  const { flagged = {} } = await browser.storage.local.get("flagged");
  if (flagged[info.id]?.version === info.version) return false;
  flagged[info.id] = { name: info.name, version: info.version, at: now, ...(reason ? { reason } : {}) };
  await browser.storage.local.set({ flagged });
  await updateBadge();
  return true;
}

/**
 * The user says they installed it themselves (after confirming on the page). Fox Sake doesn't know
 * that build's nonce, so it stops asking for one until Fox Sake installs the add-on again.
 */
export async function trustReplacement(id) {
  const [{ flagged = {}, installs = {} }, info] = await Promise.all([
    browser.storage.local.get(["flagged", "installs"]),
    browser.management.get(id).catch(() => null),
  ]);
  delete flagged[id];
  if (info) installs[id] = { version: info.version, sha256: null, permissions: null, nonce: null };
  await browser.storage.local.set({ flagged, installs });
  await updateBadge();
}

/** Forgets everything about an uninstalled add-on except its report. */
export async function forgetAddon(id) {
  const { flagged = {}, installs = {}, seen = {} } = await browser.storage.local.get(["flagged", "installs", "seen"]);
  delete flagged[id]; delete installs[id]; delete seen[id];
  await browser.storage.local.set({ flagged, installs, seen });
  await browser.storage.local.remove(pendingKey(id));
  await updateBadge();
}

/** Flagged add-ons that are still installed. */
export async function replacedAddons() {
  const [all, { flagged = {} }] = await Promise.all([browser.management.getAll(), browser.storage.local.get("flagged")]);
  const installed = new Set(all.map((a) => a.id));
  return Object.entries(flagged).filter(([id]) => installed.has(id)).map(([id, f]) => ({ id, ...f }));
}

/** "!" when something was replaced or Fox Sake's own files changed, otherwise the number of available updates. */
export async function updateBadge() {
  const { flagged = {}, updates, integrity } = await browser.storage.local.get(["flagged", "updates", "integrity"]);
  const n = Object.keys(updates?.versions ?? {}).length;
  const alarm = Object.keys(flagged).length > 0 || integrity?.ok === false;
  await browser.action.setBadgeText({ text: alarm ? "!" : n ? String(n) : "" });
  await browser.action.setBadgeBackgroundColor({ color: alarm ? "#c5221f" : "#ff7139" });
}

// --- Fox Sake's own files ------------------------------------------------------------------------
// The build writes integrity.json: the SHA-256 of every other file in the add-on. An add-on can't read
// its own files from disk, but it can fetch them from its own moz-extension:// URLs, so this compares
// each one with the list (manifest.json by content: Mozilla's signing changes its spacing). It only catches careless tampering: anyone who replaces Fox Sake can also
// replace the list and this check. The hash of integrity.json is shown as the "build fingerprint".

const INTEGRITY_FILE = "integrity.json";
const SAFE_PATH = /^(?!.*\.\.)[\w@-][\w@./-]*$/;

async function sha256Hex(bytes) {
  const d = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Checks Fox Sake's packaged files against integrity.json. Saves and returns
 * {ok, problems: string[], fingerprint, checkedAt}; a mismatch turns the badge into a red "!".
 */
export async function checkIntegrity(fetchFn = globalThis.fetch, now = Date.now()) {
  const get = async (path) => {
    const r = await fetchFn(browser.runtime.getURL(path));
    if (r.status && !r.ok) throw new Error(`HTTP ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
  };
  const problems = [];
  let fingerprint = null;
  let list = null;
  try {
    const bytes = await get(INTEGRITY_FILE);
    fingerprint = await sha256Hex(bytes);
    list = JSON.parse(new TextDecoder().decode(bytes)).files;
  } catch { /* handled below */ }
  if (!list || typeof list !== "object") problems.push(`${INTEGRITY_FILE} is missing or unreadable`);
  else {
    for (const [path, expected] of Object.entries(list)) {
      if (!SAFE_PATH.test(path) || path === INTEGRITY_FILE) { problems.push(`${path}: not a valid entry`); continue; }
      let actual = null;
      try { actual = await sha256Hex(comparableBytes(path, await get(path))); } catch { /* missing */ }
      if (actual === null) problems.push(`${path} is missing`);
      else if (actual !== expected) problems.push(`${path} was changed`);
    }
  }
  const result = { ok: !problems.length, problems: problems.slice(0, 50), fingerprint, checkedAt: now };
  await browser.storage.local.set({ integrity: result });
  await updateBadge();
  return result;
}

/** Remembers when this version of Fox Sake was installed or updated (the browser doesn't say). */
export async function noteSelfInstalled(details, now = Date.now()) {
  if (!details || !["install", "update"].includes(details.reason)) return;
  const { version } = await browser.management.getSelf();
  await browser.storage.local.set({ self: { version, reason: details.reason, at: now } });
}
