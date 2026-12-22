---------------------------- MODULE RoamBridge ----------------------------
(* scripts/release-checks formal. One installation, three event ids in order:
   mailbox revision 1, card 1, chat. Retries may arrive out of order.
   Dispatch means acceptance by Rook, not completion by an external agent. *)
EXTENDS Naturals
CONSTANT N
Ids == 1..N
VARIABLES outbox, receipts, ack, previous, running, pending, counts, revision, card, stale
vars == <<outbox, receipts, ack, previous, running, pending, counts, revision, card, stale>>

Init == /\ outbox = Ids /\ receipts = {} /\ ack = 0 /\ previous = 0 /\ running = TRUE
        /\ pending = {} /\ counts = [i \in Ids |-> 0]
        /\ revision = 1 /\ card = 1 /\ stale = FALSE

\* Journal.roam_ingest commits a contiguous prefix. Lost responses leave the outbox intact.
Receive(i) ==
    /\ running /\ i \in outbox
    /\ previous' = ack
    /\ IF i = ack + 1
          THEN /\ receipts' = receipts \cup {i} /\ ack' = i /\ pending' = pending \cup {i}
          ELSE UNCHANGED <<receipts, ack, pending>>
    /\ UNCHANGED <<outbox, running, counts, revision, card, stale>>

\* The plugin acknowledges a prefix only after the socket reply.
Confirm ==
    /\ running /\ outbox' = outbox \ (1..ack)
    /\ UNCHANGED <<receipts, ack, previous, running, pending, counts, revision, card, stale>>

\* A restart recovers the admitted rows. No volatile task survives the crash.
Restart ==
    /\ running' = ~running
    /\ UNCHANGED <<outbox, receipts, ack, previous, pending, counts, revision, card, stale>>

\* A competing mailbox writer, or a card that closed and was replaced at the desk.
Change ==
    /\ \/ /\ revision = 1 /\ revision' = 2 /\ UNCHANGED card
       \/ /\ card = 1 /\ card' \in {0, 2} /\ UNCHANGED revision
    /\ UNCHANGED <<outbox, receipts, ack, previous, running, pending, counts, stale>>

\* Journal.accept consumes the receipt with the request. Mailbox and card operations
\* consume the revision or id first. A crash before marking them leaves a stale retry.
Dispatch(i) ==
    /\ running /\ i \in pending
    /\ LET mail == i = 1 /\ revision = 1
           answer == i = 2 /\ card = 1
           act == mail \/ answer \/ i > 2
       IN /\ revision' = IF mail THEN revision + 1 ELSE revision
          /\ card' = IF answer THEN 0 ELSE card
          /\ counts' = IF act THEN [counts EXCEPT ![i] = @ + 1] ELSE counts
          /\ IF mail \/ answer THEN pending' \in {pending, pending \ {i}}
                              ELSE pending' = pending \ {i}
    /\ stale' = (stale \/ (revision # 1 /\ revision' # revision) \/ (card # 1 /\ card' # card))
    /\ UNCHANGED <<outbox, receipts, ack, previous, running>>

Next == Confirm \/ Restart \/ Change \/ (\E i \in Ids : Receive(i) \/ Dispatch(i))
Spec == Init /\ [][Next]_vars
TypeOK == /\ ack \in 0..N /\ previous \in 0..N /\ running \in BOOLEAN
          /\ outbox \subseteq Ids /\ receipts \subseteq Ids /\ pending \subseteq receipts
          /\ counts \in [Ids -> 0..2] /\ revision \in 1..3 /\ card \in 0..2 /\ stale \in BOOLEAN
ContiguousAck == previous <= ack /\ receipts = 1..ack
NoDuplicateDispatch == \A i \in Ids : counts[i] <= 1
AckedImpliesDurable == (Ids \ outbox) \subseteq receipts /\ (1..ack) \subseteq receipts
NoStaleMutation == ~stale
=============================================================================
