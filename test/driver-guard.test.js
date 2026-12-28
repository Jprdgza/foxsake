// FS-16: the test-browser driver only answers local requests made to it by name.
import { test } from "node:test";
import assert from "node:assert/strict";
import { allowed } from "../scripts/driver-guard.js";

test("only 127.0.0.1:<port> and localhost:<port> are accepted as Host (FS-16)", () => {
  const req = (host, more = {}, method = "POST") => ({ method, headers: { host, "x-foxsake-driver": "1", ...more } });
  for (const h of ["127.0.0.1:9333", "localhost:9333"]) assert.equal(allowed(req(h), 9333), true, h);
  for (const h of [undefined, "", "localhost", "127.0.0.1", "127.0.0.1:80", "evil.example:9333", "localhost.evil.example:9333", "[::1]:9333"]) assert.equal(allowed(req(h), 9333), false, h);
  assert.equal(allowed(req("localhost:9333", { origin: "https://evil.example" }), 9333), false);
  assert.equal(allowed(req("localhost:9333", { "x-foxsake-driver": undefined }), 9333), false);
  assert.equal(allowed(req("localhost:9333", {}, "GET"), 9333), false);
});
