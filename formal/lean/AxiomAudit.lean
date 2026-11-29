import Lean
import FmkTables

open Lean

private def allowedAxioms : List Name :=
  [``propext, ``Classical.choice, ``Quot.sound]

private def isFmkDecl (n : Name) : Bool :=
  match n.components with
  | `FmkTables :: _ => true
  | _ => false

private def isCompilerLcnfStage (n : Name) : Bool :=
  match n with
  | .str _ "_cstage1" => true
  | .str _ "_cstage2" => true
  | _ => false

def main : IO Unit := do
  initSearchPath (← findSysroot)
  let env ← importModules #[{ module := `FmkTables }] {}
  let mut theoremCount : Nat := 0
  let mut defnCount : Nat := 0
  let mut customAxioms : List Name := []
  let mut violations : List String := []

  for (name, cinfo) in env.constants.toList do
    if !isFmkDecl name then
      continue
    match cinfo with
    | .axiomInfo _ =>
      customAxioms := name :: customAxioms
      violations := s!"FORBIDDEN custom axiom in FmkTables: {name}" :: violations
    | .thmInfo _ =>
      theoremCount := theoremCount + 1
      let (_, st) := (CollectAxioms.collect name).run env {}
      for ax in st.axioms do
        if !allowedAxioms.contains ax then
          violations := s!"NON-STANDARD AXIOM {ax} used by theorem {name}" :: violations
    | .defnInfo _ =>
      if isCompilerLcnfStage name then
        continue
      defnCount := defnCount + 1
      let (_, st) := (CollectAxioms.collect name).run env {}
      for ax in st.axioms do
        if !allowedAxioms.contains ax then
          violations := s!"NON-STANDARD AXIOM {ax} used by definition {name}" :: violations
    | _ =>
      pure ()

  IO.println s!"AxiomAudit: checked {theoremCount} theorems, {defnCount} definitions, {customAxioms.length} custom axioms in FmkTables."
  if theoremCount == 0 then
    throw <| IO.userError "AxiomAudit FAILED: zero theorems found in FmkTables!"
  if !violations.isEmpty then
    for v in violations.reverse do
      IO.eprintln v
    throw <| IO.userError s!"AxiomAudit FAILED with {violations.length} violation(s)."
  IO.println "AxiomAudit PASSED: 0 non-standard axioms."

#eval main
