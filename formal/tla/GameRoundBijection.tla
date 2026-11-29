------------------------- MODULE GameRoundBijection -------------------------
EXTENDS Integers, Sequences, FiniteSets

CONSTANTS
  People,                           \* Finite set of person IDs, e.g. {1, 2, 3, 4}
  Slots,                            \* {"F", "M", "K"}
  MaxRounds,                        \* Bound on completed rounds for finite TLC state space
  AllowBugDuplicatePersonAssign,    \* Bug toggle: skip person-already-assigned check
  AllowBugStaleReplaceAssignment,   \* Bug toggle: skip pruning replaced person's assignment
  AllowBugCompleteIncompleteRound,  \* Bug toggle: allow completing round before 3 assignments
  AllowBugOverwriteActiveRound      \* Bug toggle: allow SET_ROUND_PEOPLE during "playing" phase

VARIABLES
  phase,            \* "idle" | "selecting" | "playing" | "reviewing" | "complete"
  roundPeople,      \* <<>> or 3-tuple of People
  assignPairs,      \* Subset of (People \X Slots) representing active round assignments
  usedIds,          \* Subset of People used in this session
  committedRounds,  \* Sequence of committed round records [people |-> ..., assign |-> ...]
  roundsLoaded      \* Count of SET_ROUND_PEOPLE transitions in current session

vars == <<phase, roundPeople, assignPairs, usedIds, committedRounds, roundsLoaded>>

ActivePeopleSet ==
  IF Len(roundPeople) = 3
  THEN {roundPeople[1], roundPeople[2], roundPeople[3]}
  ELSE {}

IsBijection(pTuple, pairs) ==
  /\ Len(pTuple) = 3
  /\ pTuple[1] # pTuple[2]
  /\ pTuple[2] # pTuple[3]
  /\ pTuple[1] # pTuple[3]
  /\ Cardinality(pairs) = 3
  /\ \A a \in pairs : a[1] \in {pTuple[1], pTuple[2], pTuple[3]}
  /\ \A p \in {pTuple[1], pTuple[2], pTuple[3]} :
       Cardinality({a \in pairs : a[1] = p}) = 1
  /\ \A s \in Slots :
       Cardinality({a \in pairs : a[2] = s}) = 1

TypeOK ==
  /\ phase \in {"idle", "selecting", "playing", "reviewing", "complete"}
  /\ (roundPeople = <<>> \/ (Len(roundPeople) = 3 /\ \A i \in 1..3 : roundPeople[i] \in People))
  /\ assignPairs \subseteq (People \X Slots)
  /\ usedIds \subseteq People
  /\ Len(committedRounds) <= MaxRounds
  /\ roundsLoaded \in 0..(MaxRounds + 2)

Init ==
  /\ phase = "idle"
  /\ roundPeople = <<>>
  /\ assignPairs = {}
  /\ usedIds = {}
  /\ committedRounds = <<>>
  /\ roundsLoaded = 0

StartGame ==
  /\ phase = "idle"
  /\ phase' = "selecting"
  /\ roundPeople' = <<>>
  /\ assignPairs' = {}
  /\ usedIds' = {}
  /\ committedRounds' = <<>>
  /\ roundsLoaded' = 0

LoadRound ==
  /\ (phase = "selecting" \/ (AllowBugOverwriteActiveRound /\ phase = "playing"))
  /\ Len(committedRounds) < MaxRounds
  /\ roundsLoaded < MaxRounds + 2
  /\ \E p1, p2, p3 \in (People \ usedIds) :
       /\ p1 # p2 /\ p2 # p3 /\ p1 # p3
       /\ roundPeople' = <<p1, p2, p3>>
       /\ usedIds' = usedIds \cup {p1, p2, p3}
       /\ assignPairs' = {}
       /\ phase' = "playing"
       /\ roundsLoaded' = roundsLoaded + 1
       /\ UNCHANGED committedRounds

AssignSlot ==
  /\ phase = "playing"
  /\ Len(roundPeople) = 3
  /\ \E idx \in 1..3, s \in Slots :
       LET p == roundPeople[idx]
           slotAlreadyUsed == \E a \in assignPairs : a[2] = s
           personAlreadyAssigned == \E a \in assignPairs : a[1] = p
           nextPairs == assignPairs \cup {<<p, s>>}
       IN
         /\ ~slotAlreadyUsed
         /\ (AllowBugDuplicatePersonAssign \/ ~personAlreadyAssigned)
         /\ assignPairs' = nextPairs
         /\ phase' = IF Cardinality(nextPairs) = 3 THEN "reviewing" ELSE "playing"
         /\ UNCHANGED <<roundPeople, usedIds, committedRounds, roundsLoaded>>

ReplacePerson ==
  /\ phase = "playing"
  /\ Len(roundPeople) = 3
  /\ \E idx \in 1..3, newP \in (People \ (usedIds \cup ActivePeopleSet)) :
       LET oldP == roundPeople[idx]
           nextPeople == [roundPeople EXCEPT ![idx] = newP]
           prunedPairs == {a \in assignPairs : a[1] # oldP}
       IN
         /\ roundPeople' = nextPeople
         /\ assignPairs' = IF AllowBugStaleReplaceAssignment THEN assignPairs ELSE prunedPairs
         /\ usedIds' = usedIds \cup {newP}
         /\ UNCHANGED <<phase, committedRounds, roundsLoaded>>

CompleteRound ==
  /\ Len(committedRounds) < MaxRounds
  /\ Len(roundPeople) = 3
  /\ (phase = "reviewing" \/ (AllowBugCompleteIncompleteRound /\ phase = "playing"))
  /\ committedRounds' = Append(committedRounds, [people |-> roundPeople, assign |-> assignPairs])
  /\ phase' = "selecting"
  /\ roundPeople' = <<>>
  /\ assignPairs' = {}
  /\ UNCHANGED <<usedIds, roundsLoaded>>

EndGame ==
  /\ phase \in {"selecting", "playing", "reviewing"}
  /\ phase' = "complete"
  /\ roundPeople' = <<>>
  /\ assignPairs' = {}
  /\ UNCHANGED <<usedIds, committedRounds, roundsLoaded>>

ResetGame ==
  /\ phase = "complete"
  /\ phase' = "idle"
  /\ roundPeople' = <<>>
  /\ assignPairs' = {}
  /\ usedIds' = {}
  /\ committedRounds' = <<>>
  /\ roundsLoaded' = 0

Next ==
  \/ StartGame
  \/ LoadRound
  \/ AssignSlot
  \/ ReplacePerson
  \/ CompleteRound
  \/ EndGame
  \/ ResetGame

Spec == Init /\ [][Next]_vars

\* ============================================================
\* Non-tautological Safety Invariants
\* ============================================================

\* 1. Every active round always holds exactly 3 distinct people.
ThreeDistinctPeopleInActiveRound ==
  phase \in {"playing", "reviewing"} =>
    (Len(roundPeople) = 3 /\
     roundPeople[1] # roundPeople[2] /\
     roundPeople[2] # roundPeople[3] /\
     roundPeople[1] # roundPeople[3])

\* 2. No person may be assigned more than one F/M/K slot.
OneSlotPerPerson ==
  \A a, b \in assignPairs : a[1] = b[1] => a[2] = b[2]

\* 3. No F/M/K slot may be assigned to more than one person.
OnePersonPerSlot ==
  \A a, b \in assignPairs : a[2] = b[2] => a[1] = b[1]

\* 4. No stale assignment may reference a person outside the current active round.
NoStaleAssignments ==
  /\ (phase \notin {"playing", "reviewing"} => assignPairs = {})
  /\ \A a \in assignPairs : a[1] \in ActivePeopleSet

\* 5. Reviewing state and all committed rounds must be exact 3-slot F/M/K bijections.
CommittedRoundsValidBijection ==
  /\ (phase = "reviewing" => IsBijection(roundPeople, assignPairs))
  /\ \A i \in 1..Len(committedRounds) :
       IsBijection(committedRounds[i].people, committedRounds[i].assign)

\* 6. SET_ROUND_PEOPLE must never overwrite an active playing round or silently burn pool entries.
NoUncommittedRoundOverwrite ==
  /\ (phase = "selecting" => roundsLoaded = Len(committedRounds))
  /\ (phase \in {"playing", "reviewing"} => roundsLoaded = Len(committedRounds) + 1)

=============================================================================
