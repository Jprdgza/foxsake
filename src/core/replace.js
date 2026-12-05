// What happens when a conversion would replace an add-on that's already installed.
// The replacement gets everything the installed add-on saved (settings, logins, other data), so an
// older version, or a different build of the same version, must never slip in as a normal install.
// An old release can be genuinely signed and still have security holes that were fixed later.
import { compareVersions } from "./webstore.js";

/**
 * @param {{installed: {version: string, sha256?: string|null}|null,
 *          incoming: {version: string, sha256: string},
 *          fromStore: boolean}} p
 *   `installed.sha256` is the package fingerprint recorded when Fox Sake installed it (if known).
 *   `fromStore` means the package was just downloaded from the Chrome Web Store for this ID.
 * @returns {{kind: "new"|"upgrade"|"same-build"|"different-build"|"unknown-build"|"downgrade",
 *            allowed: boolean, confirm: boolean}}
 *   `allowed: false` means the normal Install action is refused (only an explicit downgrade may
 *   override it); `confirm: true` means the user has to confirm a warning first.
 */
export function checkReplacement({ installed, incoming, fromStore }) {
  if (!installed) return { kind: "new", allowed: true, confirm: false };
  const order = compareVersions(incoming.version, installed.version);
  if (order < 0) return { kind: "downgrade", allowed: false, confirm: true };
  if (order > 0) return { kind: "upgrade", allowed: true, confirm: !fromStore };
  if (installed.sha256) {
    return installed.sha256 === incoming.sha256
      ? { kind: "same-build", allowed: true, confirm: false }
      : { kind: "different-build", allowed: true, confirm: true };
  }
  // Same version, but nothing recorded about what was installed. A fresh store download of that
  // version is what the store serves for it; a file from anywhere else might not be.
  return { kind: "unknown-build", allowed: true, confirm: !fromStore };
}

/**
 * Version of what declaredPermissions() lists. 2 (since 2.0.6) includes content-script match patterns
 * as host access. Lists recorded by older versions lack those.
 */
export const PERMISSIONS_FORMAT = 2;

/**
 * Permissions in `next` that `before` doesn't have, both as declaredPermissions() lists. A permission
 * that moves from optional to required is reported as "<name> (now required)": optional ones only
 * apply after the user grants them, required ones apply at install.
 */
export function newPermissions(next, before) {
  const had = new Set(before);
  const out = [];
  for (const p of next) {
    if (had.has(p)) continue;
    if (p.endsWith(" (optional)")) {
      if (!had.has(p.slice(0, -" (optional)".length))) out.push(p); // required → optional isn't new
      continue;
    }
    out.push(had.has(`${p} (optional)`) ? `${p} (now required)` : p);
  }
  return out;
}
