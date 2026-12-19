import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const n = (...authors) => authors.map((author) => ({ author }));
const DISCUSSIONS = [
  { id: "answered", resolved: false, notes: n("alice", "me") },
  { id: "open", resolved: false, notes: n("alice") },
  { id: "reopened", resolved: false, notes: n("bob", "Me", "bob") },
  { id: "done", resolved: true, notes: n("bob") },
  { id: "mine", resolved: false, notes: n("me") },
];

function audit(list, ...args) {
  const dir = mkdtempSync(join(tmpdir(), "reply-audit-"));
  try {
    const f = join(dir, "d.json");
    writeFileSync(f, JSON.stringify(list));
    const r = spawnSync(process.execPath, [join(here, "reply-audit.mjs"), f, ...args], { encoding: "utf8" });
    return { code: r.status, out: r.stdout };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("lists reviewer notes the author has not answered last", () => {
  assert.deepEqual(audit(DISCUSSIONS, "--author", "me"), {
    code: 1,
    out: "reply-audit: FAIL reviewer notes without a reply: open, reopened\n",
  });
});

test("waiting ids are exempt", () => {
  assert.deepEqual(audit(DISCUSSIONS, "--author", "me", "--waiting", "open, reopened"), { code: 0, out: "reply-audit: PASS\n" });
});

test("author is required", () => {
  assert.equal(audit(DISCUSSIONS).code, 1);
});
