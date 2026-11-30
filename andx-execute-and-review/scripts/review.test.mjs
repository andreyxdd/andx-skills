import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { reviewerOf, union as unite, artifact } from "./review.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(here, "..", "fixtures", "bugbot");
const VALIDATOR = join(here, "..", "..", "andx-mr-review", "scripts", "validate-review-artifact.mjs");

const run = (args, cwd) => spawnSync(process.execPath, [join(here, "review.mjs"), ...args], { cwd, encoding: "utf8" });
const tmp = () => fs.mkdtempSync(join(os.tmpdir(), "review-test-"));

function git(repo, ...args) {
  const r = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

function commit(repo, files, msg) {
  for (const [p, body] of Object.entries(files)) {
    if (body == null) {
      fs.rmSync(join(repo, p));
      continue;
    }
    fs.mkdirSync(dirname(join(repo, p)), { recursive: true });
    fs.writeFileSync(join(repo, p), body);
  }
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", msg);
  return git(repo, "rev-parse", "HEAD");
}

const lines = (n, f) => Array.from({ length: n }, (_, i) => f(i + 1)).join("\n") + "\n";

// head rewrites src/x.go line 10, adds src/provider.ts, a spaced and a non-ASCII path, deletes gone.go
function repo() {
  const dir = tmp();
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@t");
  git(dir, "config", "user.name", "t");
  git(dir, "config", "commit.gpgsign", "false");
  const base = commit(dir, { "src/x.go": lines(30, (i) => `line ${i}`), "old.go": "old\n", "gone.go": "check(auth)\nok\n" }, "base");
  const head = commit(dir, {
    "src/x.go": lines(30, (i) => (i === 10 ? "v := items[0]" : `line ${i}`)),
    "src/provider.ts": lines(50, (i) => (i === 42 ? "init(provider)" : `p ${i}`)),
    "src/my file.ts": "a\nb\n",
    "src/ünï.ts": "c\n",
    "deep.go": "root\n",
    "a/deep.go": lines(5, (i) => `deep ${i}`),
    ...(process.platform !== "win32" && { 'src/q"x.go': "q\n" }),
    "gone.go": null,
  }, "change");
  return { dir, base, head };
}

// keys without .txt/.json are reviewer names, written as andx-review-s-<name>.txt for --slug s;
// --expect defaults to the reviewers those keys name
function union(r, reports, extra = []) {
  const dir = tmp();
  for (const [name, body] of Object.entries(reports)) fs.writeFileSync(join(dir, /\.(txt|json)$/.test(name) ? name : `andx-review-s-${name}.txt`), body);
  const expect = [...new Set(Object.keys(reports).map((k) => reviewerOf(k.replace(/^andx-review-s-/, ""))).filter(Boolean))];
  const args = extra.includes("--expect") ? extra : ["--expect", expect.join(","), ...extra];
  const out = run(["union", "--base", r.base, "--head", r.head, "--reports", dir, "--repo", r.dir, "--slug", "s", ...args]);
  assert.equal(out.status, 0, out.stderr);
  return JSON.parse(out.stdout);
}

const verdict = (status, ...findings) => `## VERDICT\nstatus: ${status}\nblockers:\n${findings.map((f) => `  - ${f}\n`).join("")}`;
const bug = (file, line, title) => `<bug><title>${title}</title><file>${file}</file><start_line>${line}</start_line><end_line>${line}</end_line><severity>high</severity><description>d</description></bug>`;

test("package writes commits, stat and diff; refuses empty or unrelated ranges", () => {
  const r = repo();
  const out = join(tmp(), "pkg.txt");
  const ok = run(["package", "--base", r.base, "--head", r.head, "--out", out, "--repo", r.dir]);
  assert.equal(ok.status, 0, ok.stderr);
  const pkg = fs.readFileSync(out, "utf8");
  assert.match(pkg, / change\n/);
  assert.match(pkg, /src\/provider\.ts\s+\| 50 \+/);
  assert.match(pkg, /^\+v := items\[0\]$/m);
  assert.match(pkg, /^ line 20$/m, "-U10 keeps 10 context lines after line 10");
  assert.equal(run(["package", "--base", r.head, "--head", r.head, "--out", out, "--repo", r.dir]).status, 3);
  assert.equal(run(["package", "--base", r.head, "--head", r.base, "--out", out, "--repo", r.dir]).status, 3);
});

test("bugbot fixtures pass through union; bugbot location on an added line counts as quoted", () => {
  const r = repo();
  const expected = {
    "xml-no-bugs.txt": "PASS",
    "xml-high.txt": "BLOCK",
    "verdict-bold-pass.txt": "PASS",
    "verdict-heading-block.txt": "BLOCK",
    "template-echo-table.txt": "BLOCK",
    "verdict-status-pass.txt": "PASS",
    "prose-no-bugs.txt": "PASS",
    "unparsed.txt": "BLOCK",
    "table-medium.txt": "PASS",
  };
  for (const [file, want] of Object.entries(expected)) {
    const v = union(r, { "andx-review-s-bugbot.txt": fs.readFileSync(join(FIXTURES, file), "utf8") });
    assert.equal(v.status, want, file);
  }
  const v = union(r, { "bugbot": fs.readFileSync(join(FIXTURES, "xml-high.txt"), "utf8") });
  assert.deepEqual(v.blockers.map((f) => [f.location, f.severity]), [["src/provider.ts:42", "high"]]);
  assert.deepEqual(v.dropped.map((f) => [f.location, f.reason]), [["src/a.ts:1", "wrong-base"]]);
  assert.deepEqual(union(r, { "bugbot": "nonsense" }).unparsed, ["bugbot"]);
});

test("an unquoted High from another reviewer is demoted, and its BLOCK fails closed", () => {
  const v = union(repo(), { "audit": verdict("BLOCK", "[HIGH] src/x.go:10 — nil deref") });
  assert.deepEqual(v.advisory.map((f) => [f.severity, f.demoted_from]), [["medium", "high"]]);
  assert.deepEqual([v.status, v.unparsed], ["BLOCK", ["audit"]]);
});

test("union dedups across aliases, keeps quoted highs, drops wrong-base by exact path", () => {
  const r = repo();
  const v = union(r, {
    "andx-review-s-bugbot.txt": verdict("BLOCK", "[HIGH] src/x.go:10 — nil deref on empty items `items[0]`"),
    "andx-review-s-ponytail-review.txt": "## VERDICT\nstatus: PASS\nadvisory:\n  - [MEDIUM] src/x.go:12 — items slice unchecked\n  - [MEDIUM] x.go:10 — basename only\n",
    "andx-review-s-security-review.txt": "## VERDICT\nstatus: PASS\nsecrets_scan: RAN\nadvisory:\n  - [MEDIUM] old.go:1 — stale code\n",
    "notes.txt": verdict("BLOCK", "[HIGH] src/x.go:10 — ignored file"),
  });
  assert.equal(v.status, "BLOCK");
  assert.equal(v.secrets_scan, "RAN");
  assert.deepEqual(v.blockers.map((f) => [f.location, f.severity, f.reviewers]), [["src/x.go:10", "high", ["bugbot", "ponytail"]]]);
  assert.deepEqual(v.advisory, []);
  assert.deepEqual(v.dropped.map((f) => [f.location, f.reason]), [["x.go:10", "wrong-base"], ["old.go:1", "wrong-base"]]);
});

test("diff paths: spaces, non-ASCII, deleted files, removed lines, lines outside the hunks", () => {
  const v = union(repo(), {
    "bugbot": `<answer>${bug("src/my file.ts", 1, "spaced path")}${bug("src/ünï.ts", 1, "unicode path")}</answer>`,
    "security": verdict("BLOCK", "[HIGH] gone.go:1 — removed auth check `check(auth)` (auth-removed)", "[MEDIUM] src/x.go:29 — far from the hunk",
      "[HIGH] src/x.go — whole-file quote `items[0]` (whole-file)"),
  });
  assert.deepEqual(v.blockers.map((f) => f.location).sort(), ["gone.go:1", "src/my file.ts:1", "src/x.go", "src/ünï.ts:1"]);
  assert.deepEqual(v.advisory.map((f) => f.location), ["src/x.go:29"]);
  assert.deepEqual([v.dropped, v.unparsed], [[], []]);
});

test("--slug is required and reads only that run's reports", () => {
  const r = repo();
  const v = union(r, {
    "andx-review-s-bugbot.txt": "## VERDICT\nstatus: PASS\n",
    "andx-review-s-x-spec.txt": "nonsense",
    "bugbot.txt": "nonsense",
  });
  assert.deepEqual([v.status, v.unparsed], ["PASS", []]);
  assert.equal(run(["union", "--base", r.base, "--head", r.head, "--reports", tmp(), "--repo", r.dir, "--expect", "bugbot"]).status, 2);
});

test("a reviewer's .json report replaces its prose .txt report", () => {
  const r = repo();
  const v = union(r, {
    "andx-review-s-spec.txt": "unparseable prose",
    "andx-review-s-spec.json": JSON.stringify({ status: "PASS", findings: [] }),
  }, ["--expect", "spec"]);
  assert.deepEqual([v.status, v.unparsed], ["PASS", []]);
});

test("--expect is required, canonical, and a missing report blocks", () => {
  const r = repo();
  const v = union(r, { "bugbot": "## VERDICT\nstatus: PASS\n" }, ["--expect", "bugbot,spec"]);
  assert.deepEqual([v.status, v.unparsed], ["BLOCK", ["spec"]]);
  const base = ["union", "--base", r.base, "--head", r.head, "--reports", tmp(), "--repo", r.dir, "--slug", "s"];
  assert.equal(run(base).status, 2);
  assert.equal(run([...base, "--expect", "bugbot,ponytail-review"]).status, 2);
});

test("a pasted diff line (+ marker) or a bare evidence line counts as quoted", () => {
  const r = repo();
  const high = (location, evidence) => ({ severity: "high", location, finding: "index panic", evidence });
  const v = union(r, {
    "andx-review-s-a11y.json": JSON.stringify({ status: "BLOCK", findings: [high("src/x.go:10", "> +v := items[0]\n> +more")] }),
    "andx-review-s-react.json": JSON.stringify({ status: "BLOCK", findings: [high("src/provider.ts:42", "init(provider)")] }),
  });
  assert.deepEqual(v.blockers.map((f) => f.severity), ["high", "high"]);
  assert.deepEqual(v.unparsed, []);
});

test("a Low near a prior blocker is a note, so the blocker moves to fixed", () => {
  const r = repo();
  const prior = join(tmp(), "prior.json");
  fs.writeFileSync(prior, JSON.stringify({
    status: "BLOCK", round: 1, base_sha: r.base, head_sha: r.head,
    blockers: [{ id: "x-panic", status: "confirmed", severity: "high", location: "src/x.go:10", finding: "index out of range panic", reviewers: ["react"] }],
  }));
  const fix = commit(r.dir, { "src/x.go": lines(30, (i) => (i === 10 ? "v := items[1]" : `line ${i}`)) }, "fix");
  const note = JSON.stringify({ status: "PASS", findings: [{ severity: "low", location: "src/x.go:10", finding: "index fix costs one more panic check" }] });
  const v = union({ ...r, base: r.head, head: fix }, { "andx-review-s-react.json": note }, ["--round", "2", "--prior", prior]);
  assert.deepEqual([v.status, v.fixed.map((f) => f.id), v.deferred.map((f) => f.severity)], ["PASS", ["x-panic"], ["low"]]);
});

test("prior advisory on a deleted path moves to fixed, not carried advisory", () => {
  const r = repo();
  // gone.go was deleted in r.head; advisory about it must not ghost-carry on a later round.
  const prior = join(tmp(), "prior.json");
  fs.writeFileSync(prior, JSON.stringify({
    status: "PASS", round: 1, base_sha: r.base, head_sha: r.head,
    blockers: [],
    advisory: [{ id: "gone-auth", status: "confirmed", severity: "medium", location: "gone.go:1", finding: "auth check missing", reviewers: ["bugbot"] }],
    deferred: [{ id: "gone-nit", status: "confirmed", severity: "low", location: "gone.go:2", finding: "naming", reviewers: ["ponytail"] }],
    fixed: [], rejected: [],
  }));
  const fix = commit(r.dir, { "src/x.go": lines(30, (i) => (i === 10 ? "v := items[1]" : `line ${i}`)) }, "fix");
  const v = union({ ...r, base: r.head, head: fix }, { "bugbot": "## VERDICT\nstatus: PASS\n" }, ["--round", "2", "--prior", prior]);
  assert.equal(v.advisory.some((f) => f.id === "gone-auth"), false);
  assert.equal(v.deferred.some((f) => f.id === "gone-nit"), false);
  assert.deepEqual(v.fixed.filter((f) => f.id === "gone-auth" || f.id === "gone-nit").map((f) => f.id).sort(), ["gone-auth", "gone-nit"]);
});

test("collect copies a subagent's final message, as .json when it is a JSON report", () => {
  const root = tmp();
  const subs = join(root, "proj", "agent-transcripts", "parent", "subagents");
  fs.mkdirSync(subs, { recursive: true });
  const say = (text) => JSON.stringify({ role: "assistant", message: { content: [{ type: "text", text }] } });
  const report = JSON.stringify({ status: "PASS", findings: [] });
  fs.writeFileSync(join(subs, "a1.jsonl"), [say("thinking aloud"), say(report), JSON.stringify({ type: "turn_ended" })].join("\n"));
  fs.writeFileSync(join(subs, "b2.jsonl"), say("## VERDICT\nstatus: PASS\n"));
  const dir = tmp();
  fs.writeFileSync(join(dir, "andx-review-s-spec.txt"), "stale");
  const go = (agent, reviewer) => run(["collect", "--agent", agent, "--reviewer", reviewer, "--slug", "s", "--reports", dir, "--transcripts", root]);
  assert.equal(go("a1", "spec").status, 0);
  assert.equal(fs.readFileSync(join(dir, "andx-review-s-spec.json"), "utf8"), `${report}\n`);
  assert.equal(fs.existsSync(join(dir, "andx-review-s-spec.txt")), false);
  assert.equal(go("b2", "security").status, 0);
  assert.match(fs.readFileSync(join(dir, "andx-review-s-security.txt"), "utf8"), /status: PASS/);
  assert.equal(go("missing", "spec").status, 2);
  assert.equal(go("a1", "nobody").status, 2);
});

test("collect reads a Claude Code subagent transcript, where the report is the handback message", () => {
  const root = tmp();
  const subs = join(root, "proj", "session-1", "subagents");
  fs.mkdirSync(subs, { recursive: true });
  const report = JSON.stringify({ status: "PASS", findings: [] });
  const entry = (content) => JSON.stringify({ type: "assistant", message: { role: "assistant", content } });
  fs.writeFileSync(join(subs, "agent-c3.jsonl"), [
    entry([{ type: "text", text: "looking at the diff" }]),
    entry([{ type: "tool_use", name: "SubagentHandback", input: { message: report } }]),
    JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result" }] } }),
  ].join("\n"));
  fs.writeFileSync(join(subs, "agent-d4.jsonl"), entry([{ type: "text", text: "## VERDICT\nstatus: PASS\n" }]));
  const dir = tmp();
  const go = (agent, reviewer) => run(["collect", "--agent", agent, "--reviewer", reviewer, "--slug", "s", "--reports", dir, "--transcripts", root]);
  assert.equal(go("c3", "spec").status, 0);
  assert.equal(fs.readFileSync(join(dir, "andx-review-s-spec.json"), "utf8"), `${report}\n`);
  assert.equal(go("d4", "security").status, 0);
  assert.match(fs.readFileSync(join(dir, "andx-review-s-security.txt"), "utf8"), /status: PASS/);
});

test("a nearby lower-severity confirmation keeps the prior blocker's severity", () => {
  const r = repo();
  const prior = join(tmp(), "prior.json");
  fs.writeFileSync(prior, JSON.stringify({
    status: "BLOCK", round: 1, base_sha: r.base, head_sha: r.head,
    blockers: [{ id: "x-panic", status: "confirmed", severity: "high", location: "src/x.go:10", finding: "index out of range panic", reviewers: ["bugbot"] }],
  }));
  const fix = commit(r.dir, { "src/x.go": lines(30, (i) => (i === 10 ? "v := items[1]" : `line ${i}`)) }, "fix");
  const v = union({ ...r, base: r.head, head: fix }, { "bugbot": "## VERDICT\nstatus: PASS\nadvisory:\n  - [MEDIUM] src/x.go:11 — index panic remains\n" }, ["--round", "2", "--prior", prior]);
  assert.deepEqual([v.status, v.blockers.map((f) => [f.id, f.severity])], ["BLOCK", [["x-panic", "high"]]]);
});

test("a refuter decision on the prior blocker's id applies to the finding that confirms it", () => {
  const r = repo();
  const prior = join(tmp(), "prior.json");
  fs.writeFileSync(prior, JSON.stringify({
    status: "BLOCK", round: 1, base_sha: r.base, head_sha: r.head,
    blockers: [{ id: "x-panic", status: "confirmed", severity: "high", location: "src/x.go:10", finding: "index out of range panic", reviewers: ["bugbot"] }],
  }));
  const fix = commit(r.dir, { "src/x.go": lines(30, (i) => (i === 10 ? "v := items[1]" : `line ${i}`)) }, "fix");
  const report = { "bugbot": "## VERDICT\nstatus: PASS\nadvisory:\n  - [LOW] src/x.go:11 — index panic cleared, edge case left\n" };
  const decide = (d) => {
    const refuters = join(tmp(), "ref.json");
    fs.writeFileSync(refuters, JSON.stringify([{ id: "x-panic", reason: "edge only", ...d }]));
    return union({ ...r, base: r.head, head: fix }, report, ["--round", "2", "--prior", prior, "--refuters", refuters]);
  };
  const low = decide({ decision: "confirmed", severity: "low" });
  assert.deepEqual([low.status, low.blockers, low.deferred.map((f) => [f.id, f.severity])], ["PASS", [], [["x-panic", "low"]]]);
  const gone = decide({ decision: "rejected" });
  assert.deepEqual([gone.status, gone.blockers, gone.rejected.map((f) => f.id)], ["PASS", [], ["x-panic"]]);
});

test("a/ diff prefix stripped once; a reviewer's b/ prefix is tolerated", () => {
  const v = union(repo(), { "bugbot": verdict("BLOCK", "[HIGH] a/deep.go:5 — deep bug", "[HIGH] b/src/x.go:10 — prefixed by reviewer") });
  assert.deepEqual(v.blockers.map((f) => f.location), ["a/deep.go:5", "b/src/x.go:10"]);
});

test("quoted C-style header path", { skip: process.platform === "win32" && "no double quote in Windows file names" }, () => {
  const v = union(repo(), { "bugbot": `<answer>${bug('src/q"x.go', 1, "quoted path")}</answer>` });
  assert.deepEqual([v.blockers.map((f) => f.location), v.unparsed], [['src/q"x.go:1'], []]);
});

test("bugbot location counts as quoted only when its start line is added", () => {
  const range = '<bug><title>wide</title><file>src/x.go</file><start_line>5</start_line><end_line>15</end_line><severity>high</severity><description>d</description></bug>';
  const v = union(repo(), { "bugbot": `<answer>${range}</answer>` });
  assert.deepEqual([v.blockers, v.advisory.map((f) => f.demoted_from), v.unparsed], [[], ["high"], ["bugbot"]]);
});

test("distinct security fingerprints never merge; decisions apply per finding", () => {
  const r = repo();
  const refuters = join(tmp(), "ref.json");
  fs.writeFileSync(refuters, JSON.stringify([
    { id: "init-trust", decision: "rejected", reason: "trusted" },
    { id: "token-leak", decision: "confirmed", reason: "logged" },
    { id: "downgraded", decision: "confirmed", severity: "medium", reason: "limited" },
  ]));
  const v = union(r, { "security": verdict("BLOCK", "[HIGH] src/provider.ts:42 — init trusts caller token (init-trust)", "[HIGH] src/provider.ts:44 — leaks token (token-leak)") }, ["--refuters", refuters]);
  assert.deepEqual([v.status, v.blockers.map((f) => f.id), v.rejected.map((f) => f.id), v.unparsed], ["BLOCK", ["token-leak"], ["init-trust"], []]);
  const d = union(r, { "security": verdict("BLOCK", "[HIGH] src/provider.ts:42 — narrow leak (downgraded)") }, ["--refuters", refuters]);
  assert.deepEqual([d.status, d.advisory.map((f) => [f.id, f.severity]), d.unparsed], ["PASS", [["downgraded", "medium"]], []]);
});

test("refuter decisions: rejection removes only the security member; refuted BLOCK is accounted for", () => {
  const r = repo();
  const refuters = join(tmp(), "ref.json");
  fs.writeFileSync(refuters, JSON.stringify([
    { fingerprint: "init-trust", decision: "rejected", reason: "caller is trusted" },
    { id: "index-panic", decision: "needs_validation", reason: "depends on input", blockers: ["input shape"] },
    { id: "token-leak", decision: "confirmed", reason: "logged" },
  ]));
  const v = union(r, {
    "bugbot": verdict("BLOCK", "[HIGH] src/provider.ts:42 — init trusts caller unchecked"),
    "security": verdict("BLOCK", "[HIGH] src/provider.ts:42 — init trusts caller (init-trust)", "[HIGH] src/x.go:10 — index panic (index-panic)", "[HIGH] src/provider.ts:45 — leaks token (token-leak)"),
  }, ["--refuters", refuters]);
  assert.deepEqual(v.rejected.map((f) => [f.id, f.status, f.severity, f.reason, f.reviewers]), [["init-trust", "rejected", undefined, "caller is trusted", ["security"]]]);
  assert.deepEqual(v.advisory.map((f) => [f.id, f.status, f.severity, f.blockers]), [["index-panic", "needs_validation", undefined, ["input shape"]]]);
  assert.deepEqual(v.blockers.map((f) => [f.id, f.severity, f.reviewers]).sort(), [["provider-ts-init-trusts-caller-unchecked", "high", ["bugbot"]], ["token-leak", "high", ["security"]]]);

  const only = union(r, { "security": verdict("BLOCK", "[HIGH] src/provider.ts:42 — init trusts caller (init-trust)") }, ["--refuters", refuters]);
  assert.deepEqual([only.status, only.unparsed], ["PASS", []]);
  const ghost = union(r, { "security": verdict("BLOCK", "[HIGH] nowhere.go:1 — ghost (ghost)") });
  assert.deepEqual([ghost.status, ghost.unparsed], ["BLOCK", ["security"]]);
});

test("round 2: confirmations, same-reviewer re-raise, unreported reviewers, changed lines only, carry dedup", () => {
  const r = repo();
  const prior = join(tmp(), "prior.json");
  fs.writeFileSync(prior, JSON.stringify({
    status: "BLOCK", round: 1, base_sha: r.base, head_sha: r.head,
    blockers: [
      { id: "provider-race", status: "confirmed", severity: "high", location: "src/provider.ts:42", finding: "provider init race", reviewers: ["bugbot"] },
      { id: "x-panic", status: "confirmed", severity: "high", location: "src/x.go:10", finding: "index out of range panic", reviewers: ["bugbot"] },
      { id: "spec-gap", status: "confirmed", severity: "high", location: "src/x.go:25", finding: "readme not updated", reviewers: ["spec"] },
      { id: "orphan", status: "confirmed", severity: "high", location: "src/x.go:28", finding: "no reviewer recorded" },
    ],
    advisory: [{ id: "x-go-general-concern", status: "confirmed", severity: "medium", location: "src/x.go", finding: "general concern", reviewers: ["bugbot"] }],
    deferred: [], fixed: [], rejected: [{ id: "old-reject", status: "rejected", location: "src/x.go:3", finding: "f", reviewers: ["security"] }],
  }));
  const fix = commit(r.dir, { "src/x.go": lines(30, (i) => (i === 10 ? "if len(items) > 0 { v = items[0] }" : `line ${i}`)) }, "fix");
  const v = union({ ...r, base: r.head, head: fix }, {
    "bugbot": "## VERDICT\nstatus: BLOCK\nblockers:\n  - [HIGH] src/provider.ts:30 — still racy at another spot\nadvisory:\n  - [MEDIUM] src/x.go — general concern\n",
    "security": verdict("BLOCK",
      "[HIGH] src/x.go:10 — guard misses nil `len(items) > 0` (nil-guard)",
      "[MEDIUM] src/x.go:20 — old line issue `line 20` (old-line)",
      "[HIGH] src/x.go:3 — re-raised (old-reject)"),
  }, ["--round", "2", "--prior", prior]);
  assert.equal(v.base_sha, r.base);
  assert.deepEqual(v.blockers.map((f) => [f.id, f.location]).sort(), [["nil-guard", "src/x.go:10"], ["orphan", "src/x.go:28"], ["provider-race", "src/provider.ts:30"], ["spec-gap", "src/x.go:25"]]);
  assert.deepEqual(v.fixed.map((f) => [f.id, f.resolution]), [["x-panic", "fixed"]]);
  assert.deepEqual(v.advisory.map((f) => f.id), ["x-go-general-concern"]);
  assert.deepEqual(v.dropped.map((f) => [f.location, f.reason]).sort(), [["src/x.go:20", "round-scope"], ["src/x.go:3", "prior-rejected"]]);
  assert.deepEqual(v.rejected.map((f) => f.id), ["old-reject"]);
  assert.deepEqual(v.unparsed, []);
});

test("artifact writes a valid v2 file and refuses an invalid verdict", () => {
  const r = repo();
  const dir = tmp();
  const file = join(dir, "v.json");
  const v = union(r, { "bugbot": "## VERDICT\nstatus: PASS\nadvisory:\n  - [LOW] src/x.go:10 — naming\n" });
  fs.writeFileSync(file, JSON.stringify(v));
  const out = join(dir, "a.json");
  const ok = run(["artifact", "--verdict", file, "--plan", ".cursor/plans/p.plan.md", "--out", out]);
  assert.equal(ok.status, 0, ok.stderr);
  const a = JSON.parse(fs.readFileSync(out, "utf8"));
  assert.deepEqual([a.schema_version, a.verdict, a.target_branch, a.findings[0].resolution], [2, "PASS", "main", "deferred"]);
  const check = spawnSync(process.execPath, [VALIDATOR, out, "--head", r.head, "--base", r.base], { encoding: "utf8" });
  assert.equal(check.stdout.trim(), "TRUSTED");

  fs.writeFileSync(file, JSON.stringify({ ...v, blockers: [{ id: "x", status: "confirmed", severity: "high", location: "a:1", finding: "f" }] }));
  const bad = join(dir, "bad.json");
  const r2 = run(["artifact", "--verdict", file, "--plan", "p", "--out", bad]);
  assert.equal(r2.status, 1);
  assert.match(r2.stdout, /INVALID[\s\S]*PASS with unfixed high/);
  assert.equal(fs.existsSync(bad), false);
});

test("variants: security's line, trimmed and deduplicated; round 2 adds the prior ones", () => {
  const sec = (line) => [{ reviewer: "security", text: `## VERDICT\nstatus: PASS\nsecrets_scan: RAN\n${line}` }];
  const go = (reports, extra) => unite({ reports, files: new Map(), names: new Set(), ...extra });
  assert.deepEqual(go(sec("variants: a.go:3, b.go:9 ,a.go:3\n")).variants, ["a.go:3", "b.go:9"]);
  for (const line of ["", "variants:\n", "variants:   \nblockers:\n", "variants: none\n", "variants: see a.go:3 and b.go:9\n"]) assert.equal("variants" in go(sec(line)), false, line);
  const list = "variants:\r\n  - `a.go:3`\r\n  - pkg/b.go:9\r\n  - free text\r\n  - none\r\nblockers:\r\n  - [MEDIUM] c.go:1 — x\r\n";
  assert.deepEqual(go(sec(list)).variants, ["a.go:3", "pkg/b.go:9"]);
  assert.deepEqual(go(sec("variants: `a.go:3`, a.go:3 , ` b.go:9 `\n")).variants, ["a.go:3", "b.go:9"]);
  const cafe = "caf" + String.fromCharCode(0xe9) + "/x.go:4";
  const annotated = `variants:\n- a.go:3 (same concat)\n- \`a.go:3:12\`\n- b.go:9-11\n- ${cafe}\n- none\nblockers:\n- [MEDIUM] c.go:1 — x\n`;
  assert.deepEqual(go(sec(annotated)).variants, ["a.go:3", "b.go:9", cafe], "column-0 list stops at the first non-item line");
  assert.equal("variants" in go([{ reviewer: "bugbot", text: "## VERDICT\nstatus: PASS\nvariants: a.go:3\n" }]), false);
  const prior = { variants: ["c.go:1", "a.go:3"] };
  assert.deepEqual(go(sec("variants: a.go:3, b.go:9\n"), { round: 2, prior }).variants, ["c.go:1", "a.go:3", "b.go:9"]);
  assert.deepEqual(go(sec(""), { round: 2, prior }).variants, ["c.go:1", "a.go:3"]);
});

test("review_head_sha stays the round-1 head; the artifact carries it and the variants", () => {
  const r = repo();
  const dir = tmp();
  const v1 = union(r, { "security": "## VERDICT\nstatus: PASS\nsecrets_scan: RAN\nvariants: old.go:1, src/x.go:3\n" });
  assert.deepEqual([v1.head_sha, v1.review_head_sha, v1.variants], [r.head, r.head, ["old.go:1", "src/x.go:3"]]);
  const prior = join(dir, "v1.json");
  fs.writeFileSync(prior, JSON.stringify(v1));
  const fix = commit(r.dir, { "src/x.go": lines(30, (i) => (i === 10 ? "v := items[1]" : `line ${i}`)) }, "fix");
  const round2 = (p) => union({ ...r, base: r.head, head: fix }, { "bugbot": "## VERDICT\nstatus: PASS\n" }, ["--round", "2", "--prior", p]);
  const v2 = round2(prior);
  assert.deepEqual([v2.base_sha, v2.head_sha, v2.review_head_sha, v2.variants], [r.base, fix, r.head, ["old.go:1", "src/x.go:3"]]);
  assert.equal(git(r.dir, "rev-parse", "refs/andx/reviewed/s"), r.head, "the round-1 head stays reachable after the exec branch is deleted");
  const legacy = join(dir, "legacy.json");
  fs.writeFileSync(legacy, JSON.stringify({ ...v1, review_head_sha: undefined }));
  assert.equal(round2(legacy).review_head_sha, r.head);
  fs.writeFileSync(legacy, JSON.stringify({ ...v1, review_head_sha: undefined, head_sha: undefined }));
  assert.equal(round2(legacy).review_head_sha, fix);
  const bad = run(["union", "--base", r.base, "--head", r.head, "--reports", tmp(), "--repo", r.dir, "--slug", "x..y", "--expect", "bugbot"]);
  assert.deepEqual([bad.status, JSON.parse(bad.stdout).review_head_sha], [0, r.head]);
  assert.match(bad.stderr, /warning: refs\/andx\/reviewed\/x\.\.y not updated/);

  const file = join(dir, "v2.json");
  fs.writeFileSync(file, JSON.stringify(v2));
  const out = join(dir, "a.json");
  const ok = run(["artifact", "--verdict", file, "--plan", "p", "--out", out]);
  assert.equal(ok.status, 0, ok.stderr);
  const a = JSON.parse(fs.readFileSync(out, "utf8"));
  assert.deepEqual([a.schema_version, a.head_sha, a.review_head_sha, a.variants], [2, fix, r.head, ["old.go:1", "src/x.go:3"]]);
  const check = spawnSync(process.execPath, [VALIDATOR, out, "--head", fix, "--base", r.base], { encoding: "utf8" });
  assert.equal(check.stdout.trim(), "TRUSTED");
});

test("no variants: verdict and artifact keys are unchanged apart from review_head_sha", () => {
  const v = union(repo(), { "bugbot": "## VERDICT\nstatus: PASS\n" });
  assert.deepEqual(Object.keys(v), ["status", "round", "blockers", "advisory", "deferred", "fixed", "rejected", "dropped", "unparsed", "base_sha", "head_sha", "review_head_sha"]);
  const a = artifact({ ...v, variants: [] }, { plan: "p" });
  assert.deepEqual(Object.keys(a), ["schema_version", "source", "plan", "target_branch", "base_sha", "head_sha", "review_head_sha", "reviewed_at", "verdict", "findings"]);
});

test("tierOf: light only when every path is light and none is full", async () => {
  const { tierOf } = await import("./review.mjs");
  const cfg = { full: ["api/**", "**/*auth*", "**/migrations/**"], light: ["platform/apps/panel/src/**", "**/*.md"] };
  assert.equal(tierOf(["platform/apps/panel/src/routes/a/Page.tsx", "knowledge/log.md", "README.md"], cfg), "light");
  assert.equal(tierOf(["platform/apps/panel/src/lib/auth.ts"], cfg), "full");
  assert.equal(tierOf(["platform/apps/panel/src/x.tsx", "api/admin/x.js"], cfg), "full");
  assert.equal(tierOf(["db/migrations/1.sql"], { ...cfg, light: ["**"] }), "full");
  assert.equal(tierOf(["platform/apps/panel/srcx/a.tsx"], cfg), "full");
  assert.equal(tierOf(["x.md"], null), "full");
  assert.equal(tierOf([], cfg), "full");
});
