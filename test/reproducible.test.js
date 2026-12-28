// FS-15: the same files give the same ZIP in every time zone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

test("writeZip gives the same bytes in different time zones (FS-15)", () => {
  const code = `import { writeZip, toBytes } from ${JSON.stringify(new URL("../src/core/archive.js", import.meta.url).href)};
    process.stdout.write(Buffer.from(writeZip(new Map([["a.txt", toBytes("a")], ["b/c.txt", toBytes("c")]]))).toString("hex"));`;
  const zips = ["Pacific/Kiritimati", "America/Chicago", "UTC", "Pacific/Pago_Pago"].map((TZ) =>
    execFileSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", env: { ...process.env, TZ } }));
  assert.ok(zips[0].startsWith("504b0304"));
  assert.equal(new Set(zips).size, 1);
});
