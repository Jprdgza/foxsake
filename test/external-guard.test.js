// FS-04: other extensions can only message or connect to a converted extension if its manifest allows them.
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { convert } from "../src/core/convert.js";
import { readZip, toText } from "../src/core/archive.js";
import { makeZip } from "./helpers.js";

const FRIEND = "abcdefghijklmnopabcdefghijklmnop"; // made-up Chrome IDs
const STRANGER = "ponmlkjihgfedcbaponmlkjihgfedcba";
const FRIEND_FF = `${FRIEND}-1111111111111111@foxsake`;
const NONCE = "0".repeat(32);

async function build(ec, extra = {}) {
  const manifest = { manifest_version: 3, name: "x", version: "1", background: { service_worker: "sw.js" }, ...(ec === undefined ? {} : { externally_connectable: ec }) };
  const r = await convert(makeZip({ "manifest.json": JSON.stringify(manifest), "sw.js": "chrome.runtime.onMessageExternal.addListener(() => {});", "p.html": "<html><head></head></html>" }),
    { targetVersion: "140.0", nonce: NONCE, recordedIds: { [FRIEND]: FRIEND_FF }, ...extra });
  return { r, files: readZip(r.xpi) };
}

/** Runs a shim with fake `chrome` and `browser` objects and delivers events the way Firefox does. */
function load(source) {
  const lists = { onMessageExternal: [], onConnectExternal: [], onMessage: [] };
  const ev = (n) => ({ addListener: (f) => lists[n].push(f), removeListener: (f) => { lists[n] = lists[n].filter((x) => x !== f); }, hasListener: (f) => lists[n].includes(f) });
  const runtime = () => ({ id: "me@foxsake", getURL: (p) => `moz-extension://u/${p}`, onMessageExternal: ev("onMessageExternal"), onConnectExternal: ev("onConnectExternal"), onMessage: ev("onMessage") });
  const ctx = vm.createContext({ browser: { runtime: runtime() }, chrome: { runtime: runtime() }, console, Promise, URL });
  vm.runInContext(source, ctx);
  return {
    ctx,
    send: (msg, id) => lists.onMessageExternal.map((f) => f(msg, { id })).filter((x) => x !== undefined),
    connect: (id) => { const port = { sender: id && { id }, closed: 0, disconnect() { this.closed++; } }; lists.onConnectExternal.forEach((f) => f(port)); return port; },
    bridge: (url) => lists.onMessage.map((f) => f({ __foxsakeExternal: { message: "hi" } }, { id: "me@foxsake", url })).filter((x) => x !== undefined),
  };
}

const cases = [
  ["no key: every extension", undefined, { friend: true, stranger: true, guard: false }],
  ["matches only: none", { matches: ["https://a.example/*"] }, { friend: false, stranger: false, guard: true }],
  ["empty key: none", {}, { friend: false, stranger: false, guard: true }],
  ["ids: [] : none", { ids: [] }, { friend: false, stranger: false, guard: true }],
  ['ids: ["*"]: every extension', { ids: ["*"] }, { friend: true, stranger: true, guard: false }],
  ["a listed ID Fox Sake converted: only that one", { ids: [FRIEND, STRANGER] }, { friend: true, stranger: false, guard: true }],
];
for (const [name, ec, want] of cases) {
  test(`external messages and connections, ${name} (FS-04)`, async () => {
    const { r, files } = await build(ec);
    assert.equal(r.meta.shims.includes("external-guard"), want.guard);
    for (const api of ["chrome", "browser"]) {
      const w = load(toText(files.get("foxsake/background-shim.js")));
      const got = [];
      const ports = [];
      w.ctx[api].runtime.onMessageExternal.addListener((m, s) => { got.push(s.id); return "answer"; });
      w.ctx[api].runtime.onConnectExternal.addListener((p) => { ports.push(p); });
      for (const [id, ok] of [[FRIEND_FF, want.friend], [`${STRANGER}-2222222222222222@foxsake`, want.stranger], [`${FRIEND}-3333333333333333@foxsake`, want.stranger], [FRIEND, want.stranger]]) {
        got.length = ports.length = 0;
        assert.deepEqual(w.send("hello", id), ok ? ["answer"] : [], `${api} message from ${id}`);
        assert.deepEqual(got, ok ? [id] : []);
        const port = w.connect(id);
        assert.equal(ports.length, ok ? 1 : 0, `${api} connection from ${id}`);
        assert.equal(port.closed, ok ? 0 : 1, "other ports are disconnected");
      }
      // Fox Sake's own check is still answered, and only by the check.
      const answers = w.send({ type: "foxsake-check" }, "button@foxsake");
      assert.equal(answers.length, 1);
      assert.equal((await answers[0]).foxsakeNonce, NONCE);
    }
  });
}

test("the website bridge still works next to the guard (FS-04)", async () => {
  const { files } = await build({ matches: ["https://a.example/*"] });
  const w = load(toText(files.get("foxsake/background-shim.js")));
  const got = [];
  w.ctx.chrome.runtime.onMessageExternal.addListener((m, s, respond) => { got.push([m, s.origin]); respond("ok"); });
  assert.deepEqual({ ...(await w.bridge("https://a.example/x")[0]) }, { ok: true, response: "ok" });
  assert.deepEqual(got, [["hi", "https://a.example"]]);
  assert.equal((await w.bridge("https://b.example/x")[0]).ok, false);
  assert.deepEqual(w.send("hi", FRIEND_FF), []);
});

test("extension pages get the guard too; listeners can be removed (FS-04)", async () => {
  const { files } = await build({ ids: [FRIEND] });
  assert.match(toText(files.get("p.html")), /page-shim\.js/);
  const w = load(toText(files.get("foxsake/page-shim.js")));
  const ev = w.ctx.chrome.runtime.onMessageExternal;
  const fn = () => "answer";
  ev.addListener(fn);
  assert.equal(ev.hasListener(fn), true);
  assert.deepEqual(w.send("x", STRANGER), []);
  assert.deepEqual(w.send("x", FRIEND_FF), ["answer"]);
  ev.removeListener(fn);
  assert.deepEqual(w.send("x", FRIEND_FF), []);
});

test("the report says which listed extensions are blocked, without revealing the allowed one's ID (FS-04)", async () => {
  const { r } = await build({ ids: [FRIEND, STRANGER] });
  assert.match(r.report, new RegExp(`Blocked: ${STRANGER}\\.`));
  assert.match(r.report, new RegExp(`Allowed, because Fox Sake converted them: ${FRIEND}\\.`));
  assert.ok(!r.report.includes("1111111111111111"));
  assert.doesNotMatch(r.report, /works natively/);
});
