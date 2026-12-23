---------------------------- MODULE StallBackup ----------------------------
(* Mid-session 90-second first-output stall watchdog and opt-in backup handover
   (Companion.silent_too_long, Companion.agent_stalled, Companion.read_agent and
   Companion.fall_back in desktop/rook.py).

   Checks five invariants across every reachable state:
     NoSwitchWithoutBackup     when no user backup is listed in agent_fallbacks,
                               a mid-session stall never switches agents.
     NoCutAfterRealOutput      once real turn activity arrives (activity_heard > handed
                               or turn output clears silent_turns), the 90-second
                               first-output timer never fires.
     AtMostOnceHandover        a stalled request is retried or handed over at most once
                               (redone stops loops even if the backup also stalls).
     BackupAlwaysGetsNote      whenever a mid-session stall switches to a backup and
                               hands over the request, the backup receives STALL_BACKUP_NOTE
                               and Rook speaks the switching notice.
     HousekeepingDoesNotClear  housekeeping frames advance heard only, never activity_heard,
                               so they never disarm a silent turn's timeout.
   Run: npx everystate docs/formal/StallBackup.tla (reads StallBackup.cfg). *)
EXTENDS Naturals

Agents == {"primary", "backup"}
TurnStates == {"idle", "silent", "active", "done"}

VARIABLES
    hasBackup,      \* Whether the owner listed a backup in agent_fallbacks.
    marksToolsFirst,\* Whether primary marks tools before running them.
    agent,          \* Current main agent: "primary" or "backup".
    turnState,      \* "idle", "silent" (handed, no real output yet), "active" (real output seen), "done".
    heard,          \* Monotonic count of any frame (including housekeeping), used by setup_deadline.
    activityHeard,  \* Monotonic count of real turn activity only (text, thought, tool call, card).
    handedAt,       \* Value of activityHeard when the current silent turn was handed.
    redone,         \* Whether the current request was already retried or handed over once.
    handovers,      \* Total retries/handovers for this request.
    switched,       \* Whether a mid-session backup switch happened.
    noteAttached,   \* Whether the backup handover carried STALL_BACKUP_NOTE.
    noticeKind,     \* "none", "plain", "retry", or "switch".
    triedPrimary    \* Whether primary has been added to tried_agents.

vars == <<hasBackup, marksToolsFirst, agent, turnState, heard, activityHeard, handedAt, redone, handovers,
          switched, noteAttached, noticeKind, triedPrimary>>

TypeOK ==
    /\ hasBackup \in BOOLEAN
    /\ marksToolsFirst \in BOOLEAN
    /\ agent \in Agents
    /\ turnState \in TurnStates
    /\ heard \in 0..4
    /\ activityHeard \in 0..4
    /\ handedAt \in 0..4
    /\ redone \in BOOLEAN
    /\ handovers \in 0..2
    /\ switched \in BOOLEAN
    /\ noteAttached \in BOOLEAN
    /\ noticeKind \in {"none", "plain", "retry", "switch"}
    /\ triedPrimary \in BOOLEAN

Init ==
    /\ hasBackup \in BOOLEAN
    /\ marksToolsFirst \in BOOLEAN
    /\ agent = "primary"
    /\ turnState = "idle"
    /\ heard = 0
    /\ activityHeard = 0
    /\ handedAt = 0
    /\ redone = FALSE
    /\ handovers = 0
    /\ switched = FALSE
    /\ noteAttached = FALSE
    /\ noticeKind = "none"
    /\ triedPrimary = FALSE

Submit ==
    /\ turnState = "idle"
    /\ turnState' = "silent"
    /\ handedAt' = activityHeard
    /\ UNCHANGED <<hasBackup, marksToolsFirst, agent, heard, activityHeard, redone, handovers, switched,
                   noteAttached, noticeKind, triedPrimary>>

Housekeeping ==
    /\ turnState = "silent"
    /\ heard < 4
    /\ heard' = heard + 1
    /\ UNCHANGED <<hasBackup, marksToolsFirst, agent, turnState, activityHeard, handedAt, redone, handovers,
                   switched, noteAttached, noticeKind, triedPrimary>>

RealActivity ==
    /\ turnState = "silent"
    /\ activityHeard < 4
    /\ heard < 4
    /\ heard' = heard + 1
    /\ activityHeard' = activityHeard + 1
    /\ turnState' = "active"
    /\ UNCHANGED <<hasBackup, marksToolsFirst, agent, handedAt, redone, handovers, switched,
                   noteAttached, noticeKind, triedPrimary>>

Complete ==
    /\ turnState = "active"
    /\ turnState' = "done"
    /\ UNCHANGED <<hasBackup, marksToolsFirst, agent, heard, activityHeard, handedAt, redone, handovers,
                   switched, noteAttached, noticeKind, triedPrimary>>

WatchdogStall ==
    /\ turnState = "silent"
    /\ activityHeard <= handedAt
    /\ IF hasBackup /\ agent = "primary" /\ ~triedPrimary /\ ~redone
       THEN
           /\ agent' = "backup"
           /\ triedPrimary' = TRUE
           /\ switched' = TRUE
           /\ redone' = TRUE
           /\ handovers' = handovers + 1
           /\ noteAttached' = TRUE
           /\ noticeKind' = "switch"
           /\ turnState' = "silent"
           /\ handedAt' = activityHeard
           /\ UNCHANGED <<hasBackup, marksToolsFirst, heard, activityHeard>>
       ELSE IF marksToolsFirst /\ ~redone
       THEN
           /\ redone' = TRUE
           /\ handovers' = handovers + 1
           /\ noticeKind' = "retry"
           /\ turnState' = "silent"
           /\ handedAt' = activityHeard
           /\ UNCHANGED <<hasBackup, marksToolsFirst, agent, heard, activityHeard, switched, noteAttached, triedPrimary>>
       ELSE
           /\ noticeKind' = "plain"
           /\ turnState' = "done"
           /\ UNCHANGED <<hasBackup, marksToolsFirst, agent, heard, activityHeard, handedAt, redone, handovers,
                          switched, noteAttached, triedPrimary>>

Done ==
    /\ turnState = "done"
    /\ UNCHANGED vars

Next ==
    \/ Submit
    \/ Housekeeping
    \/ RealActivity
    \/ Complete
    \/ WatchdogStall
    \/ Done

Spec == Init /\ [][Next]_vars

NoSwitchWithoutBackup ==
    ~hasBackup => (agent = "primary" /\ ~switched /\ noticeKind /= "switch")

NoCutAfterRealOutput ==
    (turnState = "active") => (activityHeard > handedAt)

AtMostOnceHandover ==
    handovers <= 1

BackupAlwaysGetsNote ==
    switched => (noteAttached /\ agent = "backup" /\ handovers = 1)

HousekeepingDoesNotClear ==
    (turnState = "silent") => (activityHeard <= handedAt)
=============================================================================
