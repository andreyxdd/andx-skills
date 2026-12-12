#!/usr/bin/env node
// Run ledger: one JSON file per run that the Stop hook reads and that gates DONE on the recorded phases.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const TERMINAL = ["DONE", "ABORTED", "ESCALATED", "AWAITING_USER"];
// Phase ids are the letters each composer skill uses for its workflow.
export const REQUIRED = {
  execute: ["A", "F"],
  review: ["A", "C", "D", "F"],
  "review-mr": ["A", "C", "D", "MR"],
  deploy: ["A", "F", "A′", "B", "C", "D"],
  // R: final review PASS; C and D here are andx-deploy's, so review's own C and D cannot satisfy them.
  "review-deploy": ["A", "R", "F", "A′", "B", "C", "D"],
  debug: ["A", "B", "C", "D"],
};
// A non-terminal ledger untouched this long belongs to a crashed run: hooks stop acting on it.
export const STALE_MS = 24 * 3600 * 1000;
const STATUS = ["NOT_REQUESTED", "PASS", "PENDING", "FAIL", "BLOCKED", "-"];
const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
// Plan frontmatter policy; the first value is the default when the key is absent.
const POLICY = { push_policy: ["optional", "disabled", "required"], execution_location: ["any", "local"] };
const DEPLOY_MODES = ["deploy", "review-deploy"];
const PUSH_MODES = [...DEPLOY_MODES, "review-mr"];
const CHECK_KINDS = ["auto", "manual"];
const CHECK_STATUS = ["PASS", "FAIL", "PENDING"];
const CHECK_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

// A present key whose value is not one bare allowed word fails, so a typo never falls back to the default.
export function planPolicy(text = "") {
  const fm = text.replace(/^\uFEFF/, "").match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? "";
  return Object.fromEntries(Object.entries(POLICY).map(([k, allowed]) => {
    const line = fm.match(new RegExp(`^${k}:(.*)$`, "m"));
    const v = line ? line[1].replace(/\s+#.*$/, "").trim().replace(/^(["'])(.*)\1$/, "$2") : allowed[0];
    if (!allowed.includes(v)) throw new Error(`${k} must be one of ${allowed.join("|")}, got: ${v}`);
    return [k.toUpperCase(), v];
  }));
}

export const ledgerDir = (root) => path.join(root, ".worktrees", ".andx-run");

// Ledger files of one primary checkout; dotfiles are half-written temp files.
export function ledgers(root) {
  const dir = ledgerDir(root);
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith(".json") && !f.startsWith(".")).map((f) => path.join(dir, f));
  } catch {
    return [];
  }
}

// Project data folders, repo-relative: the first that exists, else the .andx one.
const DATA = {
  PLANS_DIR: [".andx/plans", ".cursor/plans", ".claude/plans", "docs/plans", "plans"],
  REVIEWS_DIR: [".andx/reviews", ".cursor/reviews"],
};
export const dataDirs = (root) =>
  Object.fromEntries(Object.entries(DATA).map(([k, c]) => [k, c.find((d) => fs.statSync(path.join(root, d), { throwIfNoEntry: false })?.isDirectory()) ?? c[0]]));

// Local time, YYYYMMDD-HHMMSS.
export function newStamp(now = new Date()) {
  return new Date(now - now.getTimezoneOffset() * 60000).toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
}

// The one naming rule for run branches and worktrees: exec-<slug>[-w<wave>[-<step>]]-<stamp>.
export function runNames({ root, slug, wave, step, stamp }) {
  const name = ["exec", slug, wave && `w${wave}`, step, stamp].filter(Boolean).join("-");
  return { EXEC_BRANCH: `andx/${name}`, WORKTREE_DIR: path.join(root, ".worktrees", name) };
}

const USAGE = `run: one ledger per run at <primary checkout>/.worktrees/.andx-run/<slug>.json

  start --slug S --mode M [--plan P]
                             write a fresh ledger (exit 2 while a live run holds S) and print REPO_ROOT, TARGET_BRANCH, STAMP, EXEC_BRANCH,
                             WORKTREE_DIR, SHIP_ID, PUSH_POLICY, EXECUTION_LOCATION as KEY=value lines;
                             tracked files changed in the primary checkout are listed on stderr as
                             DIRTY_PRIMARY (land refuses when the run touches one: commit them first);
                             the policies come from P's frontmatter (push_policy ${POLICY.push_policy.join("|")},
                             execution_location ${POLICY.execution_location.join("|")}; first value is the default)
  phase <slug> <id>          set the current phase and add it to the recorded phases (' is read as ′);
                             marks every run branch 🤖 in wt list (git config worktrunk.state.<branch>.marker)
  wait <slug> [--minutes N]  arm Stop-hook quiet until N minutes (default 30, max 120) or the next phase;
                             returns immediately (does not sleep). Use only before a background spawn
  watch <slug> [--minutes N]  worker watchdog (background shell); idle = no process with cwd in a run worktree,
                             no HEAD or status change for N min (git config andx.watchdogMin, default 20):
                             STALE <slug> idle= head= dirty=, exit 4; phase change or terminal: ENDED; no worktree: GONE
  gate <slug> [--cmd C]      run the full gate in WORKTREE_DIR and record it; land refuses a run without a PASS.
                             C: git config andx.gate when set (another --cmd is refused), else --cmd. Needs a clean
                             worktree; one gate at a time per machine (others print WAITING <holder>); stopped after
                             git config andx.gateMaxMin minutes (default 120). Whole output goes to
                             <slug>.gate.log beside the ledger, the last 40 lines to stdout, then
                             GATE <slug> PASS|FAIL exit=N sha= log=; exit 0 only on PASS, else 6
  landed <slug> <sha>        record the commit that landed on TARGET_BRANCH
  check <slug> <id> --kind K --status C [--evidence E]
                             record one deploy verification check (K: ${CHECK_KINDS.join("|")}; C: ${CHECK_STATUS.join("|")});
                             a manual check is PASS only after the user confirmed it; re-recording an id replaces it
  end <slug> --terminal T [--merged S] [--pushed S] [--mr URL] [--deployed S]
                             T: ${TERMINAL.join("|")}; S: ${STATUS.join("|")} (default NOT_REQUESTED, --mr default -)
                             DONE needs every required phase of the mode; ${DEPLOY_MODES.join("/")} DONE also needs
                             --deployed PASS; --deployed PASS needs an auto check and every check PASS;
                             --pushed PASS is refused under push_policy disabled; under required, DONE in a
                             pushing mode (${PUSH_MODES.join("/")}) needs it;
                             prints the final status line; marker 💬 AWAITING_USER, ❌ ABORTED/ESCALATED, cleared on DONE
  show <slug>                print the ledger
  dirs [--ensure]            print PLANS_DIR and REVIEWS_DIR (absolute, in --repo's own checkout): the first existing of
                             ${DATA.PLANS_DIR.join(", ")} / ${DATA.REVIEWS_DIR.join(", ")}, else the .andx one;
                             --ensure creates both and gitignores .andx/plans/ (.andx/reviews/) when
                             .cursor/plans/ (.cursor/reviews/) is gitignored

Required phases: ${Object.entries(REQUIRED).map(([m, p]) => `${m} [${p.join(",")}]`).join(", ")}
Common: --repo DIR (default cwd; any worktree of the repo). Slug: [a-z0-9-], max 40.
Exit: 0 ok, 2 usage or no ledger, 4 watch: worker idle, 5 end refused, 6 gate failed.`;

const fail = (code, msg) => {
  console.error(msg);
  process.exit(code);
};
const git = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8" });

// worktrunk's own marker format, kept in plain git config so wt list shows it whichever backend made the worktree.
export function setMarker(cwd, branch, marker) {
  const k = `worktrunk.state.${branch}.marker`;
  if (marker) git(cwd, "config", k, JSON.stringify({ marker, set_at: Math.floor(Date.now() / 1000) }));
  else git(cwd, "config", "--unset", k);
}
const MARKER = { DONE: null, AWAITING_USER: "💬", ABORTED: "❌", ESCALATED: "❌" };
const runBranches = (d) => [...new Set([d.vars?.EXEC_BRANCH, ...Object.values(d.worktrees ?? {}).map((w) => w?.EXEC_BRANCH)].filter(Boolean))];

export function readLedger(p) {
  try {
    const d = JSON.parse(fs.readFileSync(p, "utf8"));
    return d && typeof d === "object" && !Array.isArray(d) ? d : null;
  } catch {
    return null;
  }
}

// The tmp name starts with "." so ledger scans that skip dotfiles never see a half-written file.
export function writeLedger(p, data) {
  const tmp = path.join(path.dirname(p), `.${path.basename(p)}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  for (let i = 0; ; i++) {
    try {
      return fs.renameSync(tmp, p);
    } catch (e) {
      // Windows refuses the rename while another process has the target open.
      if (i >= 10 || !["EPERM", "EBUSY", "EACCES"].includes(e.code)) {
        fs.rmSync(tmp, { force: true });
        throw e;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

// Worker activity in the run worktrees: live processes (cwd inside one), HEAD and git status.
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function liveProcs(dirs) {
  const r = spawnSync("lsof", ["-nP", "-w", "-d", "cwd", "-Fn"], { encoding: "utf8", maxBuffer: 64 << 20 });
  return (r.stdout ?? "").split("\n").filter((l) => l[0] === "n" && dirs.some((d) => l.slice(1) === d || l.slice(1).startsWith(d + path.sep))).length;
}
function watch(root, file, data, slug, o) {
  const cfg = Number(git(root, "config", "andx.watchdogMin").stdout?.trim() || 20);
  const min = Number(o.minutes ?? cfg);
  const poll = Number(o["poll-ms"] ?? 60000);
  if (!(min > 0) || !(poll > 0)) fail(2, `--minutes and --poll-ms must be above 0`);
  const dirs = [data.vars?.WORKTREE_DIR, ...Object.values(data.worktrees ?? {}).map((w) => w?.WORKTREE_DIR)].filter(Boolean);
  const phase = data.phase;
  let last = null, since = Date.now();
  for (;;) {
    const d = readLedger(file);
    if (!d || d.terminal || d.phase !== phase) return console.log(`ENDED ${slug}`);
    const live = dirs.filter((w) => fs.existsSync(w));
    if (!live.length) return console.log(`GONE ${slug}`);
    const state = live.map((w) => `${git(w, "rev-parse", "HEAD").stdout}${git(w, "status", "--porcelain").stdout}`).join("\0");
    if (state !== last || liveProcs(live)) {
      last = state;
      since = Date.now();
    } else if (Date.now() - since >= min * 60000) {
      const head = git(live[0], "rev-parse", "--short", "HEAD").stdout.trim();
      const dirty = git(live[0], "status", "--porcelain").stdout.split("\n").filter(Boolean).length;
      console.log(`STALE ${slug} idle=${Math.round((Date.now() - since) / 60000)}m head=${head} dirty=${dirty}`);
      process.exit(4);
    }
    sleep(poll);
  }
}

// One full gate per machine: parallel ones starve each other. A bound port is the lock: taking it is atomic
// and the OS frees it when the process dies, so there is no stale lock to clean up. It answers with its holder.
const ask = (port) => new Promise((resolve) => {
  let text = "";
  const c = net.connect({ port, host: "127.0.0.1" });
  c.setTimeout(1000, () => c.destroy());
  c.on("data", (d) => (text += d)).on("error", () => {}).on("close", () => resolve(text.startsWith("andx gate ") ? text.trim() : `port ${port}, held by no andx gate: set git config andx.gatePort`));
});
async function gateLock(port, me, slug) {
  for (let told = ""; ; await new Promise((r) => setTimeout(r, 2000))) {
    const s = net.createServer((c) => c.on("error", () => {}).end(`andx gate ${me}\n`));
    const err = await new Promise((r) => s.once("error", r).listen({ port, host: "127.0.0.1", exclusive: true }, () => r(null)));
    if (!err) return s;
    if (err.code !== "EADDRINUSE") fail(2, `gate: cannot bind 127.0.0.1:${port} (${err.code}); in a sandbox, run the gate outside it`);
    const by = await ask(port);
    if (by !== told) console.log(`WAITING ${slug}: ${by}`);
    told = by;
  }
}

// Runs cmd in its own process group, so a timeout or a signal to us stops the tests too, not just the shell.
function runGate(cmd, cwd, fd, minutes) {
  return new Promise((resolve) => {
    const posix = process.platform !== "win32";
    const c = spawn(cmd, { cwd, shell: true, detached: posix, stdio: ["ignore", fd, fd], env: { ...process.env, ANDX_GATE: "1" } });
    let why = null;
    const stop = (reason) => {
      why ??= reason;
      try {
        if (posix) process.kill(-c.pid, "SIGKILL");
        else spawnSync("taskkill", ["/pid", String(c.pid), "/T", "/F"]);
      } catch {}
    };
    const timer = setTimeout(stop, minutes * 60000, `timeout after ${minutes}m (git config andx.gateMaxMin)`);
    for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => stop(sig));
    c.on("error", (e) => resolve(e.code));
    c.on("exit", (code, sig) => {
      clearTimeout(timer);
      resolve(why ?? code ?? sig);
    });
  });
}

async function gate(root, file, slug, o) {
  const { vars, ship_id } = readLedger(file);
  const wt = vars?.WORKTREE_DIR;
  const cfg = (k, d) => git(root, "config", k).stdout?.trim() || d;
  if (!wt || path.resolve(git(wt, "rev-parse", "--show-toplevel").stdout?.trim() || ".") !== path.resolve(wt)) fail(2, `gate: no worktree ${wt ?? ""} (worktree.mjs create first)`);
  const fixed = cfg("andx.gate");
  if (fixed && o.cmd && o.cmd !== fixed) fail(2, `gate: this repo's full gate is git config andx.gate: ${fixed}`);
  const cmd = fixed || o.cmd;
  if (!cmd) fail(2, "gate needs --cmd (or git config andx.gate)");
  const minutes = Number(cfg("andx.gateMaxMin", 120));
  if (!(minutes > 0)) fail(2, "git config andx.gateMaxMin must be above 0");
  // ANDX_GATE: a gate whose command runs a gate (this repo's own tests) is already inside the lock.
  const lock = process.env.ANDX_GATE ? null : await gateLock(Number(cfg("andx.gatePort", 47653)), `${slug} pid ${process.pid} in ${wt}`, slug);
  // Read after the wait: the worktree may have moved while queued.
  const head = () => git(wt, "rev-parse", "HEAD").stdout.trim();
  const dirty = git(wt, "status", "--porcelain").stdout.trim();
  if (dirty) fail(2, `gate: commit or remove first, uncommitted in ${wt}:\n${dirty}`);
  const sha = head();
  const log = path.join(path.dirname(file), `${slug}.gate.log`);
  const fd = fs.openSync(log, "w");
  const exit = await runGate(cmd, wt, fd, minutes);
  fs.closeSync(fd);
  const moved = head() !== sha || git(wt, "status", "--porcelain", "--untracked-files=no").stdout.trim() !== "";
  const status = exit === 0 && !moved ? "PASS" : "FAIL";
  // Re-read: the parent may have written the ledger during the run.
  const now = readLedger(file);
  if (now?.ship_id !== ship_id) fail(2, `gate: ${file} now belongs to ${now?.ship_id ?? "nothing"}, not ${ship_id}; result not recorded`);
  writeLedger(file, { ...now, gate: { cmd, sha, status, exit, at: new Date().toISOString(), log } });
  console.log(fs.readFileSync(log, "utf8").trimEnd().split("\n").slice(-40).join("\n"));
  if (moved) console.log("the worktree changed while the gate ran: commit, then run it again");
  console.log(`GATE ${slug} ${status} exit=${exit} sha=${sha.slice(0, 12)} log=${log}`);
  lock?.close();
  process.exitCode = status === "PASS" ? 0 : 6;
}

function main(args) {
  let o, cmd, slug, arg;
  try {
    ({ values: o, positionals: [cmd, slug, arg] } = parseArgs({
      args,
      allowPositionals: true,
      options: Object.fromEntries([
        ...["repo", "slug", "mode", "plan", "terminal", "merged", "pushed", "mr", "deployed", "kind", "status", "evidence", "cmd", "minutes", "poll-ms"].map((k) => [k, { type: "string" }]),
        ["help", { type: "boolean", short: "h" }],
        ["ensure", { type: "boolean" }],
      ]),
    }));
  } catch (e) {
    fail(2, `${e.message}\n\n${USAGE}`);
  }
  if (o.help) return console.log(USAGE);
  if (cmd === "start") slug = o.slug;
  if (cmd !== "dirs" && !SLUG.test(slug ?? "")) fail(2, `bad or missing slug: ${slug ?? ""}\n\n${USAGE}`);

  const g = git(o.repo ?? ".", "rev-parse", "--path-format=absolute", "--git-common-dir");
  if (g.status !== 0) fail(2, g.stderr || `not a git repo: ${o.repo ?? "."}`);
  const root = path.resolve(path.dirname(g.stdout.trim()));

  if (cmd === "dirs") {
    // Per checkout, unlike the ledger: a worktree's tracked reviews folder is its own.
    const top = git(o.repo ?? ".", "rev-parse", "--show-toplevel").stdout.trim() || root;
    const dirs = dataDirs(top);
    if (o.ensure) {
      for (const d of Object.values(dirs)) fs.mkdirSync(path.join(top, d), { recursive: true });
      const ignored = (p) => git(top, "check-ignore", "-q", p).status === 0;
      const gi = path.join(top, ".gitignore");
      for (const d of ["plans", "reviews"]) {
        if (!ignored(`.cursor/${d}/x`) || ignored(`.andx/${d}/x`)) continue;
        const text = fs.existsSync(gi) ? fs.readFileSync(gi, "utf8") : "";
        fs.writeFileSync(gi, `${text}${text && !text.endsWith("\n") ? "\n" : ""}.andx/${d}/\n`);
      }
    }
    for (const [k, d] of Object.entries(dirs)) console.log(`${k}=${path.join(top, d)}`);
    return;
  }
  const file = path.join(ledgerDir(root), `${slug}.json`);

  if (cmd === "start") {
    if (!Object.hasOwn(REQUIRED, o.mode ?? "")) fail(2, `bad mode: ${o.mode ?? ""} (${Object.keys(REQUIRED).join("|")})`);
    const live = readLedger(file);
    if (live && !TERMINAL.includes(String(live.terminal ?? "")) && Date.now() - fs.statSync(file).mtimeMs <= STALE_MS) {
      fail(2, `slug ${slug} is taken by a live run (${live.ship_id}, phase ${live.phase}): use another --slug, or if that run is yours and over: node "${fileURLToPath(import.meta.url)}" end ${slug} --terminal ABORTED --repo "${root}"`);
    }
    const target = git(root, "branch", "--show-current").stdout?.trim();
    if (!target) fail(2, `primary checkout ${root} is not on a branch`);
    let policy;
    try {
      policy = planPolicy(o.plan ? fs.readFileSync(o.plan, "utf8") : "");
    } catch (e) {
      fail(2, `start --plan ${o.plan}: ${e.message}`);
    }
    const stamp = newStamp();
    const { EXEC_BRANCH: branch, WORKTREE_DIR } = runNames({ root, slug, stamp });
    const vars = { REPO_ROOT: root, TARGET_BRANCH: target, STAMP: stamp, EXEC_BRANCH: branch, WORKTREE_DIR, SHIP_ID: branch, ...policy };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeLedger(file, {
      slug, mode: o.mode, ship_id: branch, phase: null, phases: [], required_phases: REQUIRED[o.mode],
      continues: 0, terminal: null, landed: null, gate: null, vars,
    });
    for (const [k, v] of Object.entries(vars)) console.log(`${k}=${v}`);
    const dirty = git(root, "status", "--porcelain", "--untracked-files=no").stdout?.split("\n").filter(Boolean).map((l) => l.slice(3)) ?? [];
    if (dirty.length) console.error(`DIRTY_PRIMARY ${dirty.join(",")}`);
    return;
  }

  const data = readLedger(file);
  if (!data) fail(2, `no ledger: ${file}`);
  if (cmd === "phase") {
    if (!arg) fail(2, "phase needs <id>");
    // A typed ASCII apostrophe means the prime in ids like A′.
    const id = arg.replaceAll("'", "′");
    data.phase = id;
    data.phases = [...new Set([...(data.phases ?? []), id])];
    delete data.waiting_until;
    writeLedger(file, data);
    for (const b of runBranches(data)) setMarker(root, b, "🤖");
    console.log(`PHASE ${slug} ${id}`);
  } else if (cmd === "wait") {
    const min = Number(o.minutes ?? 30);
    if (!(min > 0 && min <= 120)) fail(2, `--minutes must be above 0 and at most 120, got: ${o.minutes}`);
    data.waiting_until = new Date(Date.now() + min * 60000).toISOString();
    writeLedger(file, data);
    console.log(`WAIT ${slug} until ${data.waiting_until}`);
  } else if (cmd === "watch") {
    watch(root, file, data, slug, o);
  } else if (cmd === "gate") {
    return gate(root, file, slug, o);
  } else if (cmd === "landed") {
    if (!/^[0-9a-f]{7,64}$/i.test(arg ?? "")) fail(2, `landed needs a commit sha, got: ${arg ?? ""}`);
    data.landed = arg;
    writeLedger(file, data);
    console.log(`LANDED ${slug} ${arg}`);
  } else if (cmd === "check") {
    if (!CHECK_ID.test(arg ?? "")) fail(2, `check needs an <id> matching ${CHECK_ID}, got: ${arg ?? ""}`);
    if (!CHECK_KINDS.includes(o.kind)) fail(2, `--kind must be one of ${CHECK_KINDS.join("|")}`);
    if (!CHECK_STATUS.includes(o.status)) fail(2, `--status must be one of ${CHECK_STATUS.join("|")}`);
    data.checks = { ...data.checks, [arg]: { kind: o.kind, status: o.status, evidence: o.evidence ?? "", at: new Date().toISOString() } };
    writeLedger(file, data);
    console.log(`CHECK ${slug} ${arg} ${o.kind} ${o.status}`);
  } else if (cmd === "end") {
    if (!TERMINAL.includes(o.terminal)) fail(2, `--terminal must be one of ${TERMINAL.join("|")}`);
    const s = { merged: o.merged ?? "NOT_REQUESTED", pushed: o.pushed ?? "NOT_REQUESTED", mr: o.mr || "-", deployed: o.deployed ?? "NOT_REQUESTED" };
    for (const k of ["merged", "pushed", "deployed"]) if (!STATUS.includes(s[k])) fail(2, `--${k} must be one of ${STATUS.join("|")}`);
    const push = data.vars?.PUSH_POLICY ?? "optional";
    if (push === "disabled" && s.pushed === "PASS") fail(5, `end refused for ${slug}: --pushed PASS under push_policy disabled`);
    if (s.deployed === "PASS") {
      const checks = Object.entries(data.checks ?? {});
      if (!checks.some(([, c]) => c.kind === "auto")) fail(5, `end refused for ${slug}: --deployed PASS needs at least one auto check (run.mjs check)`);
      const open = checks.filter(([, c]) => c.status !== "PASS").map(([id, c]) => `${id} (${c.kind} ${c.status})`);
      if (open.length) fail(5, `end refused for ${slug}: --deployed PASS with checks not PASS: ${open.join(", ")}`);
    }
    if (o.terminal === "DONE") {
      const req = Array.isArray(data.required_phases) ? data.required_phases : Object.hasOwn(REQUIRED, data.mode ?? "") ? REQUIRED[data.mode] : null;
      if (!req) fail(5, `DONE refused for ${slug}: no required phases for mode ${data.mode ?? ""}`);
      const missing = req.filter((p) => !(data.phases ?? []).includes(p));
      if (missing.length) fail(5, `DONE refused for ${slug}: missing required phases: ${missing.join(", ")}`);
      if (DEPLOY_MODES.includes(data.mode) && s.deployed !== "PASS") fail(5, `DONE refused for ${slug}: mode ${data.mode} needs --deployed PASS`);
      if (push === "required" && PUSH_MODES.includes(data.mode) && s.pushed !== "PASS") fail(5, `DONE refused for ${slug}: push_policy required needs --pushed PASS`);
    }
    data.terminal = o.terminal;
    data.status = s;
    writeLedger(file, data);
    for (const b of runBranches(data)) setMarker(root, b, MARKER[o.terminal]);
    console.log(`MERGED ${s.merged} | PUSHED ${s.pushed} | MR ${s.mr} | DEPLOYED ${s.deployed}`);
  } else if (cmd === "show") {
    console.log(JSON.stringify(data, null, 2));
  } else fail(2, USAGE);
}

// Older Node leaves import.meta.main undefined: without this line the CLI would exit 0 having done nothing.
if (import.meta.main === undefined && process.argv[1]?.endsWith(import.meta.url.split("/").pop())) throw new Error(`needs Node 22.18+, this is ${process.version}`);
if (import.meta.main) await main(process.argv.slice(2));
