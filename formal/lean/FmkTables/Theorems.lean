import FmkTables.Generated

namespace FmkTables

-- ============================================================
-- 1. Constructor-List Completeness Proofs
-- ============================================================

theorem allGamePhases_complete : ∀ p : GamePhase, p ∈ allGamePhases := by
  intro p; cases p <;> decide

theorem allFmkSlots_complete : ∀ s : FmkSlot, s ∈ allFmkSlots := by
  intro s; cases s <;> decide

theorem allApiErrorCodes_complete : ∀ c : ApiErrorCode, c ∈ allApiErrorCodes := by
  intro c; cases c <;> decide

theorem allDbInitStates_complete : ∀ d : DbInitState, d ∈ allDbInitStates := by
  intro d; cases d <;> decide

theorem allImageFetchStates_complete : ∀ i : ImageFetchState, i ∈ allImageFetchStates := by
  intro i; cases i <;> decide

-- ============================================================
-- 2. Game Phase State Machine Safety Proofs
-- ============================================================

theorem gamePhase_reset_always_reachable :
    ∀ p : GamePhase, canTransitionGamePhase p .idle = true := by
  intro p; cases p <;> decide

theorem gamePhase_no_skip_playing_from_idle :
    canTransitionGamePhase .idle .playing = false ∧
    canTransitionGamePhase .idle .reviewing = false ∧
    canTransitionGamePhase .idle .complete = false := by
  decide

theorem gamePhase_no_skip_playing_from_selecting :
    canTransitionGamePhase .selecting .reviewing = false := by
  decide

theorem gamePhase_reviewing_no_direct_playing :
    canTransitionGamePhase .reviewing .playing = false := by
  decide

theorem gamePhase_no_round_overwrite_while_playing :
    canStartRoundPhase .playing = false ∧
    canTransitionGamePhase .playing .playing = false ∧
    canStartRoundPhase .selecting = true := by
  decide

theorem gamePhase_mutation_and_completion_disjoint :
    ∀ p : GamePhase, !(canMutateActiveRound p && canCompleteRoundPhase p) = true := by
  intro p; cases p <;> decide

theorem gamePhase_start_mutation_completion_pairwise_disjoint :
    ∀ p : GamePhase,
      !(canStartRoundPhase p && canMutateActiveRound p) = true ∧
      !(canStartRoundPhase p && canCompleteRoundPhase p) = true ∧
      !(canMutateActiveRound p && canCompleteRoundPhase p) = true := by
  intro p; cases p <;> decide

theorem gamePhase_round_cardinality_matches_fmk_slots :
    roundPersonCount = allFmkSlots.length ∧ roundPersonCount = 3 := by
  decide

-- ============================================================
-- 3. F/M/K 3-Slot Bijection & Replacement Soundness Proofs
-- ============================================================

inductive SlotIdx where
  | i0
  | i1
  | i2
  deriving DecidableEq, Repr

structure RoundSlots where
  s0 : Option FmkSlot
  s1 : Option FmkSlot
  s2 : Option FmkSlot
  deriving DecidableEq, Repr

def slotAt (r : RoundSlots) : SlotIdx → Option FmkSlot
  | .i0 => r.s0
  | .i1 => r.s1
  | .i2 => r.s2

def setSlot (r : RoundSlots) (idx : SlotIdx) (v : Option FmkSlot) : RoundSlots :=
  match idx with
  | .i0 => { r with s0 := v }
  | .i1 => { r with s1 := v }
  | .i2 => { r with s2 := v }

def slotUsed (r : RoundSlots) (s : FmkSlot) : Bool :=
  r.s0 == some s || r.s1 == some s || r.s2 == some s

def tryAssign (r : RoundSlots) (idx : SlotIdx) (s : FmkSlot) : Option RoundSlots :=
  if slotAt r idx != none then none
  else if slotUsed r s then none
  else some (setSlot r idx (some s))

def pruneSlot (r : RoundSlots) (idx : SlotIdx) : RoundSlots :=
  setSlot r idx none

theorem fmk_bijection_when_all_distinct :
    ∀ (a b c : FmkSlot),
      a ≠ b → b ≠ c → a ≠ c →
      ∀ s : FmkSlot, s ∈ [a, b, c] := by
  intro a b c hab hbc hac s
  cases a <;> cases b <;> cases c <;> cases s <;> simp_all

theorem fmk_assign_rejects_occupied_slot :
    ∀ (a0 a1 a2 : Option FmkSlot) (idx : SlotIdx) (s : FmkSlot),
      slotAt ⟨a0, a1, a2⟩ idx ≠ none →
      tryAssign ⟨a0, a1, a2⟩ idx s = none := by
  intro a0 a1 a2 idx s hOcc
  cases idx <;> cases a0 <;> cases a1 <;> cases a2 <;> cases s <;> simp_all [tryAssign, slotAt]

theorem fmk_assign_rejects_duplicate_fmk_slot :
    ∀ (a0 a1 a2 : Option FmkSlot) (idx : SlotIdx) (s : FmkSlot),
      slotUsed ⟨a0, a1, a2⟩ s = true →
      tryAssign ⟨a0, a1, a2⟩ idx s = none := by
  intro a0 a1 a2 idx s hUsed
  cases idx <;> cases a0 <;> cases a1 <;> cases a2 <;> cases s <;>
    simp_all [tryAssign, slotAt, slotUsed]

theorem fmk_replace_clears_target_and_preserves_others :
    ∀ (a0 a1 a2 : Option FmkSlot) (idx other : SlotIdx),
      slotAt (pruneSlot ⟨a0, a1, a2⟩ idx) idx = none ∧
      (other ≠ idx → slotAt (pruneSlot ⟨a0, a1, a2⟩ idx) other = slotAt ⟨a0, a1, a2⟩ other) := by
  intro a0 a1 a2 idx other
  cases idx <;> cases other <;> simp [pruneSlot, setSlot, slotAt]

-- ============================================================
-- 4. Image Proxy, URL Policy & API Error Taxonomy Proofs
-- ============================================================

theorem external_schemes_strictly_https :
    (∀ s, s ∈ allowedExternalSchemes → s = "https:") ∧
    isAllowedExternalScheme "http:" = false ∧
    isAllowedExternalScheme "javascript:" = false ∧
    isAllowedExternalScheme "data:" = false ∧
    isAllowedExternalScheme "file:" = false ∧
    isAllowedExternalScheme "ftp:" = false := by
  refine ⟨?_, by decide, by decide, by decide, by decide, by decide⟩
  intro s hs
  simp [allowedExternalSchemes] at hs
  exact hs

theorem default_https_port_strict :
    isDefaultHttpsPort "" = true ∧
    isDefaultHttpsPort "443" = true ∧
    isDefaultHttpsPort "80" = false ∧
    isDefaultHttpsPort "8080" = false ∧
    isDefaultHttpsPort "6379" = false := by
  decide

theorem image_proxy_hosts_subset_of_external_api_hosts :
    ∀ h, h ∈ imageProxyAllowedHosts → isAllowedExternalApiHost h = true := by
  intro h hh
  simp [imageProxyAllowedHosts] at hh
  rcases hh with rfl | rfl | rfl | rfl <;> decide

theorem image_proxy_rejects_ssrf_and_substring_bypasses :
    isAllowedImageProxyHost "127.0.0.1" = false ∧
    isAllowedImageProxyHost "localhost" = false ∧
    isAllowedImageProxyHost "169.254.169.254" = false ∧
    isAllowedImageProxyHost "image.tmdb.org.evil.com" = false ∧
    isAllowedImageProxyHost "evil-upload.wikimedia.org" = false ∧
    isAllowedImageProxyHost "en.wikipedia.org." = false := by
  decide

theorem raster_mimes_disjoint_from_blocked_active_mimes :
    ∀ m, m ∈ blockedActiveMimes → isAllowedRasterImageMime m = false := by
  intro m hm
  simp [blockedActiveMimes] at hm
  rcases hm with rfl | rfl | rfl | rfl | rfl <;> decide

theorem svg_explicitly_blocked_and_rejected :
    isBlockedActiveMime "image/svg+xml" = true ∧
    isAllowedRasterImageMime "image/svg+xml" = false := by
  decide

theorem api_error_statuses_valid_4xx_5xx :
    ∀ c : ApiErrorCode, 400 ≤ apiErrorHttpStatus c ∧ apiErrorHttpStatus c ≤ 599 := by
  intro c; cases c <;> decide

theorem api_error_statuses_injective :
    ∀ c1 c2 : ApiErrorCode, apiErrorHttpStatus c1 = apiErrorHttpStatus c2 → c1 = c2 := by
  intro c1 c2 h
  cases c1 <;> cases c2 <;> simp_all [apiErrorHttpStatus]

theorem security_limits_well_ordered :
    0 < imageProxyMaxBytes ∧
    0 < externalJsonMaxBytes ∧
    0 < aiRequestMaxBytes ∧
    0 < sharePayloadMaxBytes ∧
    0 < maxBackupImportBytes ∧
    0 < httpDefaultTimeoutMs ∧
    httpDefaultTimeoutMs < aiRequestTimeoutMs ∧
    aiPromptMinLength < aiPromptMaxLength ∧
    aiCountMin ≤ aiCountMax ∧
    minAgeBound < maxAgeBound ∧
    minPassAndPlayPlayers < maxPassAndPlayPlayers := by
  decide

-- ============================================================
-- 5. DB Init & Image Fetch Lifecycle Proofs
-- ============================================================

theorem db_init_lifecycle_safety :
    canTransitionDbInitState .uninitialized .ready = false ∧
    canTransitionDbInitState .uninitialized .failed = false ∧
    canTransitionDbInitState .ready .failed = false ∧
    canTransitionDbInitState .failed .initializing = true ∧
    canTransitionDbInitState .initializing .uninitialized = true ∧
    (∀ d : DbInitState, (canTransitionDbInitStateTargets d).length > 0) := by
  refine ⟨by decide, by decide, by decide, by decide, by decide, ?_⟩
  intro d; cases d <;> decide

theorem image_fetch_lifecycle_safety :
    canTransitionImageFetchState .loaded .error = false ∧
    canTransitionImageFetchState .error .loaded = false ∧
    canTransitionImageFetchState .loading .idle = true ∧
    canTransitionImageFetchState .loaded .idle = true ∧
    canTransitionImageFetchState .error .idle = true := by
  decide

end FmkTables
