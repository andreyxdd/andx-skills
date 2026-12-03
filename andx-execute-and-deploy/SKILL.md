---
name: andx-execute-and-deploy
description: "/andx-execute-and-deploy: andx-execute, push, then andx-deploy with health checks (no review gate). Use for \"execute and deploy\"."
disable-model-invocation: true
effort: medium
---
# Andx Execute and Deploy

Alias of `/andx-execute --deploy`: follow [/andx-execute](../andx-execute/SKILL.md) with `--deploy` on the given plan or, with no plan, on the user's prompt; it reads [/andx-deploy](../andx-deploy/SKILL.md) after landing.
