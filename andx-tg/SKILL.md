---
name: andx-tg
description: "/andx-tg: triage recent Telegram messages in allowlisted project chats, transcribe voice notes, draft replies in Andrei's voice, and hand off fixes."
---

# /andx-tg

Triage recent messages in the current project's allowlisted Telegram chats, draft replies, and route any code/fix work to the right andx skill.

## Rules

- **No direct code edits.** Triage and draft only. Hand any bug fix to `/andx-debug-and-fix` and any feature/change to `/andx-plan` or `/andx-execute`.
- **Never send without explicit approval.** Draft replies in chat. Call `telegram-send` (`send_text` / `send_document`) only after the user explicitly approves the exact text in the same thread.
- **Default window:** last 60 minutes (`since_minutes=60`). Accept a longer window on request (`since_hours`, `since_days`, or ISO `since`).

## Steps

1. **Load allowlist**: call `telegram-read` `list_allowed_chats(project_dir="<root>")`.
   - If `chats` is empty or no `.telegram-chats` was found, stop and tell the user to run `/andx-tg-init`.
   - Keep only chats with `member: true`.
2. **Fetch messages**: for each `member: true` chat, call `telegram-read` `get_messages` with `since_minutes=60` (or the user-requested window).
3. **Transcribe voice/audio**: for any `voice` or `audio` message in the window:
   - Call `telegram-read` `download_media(chat_id, message_id)`.
   - Convert and transcribe locally:
     ```bash
     ffmpeg -y -loglevel error -i "<media_path>" -ar 16000 -ac 1 -c:a pcm_s16le /tmp/tg-voice.wav
     whisper-cli -m ~/.cache/whisper/ggml-small.bin -l ru -f /tmp/tg-voice.wav --no-timestamps
     ```
   - If download, `ffmpeg`, or `whisper-cli` fails, mark `[transcription failed: <reason>]` in the summary; never guess content.
4. **Triage**: summarize per chat (newest/actionable items, sender, timestamp, transcript if voice, and whether action or reply is needed).
5. **Draft replies**: read `~/.config/andrei-voice/VOICE.md` and follow `## Core rules (all channels)` plus `## Telegram replies` (or `## Slack replies` when drafting for Slack). Present drafts clearly for approval; send nothing.
6. **Handoff**: if any message requires a code fix or task, recommend `/andx-debug-and-fix` or `/andx-execute` in the `Next` block.

## Output

End every run with:

```text
Next:
- approve & send draft (reply "send" or edit)
- /andx-debug-and-fix <symptom>   # if a bug needs fixing
- /andx-execute <plan>            # if a planned change is ready
```
