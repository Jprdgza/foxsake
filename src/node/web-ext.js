// The only place that starts Mozilla's web-ext tool (`lint` and `run`).
//
// web-ext looks for config files (web-ext-config.mjs, .web-ext-config.cjs, package.json "webExt", ...) in
// the current folder and the home folder and runs the JavaScript in them. Fox Sake is often started from a
// folder with downloaded extensions in it, so web-ext always runs with config discovery off, in a new empty
// folder that is removed afterwards, and never with an extracted package as its current folder.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const WEB_EXT = join(ROOT, "node_modules", "web-ext", "bin", "web-ext.js");

/**
 * Starts `web-ext <command>`.
 * @param {"lint"|"run"} command
 * @param {{paths?: Object<string, string>, args?: string[], stdio?: any}} opts `paths` are the options that
 *   take a path ({"--source-dir": "/abs/dir"}); they must be absolute, since web-ext's current folder is a
 *   temporary one. `args` are all other arguments.
 * @returns {{child: import("node:child_process").ChildProcess, done: Promise<{code: number|null, error?: Error}>, cwd: string}}
 */
export function startWebExt(command, { paths = {}, args = [], stdio = "ignore" } = {}) {
  const pathArgs = [];
  for (const [option, path] of Object.entries(paths)) {
    if (!isAbsolute(path)) throw new Error(`Internal error: web-ext's ${option} must be an absolute path.`);
    pathArgs.push(option, path);
  }
  const cwd = mkdtempSync(join(tmpdir(), "foxsake-web-ext-"));
  const cleanUp = () => rmSync(cwd, { recursive: true, force: true });
  let child;
  try {
    child = spawn(process.execPath, [WEB_EXT, command, "--no-config-discovery", ...pathArgs, ...args], {
      cwd, stdio,
      env: { ...process.env, NO_UPDATE_NOTIFIER: "1" }, // no version check against npm
    });
  } catch (e) {
    cleanUp();
    throw e;
  }
  const done = new Promise((resolve) => {
    child.once("exit", (code) => resolve({ code }));
    child.once("error", (error) => resolve({ code: null, error }));
  }).finally(cleanUp);
  return { child, done, cwd };
}
