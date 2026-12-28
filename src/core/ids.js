// Firefox IDs for converted add-ons.
//
// The ID decides which installed add-on a package replaces and whose saved data it gets. With signing
// off, Firefox installs any .xpi with an existing ID as an update of that add-on. So since 2.0.5 each
// extension gets an ID nobody can guess: <base>-<16 random hex>@foxsake, picked once and then reused
// for every update Fox Sake makes. The random part isn't a secret an extension keeps: its own code (and
// code it injects into pages) can read runtime.id and pass it on. It only stops someone who knows nothing
// but the extension. What proves that an installed add-on is Fox Sake's build is the per-build nonce (see
// piece-foxsake-check.js). <base> is the verified Chrome ID, or local-<hash> for unsigned files.
// Add-ons converted before 2.0.5 keep their old <base>@foxsake ID, so they don't lose their data.

export const ID_SUFFIX = "@foxsake";
const BASE = "[a-p]{32}|local-[0-9a-f]{16}";
const ID_RE = new RegExp(`^(${BASE})(?:-([0-9a-f]{16}))?${ID_SUFFIX}$`);
const BASE_RE = new RegExp(`^(${BASE})$`);

/** The base (Chrome ID or local-<hash>) of a converted add-on's ID, or null if it isn't one. */
export function idBase(geckoId) {
  return ID_RE.exec(String(geckoId))?.[1] ?? null;
}

/** The Chrome ID inside a converted add-on's ID (null for local packages and anything else). */
export function chromeIdOf(geckoId) {
  const base = idBase(geckoId);
  return base && !base.startsWith("local-") ? base : null;
}

/** The random part of a converted add-on's ID, or null for the old form without one. */
export function randomPart(geckoId) {
  return ID_RE.exec(String(geckoId))?.[2] ?? null;
}

/** True for the old, guessable form <base>@foxsake. */
export function isGuessableId(geckoId) {
  return !!idBase(geckoId) && !ID_RE.exec(geckoId)[2];
}

/**
 * Picks the ID for a conversion. `known` maps a base to the ID already used for it (an installed
 * add-on, or one Fox Sake picked earlier); without one, a new random ID is made.
 * @returns {{geckoId: string, isNew: boolean}}
 */
export function chooseGeckoId(base, known = {}) {
  if (!BASE_RE.test(base ?? "")) throw new Error("Internal error: no valid ID for the converted add-on.");
  const existing = known?.[base];
  if (typeof existing === "string" && idBase(existing) === base) return { geckoId: existing, isNew: false };
  const random = globalThis.crypto.getRandomValues(new Uint8Array(8));
  const hex = [...random].map((b) => b.toString(16).padStart(2, "0")).join("");
  return { geckoId: `${base}-${hex}${ID_SUFFIX}`, isNew: true };
}

/**
 * Sorts the installed add-ons that carry an @foxsake ID into the ones Fox Sake may reuse and the ones it
 * must not. An installed ID is only reused if Fox Sake recorded it as its own: it's one of the `saved`
 * choices, or in `recorded` (the add-on's report keys, or the CLI's registry keys). Anyone can install an
 * .xpi called <chromeId>-0000000000000000@foxsake; reusing that ID would hand the next real conversion,
 * and the user's data, to whoever built it. Such an add-on lands in `unrecorded` instead, and the
 * conversion gets a fresh random ID and installs next to it, unless the user explicitly adopts it
 * (`adopt`: also reuse unrecorded installed IDs).
 * @returns {{known: Object<string, string>, unrecorded: Object<string, string>}}
 */
export function reusableIds(installedIds, saved = {}, recorded = [], { adopt = false } = {}) {
  const known = {};
  const unrecorded = {};
  for (const [base, id] of Object.entries(saved ?? {})) if (idBase(id) === base) known[base] = id;
  const ours = new Set([...Object.values(known), ...recorded]);
  // An installed, recorded add-on wins over a saved choice: updating it is what keeps its data.
  for (const id of installedIds) {
    const base = idBase(id);
    if (!base) continue;
    if (!ours.has(id)) { unrecorded[base] ??= id; continue; }
    if (!installedIds.includes(known[base])) known[base] = id;
  }
  if (adopt) for (const [base, id] of Object.entries(unrecorded)) known[base] = id;
  return { known, unrecorded };
}

/** The `known` map for chooseGeckoId(): saved choices plus installed add-ons Fox Sake recorded. */
export function knownIds(installedIds, saved = {}, recorded = []) {
  return reusableIds(installedIds, saved, recorded).known;
}

/**
 * The ID with its random part hidden, for anything a person might share (reports, terminal output):
 * <base>-…@foxsake. The random part is what stops others from building a file that installs over the
 * add-on, so it stays private. Other IDs are returned unchanged.
 */
export function redactId(geckoId) {
  const m = ID_RE.exec(String(geckoId ?? ""));
  return m && m[2] ? `${m[1]}-…${ID_SUFFIX}` : String(geckoId ?? "");
}

/**
 * `text` without the random part of `geckoId`: the whole ID, the random part on its own, and pieces of it
 * next to the base or the suffix (left when something cut the text in the middle of the ID).
 */
export function redactText(text, geckoId) {
  let out = String(text);
  const base = idBase(geckoId);
  const random = randomPart(geckoId);
  if (!random) return out;
  const swap = (from, to) => { if (out.includes(from)) out = out.split(from).join(to); };
  swap(geckoId, redactId(geckoId));
  swap(random, "…");
  for (let n = random.length - 1; n > 0; n--) {
    swap(`${base}-${random.slice(0, n)}`, `${base}-…`);
    swap(`${random.slice(-n)}${ID_SUFFIX}`, `…${ID_SUFFIX}`);
  }
  return out;
}
