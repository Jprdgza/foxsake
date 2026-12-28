// Decides which compatibility shims an extension needs (based on the scan + manifest),
// injects them, and rewrites hardcoded chrome-extension:// URLs. Only what's needed is added.
import { shims as SHIM_SOURCES, psl } from "./generated/assets.js";
import { findPath, toBytes, toText, findTag } from "./archive.js";

const DIR = "foxsake";
const BG_SHIM = `${DIR}/background-shim.js`;
const CS_SHIM = `${DIR}/content-shim.js`;
const PAGE_SHIM = `${DIR}/page-shim.js`;

/** Every shim Fox Sake knows: which contexts it goes in, and why. */
const PIECES = {
  "foxsake-check": { file: "piece-foxsake-check.js", contexts: ["background"], why: "Answers Fox Sake's check with this build's private random value, so Fox Sake notices if the add-on is swapped for a file built somewhere else (always added)." },
  "external-guard": { file: "piece-external-guard.js", contexts: ["background", "page"], why: "Only lets other extensions message or connect to this one if its manifest allows them (externally_connectable.ids), as Chrome does. Firefox would let every add-on in." },
  "web-request-guard": { file: "piece-web-request-guard.js", contexts: ["background", "page"], why: "Refuses \"blocking\" webRequest listeners except for login prompts, as Chrome does. Firefox's permission for those would allow blocking and changing every request." },
  "id-remap": { file: "piece-id-remap.js", contexts: ["background", "page", "content"], why: "Messages addressed to the old Chrome ID are redirected to the extension's new Firefox ID." },
  "manifest-extras": { file: "piece-manifest-extras.js", contexts: ["background", "page", "content"], why: "chrome.runtime.getManifest() still returns the fields Fox Sake removed (e.g. update_url), so 'is this the store build?' checks keep passing." },
  "sw-globals": { file: "piece-sw-globals.js", contexts: ["background"], why: "Provides service-worker globals (self.registration, clients, skipWaiting, importScripts, install/activate events) in Firefox's background page." },
  offscreen: { file: "piece-offscreen.js", contexts: ["background"], why: "Emulates chrome.offscreen with a hidden iframe in the background page (Firefox background pages already have a DOM)." },
  sidePanel: { file: "piece-sidepanel.js", contexts: ["background", "page"], why: "Maps chrome.sidePanel calls to the Firefox/Zen sidebar." },
  identity: { file: "piece-identity.js", contexts: ["background", "page"], why: "getAuthToken fails with a clear message instead of a crash; getProfileUserInfo reports 'not signed in'." },
  storageManaged: { file: "piece-storage-managed.js", contexts: ["background", "page", "content"], why: "chrome.storage.managed returns an empty result when no admin policy exists (as in Chrome) instead of throwing." },
  portLastError: { file: "piece-port-lasterror.js", contexts: ["background", "page", "content"], why: "Port disconnect errors appear in chrome.runtime.lastError inside onDisconnect listeners, as in Chrome (Firefox puts them on port.error)." },
  tts: { file: "piece-tts.js", contexts: ["background", "page"], why: "Implements chrome.tts with the browser's built-in speech engine." },
  declarativeContent: { file: "piece-declarative-content.js", contexts: ["background"], why: "Accepts chrome.declarativeContent rules as no-ops; the toolbar button stays enabled everywhere." },
  external: { file: "piece-external-messaging.js", contexts: ["background", "page"], why: "Delivers website messages (from the bridge) to onMessageExternal listeners with a Chrome-like sender." },
};

function assemble(pieceIds, context, config) {
  const ids = pieceIds.filter((id) => PIECES[id].contexts.includes(context));
  if (!ids.length) return null;
  const body = ids
    .map((id) => `// --- ${id} ---\ntry {\n${SHIM_SOURCES[PIECES[id].file]}\n} catch (e) { console.warn("[foxsake] shim '${id}' failed to load", e); }`)
    .join("\n\n");
  return `// Fox Sake compatibility shim (${context}). Generated; loaded before the extension's own code.
(() => {
"use strict";
const FOXSAKE = ${JSON.stringify({ ...config, nonce: context === "background" ? config.nonce : undefined, externalIds: context === "content" ? undefined : config.externalIds, context })};
${SHIM_SOURCES["_prelude.js"]}
${body}
})();
`;
}

const withConfig = (file, config) => SHIM_SOURCES[file].replace("/*FOXSAKE_CONFIG*/{}", JSON.stringify(config));

// Chrome ignores externally_connectable.matches entries that cover all sites or a whole public
// suffix ("*://*/*", "*://*.com/*", "*://*.co.uk/*", "*://*.github.io/*"). Fox Sake does the same so a
// pattern Chrome never honoured doesn't open the extension to every website after conversion.
// "Public suffix" means the full Public Suffix List, ICANN and private sections, with its wildcard and
// exception rules, as in Chromium's externally_connectable.cc (INCLUDE_PRIVATE_REGISTRIES). The list is
// vendored and compiled into generated/assets.js by scripts/build-assets.js.
// On top of that, Fox Sake also drops a few shared hosts where anyone can get a subdomain but that
// aren't (or are no longer) on the list. That is stricter than Chrome, which only costs websites on
// those hosts the ability to message the extension.
const EXTRA_SHARED = new Set(["amazonaws.com", "glitch.me"]);
let PSL_SETS = null;
const pslSets = () => (PSL_SETS ??= {
  rules: new Set(psl.rules.split("\n")),
  wildcards: new Set(psl.wildcards.split("\n")),
  exceptions: new Set(psl.exceptions.split("\n")),
});
const toAsciiHost = (host) => {
  try { return new URL(`http://${host}/`).hostname; } catch { return host.toLowerCase(); }
};

/** True if `host` is a public suffix (PSL rules, the implicit "*" rule, and Fox Sake's extras). */
export function isPublicSuffix(host) {
  const h = toAsciiHost(String(host).replace(/\.$/, "")).replace(/\.$/, "");
  if (!h) return true;
  const labels = h.split(".");
  if (labels.length === 1) return true; // the list's implicit "*" rule: every TLD
  const { rules, wildcards, exceptions } = pslSets();
  if (exceptions.has(h)) return false; // e.g. !www.ck
  if (rules.has(h) || wildcards.has(labels.slice(1).join("."))) return true;
  if (EXTRA_SHARED.has(h)) return true;
  // Blogger's country domains (blogspot.co.uk, blogspot.de, …) left the list, but anyone can still get a blog.
  return labels[0] === "blogspot" && isPublicSuffix(labels.slice(1).join("."));
}

export function tooBroadForExternal(pattern) {
  if (pattern === "<all_urls>") return true;
  const m = /^[^:/]+:\/\/([^/]*)/.exec(pattern);
  if (!m) return false;
  const host = m[1].replace(/:\d+$/, "");
  if (host === "" || host === "*") return true;
  if (host.startsWith("*.")) return isPublicSuffix(host.slice(2));
  return false;
}

/**
 * Which other extensions externally_connectable lets in. `ids` holds Chrome IDs. A listed one is only
 * accepted under the exact Firefox ID Fox Sake recorded for it: anyone can name an add-on
 * <chromeId>-…@foxsake, so the shape of an ID proves nothing.
 */
function allowedExtensions(ec, recordedIds) {
  const listed = (Array.isArray(ec?.ids) ? ec.ids : []).filter((id) => typeof id === "string");
  if (listed.includes("*")) return { all: true, listed, allowed: [], unknown: [] };
  const recorded = (id) => (Object.hasOwn(recordedIds, id) && typeof recordedIds[id] === "string" ? recordedIds[id] : null);
  return {
    all: false, listed,
    allowed: listed.filter(recorded).map((id) => [id, recorded(id)]),
    unknown: listed.filter((id) => !recorded(id)),
  };
}

const matchesDocs = (patterns = []) =>
  patterns.some((p) => p === "<all_urls>" || /^(\*|https):\/\/(\*|\*\.google\.com|docs\.google\.com)\//.test(p));

/**
 * Plans and applies shims. Mutates `files` and `manifest`. `recordedIds` maps Chrome IDs to the Firefox IDs
 * Fox Sake itself gave (or recorded for) those extensions. `sandboxed` lists pages that must never get a shim.
 * @returns {{applied: Array<{id:string, why:string, where:string[]}>, notes: string[], urlRewrites: Array}}
 */
export function applyShims({ files, manifest, original, findings, background, chromeId, nonce, recordedIds = {}, sandboxed = [] }) {
  const has = (id) => findings.has(id);
  const origPerms = [...(original.permissions ?? []), ...(original.optional_permissions ?? [])];
  const applied = [];
  const notes = [];
  const pieces = [];
  const need = (id, reason) => { if (!pieces.includes(id)) { pieces.push(id); applied.push({ id, why: PIECES[id].why, trigger: reason, where: PIECES[id].contexts }); } };

  // Always first, so its check message is filtered before any other piece or the extension's code sees it.
  need("foxsake-check", "every converted add-on (Fox Sake's replacement check)");
  // Chrome's rule for other extensions: no externally_connectable key, all may connect; with the key, only
  // the ones in `ids` ("*" = all; missing or empty = none).
  const ec = original.externally_connectable;
  const external = "externally_connectable" in original ? allowedExtensions(ec, recordedIds) : null;
  if (external && !external.all) {
    need("external-guard", "externally_connectable is in the manifest");
    notes.push("Other extensions: " + (external.listed.length
      ? "the manifest only lets the extensions it lists message this one, by Chrome ID."
      : "the manifest lets no other extension message this one, so Fox Sake blocks them all, as Chrome does."));
    if (external.allowed.length) notes.push(`Allowed, because Fox Sake converted them: ${external.allowed.map(([id]) => id).join(", ")}.`);
    if (external.unknown.length) notes.push(`Blocked: ${external.unknown.join(", ")}. Fox Sake has no record of converting them, and an add-on's ID alone doesn't prove which extension it is. If you use one of them, convert it with Fox Sake first and then convert this extension again.`);
  } else if (external) {
    notes.push("Other extensions: the manifest lets every extension message this one (externally_connectable.ids has \"*\"), in Chrome too.");
  }
  if (manifest.manifest_version === 3 && manifest.permissions?.includes("webRequestBlocking")) need("web-request-guard", "webRequestBlocking was added for webRequestAuthProvider");
  if (has("hardcodedId") && chromeId) need("id-remap", "its own Chrome ID appears in the code");
  const extras = {};
  for (const k of ["update_url", "key", "minimum_chrome_version"]) if (original[k] !== undefined) extras[k] = original[k];
  if (has("manifestUpdateUrl") && Object.keys(extras).length) need("manifest-extras", "the code reads update_url from its manifest");
  if (background?.wasServiceWorker && !background.isModule && (has("serviceWorkerGlobals") || has("importScripts"))) need("sw-globals", "the background was a service worker using SW-only globals");
  if (background?.wasServiceWorker && background.isModule && has("serviceWorkerGlobals")) need("sw-globals", "the background was a service worker using SW-only globals");
  if (has("offscreen") || origPerms.includes("offscreen")) need("offscreen", "uses chrome.offscreen");
  if (has("sidePanel") || original.side_panel) need("sidePanel", "uses chrome.sidePanel / side_panel");
  if (has("getAuthToken") || has("getProfileUserInfo")) need("identity", "uses chrome.identity Chrome-only methods");
  if (has("tts") || origPerms.includes("tts")) need("tts", "uses chrome.tts");
  if (has("portLastError")) need("portLastError", "reads runtime.lastError in onDisconnect handlers");
  if (has("storageManaged") || original.storage?.managed_schema) need("storageManaged", "reads chrome.storage.managed (admin policy settings)");
  if (has("declarativeContent") || origPerms.includes("declarativeContent")) need("declarativeContent", "uses chrome.declarativeContent");
  const ecDeclared = (Array.isArray(ec?.matches) ? ec.matches : []).filter((p) => typeof p === "string");
  const ecMatches = ecDeclared.filter((p) => !tooBroadForExternal(p));
  const ecDropped = ecDeclared.filter((p) => tooBroadForExternal(p));
  if (ecDropped.length) notes.push(`Ignored externally_connectable.matches ${ecDropped.join(", ")}: Chrome doesn't allow patterns that cover all sites or a whole domain suffix, so these never worked there either.`);
  if (ecMatches.length) need("external", "manifest allows websites to message it (externally_connectable)");

  if (pieces.includes("offscreen") && !background) notes.push("Uses chrome.offscreen but has no background script; the offscreen shim only works from the background.");

  const config = {
    chromeId,
    nonce: nonce ?? null,
    externalMatches: ecMatches,
    externalIds: external && !external.all ? external.allowed.map(([, geckoId]) => geckoId) : undefined,
    manifestExtras: extras,
    swEntry: background?.entry ?? null,
    importedScripts: background?.importedScripts ?? [],
  };

  // --- background ---
  const bgShim = assemble(pieces, "background", config);
  if (bgShim) {
    files.set(BG_SHIM, toBytes(bgShim));
    if (manifest.background?.scripts) manifest.background.scripts.unshift(BG_SHIM);
    else if (manifest.background?.page) injectScriptTag(files, manifest.background.page, BG_SHIM);
    else if (!manifest.background) {
      // No background of its own: the check needs somewhere to run.
      manifest.background = { scripts: [BG_SHIM] };
      notes.push("Added a small background script so the extension can answer Fox Sake's replacement check; the extension itself has none.");
    }
  }

  // --- content scripts (isolated world only) ---
  const csShim = assemble(pieces, "content", config);
  if (csShim && Array.isArray(manifest.content_scripts)) {
    files.set(CS_SHIM, toBytes(csShim));
    for (const cs of manifest.content_scripts) {
      if (cs.world === "MAIN" || !Array.isArray(cs.js) || !cs.js.length) continue;
      cs.js.unshift(CS_SHIM);
    }
  }

  // --- extension pages (popup, options, sidebar, offscreen, …) ---
  const pageShim = assemble(pieces, "page", config);
  const bgPage = manifest.background?.page ? findPath(files, manifest.background.page) : null;
  const noShims = new Set(sandboxed); // pages Chrome runs without extension APIs, whatever Firefox does
  if (pageShim) {
    files.set(PAGE_SHIM, toBytes(pageShim));
    for (const path of files.keys()) {
      if (!/\.html?$/i.test(path) || path.startsWith(`${DIR}/`) || path === bgPage || noShims.has(path)) continue;
      injectScriptTag(files, path, PAGE_SHIM);
    }
  }

  // --- website → extension bridge ---
  if (pieces.includes("external")) {
    files.set(`${DIR}/external-main.js`, toBytes(withConfig("external-main.js", { chromeId })));
    files.set(`${DIR}/external-isolated.js`, toBytes(withConfig("external-isolated.js", { chromeId })));
    manifest.content_scripts = manifest.content_scripts ?? [];
    manifest.content_scripts.push(
      { matches: ecMatches, js: [`${DIR}/external-main.js`], run_at: "document_start", all_frames: true, world: "MAIN" },
      { matches: ecMatches, js: [`${DIR}/external-isolated.js`], run_at: "document_start", all_frames: true },
    );
    applied.push({ id: "external-bridge", why: `Content scripts on ${ecMatches.join(", ")} give those websites chrome.runtime.sendMessage(<extension id>, …) and relay it to the extension.`, trigger: "externally_connectable.matches", where: ["website (MAIN world)", "content script"] });
  }

  // --- Google Docs canvas experiment ---
  const csPatterns = (manifest.content_scripts ?? []).flatMap((c) => c.matches ?? []);
  const hostPatterns = [...(manifest.host_permissions ?? []), ...(manifest.permissions ?? []).filter((p) => String(p).includes("://") || p === "<all_urls>")];
  if (has("docsCanvas") && chromeId && (matchesDocs(csPatterns) || matchesDocs(hostPatterns))) {
    files.set(`${DIR}/docs-canvas.js`, toBytes(withConfig("docs-canvas.js", { chromeId })));
    manifest.content_scripts = manifest.content_scripts ?? [];
    manifest.content_scripts.push({ matches: ["https://docs.google.com/document/*"], js: [`${DIR}/docs-canvas.js`], run_at: "document_start", all_frames: false, world: "MAIN" });
    applied.push({ id: "docs-canvas", why: "Sets Google Docs' annotated-canvas switch to the original Chrome ID before Docs loads (EXPERIMENT: may not work; see report).", trigger: "code references _docs_annotate_canvas_by_ext", where: ["docs.google.com (MAIN world)"] });
  }

  // --- sidebar for extensions that use chrome.sidePanel without declaring side_panel ---
  if (pieces.includes("sidePanel") && !manifest.sidebar_action) {
    files.set(`${DIR}/sidebar-placeholder.html`, toBytes(SHIM_SOURCES["sidebar-placeholder.html"]));
    manifest.sidebar_action = { default_panel: `${DIR}/sidebar-placeholder.html`, default_title: String(manifest.name), open_at_install: false };
    if (manifest.icons) manifest.sidebar_action.default_icon = manifest.icons;
    notes.push("Added a placeholder sidebar: Firefox only exposes the sidebar API when the manifest declares one; the extension sets the real page at runtime.");
  }

  const urlRewrites = rewriteExtensionUrls(files, chromeId);
  return { applied, notes, urlRewrites };
}

function injectScriptTag(files, htmlPath, scriptPath) {
  const p = findPath(files, htmlPath);
  if (!p) return;
  let html = toText(files.get(p));
  if (html.includes(scriptPath)) return;
  const tag = `<script src="/${scriptPath}"></script>`;
  const head = findTag(html, "head");
  const root = head ? null : findTag(html, "html");
  if (head) html = html.slice(0, head.end) + tag + html.slice(head.end);
  else if (root) html = `${html.slice(0, root.end)}<head>${tag}</head>${html.slice(root.end)}`;
  else html = tag + html;
  files.set(p, toBytes(html));
}

// `Function("return this")()` is the classic "get the global object" trick. Firefox blocks it
// (the extension's security policy forbids eval) and, because content scripts see the page
// through Xray wrappers, libraries like lodash fall through to it in Firefox where they
// wouldn't in Chrome; the script then crashes. `globalThis` means exactly the same thing.
const GLOBAL_THIS_RE = /\b(?:new\s+)?Function\(\s*(["'])return this\1\s*\)\(\s*\)/g;

/** Rewrites chrome-extension:// URLs and eval-based global lookups. Returns [{file, count, kind}]. */
export function rewriteExtensionUrls(files, chromeId) {
  const log = [];
  const idRe = chromeId ? chromeId : "(?!)";
  for (const [path, bytes] of files) {
    if (path.startsWith(`${DIR}/`)) continue;
    const isJs = /\.(m?js|cjs)$/i.test(path);
    const isCss = /\.css$/i.test(path);
    const isHtml = /\.html?$/i.test(path);
    if (!isJs && !isCss && !isHtml) continue;
    let text = toText(bytes);
    const original = text;
    let globals = 0;
    if (isJs && text.includes("return this")) {
      text = text.replace(GLOBAL_THIS_RE, () => { globals++; return "globalThis"; });
      if (globals) log.push({ file: path, count: globals, kind: "global" });
    }
    if (!text.includes("chrome-extension:")) {
      if (text !== original) files.set(path, toBytes(text));
      continue;
    }
    let count = 0;
    const sub = (re, fn) => { text = text.replace(re, (...a) => { count++; return typeof fn === "function" ? fn(...a) : fn; }); };

    if (isJs) {
      // "chrome-extension://<ID>/path" → chrome.runtime.getURL("path")
      sub(new RegExp(`(["'])chrome-extension://${idRe}/([^"'\\\\\\n]*)\\1`, "g"), (_, q, p) => `(globalThis.browser||globalThis.chrome).runtime.getURL(${JSON.stringify(p)})`);
      // `chrome-extension://${chrome.runtime.id}` → moz-extension://<internal host>
      sub(/chrome-extension:\/\/\$\{\s*([\w$.]+)\.runtime\.id\s*\}/g, (_, o) => `moz-extension://\${new URL(${o}.runtime.getURL("")).host}`);
      // "chrome-extension://" + chrome.runtime.id + "/…"
      sub(/chrome-extension:\/\/(["'`])\s*\+\s*([\w$.]+)\.runtime\.id\s*\+/g, (_, q, o) => `moz-extension://${q}+new URL(${o}.runtime.getURL("")).host+`);
      // Remaining protocol checks ("chrome-extension:" === location.protocol, startsWith(...))
      sub(/chrome-extension:/g, "moz-extension:");
    } else if (isCss) {
      sub(new RegExp(`chrome-extension://(?:${idRe}|__MSG_@@extension_id__)/`, "g"), "moz-extension://__MSG_@@extension_id__/");
      sub(/chrome-extension:/g, "moz-extension:");
    } else {
      sub(new RegExp(`chrome-extension://(?:${idRe}|__MSG_@@extension_id__)/`, "g"), "/");
      sub(/chrome-extension:/g, "moz-extension:");
    }
    if (count) log.push({ file: path, count, kind: "url" });
    if (text !== original) files.set(path, toBytes(text));
  }
  return log;
}
