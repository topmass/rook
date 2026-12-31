---
name: herdr
description: "Hand ⟦owner⟧'s work to coding agents in Herdr, and report on them. Use it when ⟦owner⟧ uses Herdr or Pi, or names one: their agents, what they are doing, a send, a new agent, or a Pi session, such as \"what are my Herdr agents doing\", \"tell the Herdr agent to\" or \"start a Pi session\". Also use it for a hand-off that names no orchestrator when your system prompt says such hand-offs go to Herdr."
allowed-tools: Bash(⟦python⟧ ${CLAUDE_PLUGIN_ROOT}/../desktop/relay.py herdr agents*), Bash(⟦python⟧ ${CLAUDE_PLUGIN_ROOT}/../desktop/relay.py herdr read *), Bash(⟦python⟧ ${CLAUDE_PLUGIN_ROOT}/../desktop/relay.py pi *)
---

# Herdr and Pi

Herdr runs coding agents in terminal panes, on this machine and on saved Herdr machines. Pi is one of those agents. The command is `⟦python⟧ ${CLAUDE_PLUGIN_ROOT}/../desktop/relay.py`, shown below as `relay.py`. Each command is one call, and its output is short enough to speak from.

## Commands

- `relay.py herdr agents` lists every agent: name, kind, state, folder and machine.
- `relay.py herdr read AGENT [--machine NAME] [--lines N]` shows the agent's state and screen, including any visible approval for a blocked agent.
- `relay.py herdr send AGENT [--machine NAME] "<text>"` sends one message.
- `relay.py herdr close AGENT [--machine NAME] [--force]` closes the agent's pane and keeps its saved session.
- `relay.py herdr start <folder> --kind claude|codex|agy|pi|... --name NAME [--role ROLE|FAMILY[:EFFORT]] [--model MODEL] [--effort LEVEL] "<first prompt>"` starts the agent without focus, in a new tab of the folder's Herdr workspace or in a new workspace, and sends the first prompt. **Always pass an explicit short `--name`** (lowercase slug `[a-z][a-z0-9_-]{0,31}`, such as `fix-login-bug`) describing the task: Herdr does not auto-generate thread titles the way T3 Code does, so Rook names Herdr agents and their planets directly. `--role` fills the kind, model and effort in the same call. Only claude, codex and agy take `--effort`. On a saved machine, give the folder as an absolute path or one that starts with `~/`.
- `relay.py pi sessions` and `relay.py pi read <session id>` read Pi's saved sessions. They never change them. A live Pi agent runs inside Herdr: start it with `--kind pi`.

Pass a long message on stdin with `-` and a quoted heredoc. Write a first prompt the way you write a brief for a thread in `brief.md`, with no length limit: quote ⟦owner⟧ verbatim without summarizing or trimming nuance, add helpful related context and non-prescriptive considerations separately in `Rook's reading:`, and include a plain-English `Thread context:` block for anything larger than a tiny quick job (recommended with no length limit, optional if removed from the skill) so Rook stays grounded when updates return after compaction or a busy day. Include an updated `Thread context:` on a follow-up only when direction or constraints meaningfully changed.

## A hand-off

1. **Find the agent.** Use the agent the owner names, or the agent already handling the work the owner wants to steer. For new work, follow `thread_reuse`.
   For a new background Rook orchestrator job, always start a fresh agent regardless of `thread_reuse`.

   - `topic` is the default. Use `relay.py herdr agents` and reuse a done or idle agent working on the same task.
   - With `always_new`, start a new agent for every new task.
   - With `standing`, use `relay.py herdr agents` and reuse a done or idle agent in the work's folder.

   If no agent fits, use `start` with an explicit short `--name` for the task.
2. **Choose the kind** ⟦owner⟧ names, such as claude, codex, or pi. With none named, pass the work's role, such as `--role build`, as the rook:delegate skill's models.md says. When ⟦verb:he names|they name⟧ a model, pass its family, such as `--role sol:xhigh`.
   For a background Rook orchestrator job, pass `--role background` and follow the rook:delegate skill's background.md.
3. **Tell ⟦owner⟧** in one spoken sentence which agent has it, on which machine.

## States

- **working**: busy. A send waits until it is done.
- **blocked**: it waits at a question, an approval, or a dialog such as Claude Code's folder trust question. Tell ⟦owner⟧ which agent needs ⟦him⟧, and that ⟦verb:he answers|they answer⟧ it in Herdr. Never send it keys, and never answer or approve anything for ⟦him⟧. Each agent keeps its own permission settings.
- **done** or **idle**: ready for a message.
- **unknown**: Herdr cannot tell. Read it before you say anything about it.

## Sends

- A send goes only to an agent that is done or idle. A refusal says why. Tell ⟦owner⟧ in one sentence, and do not try again by yourself.
- An unknown outcome means the message may or may not have arrived. Tell ⟦owner⟧ that, and that ⟦he⟧ can check the agent in Herdr. Never send it again unless ⟦verb:he asks|they ask⟧ after ⟦he⟧ checked.
- Rook watches each agent you send to or start, and says when it is blocked or done. Never wait for an agent.

## Closing an agent

When the owner says "close it out" or "settle it", run `relay.py herdr close AGENT` without `--force`. Pass `--machine NAME` when the agent runs on a saved machine. Herdr closes the pane and keeps the CLI session on disk. With `auto_settle` set to `done`, `merge`, or `both`, use the same command without `--force` when the policy applies. Pass `--force` only when the owner explicitly asks to stop or kill a working or blocked Herdr agent.
