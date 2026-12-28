// Fox Sake page: gets a Chrome extension (store download, file or folder), converts it in a
// worker, shows what will and won't work, and installs it.
// Installing must start directly from a click on this page: Firefox cancels add-on installs
// that don't come from a user gesture, so the Install button navigates to the package itself.
import { downloadCrx, parseExtensionId } from "../lib/core/webstore.js";
import { safeFilePart } from "../lib/core/archive.js";
import { checkReplacement } from "../lib/core/replace.js";
import { idBase } from "../lib/core/ids.js";
import {
  convertedAddons, checkUpdates, sharedProfileRisks, idsForConversion, unrecordedAddon, saveId, addedPermissions,
  prepareInstall, armInstall, noteInstalled, checkReplacements, replacedAddons, trustReplacement, forgetAddon,
  checkIntegrity,
} from "./library.js";

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  Object.assign(e, props);
  e.append(...kids);
  return e;
};

// Zen reports its Gecko (Firefox engine) version as "rv:NNN" in the user agent; the converter
// uses it to decide which Firefox APIs and manifest keys are available.
const geckoVersion = (() => {
  const m = /rv:(\d+)(\.\d+)?/.exec(navigator.userAgent);
  return m ? `${m[1]}${m[2] ?? ".0"}` : undefined;
})();
const MAX_FOLDER_BYTES = 512 * 1024 * 1024;
// Google's update servers. Firefox can leave these ungranted (e.g. after updating from a version
// that didn't need them), and permissions.request() only works directly inside a click handler.
const DOWNLOAD_ACCESS = { origins: ["https://clients2.google.com/*", "https://clients2.googleusercontent.com/*"] };
const askForAccess = () => browser.permissions.request(DOWNLOAD_ACCESS).catch(() => false);
let pendingStoreJob = null; // a store download waiting for the user to allow access
const MAX_REPORT_CHARS = 200_000;

let browserName = "Firefox";
let busy = false;
let current = null; // { meta, installUrl, urls, confirm, older, token, armed }
let lastRun = null; // { title, getPackage }: so a conversion can be redone with an adopted ID

// --- conversion job -------------------------------------------------------------------------

function setStatus(text, kind = "") {
  $("job-status").textContent = text;
  $("job-status").className = kind || "muted";
}

function setProgress(done, total) {
  const bar = $("job-progress");
  bar.hidden = done === false;
  if (total) { bar.max = total; bar.value = done; } else bar.removeAttribute("value");
}

function startJob(title) {
  if (current) current.urls.forEach((u) => URL.revokeObjectURL(u));
  current = null;
  $("job").hidden = false;
  $("job-title").textContent = title;
  $("job-result").hidden = true;
  $("install-hint").hidden = true;
  $("install-older").hidden = true;
  $("id-conflict").hidden = true;
  $("unsandboxed").hidden = true;
  setStatus("Starting…");
  setProgress(0, 0);
  $("job").scrollIntoView({ behavior: "smooth", block: "start" });
}

async function run(title, getPackage, { adoptId = null, allowUnsandboxed = false } = {}) {
  if (busy) return;
  busy = true;
  lastRun = { title, getPackage, adoptId };
  startJob(title);
  try {
    const pkg = await getPackage();
    setStatus("Converting…");
    setProgress(0, 0);
    // Updates reuse the extension's existing Firefox ID if Fox Sake recorded it; new extensions get a
    // random one. `adoptId` is an unrecorded add-on's ID the user chose to take over (asked twice).
    const recordedIds = await idsForConversion();
    const knownIds = { ...recordedIds };
    if (adoptId) knownIds[idBase(adoptId)] = adoptId;
    const result = await convertInWorker({ ...pkg, targetVersion: geckoVersion, knownIds, recordedIds, allowUnsandboxed });
    await showResult(result, { fromStore: !!pkg.chromeId });
  } catch (e) {
    setProgress(false);
    $("job-title").textContent = e instanceof NeedsAccess ? "One more step" : e instanceof Cancelled ? "Cancelled" : "Couldn't convert";
    setStatus(friendlyError(e), e instanceof NeedsAccess || e instanceof Cancelled ? "" : "error");
    if (e.code === "unsandboxed") offerUnsandboxed();
  } finally {
    busy = false;
  }
}

// A page Chrome keeps isolated can't be isolated here: only converted after the user confirms twice.
let unsandboxedStep = 0;
function offerUnsandboxed() {
  unsandboxedStep = 0;
  $("unsandboxed-text").textContent = "Those pages handle content the extension itself doesn't trust. Without isolation, that content " +
    "could use everything the extension can: its permissions, its saved data, your logins in it.";
  $("convert-unsandboxed").textContent = "Convert without isolation…";
  $("unsandboxed").hidden = false;
}

$("convert-unsandboxed").addEventListener("click", () => {
  if (!lastRun) return;
  if (unsandboxedStep++ === 0) {
    $("convert-unsandboxed").textContent = "Yes, convert without isolation";
    return;
  }
  run(lastRun.title, lastRun.getPackage, { adoptId: lastRun.adoptId, allowUnsandboxed: true });
});

function friendlyError(e) {
  const msg = String(e && e.message ? e.message : e);
  if (/NetworkError|Failed to fetch/i.test(msg)) return "Couldn't reach the Chrome Web Store. Check your connection and try again.";
  return msg;
}

// A package can be built to make the converter run forever, so it can be stopped, and stops by itself.
const CONVERT_TIME_LIMIT_MS = 5 * 60_000;
let stopConverting = null; // (error) => void while a conversion runs

function convertInWorker(job) {
  return new Promise((resolve, reject) => {
    const w = new Worker("worker.js", { type: "module" });
    stopConverting = (error) => { w.terminate(); reject(error); };
    const timer = setTimeout(() => stopConverting?.(new Error("Converting took longer than 5 minutes, so Fox Sake stopped. " +
      "The extension may be too big or damaged, or made to do this.")), CONVERT_TIME_LIMIT_MS);
    $("cancel").hidden = false;
    const done = () => { clearTimeout(timer); stopConverting = null; $("cancel").hidden = true; };
    resolve = after(resolve, done);
    reject = after(reject, done);
    w.onmessage = ({ data }) => { w.terminate(); data.ok ? resolve(data) : reject(Object.assign(new Error(data.error), { code: data.code })); };
    w.onerror = (e) => { w.terminate(); reject(new Error(e.message || "The converter crashed.")); };
    const transfer = job.bytes ? [job.bytes.buffer] : job.files.map(([, b]) => b.buffer);
    w.postMessage(job, transfer);
  });
}

const after = (fn, cleanup) => (value) => { cleanup(); fn(value); };

$("cancel").addEventListener("click", () => stopConverting?.(new Cancelled("Nothing was converted.")));

class Cancelled extends Error {}
class NeedsAccess extends Error {}

async function checkAccess() {
  const ok = await browser.permissions.contains(DOWNLOAD_ACCESS);
  $("access").hidden = ok;
  return ok;
}

const fromStore = (chromeId) => async () => {
  if (!(await checkAccess())) {
    pendingStoreJob = chromeId;
    throw new NeedsAccess("Fox Sake needs access to Google's download servers first. Click \"Allow access\" above, and it will continue.");
  }
  setStatus("Downloading from the Chrome Web Store…");
  const bytes = await downloadCrx(chromeId, {
    onProgress: (n, total) => {
      setProgress(n, total);
      setStatus(`Downloading from the Chrome Web Store… ${(n / 1e6).toFixed(1)} MB`);
    },
  });
  return { bytes, chromeId, source: `https://chromewebstore.google.com/detail/${chromeId}` };
};

const fromFile = (file) => async () => {
  setStatus(`Reading ${file.name}…`);
  return { bytes: new Uint8Array(await file.arrayBuffer()), source: file.name };
};

const fromFolder = (fileList) => async () => {
  const list = [...fileList];
  const size = list.reduce((s, f) => s + f.size, 0);
  if (size > MAX_FOLDER_BYTES) throw new Error("That folder is over 512 MB; refusing.");
  setStatus(`Reading ${list.length} files…`);
  const files = await Promise.all(list.map(async (f) => [f.webkitRelativePath || f.name, new Uint8Array(await f.arrayBuffer())]));
  return { files, source: list[0]?.webkitRelativePath.split("/")[0] ?? "folder" };
};

// What the page says and does when a conversion would replace an installed add-on. The replacement
// gets everything the installed one saved, so older versions and other builds need a deliberate choice.
function replacementPlan(kind, installed, meta, fromStore) {
  const keep = "its settings, logins, and any other stored data";
  const trust = "Only continue if you trust where this file came from.";
  switch (kind) {
    case "new":
      return { status: "Converted. Nothing is installed until you click Install.", button: `Install in ${browserName}` };
    case "upgrade":
      return fromStore
        ? { status: `Version ${installed.version} is installed. Installing replaces it and keeps its settings and data.`, button: `Update in ${browserName}` }
        : {
          status: `This file would replace ${installed.name} ${installed.version}, which is installed, and get all of its saved data.`,
          error: true,
          button: `Replace ${installed.name}…`,
          warning: `This file didn't come straight from the Chrome Web Store. Installing it replaces ${installed.name} ` +
            `and gives the new code everything ${installed.name} has saved: ${keep}. ${trust} Click "Replace anyway" to continue.`,
        };
    case "same-build":
      return { status: `This is the same build of ${installed.name} ${installed.version} that's installed. Reinstalling keeps its settings and data.`, button: "Reinstall" };
    case "unknown-build":
      if (fromStore) return { status: `Version ${installed.version} is installed. Installing reinstalls it from the Chrome Web Store and keeps its settings and data.`, button: "Reinstall" };
      // falls through: a same-version file Fox Sake can't match to what's installed
    case "different-build": {
      const what = kind === "different-build"
        ? "isn't the same build as the one installed: its contents are different"
        : "may not be the same build as the one installed (Fox Sake has no record of what was installed)";
      return {
        status: `${installed.name} ${installed.version} is installed. This file has the same version number but ${what}. It would get all of the installed add-on's saved data.`,
        error: true,
        button: `Replace ${installed.name}…`,
        warning: `The version number matches, but this ${kind === "different-build" ? "isn't" : "might not be"} the build you have installed: ` +
          `someone may have changed it, or it came from somewhere else. Installing it gives that code everything ${installed.name} has saved: ${keep}. ` +
          `${trust} Click "Replace anyway" to continue.`,
      };
    }
    case "downgrade":
      return {
        status: `This is version ${meta.version}, older than the ${installed.version} you have installed. Fox Sake doesn't replace a newer version ` +
          `with an older one: older versions can have security holes that were fixed later, and this one would get all of ${installed.name}'s saved data.`,
        error: true,
        older: `Installing ${installed.name} ${meta.version} replaces ${installed.version} and gives the older code everything ${installed.name} has saved: ${keep}. ` +
          `Older versions may have security holes that newer ones fixed, and someone could send you one on purpose. ` +
          `Only do this if you know why you need this version and trust where it came from. Click "Install older version anyway" to continue.`,
      };
    default:
      throw new Error(`Unknown replacement kind ${kind}`);
  }
}

/** What installing `meta` would do to the add-on that's installed right now. */
async function currentPlan(meta, fromStore) {
  let installed = null;
  try { installed = await browser.management.get(meta.geckoId); } catch { /* not installed */ }
  // The package fingerprint Fox Sake saved when it installed this add-on, if it's still that version.
  const { installs = {} } = await browser.storage.local.get("installs");
  const record = installed && installs[meta.geckoId]?.version === installed.version ? installs[meta.geckoId] : null;
  const { kind } = checkReplacement({
    installed: installed && { version: installed.version, sha256: record?.sha256 ?? null },
    incoming: { version: meta.version, sha256: meta.packageSha256 },
    fromStore,
  });
  // Changes whenever the answer could: used to notice that the plan on screen is out of date.
  const key = JSON.stringify([kind, installed?.version ?? null, record?.sha256 ?? null]);
  return { key, kind, installed, record, plan: replacementPlan(kind, installed, meta, fromStore) };
}

/** Shows a plan: the status line, added permissions and which Install button there is. */
async function renderPlan(meta, { key, installed, record, plan }) {
  Object.assign(current, { planKey: key, confirm: plan.warning ?? null, older: plan.older ?? null, olderConfirmed: false });
  setStatus(plan.status, plan.error ? "error" : "");
  // What the installed version declared: Fox Sake's install record, else the last conversion of that
  // same version (saved with its report), else only what the browser says it was granted.
  const { reports: saved = {} } = await browser.storage.local.get("reports");
  const last = installed && saved[meta.geckoId]?.meta?.version === installed.version ? saved[meta.geckoId].meta : null;
  if (current?.planKey !== key) return; // a newer plan was shown meanwhile
  const before = record?.permissions ? record : last?.permissions ? { permissions: last.permissions, permissionsFormat: last.permissionsFormat } : null;
  const added = installed ? addedPermissions(meta.permissions, before?.permissions ?? null, installed, before?.permissionsFormat ?? 1) : [];
  $("perm-added").hidden = !added.length;
  $("perm-added").textContent = added.length ? `This update adds: ${added.join(", ")}` : "";
  // A downgrade has no normal Install button, only the separate, clearly labeled one.
  $("install").hidden = !!plan.older;
  $("install").textContent = plan.button ?? "";
  $("install-older").hidden = !plan.older;
  $("install-older").textContent = "Install older version…";
}

// The add-on can be installed, updated or removed elsewhere while a conversion is on screen, and the plan
// (and its warnings) must match what the click will really replace. The Install click itself can't wait for
// this check, because Firefox needs the install to start directly in the click.
async function refreshPlan() {
  const shown = current;
  if (!shown?.token || shown.installed) return;
  const now = await currentPlan(shown.meta, shown.fromStore);
  if (shown !== current || shown.installed || now.key === shown.planKey) return;
  $("install-hint").hidden = true;
  await renderPlan(shown.meta, now);
}
window.addEventListener("focus", () => refreshPlan().catch(() => {}));
document.addEventListener("visibilitychange", () => { if (!document.hidden) refreshPlan().catch(() => {}); });

async function showResult({ xpi, meta, report, classified, nonce }, { fromStore }) {
  setProgress(false);
  $("job-title").textContent = `${meta.name} ${meta.version}`;

  const summary = $("job-summary");
  summary.replaceChildren();
  const item = (cls, text) => summary.append(el("li", { className: cls, textContent: text }));
  const unsupported = classified.filter((f) => f.status === "unsupported");
  const experiments = classified.filter((f) => f.status === "experiment");
  if (meta.format === "crx3" && !meta.webstoreSigned) item("warn", "This .crx isn't signed by the Chrome Web Store: it was packed somewhere else.");
  if (meta.unsandboxed?.length) item("bad", `Not isolated, has all of the extension's permissions: ${meta.unsandboxed.join(", ")}`);
  if (meta.permissionsAdded?.length) item("warn", `Permission added for ${browserName}: ${meta.permissionsAdded.join(", ")} (only for login prompts; see the report)`);
  if (meta.permissionsDropped?.length) item("ok", `Left out, because Chrome ignores them too: ${meta.permissionsDropped.join(", ")}`);
  if (meta.shims.length) item("ok", `Patched for ${browserName}: ${meta.shims.join(", ")}`);
  for (const f of experiments) item("warn", `Experimental: ${f.title}${f.note ? `. ${f.note}` : ""}`);
  for (const f of unsupported) item("bad", `Won't work: ${f.title}${f.note ? `. ${f.note}` : ""}`);
  if (!classified.length) item("ok", "No Chrome-only code found.");
  else if (!meta.shims.length && !unsupported.length && !experiments.length) item("ok", "Nothing needed patching.");

  const base = `${safeFilePart(meta.slug)}-${safeFilePart(meta.version)}`;
  const installUrl = URL.createObjectURL(new Blob([xpi], { type: "application/x-xpinstall" }));
  const saveUrl = URL.createObjectURL(new Blob([xpi], { type: "application/octet-stream" }));
  const reportUrl = URL.createObjectURL(new Blob([report], { type: "text/markdown" }));
  current = { meta, installUrl, urls: [installUrl, saveUrl, reportUrl], fromStore };
  Object.assign($("save-xpi"), { href: saveUrl, download: `${base}.xpi` });
  Object.assign($("save-report"), { href: reportUrl, download: `${base}.report.md` });
  $("install").disabled = true; // enabled once the install token is saved, below
  $("install-older").disabled = true;
  await renderPlan(meta, await currentPlan(meta, fromStore));
  $("report").textContent = report;
  $("job-result").hidden = false;
  await showIdConflict(meta);

  const { reports = {} } = await browser.storage.local.get("reports");
  reports[meta.geckoId] = { meta, report: report.slice(0, MAX_REPORT_CHARS) };
  await browser.storage.local.set({ reports });
  await saveId(meta);
  // The install token for this build (with its nonce), saved now and armed by the Install click.
  current.token = await prepareInstall(meta, nonce);
  $("install").disabled = false;
  $("install-older").disabled = false;
  await refreshPlan(); // in case something changed while this was being prepared
}

// An installed add-on uses this extension's ID, but Fox Sake never recorded it as one of its own: it
// may have been planted so that this conversion would update it (and Fox Sake would hand over the ID).
// The conversion has its own new ID and installs next to it. Adopting the old ID asks twice.
async function showIdConflict(meta) {
  const other = meta.newId ? await unrecordedAddon(meta.idBase) : null;
  $("id-conflict").hidden = !other;
  if (!other) return;
  current.adopt = { id: other.id, step: 0 };
  $("id-conflict-text").textContent = `An add-on Fox Sake has no record of already uses this extension's ID: ` +
    `${other.name} ${other.version}. Fox Sake didn't install it, so this conversion gets a new ID and installs as a ` +
    `separate add-on. If you didn't install ${other.name} yourself (from a file or the command line), remove it in about:addons.`;
  Object.assign($("adopt-id"), { textContent: "Use that add-on's ID instead…", disabled: false });
}

$("adopt-id").addEventListener("click", () => {
  const a = current?.adopt;
  if (!a || !lastRun) return;
  const name = current.meta.name;
  if (a.step === 0) {
    a.step = 1;
    warnFirst($("adopt-id"), `Using that ID makes this conversion an update of the add-on Fox Sake has no record of, and ` +
      `Fox Sake will keep using it from now on. Only do this if you installed that add-on yourself, for example with ` +
      `the command line. If someone sent you a file, don't.`, "Yes, I installed it myself");
    return;
  }
  if (a.step === 1) {
    a.step = 2;
    warnFirst($("adopt-id"), `Last check: whoever made that add-on chose its ID, and from now on every update of ${name} ` +
      `will install over it with all of its saved data. Click "Adopt its ID" to convert again with it.`, "Adopt its ID");
    return;
  }
  run(lastRun.title, lastRun.getPackage, { adoptId: a.id });
});

function startInstall() {
  if (!current.token) return; // still saving the conversion (a moment after it shows)
  // Tells the replacement watcher this install is Fox Sake's: arms the token saved when the conversion
  // finished. Synchronous (one write issued here, nothing read first), so it happens before navigating.
  current.armed = armInstall(current.token);
  location.href = current.installUrl;
  const hint = $("install-hint");
  hint.className = "hint";
  hint.textContent = `${browserName} will ask you twice: click "Continue to Installation", then "Add". ` +
    `If it says the add-on "could not be verified", unsigned add-ons aren't allowed yet (see the note at the bottom).`;
  hint.hidden = false;
}

// First click on a risky action only explains; the second one installs.
function warnFirst(button, text, again) {
  const hint = $("install-hint");
  hint.className = "hint warn";
  hint.textContent = text;
  hint.hidden = false;
  button.textContent = again;
}

$("install").addEventListener("click", () => {
  if (!current || current.older) return;
  if (current.confirm) {
    warnFirst($("install"), current.confirm, "Replace anyway");
    current.confirm = null;
    return;
  }
  startInstall();
});

$("install-older").addEventListener("click", () => {
  if (!current || !current.older) return;
  if (!current.olderConfirmed) {
    warnFirst($("install-older"), current.older, "Install older version anyway");
    current.olderConfirmed = true;
    return;
  }
  startInstall();
});

browser.management.onInstalled.addListener(async (info) => {
  if (current?.armed && info.id === current.meta.geckoId && info.version === current.meta.version) {
    current.installed = true;
    const hint = $("install-hint");
    hint.className = "hint ok";
    hint.textContent = `Installed ${info.name} ${info.version}.`;
    hint.hidden = false;
    $("install").disabled = true;
    $("install-older").disabled = true;
  }
  // Records Fox Sake's own installs (with the package fingerprint) and flags anyone else's.
  await noteInstalled(info, Date.now(), current?.armed ?? null);
  await refreshPlan().catch(() => {});
  renderReplaced();
  refreshLibrarySoon();
});
browser.management.onUninstalled.addListener(async (info) => {
  await forgetAddon(info.id);
  await refreshPlan().catch(() => {});
  renderReplaced();
  refreshLibrarySoon();
});
browser.management.onEnabled.addListener(() => refreshLibrarySoon());
browser.management.onDisabled.addListener(() => refreshLibrarySoon());

// onInstalled can fire before management.getAll() lists the new add-on, so refresh twice.
function refreshLibrarySoon() {
  renderLibrary();
  renderSharedProfile();
  setTimeout(() => { renderLibrary(); renderSharedProfile(); }, 1000);
}

// --- inputs -----------------------------------------------------------------------------------

$("allow").addEventListener("click", async () => {
  const granted = await askForAccess(); // first thing in the click, as Firefox requires
  await checkAccess();
  if (granted && pendingStoreJob) {
    const id = pendingStoreJob;
    pendingStoreJob = null;
    run("Converting…", fromStore(id));
  }
});

$("by-id").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const access = askForAccess(); // must start inside the click; resolves at once if already granted
  const id = parseExtensionId($("source").value);
  if (!id) {
    startJob("Couldn't convert");
    setProgress(false);
    setStatus("That isn't a Chrome Web Store link or a 32-letter extension ID.", "error");
    return;
  }
  await access;
  run("Converting…", fromStore(id));
});

$("pick-file").addEventListener("change", (ev) => {
  const file = ev.target.files[0];
  if (file) run(`Converting ${file.name}…`, fromFile(file));
  ev.target.value = "";
});

$("pick-folder").addEventListener("change", (ev) => {
  if (ev.target.files.length) run("Converting folder…", fromFolder(ev.target.files));
  ev.target.value = "";
});

const drop = $("drop");
drop.addEventListener("dragover", (ev) => { ev.preventDefault(); drop.classList.add("over"); });
drop.addEventListener("dragleave", () => drop.classList.remove("over"));
drop.addEventListener("drop", (ev) => {
  ev.preventDefault();
  drop.classList.remove("over");
  const file = ev.dataTransfer.files[0];
  if (file) run(`Converting ${file.name}…`, fromFile(file));
});

// --- library ----------------------------------------------------------------------------------

let renderSeq = 0;
async function renderLibrary() {
  const seq = ++renderSeq;
  const [list, { updates }] = await Promise.all([convertedAddons(), browser.storage.local.get("updates")]);
  if (seq !== renderSeq) return; // a newer refresh started meanwhile
  const versions = updates?.versions ?? {};
  const ul = $("library");
  ul.replaceChildren();
  if (!list.length) {
    ul.append(el("li", { className: "muted", textContent: "Nothing yet." }));
  }
  for (const a of list) {
    const li = el("li", {},
      el("span", { className: "name", textContent: a.name + (a.enabled ? "" : " (disabled)") }),
      el("span", { className: "ver", textContent: a.version }));
    const latest = versions[a.id];
    if (latest && a.chromeId) {
      const b = el("button", { className: "primary", textContent: `Update to ${latest}` });
      b.addEventListener("click", async () => {
        await askForAccess();
        run(`Updating ${a.name}…`, fromStore(a.chromeId));
      });
      li.append(b);
    }
    ul.append(li);
  }
  $("updates-status").textContent = updates?.checkedAt
    ? `Last checked ${new Date(updates.checkedAt).toLocaleString()}.`
    : "";
}

// Other add-ons in this profile that could do real damage if their files were swapped. With signing
// off, Zen no longer checks them. Read-only: Fox Sake never disables or changes them.
let sharedSeq = 0;
async function renderSharedProfile() {
  const seq = ++sharedSeq;
  const { risky, convertedInstalled } = await sharedProfileRisks();
  if (seq !== sharedSeq) return;
  $("shared-profile").hidden = !risky.length;
  $("shared-profile-text").textContent = convertedInstalled
    ? `Signing is off in this profile, so these add-ons can be modified without ${browserName} noticing. Use a separate profile for converted extensions.`
    : `Converted extensions need signing turned off, and that applies to the whole profile: these add-ons could then be modified without ${browserName} noticing. Use a separate profile for converted extensions.`;
  $("shared-profile-list").replaceChildren(...risky.map((a) => el("li", {},
    el("span", { className: "name", textContent: a.name + (a.enabled ? "" : " (disabled)") }),
    el("span", { className: "why", textContent: a.reasons.join(", ") }))));
}

// Converted extensions that were replaced by a file Fox Sake didn't install. The browser doesn't let
// add-ons turn other add-ons off, so the user removes them; "I installed it myself" asks twice.
async function renderReplaced() {
  const list = await replacedAddons();
  $("replaced").hidden = !list.length;
  $("replaced-list").replaceChildren(...list.map((a) => {
    const b = el("button", { textContent: "I installed it myself" });
    let armed = false;
    b.addEventListener("click", async () => {
      if (!armed) {
        armed = true;
        b.textContent = `Yes, keep ${a.name}`;
        const hint = $("replaced-hint");
        hint.textContent = `Only confirm if you installed ${a.name} ${a.version} from a file yourself. If someone sent you that file, ` +
          `remove the extension instead: its saved data is no longer safe. Click "Yes, keep ${a.name}" to confirm.`;
        hint.hidden = false;
        return;
      }
      await trustReplacement(a.id);
      $("replaced-hint").hidden = true;
      renderReplaced();
    });
    return el("li", {},
      el("span", { className: "name", textContent: a.name }),
      el("span", { className: "ver", textContent: `now ${a.version}${a.reason ? `: ${a.reason}` : ""}` }),
      b);
  }));
}

// Fox Sake's own files compared with the list its build made. A mismatch shows a red card at the top.
async function renderIntegrity() {
  const r = await checkIntegrity().catch(() => null);
  $("integrity").hidden = !r || r.ok;
  $("integrity-list").replaceChildren(...(r?.problems ?? []).map((p) => el("li", { textContent: p })));
  await renderSelf(r);
}

// Which copy of Fox Sake this is: version and install type from the browser, the install or update date
// from Fox Sake's own record (the browser doesn't give add-ons that date), and the build fingerprint.
async function renderSelf(integrity) {
  const [self, { self: rec }] = await Promise.all([browser.management.getSelf(), browser.storage.local.get("self")]);
  const parts = [`This copy: Fox Sake ${self.version}`];
  if (self.installType && self.installType !== "normal") parts.push(`installed as "${self.installType}"`);
  if (rec?.version === self.version && rec.at) {
    parts.push(`${rec.reason === "update" ? "updated" : "installed"} ${new Date(rec.at).toLocaleString()}`);
  }
  if (integrity?.fingerprint) parts.push(`build fingerprint ${integrity.fingerprint.slice(0, 16)}…`);
  $("self-info").textContent = parts.join(" · ") + ".";
}

$("check-updates").addEventListener("click", async () => {
  await askForAccess();
  checkAccess();
  const b = $("check-updates");
  b.disabled = true;
  $("updates-status").textContent = "Checking…";
  try {
    const found = await checkUpdates();
    await renderLibrary();
    $("updates-status").textContent = Object.keys(found).length ? "Updates available." : "Everything is up to date.";
  } catch (e) {
    $("updates-status").textContent = `Update check failed: ${friendlyError(e)}`;
  } finally {
    b.disabled = false;
  }
});

// --- start --------------------------------------------------------------------------------------

browser.runtime.getBrowserInfo().then((i) => {
  // Zen reports itself to add-ons as "Firefox" plus a `zen` field with its own version.
  browserName = i.zen ? "Zen" : i.name || "Firefox";
  renderSharedProfile();
  const version = i.zen?.version ?? i.version;
  $("browser").textContent = `${browserName} ${version}${geckoVersion ? ` · engine ${geckoVersion}` : ""}`;
}).catch(() => {});

renderLibrary();
renderSharedProfile();
checkReplacements().catch(() => {}).then(renderReplaced);
renderIntegrity().catch(() => {});
checkAccess();

const wanted = /^#add=([a-p]{32})$/.exec(location.hash);
if (wanted) {
  history.replaceState(null, "", location.pathname);
  run("Converting…", fromStore(wanted[1]));
}
if (location.hash === "#replaced" || location.hash === "#integrity") history.replaceState(null, "", location.pathname); // the card is at the top
