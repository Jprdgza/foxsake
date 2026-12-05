// Answers "does Firefox (version N) support X?" using the table generated from
// @mdn/browser-compat-data. No hardcoded guesses.
import { support } from "./generated/assets.js";
import { compareVersions } from "./webstore.js";

export const DEFAULT_TARGET = "140.0";

// Own keys only: the names come from the extension's manifest, and `"constructor" in {}` is true.
const has = (obj, key) => typeof key === "string" && Object.hasOwn(obj, key);

export function createSupport(targetVersion = DEFAULT_TARGET) {
  const ok = (v) => v != null && compareVersions(v, targetVersion) <= 0;
  return {
    bcdVersion: support.bcdVersion,
    target: targetVersion,
    /** true / false / undefined (BCD doesn't know the key at all). */
    manifestKey: (key) => (has(support.manifestKeys, key) ? ok(support.manifestKeys[key]) : undefined),
    manifestSubKey: (key, sub) => {
      const k = `${key}.${sub}`;
      return has(support.manifestSubKeys, k) ? ok(support.manifestSubKeys[k]) : undefined;
    },
    permission: (perm) => (has(support.permissions, perm) ? ok(support.permissions[perm]) : undefined),
    apiNamespace: (ns) => (has(support.apis, ns) ? ok(support.apis[ns].__ns) : undefined),
    apiMember: (ns, member) => {
      const n = has(support.apis, ns) ? support.apis[ns] : null;
      if (!n || !has(n, member)) return undefined;
      return ok(n[member]);
    },
    knownApiNamespaces: () => Object.keys(support.apis),
  };
}
