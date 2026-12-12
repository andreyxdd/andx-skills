import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const files = spawnSync("git", ["ls-files", "*.mjs"], { cwd: ROOT, encoding: "utf8" }).stdout.trim().split("\n")
  .filter((f) => !f.endsWith(".test.mjs") && /^if \(import\.meta\.main\)/m.test(fs.readFileSync(join(ROOT, f), "utf8")));

test("every CLI gated on import.meta.main stops with an error on a Node without it", () => {
  assert.ok(files.length >= 10, files.join());
  for (const f of files) {
    assert.match(fs.readFileSync(join(ROOT, f), "utf8"), /^if \(import\.meta\.main === undefined && .*throw new Error\(/m, f);
  }
});
