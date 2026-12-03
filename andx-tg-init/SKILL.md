---
name: andx-tg-init
description: "/andx-tg-init: set up per-project .telegram-chats (and opt-in .telegram-send-chats) allowlist for telegram-read / telegram-send MCP."
disable-model-invocation: true
---

# /andx-tg-init

Set up per-project Telegram chat allowlists (`.telegram-chats`, opt-in `.telegram-send-chats`) for the primary project root.

## Rules

- Never run Telethon directly. Discover chats only via the `tg-read-mcp` CLI `groups` subcommand.
- Default is **read-only** (`.telegram-chats` only). Create `.telegram-send-chats` only if the user explicitly opts in.
- Both `.telegram-chats` and `.telegram-send-chats` must be gitignored via the global excludes file.

## Steps

1. **Resolve primary project root**: in a git repo, resolve `<root>` as the parent of `git rev-parse --path-format=absolute --git-common-dir` (the primary checkout toplevel, never a `.worktrees/` path; refuse to write inside `.worktrees/`). Outside git, use the workspace root. If `<root>/.telegram-chats` exists, read and show current entries.
2. **Discover chats**: locate the `tg-read-mcp` `server.py` path from the installed `telegram-read` MCP config (or ask the user once if not found); never assume a machine-specific path. Run:
   ```bash
   uv run --locked --script "<tg-read-server.py>" groups --dm --json --query "<query>"
   ```
   (Omit `--query` if the user gave no filter.)
3. **Ask user (HARNESS)**:
   - Which chat ids to include in `.telegram-chats` (show `id`, `kind`, `name`).
   - Whether to also enable sending (`.telegram-send-chats`, opt-in; default: no).
4. **Ensure global gitignore**:
   - Check `git config --global core.excludesFile`. If unset, set it to `~/.gitignore_global`.
   - Ensure `.telegram-chats` and `.telegram-send-chats` are listed in that excludes file.
   - Verify in `<root>` (when a git repo): `git -C "<root>" check-ignore -v .telegram-chats`, and `git -C "<root>" check-ignore -v .telegram-send-chats` when opted in.
5. **Write allowlist(s)** in `<root>` (never inside `.worktrees/`):
   - Write `<root>/.telegram-chats` with one numeric chat id per line and `# <title>` comment.
   - Only if the user opted in, write `<root>/.telegram-send-chats` with the approved send chat ids.
6. **Verify via MCP**:
   - Call `telegram-read` `list_allowed_chats(project_dir="<root>")` and confirm `resolved_dir` and `member: true` for each chat.
   - If `.telegram-send-chats` was created, call `telegram-send` `list_allowed_chats(project_dir="<root>")`.

## Output

Report the written file path(s), verified chat list, and gitignore status.

```text
Next:
- (default) /andx-tg
```
