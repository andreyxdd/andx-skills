---
name: andx-plan
description: "/andx-plan: turn an idea into an execution-ready $PLANS_DIR/<slug>.plan.md (grill, steps with depends/touch/verification, Next menu). Use for \"plan this feature\" or planning for andx-execute."
---
# Andx Plan

Idea → execution-ready **`$PLANS_DIR/<slug>.plan.md`** (`PLANS_DIR=` from `node ~/.agents/skills/andx-orchestration/scripts/run.mjs dirs --ensure`).

Routing: [SKILL-MAP.md](../andx-orchestration/SKILL-MAP.md) · Format: [PLAN-FORMAT.md](./PLAN-FORMAT.md)

**Not for:** tests, source edits, deploy. First CI/CD → [/andx-deploy-init](../andx-deploy-init/SKILL.md).

Companions: `/grilling`, `/andx-init`, Phase 1.5 design/api/mcp skills, a11y/impeccable on UI — see SKILL-MAP. Do not duplicate their prose.

```
Phase 0 Anchor → 1 Domain grill? → 1.5 Design? → 2 Execution grill → 3 Write plan → Next menu
```

---

## Phase 0 — Anchor

1. **Workspace gate:** plans only in the target project's `$PLANS_DIR`, never user-global. If root ≠ target repo → switch workspace root (HARNESS) first.
2. **Plan-mode upgrade:** if `$PLANS_DIR/*.plan.md` or a harness plan-mode draft exists but lacks `depends`/`touch`/`verification`, upgrade in place to PLAN-FORMAT — skip domain grill unless gaps.
3. Read OKF/ICM when present: `IDENTITY.md`, `ROUTING.md`, `knowledge/index.md`, active `pipeline/<stage>/CONTEXT.md`, legacy CONTEXT/ADRs/thread.
4. **Workspace rules:** per [workspace rules](../andx-orchestration/WORKSPACE-RULES.md) on the likely `touch`. Bake constraints into steps (`depends`/`success`/`verification`) — do not leave cross-repo sync implicit.
5. Missing `knowledge/` → suggest `/andx-init` once (non-blocking).
6. Detect `stack`, `workstream` (`code`|`docs`|`mixed`), doc verifier, whether Phase 1 needed, `pipeline_stage`, slug.
7. Confirm slug if ambiguous. Propose archetype skeleton when fit (mirror-doc / OKF hardening — see below).

## Plan archetypes

**Mirror-doc:** read mirror + code → write sibling doc → update `doc-sync-map` → cross-links → doc verifier (`kind: docs`).

**OKF hardening:** align ROUTING/IDENTITY → index → glossary+log → module stubs → runbook/doc-sync → verifier. Skip Phase 1.5 unless adding HTTP.

## Phase 1 — Domain grill (when needed)

Grill in **rounds** per `/grilling`: ask the whole frontier (every question whose prerequisites are settled) at once, numbered, each with your recommended answer worded so "yes" accepts it. Facts are your job (explore or spawn a read-only agent), decisions are the user's. **andx-plan owns** `knowledge/` writes + `knowledge/log.md`. Collect `knowledge_refs`. Exit when the frontier is empty and the user confirms.

## Phase 1.5 — Design (conditional)

New module / HTTP-GraphQL / MCP / user asks design. Skip if extending documented contract → `design_pass: skipped`.

New module or seam: read `~/.agents/skills/codebase-design/DESIGN-IT-TWICE.md` (two or more radically different interfaces, compare on depth/leverage/locality, user picks). HTTP: api-design; MCP: create-mcp-server; capture under `knowledge/modules|apis/`; first doc copy from andx-init templates. Record `companion_skills` + `design_refs`.

## Phase 2 — Execution grill (always)

Same **rounds** as Phase 1. Per step: id, title, `kind`, `depends`, `touch`, `seams`, `success`, `verification`. Explore repo for real `touch` paths.

- **Vertical slices:** each step delivers one observable behavior end to end (schema + API + UI as needed). Never split by layer ("step-1 schema, step-2 API, step-3 UI").
- **Seams:** for `backend`/`ui`/`mixed` steps, agree the public interfaces the worker may test at (`tdd` tests only at agreed seams). One line each: what it catches, what it misses. A flagged change to an existing screen or route adds a seam pinning its flag-off output.
- Shortcuts in `success`: plain-English comment with ceiling and upgrade path; the jargon gate bans `ponytail:`.
- UI: bake a11y/impeccable into success when needed.

Present full step list; **user approves before Phase 3**.

## Repo pipelines

Group steps by repo. Inside one repo, steps stay in dependency order. Across repos, steps that do not depend on each other are parallel. Waves already run those independent steps together (EXEC-MATRIX in [SKILL-MAP](../andx-orchestration/SKILL-MAP.md)); do not add a second scheduler.

The ship tail is per repo, not once at the end of the plan. A repo whose own steps are verified may push, build, and deploy while another repo is still being coded or reviewed. Do not wait for the slowest repo. Deploy uses that repo's product CI bridge (`build:image`, then the named stand's deploy job). Do not hand-edit gitops pins, deploy a repo before its own verification, or deploy a stand the plan did not name. A flat list that implements every repo, then pushes and deploys once, leaves finished repos unbuilt. Finishing deploy of one repo before the next repo's steps start is the other failure.

## Phase 3 — Write plan file

Write `$PLANS_DIR/<slug>.plan.md` per PLAN-FORMAT (frontmatter + steps). Absolute path in reply.

Hidden `$PLANS_DIR` stays gitignored and uncommitted unless the user demands it; `docs/plans`/`plans` follow the project. Commit this plan's `knowledge/` writes: uncommitted ones block landing.

### Session-end Next + `go` (hard gate)

**Do not end the turn** after writing the plan without the Next block. Incomplete run = missing handoff.

Chat reply **must end** with (also mirror in plan `## Next`):

```text
Plan: <PLANS_DIR>/<slug>.plan.md
Next:
- (default) /andx-execute
- /andx-execute-and-review
- /andx-execute-and-deploy
- /andx-execute-review-and-deploy
Fresh chat: /andx-execute <PLANS_DIR>/<slug>.plan.md
Reply go → run default on this plan.
```

**Fresh chat line (recommended):** same skill as `(default)` plus the absolute plan path. Starting execution in a new chat (Claude Code: after `/clear`) drops the grill transcript from every later request; the plan file carries everything execute needs.

**Default picker (exactly one `(default)`):**
- User said review+deploy, or ship → `/andx-execute-review-and-deploy`
- User said deploy-only (no review) → `/andx-execute-and-deploy`
- User said review-only, or security/CI/prod-touching plan (no deploy) → `/andx-execute-and-review`
- Multi-wave (disjoint `touch`, deps allow ≥2 parallel) → offer `/andx-schedule` before execute (optional; not default unless user asked schedule)
- Else (incl. `workstream: docs`) → `/andx-execute`

**`go` contract (same-thread fallback, keeps the grill context):** same thread, bare `go` / `Go` / `/go` → immediately Read `~/.agents/skills/<default-skill>/SKILL.md` and follow it with this plan path (works for user-only skills too); do not re-ask Phase 2. `review` / `deploy` / skill name → matching option when unambiguous.

## Anti-patterns

- Plans user-global, or written from a root that is not the target repo
- Steps without falsifiable success/verification
- Horizontal (layer-by-layer) steps; code steps without `seams`
- One question per turn when several are already answerable (use rounds)
- `touch: unknown` when exploration could resolve
- Write file before step-list approval
- Committing a hidden `$PLANS_DIR` by default
