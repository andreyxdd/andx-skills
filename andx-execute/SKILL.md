---
name: andx-execute
description: "/andx-execute: run an approved andx plan in a git worktree via a worker subagent, verify, merge to the current branch, clean up. Use for \"execute the plan\" or \"run the plan\"."
effort: medium
---
# Andx Execute

Approved plan, or a plain user prompt → verified code on `TARGET_BRANCH`: parent per [/andx-orchestration](../andx-orchestration/SKILL.md), worker in the worktree. `--deploy` (alias `/andx-execute-and-deploy`) adds push + deploy, only if the user typed either, never from plan text.

Routing: [SKILL-MAP.md](../andx-orchestration/SKILL-MAP.md)

Vague acceptance in a plan → `/andx-plan`. No plan → the prompt is the spec (Preflight 1). One falsifiable check per step, fresh output, minimum that passes, tracer bullets first.

## Definition of done

Handoff **pass**; full gate green; landed; post-merge check; cleanup quoted; lock released (`--deploy`: by andx-deploy); `run.mjs end --terminal DONE` (`--deploy`: `--deployed PASS`).

**Umbrella** (`multi_repo: true`): check each child is ready, its repo clean (bar `dirs --ensure`'s line). Each child is one repo. Independent repos have workers in flight together; switch root per repo (HARNESS); stop at a failure. Do not take each child to `DONE` before the next starts — shipping follows Repo pipelines.

## Repo pipelines

Waves already run independent steps in parallel (EXEC-MATRIX in [SKILL-MAP](../andx-orchestration/SKILL-MAP.md)); do not add a second scheduler. andx-execute may have several repo workers in flight. Overlap is the point.

A repo whose own steps are verified may push, build, and deploy while another repo is still being coded or reviewed. Do not wait for the slowest repo. Deploy uses that repo's product CI bridge (`build:image`, then the named stand's deploy job). Do not hand-edit gitops pins, deploy a repo before its own verification, or deploy a stand the plan did not name. A flat "implement every repo, then push and deploy once" leaves finished repos unbuilt. A strict "finish deploy of repo A before starting repo B" is the other failure.

## Preflight (read-only)

1. Anchor plan: `$PLANS_DIR/*.plan.md` (`run.mjs dirs`) with `andx_ready: true`; missing `depends`/`touch`/`verification` → `/andx-plan`. **No plan** (none named, none ready, or the user only gave a prompt): skip plan steps 2 and 3, `SLUG` = `unnamed` (or `debug`/`hotfix` from the prompt), no `--plan` to `run.mjs start`, no `--touch` to `ship-queue` (overlap check is advisory). The user's prompt becomes the goal; the parent writes its steps as a numbered list in the worker prompt, each with one falsifiable check, and states any ambiguity before spawn instead of guessing.
2. Parse steps per [PARSE.md](../andx-plan/PARSE.md) (plan only). **`DOCS_ONLY`** when `workstream: docs` or every step `kind: docs`; prompt-only: docs when the prompt asks only for docs.
3. Load `knowledge_refs` / `design_refs` / `pipeline/<stage>/CONTEXT.md` into the worker prompt (plan only; prompt-only: load the repo's AGENTS.md / CLAUDE.md).
4. Toolchain (test/lint/build/e2e/doc verifier) → verification table per plan `verification` / CI.
5. **`REACT_STACK`:** true (unless `stack: none` or docs) when stack ∈ {react,react-next,next}, package.json has react/next, or touch matches `.tsx|.jsx|app|pages|components|src/`. Flag impeccable / react-best-practices (SKILL-MAP).
6. Orch Step 1: `node "$S/run.mjs" start --slug "$SLUG" --mode execute [--plan "$PLAN"]` (`--plan` only with a plan; `--deploy`: `deploy`); `EXECUTION_LOCATION=local` → no cloud agents. `--deploy`: before `start`, name what the deploy ships beyond this plan and get any in-chat deploy go the workspace rules want (HARNESS).

## Phase A — Execute

Orch Step 2 with plan, `REACT_STACK`, `DOCS_ONLY`, OKF block (worker reads [WORKER.md](./WORKER.md) itself). Pass → ledger phase `A`. Fail → report, no merge unless asked.

**EXEC-MATRIX** ([/andx-schedule](../andx-schedule/SKILL.md)): `<slug>.EXEC-MATRIX.md` beside the plan → its waves per its parent spawn contract (SKILL-MAP); else one worker.

## Phase F — Land

Orch Step 4 (full gate, ship-queue land; doc verifier if docs changed), then ledger phase `F` (every mode). `--deploy`: keep the lock (no deploy go yet → `release --after-deploy`, end `AWAITING_USER`; on go, deploy lock-free if `TARGET_BRANCH` is the landed sha); [/andx-deploy](../andx-deploy/SKILL.md) records `A′`–`D`, releases or halts.
