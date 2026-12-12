import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ledgers, newStamp, runNames } from "./run.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "run.mjs");
let repo;

const run = (args, cwd = repo) => spawnSync(process.execPath, [SCRIPT, ...args, "--repo", cwd], { encoding: "utf8" });
const ok = (...a) => {
  const r = run(a);
  assert.equal(r.status, 0, `${a.join(" ")}: ${r.stdout}${r.stderr}`);
  return r.stdout;
};
const vars = (out) => Object.fromEntries(out.trim().split("\n").map((l) => l.split(/=(.*)/s).slice(0, 2)));
const ledger = (slug) => JSON.parse(fs.readFileSync(join(repo, ".worktrees", ".andx-run", `${slug}.json`), "utf8"));
const git = (...a) => spawnSync("git", a, { cwd: repo, encoding: "utf8" });

beforeEach(() => {
  repo = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), "run-")));
  git("init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "t"], ["user.email", "t@t"], ["commit.gpgsign", "false"]]) git("config", k, v);
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

test("naming: local stamp, plain run, wave, and wave step", () => {
  assert.equal(newStamp(new Date(2026, 10, 1, 6, 27, 8)), "20261101-062708");
  const r = join("/r", "proj");
  assert.deepEqual(runNames({ root: r, slug: "feat", stamp: "20261101-062708" }), {
    EXEC_BRANCH: "andx/exec-feat-20261101-062708", WORKTREE_DIR: join(r, ".worktrees", "exec-feat-20261101-062708"),
  });
  assert.equal(runNames({ root: r, slug: "feat", wave: "2", stamp: "20261101-062708" }).EXEC_BRANCH, "andx/exec-feat-w2-20261101-062708");
  assert.deepEqual(runNames({ root: r, slug: "feat", wave: "2", step: "step-8", stamp: "20261101-062708" }), {
    EXEC_BRANCH: "andx/exec-feat-w2-step-8-20261101-062708", WORKTREE_DIR: join(r, ".worktrees", "exec-feat-w2-step-8-20261101-062708"),
  });
});

test("ledgers lists run ledgers, skipping dotfiles and other files", () => {
  assert.deepEqual(ledgers(repo), []);
  const dir = join(repo, ".worktrees", ".andx-run");
  fs.mkdirSync(dir, { recursive: true });
  for (const f of ["a.json", ".a.json.1.tmp", "notes.txt", "b.json"]) fs.writeFileSync(join(dir, f), "{}");
  assert.deepEqual(ledgers(repo).sort(), [join(dir, "a.json"), join(dir, "b.json")]);
});

test("dirs: .andx default, existing plans folder wins, --ensure mirrors a .cursor ignore", () => {
  assert.deepEqual(vars(ok("dirs")), { PLANS_DIR: join(repo, ".andx", "plans"), REVIEWS_DIR: join(repo, ".andx", "reviews") });
  fs.mkdirSync(join(repo, "docs", "plans"), { recursive: true });
  fs.mkdirSync(join(repo, ".cursor", "reviews"), { recursive: true });
  assert.deepEqual(vars(ok("dirs")), { PLANS_DIR: join(repo, "docs", "plans"), REVIEWS_DIR: join(repo, ".cursor", "reviews") });
  fs.mkdirSync(join(repo, ".cursor", "plans"));
  assert.equal(vars(ok("dirs")).PLANS_DIR, join(repo, ".cursor", "plans"));

  fs.writeFileSync(join(repo, ".gitignore"), "node_modules/");
  ok("dirs", "--ensure");
  assert.equal(fs.readFileSync(join(repo, ".gitignore"), "utf8"), "node_modules/", "no .cursor ignore, no .andx line");
  fs.writeFileSync(join(repo, ".gitignore"), ".cursor/plans/");
  ok("dirs", "--ensure");
  ok("dirs", "--ensure");
  assert.equal(fs.readFileSync(join(repo, ".gitignore"), "utf8"), ".cursor/plans/\n.andx/plans/\n", "reviews stay committable");
  fs.writeFileSync(join(repo, ".gitignore"), ".cursor/\n");
  ok("dirs", "--ensure");
  assert.equal(fs.readFileSync(join(repo, ".gitignore"), "utf8"), ".cursor/\n.andx/plans/\n.andx/reviews/\n");
  fs.rmSync(join(repo, ".cursor"), { recursive: true });
  fs.rmSync(join(repo, "docs"), { recursive: true });
  ok("dirs", "--ensure");
  assert.ok(fs.statSync(join(repo, ".andx", "plans")).isDirectory() && fs.statSync(join(repo, ".andx", "reviews")).isDirectory());

  git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
  const wt = join(repo, ".worktrees", "w");
  git("worktree", "add", "-q", wt);
  assert.equal(vars(run(["dirs"], wt).stdout).REVIEWS_DIR, join(wt, ".andx", "reviews"), "a worktree resolves in its own checkout");
});

test("start derives run variables and writes the ledger", () => {
  const v = vars(ok("start", "--slug", "feat", "--mode", "review"));
  assert.match(v.STAMP, /^\d{8}-\d{6}$/);
  assert.deepEqual(v, {
    REPO_ROOT: repo,
    TARGET_BRANCH: "main",
    STAMP: v.STAMP,
    EXEC_BRANCH: `andx/exec-feat-${v.STAMP}`,
    WORKTREE_DIR: join(repo, ".worktrees", `exec-feat-${v.STAMP}`),
    SHIP_ID: `andx/exec-feat-${v.STAMP}`,
    PUSH_POLICY: "optional",
    EXECUTION_LOCATION: "any",
  });
  const l = ledger("feat");
  assert.deepEqual(
    { slug: l.slug, mode: l.mode, ship_id: l.ship_id, phase: l.phase, phases: l.phases, continues: l.continues, terminal: l.terminal, landed: l.landed },
    { slug: "feat", mode: "review", ship_id: v.SHIP_ID, phase: null, phases: [], continues: 0, terminal: null, landed: null },
  );
  assert.deepEqual(l.required_phases, ["A", "C", "D", "F"]);
  assert.deepEqual(l.vars, v);
  assert.deepEqual(fs.readdirSync(join(repo, ".worktrees", ".andx-run")), ["feat.json"]);
});

test("start from a linked worktree resolves the primary checkout", () => {
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init");
  const wt = join(repo, ".worktrees", "exec-x");
  git("worktree", "add", "-q", "-b", "side", wt);
  const v = vars(run(["start", "--slug", "feat", "--mode", "deploy"], wt).stdout);
  assert.equal(v.REPO_ROOT, repo);
  assert.equal(v.TARGET_BRANCH, "main");
  assert.deepEqual(ledger("feat").required_phases, ["A", "F", "A′", "B", "C", "D"]);
});

test("start rejects unsafe slugs and unknown modes", () => {
  for (const slug of ["../x", "Feat", "a".repeat(41), ""]) assert.equal(run(["start", "--slug", slug, "--mode", "review"]).status, 2, slug);
  assert.equal(run(["start", "--slug", "feat", "--mode", "nope"]).status, 2);
  assert.equal(fs.existsSync(join(repo, ".worktrees", ".andx-run", "feat.json")), false);
});

test("wait sets a bounded quiet time that the next phase clears", () => {
  ok("start", "--slug", "feat", "--mode", "review");
  const before = Date.now();
  ok("wait", "feat", "--minutes", "10");
  const until = Date.parse(ledger("feat").waiting_until);
  assert.ok(until >= before + 10 * 60000 && until <= Date.now() + 10 * 60000, String(until));
  for (const m of ["0", "121", "x"]) assert.equal(run(["wait", "feat", "--minutes", m]).status, 2, m);
  ok("phase", "feat", "A");
  assert.equal("waiting_until" in ledger("feat"), false);
});

test("start names tracked files changed in the primary checkout on stderr", () => {
  assert.equal(run(["start", "--slug", "clean", "--mode", "review"]).stderr, "");
  fs.writeFileSync(join(repo, "tracked.txt"), "a\n");
  git("add", "tracked.txt");
  git("commit", "-qm", "tracked");
  fs.writeFileSync(join(repo, "tracked.txt"), "b\n");
  fs.writeFileSync(join(repo, "untracked.txt"), "x\n");
  const r = run(["start", "--slug", "feat", "--mode", "review"]);
  assert.equal(r.status, 0);
  assert.equal(r.stderr, "DIRTY_PRIMARY tracked.txt\n");
});

test("end DONE is refused until every required phase is recorded", () => {
  ok("start", "--slug", "feat", "--mode", "review");
  ok("phase", "feat", "A");
  ok("phase", "feat", "ship-wait");
  const end = ["end", "feat", "--terminal", "DONE", "--merged", "PASS", "--pushed", "NOT_REQUESTED", "--mr", "-", "--deployed", "NOT_REQUESTED"];
  const r = run(end);
  assert.equal(r.status, 5);
  assert.match(r.stderr, /missing required phases: C, D, F/);
  assert.equal(ledger("feat").terminal, null);
  for (const p of ["C", "D", "F", "C"]) ok("phase", "feat", p);
  assert.deepEqual(ledger("feat").phases, ["A", "ship-wait", "C", "D", "F"]);
  assert.equal(ledger("feat").phase, "C");
  assert.equal(ok(...end), "MERGED PASS | PUSHED NOT_REQUESTED | MR - | DEPLOYED NOT_REQUESTED\n");
  assert.equal(ledger("feat").terminal, "DONE");
});

test("review-deploy DONE needs the review pass R and the landing F, not just deploy's C and D", () => {
  ok("start", "--slug", "feat", "--mode", "review-deploy");
  assert.deepEqual(ledger("feat").required_phases, ["A", "R", "F", "A′", "B", "C", "D"]);
  for (const p of ["A", "A′", "B", "C", "D"]) ok("phase", "feat", p);
  const end = ["end", "feat", "--terminal", "DONE"];
  assert.match(run(end).stderr, /missing required phases: R, F/);
  ok("phase", "feat", "R");
  const r = run(end);
  assert.equal(r.status, 5);
  assert.match(r.stderr, /missing required phases: F$/m);
  ok("phase", "feat", "F");
  assert.match(run(end).stderr, /needs --deployed PASS/);
  ok("check", "feat", "health", "--kind", "auto", "--status", "PASS", "--evidence", "200 ok");
  ok(...end, "--deployed", "PASS");
  assert.equal(ledger("feat").terminal, "DONE");
});

test("deployed PASS needs an auto check and every check PASS; pending manual acceptance waits", () => {
  ok("start", "--slug", "feat", "--mode", "deploy");
  for (const p of ["A", "F", "A′", "B", "C", "D"]) ok("phase", "feat", p);
  const done = ["end", "feat", "--terminal", "DONE", "--deployed", "PASS"];
  assert.match(run(done).stderr, /needs at least one auto check/);
  ok("check", "feat", "telegram-e2e", "--kind", "manual", "--status", "PENDING");
  assert.match(run(done).stderr, /needs at least one auto check/);
  assert.equal(ok("check", "feat", "health", "--kind", "auto", "--status", "PASS"), "CHECK feat health auto PASS\n");
  const r = run(done);
  assert.equal(r.status, 5);
  assert.match(r.stderr, /checks not PASS: telegram-e2e \(manual PENDING\)/);
  assert.equal(ledger("feat").terminal, null);
  assert.equal(ok("end", "feat", "--terminal", "AWAITING_USER", "--deployed", "PENDING"), "MERGED NOT_REQUESTED | PUSHED NOT_REQUESTED | MR - | DEPLOYED PENDING\n");
  ok("check", "feat", "telegram-e2e", "--kind", "manual", "--status", "PASS", "--evidence", "user confirmed topic + relay");
  assert.equal(ledger("feat").checks["telegram-e2e"].evidence, "user confirmed topic + relay");
  ok(...done);
  assert.equal(ledger("feat").terminal, "DONE");
  for (const bad of [["x/y", "--kind", "auto", "--status", "PASS"], ["h", "--kind", "smoke", "--status", "PASS"], ["h", "--kind", "auto", "--status", "OK"]])
    assert.equal(run(["check", "feat", ...bad]).status, 2, bad.join(" "));
});

test("start --plan reads push_policy and execution_location; end enforces the push policy", () => {
  const plan = (body) => {
    const p = join(repo, "p.plan.md");
    fs.writeFileSync(p, `---\nname: x\n${body}\n---\n\n# x\n`);
    return p;
  };
  const v = vars(ok("start", "--slug", "loc", "--mode", "execute", "--plan", plan("push_policy: disabled\nexecution_location: local")));
  assert.deepEqual([v.PUSH_POLICY, v.EXECUTION_LOCATION], ["disabled", "local"]);
  for (const p of ["A", "F"]) ok("phase", "loc", p);
  assert.match(run(["end", "loc", "--terminal", "DONE", "--pushed", "PASS"]).stderr, /push_policy disabled/);
  ok("end", "loc", "--terminal", "DONE", "--merged", "PASS");

  ok("start", "--slug", "exe", "--mode", "execute", "--plan", plan("push_policy: required"));
  for (const p of ["A", "F"]) ok("phase", "exe", p);
  ok("end", "exe", "--terminal", "DONE");

  ok("start", "--slug", "req", "--mode", "review-mr", "--plan", plan("push_policy: required"));
  for (const p of ["A", "C", "D", "MR"]) ok("phase", "req", p);
  assert.match(run(["end", "req", "--terminal", "DONE"]).stderr, /push_policy required needs --pushed PASS/);
  ok("end", "req", "--terminal", "DONE", "--pushed", "PASS");

  const v2 = vars(ok("start", "--slug", "cmt", "--mode", "execute", "--plan", plan("push_policy: disabled # no remote\nexecution_location: 'local'")));
  assert.deepEqual([v2.PUSH_POLICY, v2.EXECUTION_LOCATION], ["disabled", "local"]);
  assert.equal(run(["start", "--slug", "bad", "--mode", "execute", "--plan", plan("push_policy: sometimes")]).status, 2);
  assert.equal(run(["start", "--slug", "bad", "--mode", "execute", "--plan", plan("push_policy: disabled, please")]).status, 2);
  assert.equal(run(["start", "--slug", "bad", "--mode", "execute", "--plan", join(repo, "missing.plan.md")]).status, 2);
});

test("phase records an ASCII apostrophe as the prime in A′", () => {
  ok("start", "--slug", "feat", "--mode", "deploy");
  assert.equal(ok("phase", "feat", "A'"), "PHASE feat A′\n");
  assert.deepEqual(ledger("feat").phases, ["A′"]);
  assert.equal(ledger("feat").phase, "A′");
});

test("end DONE on a legacy ledger uses the mode's required phases", () => {
  const dir = join(repo, ".worktrees", ".andx-run");
  fs.mkdirSync(dir, { recursive: true });
  const legacy = (slug, mode) => fs.writeFileSync(join(dir, `${slug}.json`), JSON.stringify({ slug, mode, phase: "C", continues: 0, terminal: null }));
  legacy("old", "review");
  const r = run(["end", "old", "--terminal", "DONE"]);
  assert.equal(r.status, 5);
  assert.match(r.stderr, /missing required phases: A, C, D, F/);
  legacy("odd", "custom");
  assert.equal(run(["end", "odd", "--terminal", "DONE"]).status, 5);
  assert.equal(ledger("odd").terminal, null);
  assert.equal(run(["end", "odd", "--terminal", "ABORTED"]).status, 0);
});

test("end non-DONE terminals need no phases and validate statuses", () => {
  ok("start", "--slug", "feat", "--mode", "review-mr");
  assert.equal(run(["end", "feat", "--terminal", "FINISHED"]).status, 2);
  assert.equal(run(["end", "feat", "--terminal", "ABORTED", "--merged", "MAYBE"]).status, 2);
  assert.equal(
    ok("end", "feat", "--terminal", "AWAITING_USER", "--merged", "-", "--pushed", "PASS", "--mr", "https://h/mr/1"),
    "MERGED - | PUSHED PASS | MR https://h/mr/1 | DEPLOYED NOT_REQUESTED\n",
  );
  assert.equal(ledger("feat").terminal, "AWAITING_USER");
});

test("phase and end set the wt list marker on every run branch; DONE clears it", () => {
  const marker = (b) => {
    const r = git("config", "--get", `worktrunk.state.${b}.marker`);
    return r.status === 0 ? JSON.parse(r.stdout) : null;
  };
  const v = vars(ok("start", "--slug", "feat", "--mode", "execute"));
  const wave = runNames({ root: repo, slug: "feat", wave: "1", step: "step-2", stamp: v.STAMP }).EXEC_BRANCH;
  const file = join(repo, ".worktrees", ".andx-run", "feat.json");
  fs.writeFileSync(file, JSON.stringify({ ...ledger("feat"), worktrees: { w: { EXEC_BRANCH: wave } } }));
  ok("phase", "feat", "A");
  for (const b of [v.EXEC_BRANCH, wave]) assert.equal(marker(b)?.marker, "🤖", b);
  assert.ok(Math.abs(marker(wave).set_at - Date.now() / 1000) < 60, "set_at is epoch seconds");
  ok("end", "feat", "--terminal", "AWAITING_USER");
  assert.equal(marker(wave).marker, "💬");
  ok("end", "feat", "--terminal", "ESCALATED");
  assert.equal(marker(wave).marker, "❌");
  ok("phase", "feat", "F");
  ok("end", "feat", "--terminal", "DONE");
  assert.equal(marker(v.EXEC_BRANCH), null);
  assert.equal(marker(wave), null);
});

test("landed records the sha; show prints the ledger", () => {
  ok("start", "--slug", "feat", "--mode", "execute");
  assert.equal(run(["landed", "feat", "not-a-sha"]).status, 2);
  ok("landed", "feat", "0123abcd");
  assert.equal(ledger("feat").landed, "0123abcd");
  assert.deepEqual(JSON.parse(ok("show", "feat")), ledger("feat"));
  assert.equal(run(["show", "nope"]).status, 2);
});

test("watch: STALE when the worktree is idle, ENDED on a phase change, GONE without worktrees", () => {
  git("commit", "-q", "--allow-empty", "-m", "base");
  const v = vars(ok("start", "--slug", "w", "--mode", "execute"));
  spawnSync("git", ["worktree", "add", "-q", "-b", v.EXEC_BRANCH, v.WORKTREE_DIR], { cwd: repo });
  const r = run(["watch", "w", "--minutes", "0.005", "--poll-ms", "100"]);
  assert.equal(r.status, 4, r.stdout + r.stderr);
  assert.match(r.stdout, /^STALE w idle=0m head=[0-9a-f]+ dirty=0/);

  const bg = spawnSync("sh", ["-c", `"${process.execPath}" "${SCRIPT}" watch w --minutes 5 --poll-ms 100 --repo "${repo}" & sleep 0.5; "${process.execPath}" "${SCRIPT}" phase w A --repo "${repo}" >/dev/null; wait`], { encoding: "utf8" });
  assert.match(bg.stdout, /ENDED w/);

  ok("phase", "w", "B");
  fs.rmSync(v.WORKTREE_DIR, { recursive: true, force: true });
  assert.match(ok("watch", "w", "--poll-ms", "100"), /GONE w/);
});

// A committed run worktree for slug "g", as worktree.mjs create leaves it.
const gateRun = () => {
  git("config", "andx.gatePort", String(20000 + (process.pid % 20000)));
  git("commit", "-q", "--allow-empty", "-m", "base");
  const v = vars(ok("start", "--slug", "g", "--mode", "execute"));
  git("worktree", "add", "-q", "-b", v.EXEC_BRANCH, v.WORKTREE_DIR);
  return v;
};

test("gate: records PASS with the sha and keeps the output in a log", () => {
  const v = gateRun();
  assert.match(ok("gate", "g", "--cmd", "node -p 6*7"), /^42\nGATE g PASS exit=0 sha=[0-9a-f]{12} log=/m);
  const { gate } = ledger("g");
  assert.deepEqual([gate.status, gate.exit, gate.cmd], ["PASS", 0, "node -p 6*7"]);
  assert.equal(gate.sha, spawnSync("git", ["rev-parse", "HEAD"], { cwd: v.WORKTREE_DIR, encoding: "utf8" }).stdout.trim());
  assert.equal(fs.readFileSync(gate.log, "utf8").trim(), "42");
});

test("gate: a red command, a dirty worktree and a commit made during the run never pass", () => {
  const v = gateRun();
  const red = run(["gate", "g", "--cmd", "node -e \"process.exit(3)\""]);
  assert.equal(red.status, 6);
  assert.match(red.stdout, /GATE g FAIL exit=3/);
  assert.equal(run(["gate", "g", "--cmd", "git commit -q --allow-empty -m moved"]).status, 6);
  assert.equal(ledger("g").gate.status, "FAIL");
  fs.writeFileSync(join(v.WORKTREE_DIR, "new.txt"), "x");
  const dirty = run(["gate", "g", "--cmd", "node -e 0"]);
  assert.equal(dirty.status, 2);
  assert.match(dirty.stderr, /new\.txt/);
});

test("gate: git config andx.gate is the gate, another --cmd is refused", () => {
  gateRun();
  assert.equal(run(["gate", "g"]).status, 2);
  git("config", "andx.gate", "node -p 1");
  assert.equal(run(["gate", "g", "--cmd", "node -e 0"]).status, 2);
  ok("gate", "g");
  assert.equal(ledger("g").gate.cmd, "node -p 1");
});

// Outside any lock an outer gate of this repo's own tests may hold.
const gateBg = (cmd) => {
  const { ANDX_GATE, ...env } = process.env;
  return spawn(process.execPath, [SCRIPT, "gate", "g", "--cmd", cmd, "--repo", repo], { env });
};

test("gate: a nested gate runs inside the outer one's lock", () => {
  gateRun();
  const inner = `"${process.execPath}" "${SCRIPT}" gate g --cmd "node -p 1" --repo "${repo}"`;
  const { ANDX_GATE, ...env } = process.env;
  const r = spawnSync(process.execPath, [SCRIPT, "gate", "g", "--cmd", inner, "--repo", repo], { encoding: "utf8", env, timeout: 20000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test("gate: a signal and the time limit stop the tests too, and neither passes", { skip: process.platform === "win32" }, async () => {
  gateRun();
  const pidFile = join(repo, "pid");
  const cmd = `node -e "require('fs').writeFileSync('${pidFile}',String(process.pid));setInterval(()=>{},1000)" ; true`;
  const dead = async () => {
    const pid = Number(fs.readFileSync(pidFile, "utf8"));
    for (let i = 0; i < 100; i++) {
      try {
        process.kill(pid, 0);
      } catch {
        return true;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    return false;
  };
  const c = gateBg(cmd);
  const done = new Promise((res) => c.on("close", res));
  while (!fs.existsSync(pidFile) || !fs.readFileSync(pidFile, "utf8")) await new Promise((r) => setTimeout(r, 20));
  c.kill("SIGTERM");
  assert.equal(await done, 6);
  assert.deepEqual([ledger("g").gate.status, ledger("g").gate.exit, await dead()], ["FAIL", "SIGTERM", true]);
  git("config", "andx.gateMaxMin", "0.02");
  assert.equal(run(["gate", "g", "--cmd", cmd]).status, 6);
  assert.match(String(ledger("g").gate.exit), /^timeout/);
  assert.equal(await dead(), true);
});

test("start refuses a slug a live run holds; a gate never writes into another run's ledger", () => {
  gateRun();
  const r = run(["start", "--slug", "g", "--mode", "execute"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /taken by a live run .*end g --terminal ABORTED/);
  const file = join(repo, ".worktrees", ".andx-run", "g.json");
  fs.writeFileSync(join(repo, "swap.mjs"), `import fs from "node:fs"; const f = ${JSON.stringify(file)}; fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f)), ship_id: "other" }));`);
  assert.equal(run(["gate", "g", "--cmd", `node "${join(repo, "swap.mjs")}"`]).status, 2);
  assert.equal(ledger("g").gate, null);
});

test("gate: a second gate on the machine waits for the first", async () => {
  gateRun();
  const start = (cmd) => {
    const c = gateBg(cmd);
    c.out = "";
    c.stdout.on("data", (d) => (c.out += d));
    c.done = new Promise((res) => c.on("close", res));
    return c;
  };
  const started = join(repo, "started").replace(/\\/g, "/"), ended = join(repo, "ended").replace(/\\/g, "/");
  const a = start(`node -e "const f=require('fs');f.writeFileSync('${started}','');setTimeout(()=>f.writeFileSync('${ended}',''),1500)"`);
  while (!fs.existsSync(started)) await new Promise((r) => setTimeout(r, 20));
  const b = start(`node -e "process.exit(require('fs').existsSync('${ended}')?0:1)"`);
  assert.deepEqual([await a.done, await b.done], [0, 0], a.out + b.out);
  assert.match(b.out, /^WAITING g: andx gate g pid \d+ in /);
});
