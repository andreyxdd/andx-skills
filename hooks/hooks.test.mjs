import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

function hook(name, stdin) {
  const r = spawnSync(process.execPath, [join(here, name)], { encoding: "utf8", input: stdin });
  return { code: r.status, out: r.stdout };
}

let dir, run, transcript;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "hooks-"));
  run = join(dir, ".worktrees", ".andx-run");
  mkdirSync(run, { recursive: true });
  transcript = join(dir, "t.jsonl");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function ledger(slug, extra = {}) {
  const p = join(run, `${slug}.json`);
  writeFileSync(p, JSON.stringify({ slug, mode: "review", phase: "C", ship_id: `andx/exec-${slug}-1`, continues: 0, terminal: null, ...extra }));
  return p;
}
// What run.mjs start leaves in a JSONL transcript.
const STARTED = JSON.stringify({ out: "STAMP=1\nSHIP_ID=andx/exec-feat-1\nPUSH_POLICY=optional" });
const cont = (input = { cwd: dir, transcript_path: transcript }) => hook("andx-continue.mjs", JSON.stringify(input));

test("continue: non-terminal ledger in transcript blocks and counts", () => {
  const p = ledger("feat");
  writeFileSync(transcript, STARTED);
  const { code, out } = cont();
  assert.equal(code, 0);
  const res = JSON.parse(out);
  assert.equal(res.decision, "block");
  assert.match(res.reason, /'feat' \(mode review\) is at phase C, not terminal\..* Continue 1\/5\.$/);
  assert.equal(JSON.parse(readFileSync(p, "utf8")).continues, 1);
});

test("continue --exit2: blocks with exit 2 and the reason on stderr", () => {
  ledger("feat");
  writeFileSync(transcript, STARTED);
  const r = spawnSync(process.execPath, [join(here, "andx-continue.mjs"), "--exit2"], { encoding: "utf8", input: JSON.stringify({ cwd: dir, transcript_path: transcript }) });
  assert.equal(r.status, 2);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /'feat' \(mode review\) is at phase C, not terminal\./);
});

test("continue: no transcript_path allows", () => {
  ledger("feat");
  assert.deepEqual(cont({ cwd: dir }), { code: 0, out: "" });
});

test("continue: terminal allows", () => {
  ledger("feat", { terminal: "DONE" });
  writeFileSync(transcript, STARTED);
  assert.deepEqual(cont(), { code: 0, out: "" });
});

test("continue: quiet while the parent waits on a background worker, back after the wait ends", () => {
  ledger("feat", { waiting_until: new Date(Date.now() + 60000).toISOString() });
  writeFileSync(transcript, STARTED);
  assert.deepEqual(cont(), { code: 0, out: "" });
  ledger("feat", { waiting_until: new Date(Date.now() - 1000).toISOString() });
  assert.equal(JSON.parse(cont().out).decision, "block");
});

test("continue: cap allows", () => {
  ledger("feat", { continues: 5 });
  writeFileSync(transcript, STARTED);
  assert.deepEqual(cont(), { code: 0, out: "" });
});

test("continue: other conversation ledger ignored", () => {
  ledger("other");
  writeFileSync(transcript, "nothing about it");
  assert.deepEqual(cont(), { code: 0, out: "" });
});

test("continue: a session that only read another session's ledger is left alone", () => {
  const p = ledger("feat");
  const read = `cat ${p}\n${readFileSync(p, "utf8")}\n{"vars": {"SHIP_ID": "andx/exec-feat-1"}}`;
  writeFileSync(transcript, `${read}\n${JSON.stringify({ out: read })}`);
  assert.deepEqual(cont(), { code: 0, out: "" });
  assert.equal(JSON.parse(readFileSync(p, "utf8")).continues, 0);
});

test("continue: missing transcript fails open", () => {
  ledger("feat");
  assert.deepEqual(cont({ cwd: dir }), { code: 0, out: "" });
});

test("continue: non-object ledger skipped", () => {
  writeFileSync(join(run, "arr.json"), "[1]");
  writeFileSync(transcript, ".andx-run/arr.json");
  assert.deepEqual(cont(), { code: 0, out: "" });
});

test("continue: ledger written by run.mjs blocks and keeps its fields", () => {
  spawnSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  const RUN = join(here, "..", "andx-orchestration", "scripts", "run.mjs");
  const r = spawnSync(process.execPath, [RUN, "start", "--slug", "feat", "--mode", "execute", "--repo", dir], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  spawnSync(process.execPath, [RUN, "phase", "feat", "A", "--repo", dir]);
  writeFileSync(transcript, JSON.stringify({ out: r.stdout }));
  assert.match(JSON.parse(cont().out).reason, /'feat' \(mode execute\) is at phase A, not terminal\./);
  const l = JSON.parse(readFileSync(join(run, "feat.json"), "utf8"));
  assert.deepEqual([l.continues, l.phases, l.required_phases], [1, ["A"], ["A", "F"]]);
});

test("continue: ledger module that fails to load fails open", () => {
  const lone = join(dir, "lone");
  mkdirSync(join(lone, "hooks"), { recursive: true });
  copyFileSync(join(here, "andx-continue.mjs"), join(lone, "hooks", "andx-continue.mjs"));
  ledger("feat");
  writeFileSync(transcript, STARTED);
  const r = spawnSync(process.execPath, [join(lone, "hooks", "andx-continue.mjs")], { encoding: "utf8", input: JSON.stringify({ cwd: dir, transcript_path: transcript }) });
  assert.deepEqual([r.status, r.stdout], [0, ""]);
});

test("continue: ledger write failure fails open with one stderr line", { skip: process.platform === "win32" || process.getuid?.() === 0 }, () => {
  ledger("feat");
  writeFileSync(transcript, STARTED);
  chmodSync(run, 0o555);
  try {
    const r = spawnSync(process.execPath, [join(here, "andx-continue.mjs")], { encoding: "utf8", input: JSON.stringify({ cwd: dir, transcript_path: transcript }) });
    assert.deepEqual([r.status, r.stdout], [0, ""]);
    assert.equal(r.stderr.trim().split("\n").length, 1);
    assert.match(r.stderr, /feat\.json/);
  } finally {
    chmodSync(run, 0o755);
  }
});

test("continue: malformed stdin fails open", () => {
  assert.deepEqual(hook("andx-continue.mjs", "not json {{"), { code: 0, out: "" });
});

const guard = (input) => hook("deny-worktree-root.mjs", typeof input === "string" ? input : JSON.stringify(input)).code;

test("guard: edit mentioning words allowed", () => {
  assert.equal(guard({ tool_name: "StrReplace", tool_input: { new_string: "never move_agent_to_root into /r/.worktrees/x" } }), 0);
});

test("guard: mcp cloned root denied", () => {
  const r = hook("deny-worktree-root.mjs", JSON.stringify({ tool_name: "MCP:move_agent_to_cloned_root", tool_input: '{"rootPath":"/r/.worktrees/exec-y"}' }));
  assert.equal(r.code, 2);
  assert.equal(JSON.parse(r.out).permission, "deny");
});

test("guard: worktree target denied", () => {
  assert.equal(guard({ tool_name: "CallDynamicTool", tool_input: { toolName: "move_agent_to_root", arguments: { rootPath: "/r/.worktrees/exec-x" } } }), 2);
});

test("guard: windows worktree target denied", () => {
  assert.equal(guard({ tool_name: "move_agent_to_root", tool_input: { rootPath: "C:\\r\\.worktrees\\exec-x" } }), 2);
});

test("guard: repo target allowed", () => {
  assert.equal(guard({ tool_name: "move_agent_to_root", tool_input: '{"rootPath":"/r/app"}' }), 0);
});

test("guard: malformed stdin allowed", () => {
  assert.equal(guard("not json {{"), 0);
});
