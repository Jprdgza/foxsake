// Runs Mozilla's `web-ext lint` on a converted package and summarizes the result.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, openSync, closeSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readZip } from "../core/archive.js";
import { mdText, mdCode } from "../core/report.js";
import { startWebExt } from "./web-ext.js";

const LINT_TIMEOUT_MS = Number(process.env.FOXSAKE_LINT_TIMEOUT_MS || 180_000);

/** Extracts the xpi (paths already sanitized by readZip) to a temp dir and lints it. */
export async function lintXpi(xpiBytes) {
  const tmp = mkdtempSync(join(tmpdir(), "foxsake-lint-"));
  const dir = join(tmp, "package");
  try {
    mkdirSync(dir);
    for (const [p, data] of readZip(xpiBytes)) {
      const full = join(dir, p);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, data);
    }
    // web-ext exits before a pipe drains (output cut at 64 KB), so write straight to a file.
    const outFile = join(tmp, "lint.json");
    const fd = openSync(outFile, "w");
    let timedOut = false;
    try {
      const { child, done } = startWebExt("lint", {
        paths: { "--source-dir": dir }, args: ["--output", "json", "--self-hosted", "--no-input"], stdio: ["ignore", fd, "ignore"],
      });
      // Huge minified bundles can make the linter crawl; never let it hang a conversion.
      const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, LINT_TIMEOUT_MS);
      await done;
      clearTimeout(timer);
    } finally {
      closeSync(fd);
    }
    if (timedOut) throw new Error(`web-ext lint took longer than ${LINT_TIMEOUT_MS / 60000} minutes and was stopped`);
    const stdout = readFileSync(outFile, "utf8");
    const json = JSON.parse(stdout.slice(stdout.indexOf("{")));
    return { errors: json.errors ?? [], warnings: json.warnings ?? [], notices: json.notices ?? [], summary: json.summary };
  } catch (e) {
    return { failed: String(e.message || e), errors: [], warnings: [], notices: [] };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// Lint codes that only matter for publishing on addons.mozilla.org, not for a personal install.
const AMO_ONLY = {
  FILE_TOO_LARGE: "the linter skips files this big; Zen loads them fine",
  MISSING_DATA_COLLECTION_PERMISSIONS: "an addons.mozilla.org listing requirement",
  UNSAFE_VAR_ASSIGNMENT: "a code-review flag for reviewers",
  DANGEROUS_EVAL: "a code-review flag; the extension's security policy already governs eval",
  ANDROID_INCOMPATIBLE_API: "only relevant to Firefox for Android",
};

export function renderLint(lint) {
  if (lint.failed) return `## web-ext lint\n\nLint could not run: ${mdText(lint.failed)}\n`;
  const group = (list) => {
    const by = new Map();
    for (const m of list) {
      const g = by.get(m.code) ?? { code: m.code, message: m.message, count: 0, files: new Set() };
      g.count++;
      if (m.file) g.files.add(m.file);
      by.set(m.code, g);
    }
    return [...by.values()].sort((a, b) => b.count - a.count);
  };
  let md = `## web-ext lint\n\n**${lint.errors.length} error(s), ${lint.warnings.length} warning(s), ${lint.notices.length} notice(s).**`;
  md += " Most warnings on third-party extensions are code-style flags (e.g. use of innerHTML) and don't stop it from working. Errors matter more.\n\n";
  for (const [label, list] of [["Errors", lint.errors], ["Warnings", lint.warnings]]) {
    const g = group(list);
    if (!g.length) continue;
    md += `**${label}:**\n\n`;
    // Messages and file names can quote the package, so they're escaped (see report.js).
    for (const x of g.slice(0, 15)) md += `- ${mdCode(x.code)} ×${x.count}: ${mdText(x.message)}${x.files.size ? ` (e.g. ${[...x.files].slice(0, 2).map(mdCode).join(", ")})` : ""}${Object.hasOwn(AMO_ONLY, x.code) ? ` *(Harmless here: ${AMO_ONLY[x.code]}.)*` : ""}\n`;
    md += "\n";
  }
  return md;
}
