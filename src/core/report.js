// Turns scan findings + conversion results into a plain-English Markdown report.
// Reports get shared, so the random part of the add-on's Firefox ID is hidden everywhere in them
// (<base>-…@foxsake): it's what stops others from building a file that installs over the add-on.
import { redactId, redactText } from "./ids.js";

const STATUS_LABEL = {
  shimmed: "✅ Patched by a shim",
  rewritten: "🔧 Rewritten in the code",
  experiment: "🧪 Experiment (needs testing)",
  unsupported: "⛔ Can't work in Firefox",
  info: "ℹ️ FYI",
};

const TITLES = {
  offscreen: "chrome.offscreen", sidePanel: "chrome.sidePanel", getAuthToken: "chrome.identity.getAuthToken",
  getProfileUserInfo: "chrome.identity.getProfileUserInfo", externalMessaging: "onMessageExternal / onConnectExternal",
  chromeExtensionUrl: "Hardcoded chrome-extension:// URLs", userAgent: "User-agent checks", tts: "chrome.tts",
  declarativeContent: "chrome.declarativeContent", importScripts: "importScripts()", docsCanvas: "Google Docs canvas access",
  serviceWorkerGlobals: "Service-worker globals", getContexts: "chrome.runtime.getContexts", manifestUpdateUrl: "Reads manifest update_url",
  chromeInternalUrls: "chrome:// page links", hardcodedId: "Hardcoded Chrome extension ID", storageManaged: "chrome.storage.managed", portLastError: "lastError on port disconnect",
};

/** Decides, for each finding, whether it was fixed, can't be fixed, or is just informational. */
export function classifyFindings(findings, shimResult, background) {
  const applied = new Set(shimResult.applied.map((a) => a.id));
  const out = [];
  for (const f of findings.values()) {
    let status = "info";
    let note = "";
    switch (f.id) {
      case "offscreen": status = applied.has("offscreen") ? "shimmed" : "unsupported"; break;
      case "sidePanel": status = applied.has("sidePanel") ? "shimmed" : "unsupported"; note = "Opens in Zen's sidebar instead of Chrome's side panel."; break;
      case "getAuthToken": status = "unsupported"; note = "Any feature that signs in through the Chrome browser's Google account won't work. Website-based login (in a tab) is unaffected."; break;
      case "getProfileUserInfo": status = "shimmed"; break;
      case "externalMessaging": 
        status = applied.has("external") || applied.has("external-guard") ? "shimmed" : "info";
        if (!applied.has("external")) note = "No websites are allowed to message this extension, only other extensions.";
        if (!applied.has("external-guard")) note += `${note ? " " : ""}Its manifest lets every other extension message it, in Chrome too.`;
        break;
      case "chromeExtensionUrl": status = "rewritten"; break;
      case "userAgent": status = "info"; note = "Not patched. If the extension shows 'Chrome only' messages or misbehaves, this is a suspect."; break;
      case "tts": case "declarativeContent": case "hardcodedId": status = applied.has(f.id === "hardcodedId" ? "id-remap" : f.id) ? "shimmed" : "unsupported"; break;
      case "importScripts":
        if (background?.dynamicImports?.length) { status = "unsupported"; note = `Dynamic or remote importScripts can't be resolved ahead of time: ${background.dynamicImports.join("; ")}`; }
        else if (background?.importedScripts?.length) { status = "rewritten"; note = "Static imports were added to the background script list."; }
        else { status = "info"; note = "Only appears outside the background service worker (usually bundler helper code); nothing to do."; }
        break;
      case "docsCanvas": status = applied.has("docs-canvas") ? "experiment" : "info"; break;
      case "serviceWorkerGlobals": status = applied.has("sw-globals") ? "shimmed" : "info"; break;
      case "getContexts": status = applied.has("offscreen") ? "shimmed" : "info"; if (!applied.has("offscreen")) note = "Firefox supports getContexts, but not every Chrome context type."; break;
      case "portLastError": status = applied.has("portLastError") ? "shimmed" : "info"; break;
      case "storageManaged": status = applied.has("storageManaged") ? "shimmed" : "info"; break;
      case "manifestUpdateUrl": status = applied.has("manifest-extras") ? "shimmed" : "info"; break;
      case "chromeInternalUrls": status = "info"; break;
      default:
        if (f.id.startsWith("api:")) { status = "unsupported"; note = "No Firefox equivalent; code paths that call this will fail."; }
    }
    out.push({ ...f, files: [...f.files], title: (Object.hasOwn(TITLES, f.id) ? TITLES[f.id] : null) ?? `chrome.${f.api ?? f.id}`, status, note });
  }
  const order = ["unsupported", "experiment", "shimmed", "rewritten", "info"];
  return out.sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || b.count - a.count);
}

// Escaping. Names, file paths, manifest values and lint messages come from the package, so they must
// not be able to add Markdown or HTML to the report (links, images, <details> tags, table cells).
const oneLine = (s) => String(s ?? "").replace(/[\r\n]+/g, " ");
/** Plain text: Markdown punctuation and HTML brackets are backslash-escaped (CommonMark allows it for any ASCII punctuation). */
export const mdText = (s) => oneLine(s).replace(/[\\`*_[\]<>|!~]/g, "\\$&");
/** Text that keeps Fox Sake's own `code` formatting; only HTML, links and table breaks are escaped. */
const esc = (s) => oneLine(s).replace(/[\\<>|[\]]/g, "\\$&");
const longestRun = (s, ch) => Math.max(0, ...(String(s).match(new RegExp(`\\${ch}+`, "g")) ?? []).map((r) => r.length));
/** An inline code span that nothing inside can close: its fence is longer than any run of backticks in it. */
export const mdCode = (s) => {
  const t = oneLine(s).replace(/\|/g, "\\|"); // a | would still end a table cell
  const fence = "`".repeat(longestRun(t, "`") + 1);
  const pad = t.startsWith("`") || t.endsWith("`") ? " " : "";
  return `${fence}${pad}${t}${pad}${fence}`;
};
/** A fenced code block that nothing inside can close: at least 3 backticks, and more than any run inside. */
export const mdFence = (text, lang = "") => {
  const fence = "`".repeat(Math.max(3, longestRun(text, "`") + 1));
  return `${fence}${lang}\n${text}\n${fence}`;
};
/** A shortened value. Private parts are hidden first: cutting first could leave half an ID nothing recognizes. */
const short = (v, geckoId) => (v === undefined ? "" : mdCode(redactText(JSON.stringify(v), geckoId).slice(0, 160)));
/** Where the package came from: a web address as it is, for anything on disk only the file or folder name. */
export const sourceName = (source) => {
  const s = String(source ?? "");
  return /^https?:\/\//i.test(s) ? s : s.split(/[\\/]+/).filter(Boolean).at(-1) ?? "";
};

export function renderFindings(classified) {
  if (!classified.length) return "No Chrome-only code found. 🎉\n";
  let md = "| Status | What | Times seen | Explanation |\n|---|---|---|---|\n";
  for (const f of classified) {
    md += `| ${STATUS_LABEL[f.status]} | ${mdText(f.title)} | ${f.count} in ${f.files.length} file(s) | ${esc(f.what)}${f.note ? " " + esc(f.note) : ""} |\n`;
  }
  md += "\n<details><summary>Where each one was found (first examples)</summary>\n\n";
  for (const f of classified) {
    md += `**${mdText(f.title)}**\n\n`;
    for (const ex of f.examples) md += `- ${mdCode(`${ex.file}:${ex.line}`)}: ${mdCode(String(ex.snippet).slice(0, 140))}\n`;
    md += "\n";
  }
  md += "</details>\n\n*Minified code often bundles helper libraries that mention APIs they never call, so 'seen' doesn't always mean 'used'.*\n";
  return md;
}

export function renderReport(r) {
  const { meta } = r;
  const unsupported = r.classified.filter((f) => f.status === "unsupported");
  const experiments = r.classified.filter((f) => f.status === "experiment");
  let md = `# ${mdText(meta.name)} ${mdText(meta.version)}: Fox Sake conversion report\n\n`;
  md += `| | |\n|---|---|\n`;
  md += `| Source | ${meta.source ? mdCode(sourceName(meta.source)) : "local file"} (${mdText(meta.format.toUpperCase())}${meta.webstoreSigned ? ", signed by the Chrome Web Store" : meta.format === "crx3" ? ", **not** signed by the Chrome Web Store" : ""}) |\n`;
  md += `| Chrome ID | \`${meta.chromeId ?? "unknown"}\` |\n| Firefox ID | \`${redactId(meta.geckoId)}\` (the random part is private) |\n`;
  md += `| Manifest version | ${mdText(r.original.manifest_version)} |\n`;
  md += `| Compat data | @mdn/browser-compat-data ${r.support.bcdVersion}, checked against Firefox ${r.support.target} |\n`;
  md += `| Converted | ${meta.convertedAt} by Fox Sake ${meta.foxsakeVersion} |\n\n`;

  md += `## Summary\n\n`;
  md += `- **${r.applied.length} shim(s) injected**${r.applied.length ? ": " + r.applied.map((a) => a.id).join(", ") : ""}.\n`;
  md += `- **${r.changes.length} manifest change(s)** (listed below).\n`;
  if (unsupported.length) md += `- **Won't work in Firefox:** ${unsupported.map((f) => f.title).join("; ")}.\n`;
  else md += `- Nothing found that Firefox can't do.\n`;
  if (experiments.length) md += `- **Experimental:** ${experiments.map((f) => f.title).join("; ")}.\n`;
  if (r.warnings.length) md += `- **${r.warnings.length} warning(s)**, see below.\n`;
  md += "\n";

  md += `## Compatibility findings\n\n${renderFindings(r.classified)}\n`;

  md += `## Shims injected\n\n`;
  if (!r.applied.length) md += "None needed.\n\n";
  for (const a of r.applied) md += `- **${a.id}**: ${esc(a.why)} *Why: ${esc(a.trigger)}. Loaded in: ${a.where.join(", ")}.*\n`;
  if (r.notes.length) md += "\n" + r.notes.map((n) => `- Note: ${esc(n)}`).join("\n") + "\n";
  md += "\n";

  md += `## Manifest changes\n\n| Key | Change | Before | After | Why |\n|---|---|---|---|---|\n`;
  for (const c of r.changes) md += `| ${mdCode(c.path)} | ${c.action} | ${short(c.before, meta.geckoId)} | ${short(c.after, meta.geckoId)} | ${esc(c.reason)} |\n`;
  md += `\n<details><summary>Full manifest: before and after</summary>\n\n**Before (Chrome):**\n\n${mdFence(JSON.stringify(r.original, null, 2), "json")}\n\n` +
    `**After (Firefox):**\n\n${mdFence(JSON.stringify(r.manifest, null, 2), "json")}\n</details>\n\n`;

  if (r.urlRewrites.length || r.removedFiles.length) {
    md += `## File changes\n\n`;
    for (const u of r.urlRewrites) {
      md += u.kind === "global"
        ? `- ${mdCode(u.file)}: ${u.count}× \`Function("return this")()\` → \`globalThis\` (Firefox blocks that eval trick in extensions; in content scripts it crashed the script)\n`
        : `- ${mdCode(u.file)}: ${u.count} chrome-extension:// URL(s) rewritten for Firefox\n`;
    }
    if (r.removedFiles.length) md += `- Removed Chrome Web Store metadata: ${r.removedFiles.map(mdCode).join(", ")}\n`;
    md += "\n";
  }
  if (r.warnings.length) md += `## Warnings\n\n${r.warnings.map((w) => `- ${esc(w)}`).join("\n")}\n\n`;
  // Also covers the after-manifest, the manifest-changes table and notes.
  return redactText(md, meta.geckoId);
}
