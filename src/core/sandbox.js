// Chrome's manifest `sandbox.pages`: extension pages that run without extension APIs, in an origin of their
// own, because they handle untrusted content or use eval. Firefox only supports the key from version 154.
// Without it, such a page would be a normal extension page with all of the extension's permissions.
//
// For older targets the page moves next to its old place, and a small wrapper takes over the original path.
// The wrapper shows the page in <iframe sandbox="allow-scripts"> (no allow-same-origin, so no extension APIs
// or storage) and passes messages between it and the page that opened it.
import { findPath, toBytes, toText } from "./archive.js";
import { globMatcher } from "./war.js";
import { shims as SHIM_SOURCES } from "./generated/assets.js";

export const SANDBOX_MIN_VERSION = "154.0"; // first Firefox with the `sandbox` manifest key
const WRAPPER_SCRIPT = "foxsake/sandbox-wrapper.js";
const IS_HTML = /\.html?$/i;
const IS_DOCUMENT = /\.(html?|xhtml|xht|xml|svg)$/i;
// What Chrome applies when the manifest gives no sandbox policy (its `sandbox` part is the iframe's job).
const CHROME_DEFAULT_CSP = "script-src 'self' 'unsafe-inline' 'unsafe-eval'; child-src 'self'";

/** The packaged files listed in the original manifest's sandbox.pages, by their real names. */
export function sandboxPages(original, files) {
  const listed = (Array.isArray(original.sandbox?.pages) ? original.sandbox.pages : []).filter((p) => typeof p === "string");
  const pages = new Set();
  const missing = [];
  for (const entry of listed) {
    let found;
    if (entry.includes("*")) { // Chrome accepts patterns here
      const matches = globMatcher(entry.toLowerCase());
      found = [...files.keys()].filter((p) => IS_DOCUMENT.test(p) && matches(p.toLowerCase()));
    } else {
      const p = findPath(files, entry.split(/[?#]/)[0]);
      found = p ? [p] : [];
    }
    if (!found.length) missing.push(entry);
    for (const p of found) pages.add(p);
  }
  return { pages: [...pages].sort(), missing };
}

const csps = (original) => [original.content_security_policy?.sandbox, original.sandbox?.content_security_policy].find((c) => typeof c === "string");

/** The manifest's sandbox policy for a <meta> tag, which can't hold these three directives. */
function metaCsp(original) {
  const policy = csps(original) ?? CHROME_DEFAULT_CSP;
  return policy.split(";").map((d) => d.trim()).filter((d) => d && !/^(sandbox|frame-ancestors|report-uri)\b/i.test(d)).join("; ");
}

const attr = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

function innerPath(files, path) {
  const base = path.replace(IS_HTML, "");
  for (let i = 0; ; i++) {
    const p = `${base}.foxsake-sandboxed${i || ""}.html`;
    if (!findPath(files, p)) return p;
  }
}

/**
 * Moves each page behind its wrapper. Mutates `files`.
 * @returns {{wrapped: Array<{path: string, inner: string}>, exposed: string[]}} `exposed` pages can't be
 *   wrapped (the wrapper is HTML, and e.g. an .svg path isn't served as HTML).
 */
export function wrapSandboxPages(files, pages, original) {
  const wrapped = [];
  for (const path of pages.filter((p) => IS_HTML.test(p))) {
    const inner = innerPath(files, path);
    files.set(inner, toBytes(`<!doctype html><meta http-equiv="Content-Security-Policy" content="${attr(metaCsp(original))}">` + toText(files.get(path)).replace(/^\s*<!doctype[^>]{0,200}>/i, "")));
    const name = inner.slice(inner.lastIndexOf("/") + 1);
    files.set(path, toBytes(`<!doctype html>\n<html>\n<head><meta charset="utf-8"><title></title></head>\n<body data-foxsake-page="${attr(encodeURIComponent(name))}"><script src="/${WRAPPER_SCRIPT}"></script></body>\n</html>\n`));
    wrapped.push({ path, inner });
  }
  if (wrapped.length) files.set(WRAPPER_SCRIPT, toBytes(SHIM_SOURCES["sandbox-wrapper.js"]));
  return { wrapped, exposed: pages.filter((p) => !IS_HTML.test(p)) };
}

/** Thrown when a page would run with full extension access and the user hasn't agreed to that. */
export class UnsandboxedError extends Error {
  constructor(pages, target) {
    super(`This extension has pages that must run without access to the extension (${pages.join(", ")}). Firefox ${target} can't ` +
      "do that (version 154 and later can), and Fox Sake can't isolate them either. They would run with all of the extension's permissions and data.");
    this.code = "unsandboxed";
    this.pages = pages;
  }
}
