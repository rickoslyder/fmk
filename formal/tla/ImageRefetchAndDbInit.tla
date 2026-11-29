----------------------- MODULE ImageRefetchAndDbInit -----------------------
EXTENDS Integers, FiniteSets

CONSTANTS
  Workers,                     \* Concurrent StrictMode mount workers, e.g. {1, 2}
  People,                      \* Finite set of person IDs, e.g. {1, 2}
  MaxGen,                      \* Monotonic generation bound, e.g. 2
  AllowBugNoSingleFlightLock,  \* Bug toggle: non-transactional check-then-seed race
  AllowBugStaleImageWrite,     \* Bug toggle: ignore monotonic generation / abort guard
  AllowBugStuckLoading         \* Bug toggle: cancel aborts request without leaving "loading"

VARIABLES
  \* --- DB Single-Flight Initialization Subsystem ---
  dbState,          \* "uninitialized" | "initializing" | "ready" | "failed"
  workerPc,         \* [Workers -> "idle" | "checked_empty" | "waiting_lock" | "done" | "errored"]
  seedWriteCount,   \* Total bulkAdd/bulkPut writes executed (must never exceed 1)
  seededRowCount,   \* Logical seed dataset multiplicity (0 = empty, 1 = clean, 2 = duplicate)
  \* --- Image Fetch & Refetch Supersession Subsystem ---
  activePerson,     \* Currently displayed person ID in card slot
  currentGen,       \* Monotonic request generation token
  imgStatus,        \* "idle" | "loading" | "loaded" | "error"
  displayedOwner,   \* 0 (none) or person ID whose image is currently rendered
  inFlight          \* Set of in-flight network requests [gen, person, aborted]

dbVars == <<dbState, workerPc, seedWriteCount, seededRowCount>>
imgVars == <<activePerson, currentGen, imgStatus, displayedOwner, inFlight>>
vars == <<dbState, workerPc, seedWriteCount, seededRowCount,
          activePerson, currentGen, imgStatus, displayedOwner, inFlight>>

TypeOK ==
  /\ dbState \in {"uninitialized", "initializing", "ready", "failed"}
  /\ workerPc \in [Workers -> {"idle", "checked_empty", "waiting_lock", "done", "errored"}]
  /\ seedWriteCount \in 0..2
  /\ seededRowCount \in 0..2
  /\ activePerson \in People
  /\ currentGen \in 0..MaxGen
  /\ imgStatus \in {"idle", "loading", "loaded", "error"}
  /\ displayedOwner \in (People \cup {0})
  /\ inFlight \subseteq [gen : 1..MaxGen, person : People, aborted : BOOLEAN]

Init ==
  /\ dbState = "uninitialized"
  /\ workerPc = [w \in Workers |-> "idle"]
  /\ seedWriteCount = 0
  /\ seededRowCount = 0
  /\ activePerson = 1
  /\ currentGen = 0
  /\ imgStatus = "idle"
  /\ displayedOwner = 0
  /\ inFlight = {}

\* ============================================================
\* DB Initialization Actions (React StrictMode concurrent mounts)
\* ============================================================

DbStartOrJoin ==
  /\ \E w \in Workers :
       /\ workerPc[w] \in {"idle", "errored"}
       /\ IF AllowBugNoSingleFlightLock
          THEN \* Buggy non-transactional check: both workers can observe seededRowCount = 0
               IF seededRowCount = 0
               THEN /\ dbState' = "initializing"
                    /\ workerPc' = [workerPc EXCEPT ![w] = "checked_empty"]
               ELSE /\ workerPc' = [workerPc EXCEPT ![w] = "done"]
                    /\ UNCHANGED dbState
          ELSE \* Fixed single-flight initializer governed by DB_INIT_TRANSITIONS
               IF dbState = "ready"
               THEN /\ workerPc' = [workerPc EXCEPT ![w] = "done"]
                    /\ UNCHANGED dbState
               ELSE IF dbState = "initializing"
               THEN /\ workerPc' = [workerPc EXCEPT ![w] = "waiting_lock"]
                    /\ UNCHANGED dbState
               ELSE /\ dbState' = "initializing"
                    /\ workerPc' = [workerPc EXCEPT ![w] = "checked_empty"]
       /\ UNCHANGED <<seedWriteCount, seededRowCount, imgVars>>

DbSeedCommit ==
  /\ \E w \in Workers :
       /\ workerPc[w] = "checked_empty"
       /\ seedWriteCount < 2
       /\ seededRowCount < 2
       /\ seedWriteCount' = seedWriteCount + 1
       /\ seededRowCount' = seededRowCount + 1
       /\ dbState' = "ready"
       /\ workerPc' = [u \in Workers |->
            IF u = w \/ workerPc[u] = "waiting_lock" THEN "done" ELSE workerPc[u]]
       /\ UNCHANGED imgVars

DbSeedFail ==
  /\ \E w \in Workers :
       /\ workerPc[w] = "checked_empty"
       /\ seededRowCount = 0
       /\ dbState' = "failed"
       /\ workerPc' = [u \in Workers |->
            IF u = w \/ workerPc[u] = "waiting_lock" THEN "errored" ELSE workerPc[u]]
       /\ UNCHANGED <<seedWriteCount, seededRowCount, imgVars>>

\* ============================================================
\* Image Fetch / Refetch / Skip-Replace Supersession Actions
\* ============================================================

StartImageFetch ==
  /\ currentGen < MaxGen
  /\ imgStatus \in {"idle", "loaded", "error"}
  /\ currentGen' = currentGen + 1
  /\ imgStatus' = "loading"
  /\ displayedOwner' = 0
  /\ inFlight' = {[r EXCEPT !.aborted = TRUE] : r \in inFlight}
                 \cup {[gen |-> currentGen + 1, person |-> activePerson, aborted |-> FALSE]}
  /\ UNCHANGED <<activePerson, dbVars>>

SwitchPersonAndFetch ==
  /\ currentGen < MaxGen
  /\ \E newP \in (People \ {activePerson}) :
       /\ activePerson' = newP
       /\ currentGen' = currentGen + 1
       /\ imgStatus' = "loading"
       /\ displayedOwner' = 0
       /\ inFlight' = {[r EXCEPT !.aborted = TRUE] : r \in inFlight}
                      \cup {[gen |-> currentGen + 1, person |-> newP, aborted |-> FALSE]}
       /\ UNCHANGED dbVars

ImageResponseSuccess ==
  /\ \E r \in inFlight :
       /\ inFlight' = inFlight \ {r}
       /\ IF AllowBugStaleImageWrite \/ (r.gen = currentGen /\ ~r.aborted)
          THEN /\ imgStatus' = "loaded"
               /\ displayedOwner' = r.person
          ELSE UNCHANGED <<imgStatus, displayedOwner>>
       /\ UNCHANGED <<activePerson, currentGen, dbVars>>

ImageResponseError ==
  /\ \E r \in inFlight :
       /\ inFlight' = inFlight \ {r}
       /\ IF AllowBugStaleImageWrite \/ (r.gen = currentGen /\ ~r.aborted)
          THEN /\ imgStatus' = "error"
               /\ displayedOwner' = 0
          ELSE UNCHANGED <<imgStatus, displayedOwner>>
       /\ UNCHANGED <<activePerson, currentGen, dbVars>>

CancelImageFetch ==
  /\ imgStatus = "loading"
  /\ inFlight' = {[r EXCEPT !.aborted = TRUE] : r \in inFlight}
  /\ displayedOwner' = 0
  /\ imgStatus' = IF AllowBugStuckLoading THEN "loading" ELSE "idle"
  /\ UNCHANGED <<activePerson, currentGen, dbVars>>

Next ==
  \/ DbStartOrJoin
  \/ DbSeedCommit
  \/ DbSeedFail
  \/ StartImageFetch
  \/ SwitchPersonAndFetch
  \/ ImageResponseSuccess
  \/ ImageResponseError
  \/ CancelImageFetch

Spec == Init /\ [][Next]_vars

\* ============================================================
\* Non-tautological Safety Invariants
\* ============================================================

\* 1. Single-flight DB seed invariant: at most 1 seed write, no duplicate seed rows.
SingleFlightSeedInvariant ==
  /\ seedWriteCount <= 1
  /\ seededRowCount <= 1
  /\ (dbState = "ready" => seededRowCount = 1)

\* 2. Monotonic generation guard: a loaded avatar must ALWAYS belong to activePerson.
DisplayedImageMatchesActivePerson ==
  /\ (imgStatus = "loaded" => displayedOwner = activePerson)
  /\ (imgStatus # "loaded" => displayedOwner = 0)

\* 3. No stuck loading spinner: loading state must always have a live, current in-flight request.
NoStuckLoadingWithoutLiveRequest ==
  imgStatus = "loading" =>
    \E r \in inFlight : (~r.aborted /\ r.gen = currentGen /\ r.person = activePerson)

\* 4. At most one non-aborted in-flight image fetch exists at any time.
UniqueLiveInFlightRequest ==
  Cardinality({r \in inFlight : ~r.aborted}) <= 1

=============================================================================
