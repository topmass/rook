--------------------------- MODULE BackgroundCheck ---------------------------
EXTENDS Naturals, Sequences, FiniteSets
(* Background mode's silent check-ins (rook.py queue_background_checks, background_check and realtime_backend_loop).
   Each background job holds at most one check-in, queued or running. A check-in starts only while no turn runs, Rook
   is not speaking and no listen window is open. The owner's turn joins a running check-in, and its answer is spoken,
   because the latest turn decides. Run everystate docs/formal/BackgroundCheck.tla.
   Without QuietGate a check-in starts while Rook still speaks or listens for the owner's reply.
   Without OneEach a second check-in of a job queues behind the first.
   Without LatestSpeaks an owner's words that joined a check-in are answered in silence. *)
VARIABLES turn, job, voice, listen, queue, running, cut, silenced, talk
CONSTANTS QuietGate, OneEach, LatestSpeaks
vars == <<turn, job, voice, listen, queue, running, cut, silenced, talk>>
Jobs == {"a", "b"}
None == "none"

TypeOK ==
    /\ turn \in {"none", "owner", "check", "joined"} /\ job \in Jobs \cup {None}
    /\ voice \in BOOLEAN /\ listen \in BOOLEAN /\ queue \in Seq(Jobs) /\ Len(queue) <= 3
    /\ running \subseteq Jobs /\ cut \in BOOLEAN /\ silenced \in BOOLEAN /\ talk \in 0..3

Init ==
    /\ turn = "none" /\ job = None /\ voice = FALSE /\ listen = FALSE /\ queue = <<>> /\ running = {}
    /\ cut = FALSE /\ silenced = FALSE /\ talk = 3

Queued(j) == \E i \in 1..Len(queue) : queue[i] = j

\* The tick finds job j due. It queues a check-in unless one of j's is queued or running.
Due(j) ==
    /\ Len(queue) < 3 /\ (OneEach => j \notin running)
    /\ queue' = Append(queue, j) /\ running' = running \cup {j}
    /\ UNCHANGED <<turn, job, voice, listen, cut, silenced, talk>>

\* The loop admits the head of the queue under the turn lock.
Admit ==
    /\ queue # <<>> /\ turn = "none" /\ (QuietGate => ~voice /\ ~listen)
    /\ turn' = "check" /\ job' = Head(queue) /\ queue' = Tail(queue)
    /\ cut' = (cut \/ voice \/ listen)
    /\ UNCHANGED <<voice, listen, running, silenced, talk>>

\* The owner speaks. A running check-in takes the words as a steer, and a listen window ends. talk bounds how often the
\* owner and the news speak, so a quiet moment comes in the end.
OwnerSpeaks ==
    /\ talk > 0 /\ talk' = talk - 1
    /\ turn' = CASE turn = "check" -> "joined" [] OTHER -> "owner"
    /\ listen' = FALSE /\ voice' = FALSE
    /\ UNCHANGED <<job, queue, running, cut, silenced>>

\* A turn ends. A check-in ends silent. An owner's turn, joined or not, is spoken, then Rook listens for a reply.
\* A check-in's end, joined or not, frees its job for the next one.
EndTurn ==
    /\ turn # "none"
    /\ LET spoken == turn = "owner" \/ (turn = "joined" /\ LatestSpeaks) IN
        /\ voice' = spoken
        /\ silenced' = (silenced \/ (turn = "joined" /\ ~spoken))
    /\ running' = IF turn \in {"check", "joined"} THEN running \ {job} ELSE running
    /\ turn' = "none" /\ job' = None
    /\ UNCHANGED <<listen, queue, cut, talk>>

\* Other news is spoken between turns, as deliver_one does.
News == turn = "none" /\ talk > 0 /\ talk' = talk - 1 /\ voice' = TRUE
    /\ UNCHANGED <<turn, job, listen, queue, running, cut, silenced>>
VoiceEnds == voice /\ voice' = FALSE /\ listen' = TRUE /\ UNCHANGED <<turn, job, queue, running, cut, silenced, talk>>
ListenEnds == listen /\ listen' = FALSE /\ UNCHANGED <<turn, job, voice, queue, running, cut, silenced, talk>>

Next == (\E j \in Jobs : Due(j)) \/ Admit \/ OwnerSpeaks \/ EndTurn \/ News \/ VoiceEnds \/ ListenEnds
Spec == Init /\ [][Next]_vars /\ SF_vars(Admit) /\ WF_vars(EndTurn) /\ WF_vars(VoiceEnds) /\ WF_vars(ListenEnds)

NeverCutsIn == ~cut
OwnerHeard == ~silenced
OneCheckEach == \A j \in Jobs : Cardinality({i \in 1..Len(queue) : queue[i] = j}) <= 1
    /\ (turn \in {"check", "joined"} => ~Queued(job))
HeldJobs == \A j \in Jobs : Queued(j) => j \in running
\* A queued check-in runs in the end, once the owner and the news leave a quiet moment.
Served == \A j \in Jobs : Queued(j) ~> ~Queued(j)
=============================================================================
