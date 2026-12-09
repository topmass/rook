# Watcher plan: a turn end is not a finish

Status: **parked on 2026-12-09 by the owner's decision.** Nothing in this plan is built, and nothing is to be built from it until the owner asks. No code changed.

Why it is parked: updates to Rook stay as they are, Rook can already answer PASS, and the token cost was small. The redesign is not needed now. The plan below stays as a reference. It was written 2026-12-09 and revised once the same day after the owner's two decisions (section 11).

## Parked note: bugs worth fixing later

These are plain bugs. Each one stands alone and needs no redesign, no hook and no new setting.

1. **Early Done.** The watcher marks a work entry Done when a run ends, even while T3 reports that the thread still waits on its subagents or on pending checks. Seen 8 times on 2026-12-08.
2. **Wrong word.** The same message tells Rook the work is "finished" and that the work list marks it finished. That is why Rook re-armed the watch by hand 20 times.
3. **Duplicate question.** One pending question is announced again on each new run, because the watcher's mark holds the run id and not only the request id. Seen twice.
4. **Phantom send.** `relay.py watch` on a thread that is already watched adds one send to its count. A repeat should change nothing.
5. **Silent true finish.** Once the send count reaches zero, a later run with a user message is never told. T3's own wake runs carry a user message, so the real end of an orchestrator's work can be silent.
6. **Pending checks are invisible.** The watcher ignores every monitor, including a watched pull request that T3 marks as awaited.
7. **False guide sentence.** The delegate guide says a thread that waits only on its own subagents is not reported. The code reports it.

Sections 2 and 5 hold the evidence and the fix for each.

This plan fixes two faults in how Rook hears from the workers it starts:

- Rook's work list marks orchestrator work Done while its subagents or its checks still run.
- Rook is told "finished" for a turn end that is not a finish, so it re-arms the watch by hand to hear the real end.

The plan covers the three supported setups:

1. Rook with T3 Code, on Linux and on macOS.
2. A regular agent (Claude Code, Codex, Antigravity) in a Herdr pane.
3. Pi in a Herdr pane.

It is checked against Anthropic's article "Unhobbling agent harnesses" (2026-12-08), Anthropic's harness-audit guide, and the owner's private build checklist. Section 9 holds that check.

## 1. Terms

- **Worker**: an agent that Rook started or sent work to. It runs in a T3 thread or a Herdr pane.
- **Orchestrator**: a worker that starts its own subagents.
- **Turn end**: the worker stops writing and hands control back.
- **Held work**: work that the worker's own harness says is still open after a turn end. Examples are a running subagent, a background task and a pull request whose checks are pending.
- **Update**: a turn end with held work. The worker is not finished.
- **True finish**: a turn end with no held work.
- **Wake**: a turn of Rook's main agent that the watcher starts.
- **Reporter**: a small hook or extension that Rook ships. It forwards the harness's own turn-end facts to Rook. It puts nothing into the worker's context.

## 2. What went wrong on 2026-12-08

The nightly reflection counted 24 wakes that ended in PASS, 20 hand re-arms of a watch, and 8 work entries marked Done too early. The research traced every case in the turn log, the call journal, the work list and T3's own state.

Two orchestrator threads produced all of it. Thread A ran Codex on a second machine. Thread B ran Antigravity on the desktop. Both used T3's delegated tasks and T3's pull request watch.

| Cause | What happened | PASS wakes | Early Done |
|---|---|---|---|
| G1 | A run that Rook started ended while delegated children still ran. The watcher told it as "finished" and marked the entry Done. | 5 (2 more were spoken) | 7 |
| G2 | T3 woke the orchestrator for a child's message or a child's completion. That short run ended while other children still ran. The watcher told each one as "finished". | 12 | 0 |
| G3 | A run ended while a watched pull request still had checks pending. | 5 | 1 |
| G4 | One pending question was announced again on each new run, because the watcher's mark holds the run id. | 2 | 0 |
| G5 | Each hand re-arm added one phantom send, so the next T3 wake was announced again. | 20 calls | 0 |

Cost of the 24 PASS wakes: 324.6 seconds of Rook's time, 21 tool calls, and about 6.0 million cache-read tokens.

### What the owner decided about these wakes

The wakes themselves are not the fault. The owner's view, set on 2026-12-09:

- Six million cached tokens over a full day is cheap.
- The wakes keep Rook's prompt cache warm while the owner works.
- A wake lets Rook read the worker's words, so Rook catches a question or a warning that the worker wrote as plain text.

So updates stay on by default. The faults to fix are the wrong word "finished", the early Done mark, and the hand re-arm. A PASS wake with a re-arm took 12 to 20 seconds. A PASS wake with no call took 5.5 to 9.6 seconds.

### Why the watcher behaved this way

- The watcher reports "Rook's run ended" once as a finish, even when the thread only waits on its children. The code does this on purpose, and a self-check asserts it.
- The watcher ignores every background task of kind `monitor`. A watched pull request is a monitor, so the watcher never sees pending checks.
- The watcher assumes that a run T3 starts by itself carries no user message. In real T3, a child's message, a completion notice and a pull request update all arrive as user messages. So the watcher cannot tell T3's own wake runs from a new request.
- The watcher counts sends. When the count reaches zero, later runs with a user message are silent. That is why the true finish would have been silent without a re-arm.

### Why Rook re-armed by hand

No instruction asked Rook to re-arm. Rook did it because three things disagreed:

- The watcher's message said the work was finished, and added "Rook's work list marks this work of that thread finished".
- The worker's own last words said it was still at work.
- The delegate skill says the watcher stops watching once every run is reported.

Rook concluded that it would miss the real end, and ran `relay.py watch` again. Each re-arm added a send, and the loop kept itself alive. All 20 re-arms happened while Rook ran on Antigravity. Whether Rook on Claude Code does the same is not yet known (probe P8).

The guide text is also wrong in one place. It says "A thread that waits only on its own subagents is not reported." The code reports it.

## 3. The design in one page

**Rule 1. A turn end is not a finish.** The watcher calls a turn end a finish only when the worker's own harness says no held work remains. Every other turn end is an update.

**Rule 2. The harness's own state sets the label.** T3 already computes "this thread waits on background work". Claude Code and Antigravity state it in their `Stop` hook input. Rook reads those facts. Rook does not count sends or guess from message roles.

**Rule 3. Code sets the label and the Done mark. Rook judges the news.** Code knows for sure whether work is held, so code labels the turn end and keeps the work list right. Code does not know whether the worker's words matter to the owner, so that goes to Rook. This follows the standing rule that Rook is the judgment layer.

**Rule 4. By default, every turn end reaches Rook.**

- An update says: this turn ended, the worker is not finished, and it still waits on these things. It carries the worker's last words. Rook tells the owner only when the words ask him something or hold news he wants. Otherwise Rook answers PASS.
- A true finish says: the worker is finished and nothing is still running. Rook tells the owner what was done and what he has to decide.

**Rule 5. Quiet mode is an opt-in setting.** A user who does not want updates turns quiet mode on. Then an update does not wake Rook. Section 8 states exactly what quiet mode can and cannot hear.

**Rule 6. These always wake Rook, in both modes:**

- A question or a permission request that the worker raises through its harness.
- A failed, interrupted or cancelled run.
- A report that the worker sends on purpose with `relay.py tell`.
- A true finish.
- Held work that has not moved for 40 minutes (the existing quiet mark). This is the backstop for a stuck child, which produces no turn end at all.

**Rule 7. A second sighting of the same pending question never wakes Rook.** It is a duplicate, not an update.

**Rule 8. The watch keeps itself alive.** A watch stays alive while its work is open. Rook never has to re-arm it. `relay.py watch` on a thread that is already watched changes nothing.

**Rule 9. The work list cannot say Done early.** An entry moves to Done only on a true finish. Until then it reads as running or as waiting on its subagents or checks.

**Rule 10. Workers follow no new script.** This plan asks no worker to write a fixed phrase, a marker or a status block for Rook's parser. Workers use what they already have: the harness's question tool for a decision, and `relay.py tell` for a report they want heard.

**Rule 11. No keyword decides anything.** The plan adds no keyword or regex gate. It removes the one in the milestone code. It adds and changes no token, character or context limit.

## 4. Where each fact comes from

| Setup | Fact used for "held work" | How Rook gets it | Hook needed? |
|---|---|---|---|
| T3, Linux and macOS | Thread `status` is `waiting` and `pendingBackgroundTasks` holds a task that T3 itself counts as holding completion | `t3 thread show --json`, which the watcher already calls | No |
| Claude Code in Herdr | `Stop` hook input: `background_tasks[]` and `session_crons[]` | Reporter: one `Stop` hook | Yes, one |
| Antigravity in Herdr | `Stop` hook input: `fullyIdle` | Reporter: one `Stop` hook | Yes, one |
| Codex in Herdr | `SubagentStart` and `SubagentStop` hook inputs give the open set of children | Reporter: three hooks | Yes, three |
| Pi in Herdr | `agent_settled`, plus the event-bus events that subagent packages emit | Reporter: one observer extension | Yes, one |

The turn end itself needs no hook on any setup. T3 reports a finished run. Herdr reports that a pane's agent went idle or done. The reporter only adds the held-work fact, which sets the label.

## 5. Setup 1: Rook with T3 Code (Linux and macOS)

This setup caused every case on 2026-12-08. It needs no hook, because T3 already knows the answer.

### 5.1 What T3 states natively

`t3 thread show --json` returns these fields. The watcher already fetches them on every poll.

- `status: "waiting"` with no active run. T3 sets this when background work holds the thread's completion.
- `pendingBackgroundTasks[]`, each with `kind`, `taskId`, and sometimes `childThreadId` and `awaited`.
  - `kind: "subagent"` is a delegated child that still runs.
  - `kind: "background_task"` is a background task that holds completion.
  - `kind: "monitor"` with `awaited: true` and a `taskId` that starts with `pull-request-watch:` is a watched pull request with pending checks.
  - `kind: "command"` does not hold completion.
- `pendingRequestCount` for questions and approvals.

T3's own rule for "this thread is not done" is: a run is active or queued, or a request is pending, or any task is awaited, or any task is a subagent or a background task. Rook will use the same rule. Rook will not invent a second one.

Subagents that run inside one agent turn (Claude's Agent tool in the foreground, Codex `spawn_agent` with a wait) are not a problem. The turn stays `running` in T3 until they finish. The evidence shows one run that held two such subagents for 87 minutes with no early report.

### 5.2 Changes that apply in both modes

**T1. Label each turn end by T3's rule.**
When a run ends and T3's rule says the thread still waits on held work, the turn end is an update. It is never called a finish. The watcher records the worker's last words and what the thread waits on. Today's "tell it once as finished" branch and its self-check are replaced.

**T2. Count an awaited monitor as held work.**
The watcher stops ignoring every monitor. A monitor with `awaited: true` holds the thread, as T3 says. A monitor that is not awaited stays ignored, because a pull request watch can last for days.

**T3. Tell the true finish once.**
When T3's rule says nothing is held, the watcher tells the finish, with the worker's last words as today.

**T4. Follow the work, not a count of sends.**
A piece of work is Rook's send plus every run that T3 starts because of it: a child's message, a completion notice, a pull request update, an answer to a question. T3 records what started each run. The watcher reads that record and does not guess from message roles. A run that the owner types himself stays outside the work, as today. The watch ends when the work has a true finish that was told, plus the existing 30 minutes of quiet. Probe P4 confirms where the record is readable.

**T5. Mark a question by its request id.**
The mark for "an answer is needed" uses T3's request id without the run id. The same question on a new run is not announced again. This removes G4.

**T6. Make `relay.py watch` safe to repeat.**
A watch command for a thread that is already watched changes nothing. It adds no phantom send.

**T7. Make the words true.**
Three texts change so that Rook is never told something the code does not do:

- An update says "not finished" and names what the worker waits on. It ends with a plain statement that the watch continues by itself. The line "Rook's work list marks this work finished" appears only on a true finish.
- The delegate skill says the watch lasts until the work is finished, and that Rook never re-arms it.
- The guide's sentence about a thread that waits on its subagents is rewritten to describe updates and quiet mode.

T4, T6 and T7 together remove the reason for the re-arms and their effect.

**T8. Keep the work entry honest.**
The watcher moves an entry to Done only on a true finish. On an update the entry reads "waits on 3 subagents" or "waits on checks". An entry that the watcher marked Done reopens when its thread runs again inside the same work. This matters for threads on other machines, which cannot update their own entry.

**T9. Backstop for stalled held work.**
The watcher already marks a busy thread as quiet after 40 minutes with no new item. The same mark applies to held work. Rook is woken once with the facts: what the thread waits on and for how long.

**T10. Remove the keyword from the milestone code.**
The milestone code selects messages by the literal text "for rook:". The owner decided to drop that. The update of Rule 4 replaces it: the native fact "a turn ended while work is held" is the milestone. The `thread_milestones` setting is retired, because updates are now the default (decision D9 names the new setting).

### 5.3 Quiet mode on T3

**T11. One setting turns updates off.**
With quiet mode on, an update does not wake Rook. The watcher still records it, and the work entry still shows what the worker waits on. Everything in Rule 6 still wakes Rook. The default is updates on.

### 5.4 Cases that no harness can know

- A turn that ends with "I will check later" while nothing runs. T3 reports a true finish, and Rook reads the worker's words. Rook may then watch the thread again with `relay.py watch`, which is what that command is for.
- A background command that T3 does not count as holding. The watcher follows T3 and reports the finish.

### 5.5 macOS

The watcher code path is the same on macOS. It uses the `t3` command and the standard library only. Two things are unverified: where T3 keeps its home folder on macOS, and where the `t3` command lives there (probe P7).

## 6. Setup 2: a regular agent in a Herdr pane

### 6.1 What works with no hook at all

Herdr reports when a pane's agent goes idle, done or blocked. That is the turn end. With updates on, every turn end reaches Rook with the worker's last words, so Rook hears a plain-text question on this setup too. No hook is needed for that.

What Herdr cannot say is whether work is held. Herdr 0.9.5 has no field for subagents or background tasks. Its own documentation says that some agents "count as idle once they return to their prompt, even if background tasks are still running". So with no reporter, Rook's message says plainly that no background facts are available, and Rook judges from the worker's words whether this is a finish.

### 6.2 What the reporter adds, and how small it stays

The reporter adds the held-work fact. With it, Rook's message carries the right label, the work list is right, and quiet mode becomes possible.

The fact cannot travel through Herdr, because Herdr ignores a lifecycle report that an outside program sends for a live Claude pane. The other ways to get the fact are worse:

- Reading the agent's session file: the format is undocumented, changes between versions, and is written with a delay.
- Reading the screen: this is screen scraping, which the build rules forbid as a first choice.

So a minimal hook is the only reliable way to get this one fact. The reporter stays minimal by these rules:

- It is one command. It forwards the harness's own hook input to `relay.py worker report`, with the pane id from the `HERDR_PANE_ID` variable that Herdr sets in every pane.
- It returns no decision. It never blocks, continues or changes a turn.
- It adds nothing to the worker's context. The worker cannot see it and follows no instruction because of it.
- It forwards the input whole. It cuts and shortens nothing.
- Rook loads it by launch flag for workers that Rook starts. It does not edit the user's agent settings.
- The poll of Herdr's status stays the source of truth for "is the pane alive and idle".

This reporter is the same one as step 3b of the parity plan. This plan defines its first job.

### 6.3 Claude Code

**What outlives a turn end:** background subagents, background shells, monitors, workflows, teammates, scheduled wakeups and crons. Each of them starts a new turn by itself when it ends or fires.

**The fact:** Claude Code's `Stop` hook input carries `background_tasks[]` and `session_crons[]`. Its documentation says they "let hooks distinguish 'session is done' from 'session is paused waiting for background work to wake it back up'".

**The label:**

- Both lists empty: a true finish.
- A list holds a subagent, a workflow, a teammate, a monitor or a cron: an update. The message names them.
- A list holds only shells: uncertain. A shell may be a check that ends, or a dev server that never ends. The message gives Rook the list and says so. This case wakes Rook in quiet mode too.

One `Stop` hook covers all of it. `StopFailure` may be added so that an API error reaches Rook as a failure.

### 6.4 Antigravity

**The fact:** Antigravity's `Stop` hook input has a required `fullyIdle` boolean. Its documentation defines it as true when "all background commands or asynchronous tasks have completed".

**The label:** `fullyIdle` false is an update. `fullyIdle` true is a true finish. One `Stop` hook covers it.

Whether `fullyIdle` also counts a pending timer or a running subagent needs a live test (probe P12). Until then a pending timer is uncertain and wakes Rook in both modes.

### 6.5 Codex

**What is different:** Codex's `Stop` hook input has no list of background work. Codex also behaves differently. When a child finishes after the parent's turn ended, Codex queues the result and does not start a parent turn. The parent sees the result only at its next turn.

**The fact:** the `SubagentStart` and `SubagentStop` hooks give Rook the open set of children.

**The label:**

- Parent turn ends and the open set is empty: a true finish.
- Parent turn ends and children are open: an update that names how many.
- The last child stops and the parent has not run again: Rook is woken in both modes. The message says that the children are finished and that Codex does not run the parent again by itself. Rook judges what to do. Decision D5 asks whether Rook may send the parent a nudge.

Codex hooks need a one-time trust step from the user. The setup flow of the parity plan must cover it. Background terminals in Codex leave no hook fact, so they are uncertain.

## 7. Setup 3: Pi in a Herdr pane

### 7.1 What works with no extension

Herdr's own Pi integration reports working and idle. So the turn end reaches Rook as in section 6.1, and with updates on, Rook reads the worker's words.

### 7.2 What Pi knows about held work

Pi's core has no background-work concept. Its `agent_settled` event means "Pi will not continue running automatically", and that covers only core retries, compaction and queued messages. Subagents and background work come from extension packages, and each package does it its own way.

There is no Pi-wide convention. Two partial ones exist:

- The event `herdr:busy` with `{active, label}`. The largest subagent package emits it, and so do some others.
- The events `subagents:started`, `subagents:completed` and `subagents:failed`, with workflow events, from the second-largest package.

All of these packages start a new parent turn when background work ends.

### 7.3 The reporter for Pi

Pi has no hook that carries the fact, so a small observer extension is the only reliable way. It is loaded with Pi's `-e` flag for workers that Rook starts.

- On `agent_settled` it sends the session id, the pane id, and the open set: the `herdr:busy` sources that are active, and the open subagent and workflow ids.
- It sends again when that set changes.
- It only listens. It registers no tool, sends no message into the session and changes no turn.

**The label:**

- Settled with an empty open set: a true finish.
- Settled with an open set: an update.
- A package that emits neither kind of event is invisible. Its turn ends are labelled as in section 6.1: no background facts available.

Herdr's own Pi integration does not listen to `herdr:busy`. An upstream discussion asks for that. If Herdr adds it, Rook can read the fact from Herdr and drop its own listener for that event.

## 8. Plain-text questions and updates, mode by mode

This section answers one question: a worker writes a question or a short update as plain text and ends its turn. It does not use the harness's question tool. How does the owner hear it?

### 8.1 Updates on (the default)

Every turn end reaches Rook with the worker's last words, on every setup. Rook reads them and tells the owner when they ask him something. This needs no hook and no question tool, so it works the same in T3, in a Herdr pane and in Pi.

| Setup | What Rook gets at a turn end |
|---|---|
| T3 | The label from T3 (update or finish), what the thread waits on, the last words |
| Herdr agent with a reporter | The label from the agent's own hook facts, what it waits on, the last words |
| Herdr agent with no reporter | "No background facts available", the last words. Rook judges whether it is a finish. |
| Pi with a known subagent package | As a Herdr agent with a reporter |
| Pi with an unknown package or no extension | As a Herdr agent with no reporter |

The default is therefore the mode that supports every setup cleanly. The reporter improves the label and the work list. It is not needed to hear a question.

### 8.2 Quiet mode (opt-in)

Quiet mode holds an update back only when the harness states for sure that work is held and that the worker will run again. Where that fact is missing, quiet mode has nothing to hold on, and the turn end reaches Rook as in 8.1.

| Setup | An update in quiet mode |
|---|---|
| T3 | Silent. T3 states held work natively. |
| Herdr agent with a reporter | Silent when the hook facts state held work that wakes the worker. Delivered when the facts are uncertain (shells only, a timer, Codex children done). |
| Herdr agent with no reporter | Delivered. Nothing states held work. |
| Pi with a known subagent package | Silent when the open set is not empty |
| Pi with an unknown package or no extension | Delivered |

In quiet mode the owner still hears a question at once when the worker asks it through a channel the harness shows:

- T3's question or approval card.
- A Herdr pane whose agent is blocked on a prompt. Herdr reports "blocked". Herdr does not carry the question text, so Rook reads it from the pane's last output, or from the reporter where the agent's hook carries it (step 4a of the parity plan).
- `relay.py tell` from a worker on the same machine.

A plain-text question during held work is the one thing quiet mode hears late. The words are not lost: they are on the work entry, they arrive with the true finish, and the 40 minute backstop wakes Rook if the worker then stalls. The setting's description must state this cost in one sentence, so that a user who turns quiet mode on knows it.

Quiet mode never holds back a turn end with no held work. So a worker that asks in plain text and then simply stops is always heard, in both modes.

## 9. One path for all setups

The watcher holds one record per worker, whatever the setup:

- State: at work, held, needs an answer, failed, finished.
- What it waits on, in the harness's own words, or "unknown" when no fact exists.
- The worker's last words.
- When the state last changed.

One builder writes the message that wakes Rook from this record. T3 fills the record from `t3 thread show`. Herdr workers fill it from Herdr's status and the reporter. This is steps 3b and 3c of the parity plan, and this plan gives them their first content. The parity check of step 3d then compares the same scenario on each setup.

## 10. Check against Anthropic's guidance and the owner's checklist

### 10.1 The article's nine anti-patterns

| Anti-pattern | Does the plan add it? | Note |
|---|---|---|
| Verification rituals | No | No worker is asked to re-check or confirm its work for Rook. |
| Redundant review steps | See the note below | Rook still reads each turn end by default. |
| Reasoning scaffolds | No | Nothing is added to any worker's or Rook's reasoning. |
| Fixed process guidance | No, and one is removed | Rook's re-arm habit was a process step that grew from wrong texts. The texts now state the facts. |
| Narrow tools | No | No new tool. `relay.py watch` stays one general command and becomes safe to repeat. The reporter is not a tool that a model calls. |
| Mis-calibrated subagents | No | The plan does not tell any worker when to delegate. It only observes. |
| Undersized token budgets | No | No budget, cap or cut is added or changed. The reporter forwards the hook input whole. |
| No sense of time | Improved | A message about stalled held work states how long the wait has lasted. |
| Boosters (IMPORTANT, MUST) | No | The changed texts use plain statements. |

**Note on review steps.** The article warns against a reviewer on every tool call. Rook's look at a turn end is not that. A turn end is the worker handing control back, and Rook's look is the only way to catch a plain-text question on every setup. It existed before this plan. The owner weighed its cost on 2026-12-09 and kept it as the default, and quiet mode exists for users who judge differently. The plan makes each look cheaper, because the message is true and needs no tool call.

The article says what should stay: boundaries, hard limits as backstops, rules that say when and why, final checks against completion criteria, and a way to report problems. The plan keeps or adds each one:

- Backstop: the 40 minute mark for held work.
- Completion criterion: the harness's own settled rule.
- A way to report: the question tool and `relay.py tell`, both already in place.

The article does not discuss hooks. A hook that only observes is not scaffolding around the model, because the model never sees it.

### 10.2 Anthropic's harness-audit guide

The guide names three patterns that match the faults found here. The plan removes all three.

| Guide pattern | Where Rook had it | Fix in this plan |
|---|---|---|
| A tool description promises a completion notice that the harness does not send, so the model trusts or polls | The skill promised "results come back by themselves", but the true finish would have been silent | T4, T6 and T7 |
| What the model is told differs from what the harness does | "Finished" for a waiting thread, and the false guide sentence | T1 and T7 |
| A step that is not safe to repeat | A repeated `relay.py watch` added a phantom send | T6 |

The guide also lists what must not be removed. "A completion path for long-running work" is on that list. The watcher is that path, so the plan repairs it and does not replace it with polling by Rook.

### 10.3 The owner's build checklist

| Checklist entry | How the plan meets it |
|---|---|
| Prefer native harness signals and minimal hooks over scripted prompt rituals | T3 needs no hook. Each Herdr agent gets the smallest hook that carries the harness's own fact. |
| No pseudo-programmed handoff choreography forced on workers | Rule 10. The plan adds no marker, phrase or status block. See D10 for one that exists today. |
| No per-tool-call reviewers or forced verification | None added. |
| No forced subagent delegation | The plan does not touch how workers delegate. |
| No prompt boosters or bloated instructions | T7 makes three texts true. |
| No artificial token or character caps | None added or changed. |
| Prefer passive state inspection over waking Rook on intermediate turns | Quiet mode does this. The default does not, by the owner's decision of 2026-12-09. The checklist entry should be reworded to match. |
| Never force users to give up real progress updates | Updates are the default. |
| Preserve decisions, errors, intentional relays and true completion | Rule 6. |

### 10.4 Standing project rules

- No keyword or regex gate is added. T10 removes one.
- No token allowance, character limit, handoff cap or context cut is added or changed. D10 holds one related proposal for the owner and builds nothing.
- No permission gate is added.
- T3's and Herdr's own state and the agents' own hooks come first. Nothing reads a screen.
- Rook stays the judge of everything code cannot know for sure.

## 11. Decisions for the owner

### Decided on 2026-12-09

- **D1. Updates stay on by default.** Every turn end reaches Rook with PASS allowed. Silent holding is an opt-in setting. Reasons: the token cost is small, the wakes keep Rook's cache warm, and Rook catches plain-text questions.
- **D2. The milestone code stops selecting messages by "for rook:".** The native turn-end fact replaces it (T10).

### Open

- **D3. Use the existing 40 minutes as the backstop for stalled held work?** Recommended: yes, with no new setting.
- **D4. Load the reporter only by launch flag for workers that Rook starts?** Recommended: yes at first. Installing hooks into a user's own agent settings is a separate, later choice for the setup flow.
- **D5. Codex: when all children are done and the parent sleeps, may Rook nudge the parent?** Recommended: Rook is told the facts and decides. A nudge is an ordinary send.
- **D6. Pi: support the two largest subagent packages by their event names?** Recommended: yes. Other packages get the "no background facts" label.
- **D7. Build order: T3 first, then the reporter with the parity plan?** Recommended: yes. T3 caused every case, needs no hook, and is the owner's daily setup.
- **D8. Support the upstream Herdr discussion that asks for a background-work state?** Optional. If Herdr ships it, parts of the reporter can go.
- **D9. Name of the setting.** Recommended: one setting, `worker_updates`, with the values `on` (default) and `quiet`. It covers T3 threads and Herdr panes. `thread_milestones` is retired; it is off by default and described as a debug mode today.
- **D10. The "For Rook:" section in worker briefs. Held for the owner, nothing is built.** Two more places use the phrase. The brief for a worker on another machine asks it to end its message with a section that starts with "For Rook:". The function that picks the worker's last words takes that section when it exists, and otherwise the end of the message, under an existing character cap. This is not a gate: it falls back when the phrase is missing. But it is a fixed reply format, which the article and the checklist advise against. Removing it changes which text falls under the existing cap, and that is a handoff-size question that needs the owner's explicit approval. The logical case for removal: a worker's closing message already ends with its result or its question, so the end of the message serves without a marker, and workers that never saw the brief are treated the same as those that did. The case against: the section lets a worker place its summary on purpose, apart from a long technical message. This plan leaves both places as they are.

## 12. Probes before building

Each probe is a short live test in a scratch setup. None touches the owner's real threads or state.

| Probe | Question | Blocks |
|---|---|---|
| P1 | Does `t3 thread show` list each live delegated child between T3's wake runs? | T1 |
| P2 | Does a watched pull request with pending checks show `awaited: true`, and when does it flip? | T2 |
| P3 | Does a background Claude subagent inside a T3 thread appear in `pendingBackgroundTasks`? | T1 |
| P4 | Where is "what started this run" readable: the CLI, the MCP read, or T3's state file? | T4 |
| P5 | Does a Codex question stay pending across later runs after an interrupt? | T5 |
| P6 | Why did one watch record a run number that was off by one? | T4 |
| P7 | Where are T3's home folder and the `t3` command on macOS? | 5.5 |
| P8 | Does Rook on Claude Code also re-arm watches? The log of 2026-12-07 can answer. | T7 |
| P9 | Claude Code: does `Stop` fire for a turn that a background completion started? | 6.3 |
| P10 | Claude Code: can a `Stop` hook be loaded by launch flag with no edit to user settings? | 6.2 |
| P11 | Codex: does a child that finishes later really not wake the parent in the terminal? | 6.5 |
| P12 | Antigravity: does `fullyIdle` count timers and subagents, and can the hooks file load per workspace? | 6.4 |
| P13 | Pi: in what order do the package events and `agent_settled` arrive, also after a reload? | 7.3 |

## 13. Build order

**Phase 1. T3 (T1 to T11).** This phase fixes every early Done mark and every re-arm from 2026-12-08, and adds the quiet setting. It changes the watcher's state machine, so it gets an Every State model before the build and a Neon review at the end. Two existing self-checks assert the old behaviour and are rewritten to assert the new one. The report must name them.

**Phase 2. Reporter for Claude Code and Antigravity.** One `Stop` hook each, the `relay.py worker report` command, and the shared worker record of section 9.

**Phase 3. Reporter for Codex.** Three hooks and the trust step in setup.

**Phase 4. Observer extension for Pi.**

**Phase 5. macOS check.** Run the Phase 1 scenarios on a Mac after P7.

Phases 2 to 4 are steps 3b and 3c of the parity plan. They should be built there, with this plan as their specification for turn ends.

## 14. Checks

All checks for a change stay under the 120 second cap and run under `scripts/capped`.

- Named self-checks in the watcher for each rule: an update is never called a finish, a true finish is told once, an awaited monitor holds, a repeated question is silent, a repeated watch command changes nothing, Done only on a true finish, stalled held work wakes once, quiet mode holds only a stated update.
- One recorded scenario per cause G1 to G5, replayed against the watcher with scratch state, once in each mode.
- The reporter is checked with saved hook inputs. No live agent is needed for the check.

## 15. How we know it worked

The nightly reflection already counts the three numbers. The baseline is 24 PASS wakes, 20 re-arms and 8 early Done entries on 2026-12-08.

The targets on an equally busy day, with updates on:

- Zero early Done entries.
- Zero hand re-arms.
- Zero repeats of one pending question.
- PASS wakes may remain. Each one should make no tool call, so it should take under 10 seconds.

With quiet mode on, PASS wakes should come only from the uncertain cases of section 8.2.

Each phase is measured alone, on the owner's live setup, before the next one starts.

## 16. Sources

- Anthropic, "Unhobbling agent harnesses", 2026-12-08: https://claude.dev/blog/unhobbling-agent-harnesses/
- Anthropic, harness-audit guide in the claude-api skill.
- Claude Code documentation: hooks, sub-agents, tools reference, scheduled tasks.
- Codex documentation: hooks, subagents; Codex source at tag `rust-v0.174.0`.
- Antigravity documentation: hooks.
- Herdr 0.9.5 documentation and its open issues and discussions on background work.
- Pi 1.8.0 extension documentation and the documentation of its two largest subagent packages.
- T3 Code's packaged server source and its `thread show` output.
- `docs/plans/parity-plan.md` in this repository.
