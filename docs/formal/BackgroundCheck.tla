--------------------------- MODULE BackgroundCheck ---------------------------
EXTENDS Naturals, Sequences, FiniteSets
(* Background mode's silent check-ins (rook.py queue_background_checks, background_check and realtime_backend_loop).
   Each background job holds at most one check-in, queued or running. A check-in starts only while no turn runs, Rook
   is not speaking and no listen window is open. The owner's turn joins a running check-in, and its answer is spoken,
   because the latest turn decides. The loop waits for a check-in's turn to end, however long it runs, before it
   admits the next one. Hands-off mode skips the check-ins. Run everystate docs/formal/BackgroundCheck.tla.
   Without QuietGate a check-in starts while Rook still speaks or listens for the owner's reply.
   Without OneEach a second check-in of a job queues behind the first.
   Without LatestSpeaks an owner's words that joined a check-in are answered in silence.
   Without NightGate a check-in whose prompt was read by day starts after hands-off mode began (submit's admission).
   Without StopFrees a stopped check-in never answers its waiter, so the loop waits forever (Companion.interrupt). *)
VARIABLES turn, job, voice, listen, queue, running, cut, silenced, talk, night, nights, held, nightcheck
CONSTANTS QuietGate, OneEach, LatestSpeaks, NightGate, StopFrees
vars == <<turn, job, voice, listen, queue, running, cut, silenced, talk, night, nights, held, nightcheck>>
rest == <<night, nights, held, nightcheck>>
Jobs == {"a", "b"}
None == "none"

TypeOK ==
    /\ turn \in {"none", "owner", "check", "joined"} /\ job \in Jobs \cup {None}
    /\ voice \in BOOLEAN /\ listen \in BOOLEAN /\ queue \in Seq(Jobs) /\ Len(queue) <= 3
    /\ running \subseteq Jobs /\ cut \in BOOLEAN /\ silenced \in BOOLEAN /\ talk \in 0..3
    /\ night \in BOOLEAN /\ nights \in 0..2 /\ held \in BOOLEAN /\ nightcheck \in BOOLEAN

Init ==
    /\ turn = "none" /\ job = None /\ voice = FALSE /\ listen = FALSE /\ queue = <<>> /\ running = {}
    /\ cut = FALSE /\ silenced = FALSE /\ talk = 3
    /\ night = FALSE /\ nights = 2 /\ held = FALSE /\ nightcheck = FALSE

Queued(j) == \E i \in 1..Len(queue) : queue[i] = j

\* The tick finds job j due. It queues a check-in unless one of j's is queued or running.
Due(j) ==
    /\ Len(queue) < 3 /\ (OneEach => j \notin running)
    /\ queue' = Append(queue, j) /\ running' = running \cup {j}
    /\ UNCHANGED <<turn, job, voice, listen, cut, silenced, talk>> /\ UNCHANGED rest

\* The loop admits the head of the queue under the turn lock, with no await before submit's last admission check.
\* It then waits on the check-in's waiter, with no deadline.
Admit ==
    /\ queue # <<>> /\ turn = "none" /\ ~held /\ (QuietGate => ~voice /\ ~listen) /\ (NightGate => ~night)
    /\ turn' = "check" /\ job' = Head(queue) /\ queue' = Tail(queue)
    /\ cut' = (cut \/ voice \/ listen) /\ held' = TRUE /\ nightcheck' = (nightcheck \/ night)
    /\ UNCHANGED <<voice, listen, running, silenced, talk, night, nights>>

\* In hands-off mode background_check_text finds no prompt, so the check-in is skipped and its job freed.
Skip ==
    /\ queue # <<>> /\ ~held /\ night
    /\ queue' = Tail(queue) /\ running' = running \ {Head(queue)}
    /\ UNCHANGED <<turn, job, voice, listen, cut, silenced, talk>> /\ UNCHANGED rest

\* Hands-off mode begins or ends (dark_request, end_handsoff), at most twice.
Night == nights > 0 /\ nights' = nights - 1 /\ night' = ~night
    /\ UNCHANGED <<turn, job, voice, listen, queue, running, cut, silenced, talk, held, nightcheck>>

\* The owner presses Stop during a turn. interrupt() answers a check-in's waiter, so the loop and the job go free.
Stop ==
    /\ turn # "none" /\ talk > 0 /\ talk' = talk - 1
    /\ LET checkin == turn \in {"check", "joined"} IN
        /\ held' = (held /\ ~(checkin /\ StopFrees))
        /\ running' = IF checkin /\ StopFrees THEN running \ {job} ELSE running
    /\ turn' = "none" /\ job' = None
    /\ UNCHANGED <<voice, listen, queue, cut, silenced, night, nights, nightcheck>>

\* The owner speaks. A running check-in takes the words as a steer, and a listen window ends. talk bounds how often the
\* owner and the news speak, so a quiet moment comes in the end.
OwnerSpeaks ==
    /\ talk > 0 /\ talk' = talk - 1
    /\ turn' = CASE turn \in {"check", "joined"} -> "joined" [] OTHER -> "owner"
    /\ listen' = FALSE /\ voice' = FALSE
    /\ UNCHANGED <<job, queue, running, cut, silenced>> /\ UNCHANGED rest

\* A turn ends. A check-in ends silent. An owner's turn, joined or not, is spoken, then Rook listens for a reply.
\* A check-in's end, joined or not, frees its job for the next one.
EndTurn ==
    /\ turn # "none"
    /\ LET spoken == turn = "owner" \/ (turn = "joined" /\ LatestSpeaks) IN
        /\ voice' = spoken
        /\ silenced' = (silenced \/ (turn = "joined" /\ ~spoken))
    /\ running' = IF turn \in {"check", "joined"} THEN running \ {job} ELSE running
    /\ held' = (held /\ turn \notin {"check", "joined"})
    /\ turn' = "none" /\ job' = None
    /\ UNCHANGED <<listen, queue, cut, talk, night, nights, nightcheck>>

\* Other news is spoken between turns, as deliver_one does.
News == turn = "none" /\ talk > 0 /\ talk' = talk - 1 /\ voice' = TRUE
    /\ UNCHANGED <<turn, job, listen, queue, running, cut, silenced>> /\ UNCHANGED rest
VoiceEnds == voice /\ voice' = FALSE /\ listen' = TRUE
    /\ UNCHANGED <<turn, job, queue, running, cut, silenced, talk>> /\ UNCHANGED rest
ListenEnds == listen /\ listen' = FALSE /\ UNCHANGED <<turn, job, voice, queue, running, cut, silenced, talk>>
    /\ UNCHANGED rest

Next == (\E j \in Jobs : Due(j)) \/ Admit \/ Skip \/ Night \/ Stop \/ OwnerSpeaks \/ EndTurn \/ News \/ VoiceEnds
    \/ ListenEnds
Spec == Init /\ [][Next]_vars /\ SF_vars(Admit) /\ SF_vars(Skip) /\ WF_vars(EndTurn) /\ WF_vars(VoiceEnds)
    /\ WF_vars(ListenEnds)

NeverCutsIn == ~cut
OwnerHeard == ~silenced
OneCheckEach == \A j \in Jobs : Cardinality({i \in 1..Len(queue) : queue[i] = j}) <= 1
    /\ (turn \in {"check", "joined"} => ~Queued(job))
HeldJobs == \A j \in Jobs : Queued(j) => j \in running
NoNightCheck == ~nightcheck
\* The loop waits only while a check-in's turn runs.
LoopFollows == held = (turn \in {"check", "joined"})
\* A queued check-in runs in the end, once the owner and the news leave a quiet moment.
Served == \A j \in Jobs : Queued(j) ~> ~Queued(j)
=============================================================================
