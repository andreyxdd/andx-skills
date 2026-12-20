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

**Umbrella** (`multi_repo: true`): check each child is ready, its repo clean (bar `dirs --ensure`'s line). One parent in the repos' common folder (the Stop hook finds ledgers ≤3 levels down) runs each wave of `child_depends` in one spawn message, `--repo` on every script call, ≤4 repos and ≤1 simulator worker at once, no root switching; each ships once its own verification passes; a failure stops only its dependents. Deploy via its CI (`build:image`, then a plan-named stand's deploy job); never hand-edit gitops pins.

## Preflight (read-only)

1. Anchor plan: `$PLANS_DIR/*.plan.md` (`run.mjs dirs`) with `andx_ready: true`; missing `depends`/`touch`/`verification` → `/andx-plan`. **No plan** (none named or ready): skip plan steps 2 and 3, `SLUG` = `unnamed` (or `debug`/`hotfix` from the prompt), no `--plan` to `run.mjs start`, no `--touch` to `ship-queue` (overlap check is advisory). The prompt is the goal; the parent writes its steps as a numbered list in the worker prompt, each with one falsifiable check, and states ambiguity before spawn.
2. Parse steps per [PARSE.md](../andx-plan/PARSE.md) (plan only). **`DOCS_ONLY`** when `workstream: docs` or every step `kind: docs`; prompt-only: docs when the prompt asks only for docs.
3. Load `knowledge_refs` / `design_refs` / `pipeline/<stage>/CONTEXT.md` into the worker prompt (prompt-only: the repo's AGENTS.md / CLAUDE.md).
4. Toolchain (test/lint/build/e2e/doc verifier) → verification table per plan `verification` / CI.
5. **`REACT_STACK`:** true (unless `stack: none` or docs) when stack ∈ {react,react-next,next}, package.json has react/next, or touch matches `.tsx|.jsx|app|pages|components|src/`. Flag impeccable / react-best-practices (SKILL-MAP).
6. Orch Step 1: `node "$S/run.mjs" start --slug "$SLUG" --mode execute [--plan "$PLAN"]` (`--plan` only with a plan; `--deploy`: `deploy`); `EXECUTION_LOCATION=local` → no cloud agents. `--deploy`: before `start`, name what the deploy ships beyond this plan and get any in-chat deploy go the workspace rules want (HARNESS).

## Phase A — Execute

Orch Step 2 with plan, `REACT_STACK`, `DOCS_ONLY`, OKF block (worker reads [WORKER.md](./WORKER.md) itself). Pass → ledger phase `A`. Fail → report, no merge unless asked.

**EXEC-MATRIX** ([/andx-schedule](../andx-schedule/SKILL.md)): `<slug>.EXEC-MATRIX.md` beside the plan → its waves per its parent spawn contract (SKILL-MAP); else one worker.

## Phase F — Land

Orch Step 4 (full gate, ship-queue land; doc verifier if docs changed), then ledger phase `F` (every mode). `--deploy`: keep the lock (no deploy go yet → `release --after-deploy`, end `AWAITING_USER`; on go, deploy lock-free if `TARGET_BRANCH` is the landed sha); [/andx-deploy](../andx-deploy/SKILL.md) records `A′`–`D`, releases or halts.
