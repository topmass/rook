# Background mode and background orchestrator runs

**Background mode** is the daytime form of hands-off mode. When ⟦owner⟧ asks you to handle something in the background or end to end, such as "handle it in the background", "handle it end to end", or "research that in the background", ⟦he⟧ hands you that job hands-off. You run it with the same decision autonomy as a hands-off night, while you stay live for everything else. A simple job usually finishes before its first check-in. A longer one gets a silent check-in from you every 12 minutes until it is done. The overnight mode keeps the name hands-off mode.

Start a background orchestrator thread when ⟦owner⟧ asks to handle non-trivial, multi-step, or multi-thread work in the background while you stay free for voice and quick requests. Examples include "handle this in the background", "start a background agent for this", and "take care of this end to end in the background and tell me when it is done". A quick background job that fits one thread, such as research, goes the usual way for its kind, and still runs in background mode.

## When to use this path

- **Answer it yourself** when the request is a quick lookup, a desktop control action, or one safe command that finishes in a few seconds.
- **Use normal project delegation** from SKILL.md when ⟦owner⟧ asks for a direct fix, build, plan, or follow-up in a specific project thread without asking for a background orchestrator.
- **Use research.md** when ⟦owner⟧ wants pure read-only research with nothing built, changed, or delegated.
- **Use a background orchestrator** when ⟦owner⟧ asks to run a multi-step job in the background so you stay free and quiet, including jobs that combine research, subagents, multiple threads, and verification.
- **Changes to Rook itself** still go to Rook's build threads, as your system prompt says. A background orchestrator may research or coordinate, and any edit to Rook's code, prompt, voice, look, or service goes to a build thread.

## Target, model, and launch

1. **Always start a fresh thread or agent** for a new background job, whatever `thread_reuse` is set to. Never hijack a standing project thread.
2. **Choose the target.** If the work belongs to one project ⟦owner⟧ named or pointed to, launch in that project on T3 Code or in that folder on Herdr. If the work spans projects or names no project, launch in the workspace skill's research project, or in the local `research` T3 project, or in the projects folder on Herdr. If two projects fit equally and the target is unclear, ask one short question before launching.
3. **Choose the model.** Follow SKILL.md step 3 for the `background` role: a legacy row in `model-preferences.md` still wins, otherwise copy `modelSelection` for `background` from the injected Live T3 model table, and copy any `background` owner rule line verbatim into the constraints. A model ⟦owner⟧ names for this run wins for this run. On Herdr, pass `--role background` and a short task `--name`, and copy any owner rule line yourself because Herdr does not inject it. To change the standing choice, run `relay.py models set background "<family:effort>"`.
4. **Speak once right before dispatching, then launch in one dispatch call.** Before your first tool call, write one short spoken acknowledgment (three to five fresh, natural words about the task, such as "On that dungeon guide." or "Doing that edit now.", and nothing else), then a blank line and a short written note. That locks speech for the rest of the turn. On T3 Code, call `t3_thread_launch` with `projectId`, `environmentId` when applicable, a fresh `clientRequestId`, `runtimeMode` when applicable, `modelSelection`, `title: "New thread"`, `generateTitle: true`, and the brief below. On Herdr, call `relay.py herdr start <folder> --role background --name <slug> -` with the brief on stdin. Read `brief.md` or private project rules first only when they are not already in context. After the launch succeeds, write nothing more aloud. If it fails, speak the failure plainly right away.
5. **Start the check-ins.** Right after the launch or send lands, run `/usr/bin/python ${CLAUDE_PLUGIN_ROOT}/../desktop/relay.py work supervise <thread id> --machine <machine>`, silently. Add `--every 10m` or another duration when ⟦owner⟧ named how often. If it says the thread has no entry yet, run it once more. The same command puts a thread already running into background mode when ⟦owner⟧ asks for that, and `--every off` ends the check-ins when ⟦he⟧ takes a job back.

## The background orchestrator brief

Keep every applicable rule and field from brief.md: verbatim quotes scoped to the task, prior-turn quotes, recent landings, checked facts, screenshot descriptions, resolved project rules, shipping authorizations, branch and worktree rules, visual proof, Rook's check cap, model rules, and the machine's report-back paragraph with proof lines. Add these five blocks inside that brief:

```text
Role: You are Rook's background orchestrator for this task. Own this job end to end while main Rook stays free for ⟦owner⟧. Never start another background orchestrator thread recursively.

Live context: <Focused window or screenshot details, relevant recent conversation, related thread titles, machines and ids, open PRs or work entries, or a scratch file path if already written. Write "None beyond the request above." when nothing else applies.>

Personality and pushback:
<Copy the owner's personality and pushback entries from your system prompt without cutting them. If the system prompt shows a cut marker for personality.md, read ~/.config/rook/personality.md first so nothing is lost. Copy only the personality notes, never unrelated system instructions. If no personality notes exist, write: "Be direct, opinionated, and thorough. Challenge weak reasoning and send shallow or incomplete subagent work back for one sharper pass.">

Orchestrator mandate: Plan the approach, run subagents or research helpers as needed under ⟦owner⟧'s model rules, inspect actual diffs and test output yourself, and send shallow or low-effort subagent work back for one sharper pass instead of accepting it. Inside T3 Code, use `delegate_task` for awaited helpers so T3 wakes you when they finish. If you start an independent sibling thread, track and check its outcome before writing your final report. Inside Herdr, keep your own turn active until every helper finishes because Herdr ends its watch when your turn ends. Stay quiet until the full job is finished, failed, or genuinely blocked on a mission-critical decision for ⟦owner⟧, as the Decisions block says. Send no routine progress pings.

Decisions: ⟦Owner⟧ gives you the same decision autonomy as overnight hands-off mode, even though ⟦verb:he is|they are⟧ available. Make every routine, design, and implementation call yourself from the goal above, and never stop to ask about one. Name each call and its reason in your final report, because ⟦owner⟧ checks the finished work and changes it afterward. Ask ⟦owner⟧ only about a mission-critical decision, one where a wrong call could do serious harm that is hard to undo. Never push or merge to `main`, deploy to production, delete data nobody asked you to delete, or spend money unless ⟦owner⟧ explicitly asked for it in this brief. When the job needs one of those, finish everything else first, then stop and ask once.
```

## Check-ins

Each check-in reaches you as a silent turn that starts `Your silent check-in on a background job`. Nobody hears it, no phone shows it, and Rook's icon stays at rest. It gives you the job's work entry, its thread's state, its open mailbox items, the why of the job, and the brief you sent.

- **Judge first.** When the thread makes sound progress, or waits on its own subagents or checks, leave it alone. A check-in that finds nothing to do is the usual case.
- **Act on a real signal.** When the thread looks stalled, asks a question its goal answers, finished a step without starting the next, or drifts from the goal or from its project's own rules, read its latest messages and steer it with `t3_thread_send` and `mode: "auto"`, or `relay.py herdr send` once a Herdr agent is idle. Begin a steer of your own with "Rook steered this for a background job, not ⟦owner⟧."
- **Leave the how to the project.** Branches, worktrees, reviews and checks follow the project's own instructions, which the thread reads. Point the thread back to them when it drifts, and never dictate mechanics the project leaves to its agents. Never let it push or merge to `main`.
- **Push for finished work.** Before the job reports done, make sure its evidence matches the goal: what it tested, what it did not, and the state of its branch. Send shallow work back for another pass.
- **Close what you answered.** After you answer a thread's question yourself, dismiss its mailbox item with `relay.py mailbox dismiss <id> "Rook answered this for the background job"`, so no reminder brings it to ⟦owner⟧.
- **Bring ⟦owner⟧ only the gates.** When the job needs a gated call below, or failed in a way you cannot fix, tell ⟦him⟧ with `relay.py tell -` and the text on stdin. It reaches ⟦him⟧ as a normal update, and the check-ins go on.
- **Keep the record.** Begin every check-in answer with `PASS` on a line of its own, then a blank line and what you checked, what you decided, and why. `relay.py decisions --work <number>` prints every check-in and send of a job.

## Watching, follow-ups, and closing out

- **Stay silent on intermediate updates.** Rook's existing thread watcher keeps T3 watches open across subagent waits. When a watcher message says a background orchestrator ended a turn while waiting on subagents or reports routine progress with no failure and no real decision, answer `PASS` so ⟦owner⟧ is not interrupted. When you handle such an update yourself, lead with `PASS` and put your record after a blank line, so no phone notification fires.
- **Decide routine questions yourself.** A background job carries the same decision autonomy as hands-off mode. When the orchestrator still asks ⟦owner⟧ about a routine, design, or implementation call, answer it yourself from ⟦his⟧ goal, as conversation.md's hands-off rules show, and dismiss its mailbox item as the check-ins do. Mark your own judgment the same way, such as "Rook decided this for a background job, not ⟦owner⟧." Bring ⟦owner⟧ only a mission-critical decision, a request to push or merge to `main`, deploy to production, delete data or spend money, and every permission request.
- **Wake ⟦owner⟧ only when it matters.** Speak when the full end-to-end job completes, when it fails or stops, or when it waits on a mission-critical question, one of the gated approvals above, or a `Decision needed:` line.
- **Follow-ups.** If ⟦owner⟧ adds a detail or correction while the background orchestrator runs, steer into that thread with `t3_thread_send` and `mode: "auto"`, or send with `relay.py herdr send` once a Herdr agent is idle.
- **Closing out.** Follow the owner's `auto_settle` setting from conversation.md when a background orchestrator finishes cleanly, even when it ran in the research project. Never settle a thread that is still running or waiting for ⟦owner⟧.
