import Lean
import FmkTables

open Lean

private def allowedAxioms : List Name :=
  [``propext, ``Classical.choice, ``Quot.sound]

private def isFmkModuleName (modName : Name) : Bool :=
  match modName.components with
  | `FmkTables :: _ => true
  | _ => false

/--
  Identify project declarations by their owning compiled module via
  `env.getModuleIdxFor? name` (rather than identifier namespace prefix),
  so `private` declarations (`_private.<mod>....`) and root/foreign-namespace
  declarations inside any `FmkTables` module can never evade the audit.
-/
private def isFmkModuleDecl (env : Environment) (n : Name) : Bool :=
  match env.getModuleIdxFor? n with
  | some modIdx =>
    match env.header.moduleNames[modIdx.toNat]? with
    | some modName => isFmkModuleName modName
    | none => false
  | none => false

private def isCompilerLcnfStage (n : Name) : Bool :=
  match n with
  | .str _ "_cstage1" => true
  | .str _ "_cstage2" => true
  | _ => false

/--
  Lean 4's LCNF specialization pass emits internal compiled function stubs as
  unsafe `axiomInfo` entries backed by a compiled `IR.Decl.fdecl` body (e.g.
  `..._at.FmkTables.slotUsed._spec_1`). User-declared `axiom`s (safe, unsafe,
  private, or root-namespace) never have a compiled `IR.Decl.fdecl` body.
-/
private def isCompilerIrSpecAxiom (env : Environment) (n : Name) (info : AxiomVal) : Bool :=
  info.isUnsafe &&
  n.isInternalDetail &&
  match IR.findEnvDecl env n with
  | some (.fdecl ..) => true
  | _ => false

private def checkAxiomsForDecl
    (env : Environment) (kindLabel : String) (name : Name) : List String :=
  let (_, st) := (CollectAxioms.collect name).run env {}
  st.axioms.toList.filterMap fun ax =>
    if allowedAxioms.contains ax then
      none
    else
      some s!"NON-STANDARD AXIOM {ax} used by {kindLabel} {name}"

def main : IO Unit := do
  initSearchPath (← findSysroot)
  let env ← importModules #[{ module := `FmkTables }] {}
  let mut theoremCount : Nat := 0
  let mut defnCount : Nat := 0
  let mut opaqueCount : Nat := 0
  let mut customAxioms : List Name := []
  let mut violations : List String := []

  for (name, cinfo) in env.constants.toList do
    if !isFmkModuleDecl env name then
      continue
    match cinfo with
    | .axiomInfo info =>
      if isCompilerIrSpecAxiom env name info then
        continue
      customAxioms := name :: customAxioms
      violations := s!"FORBIDDEN custom axiom in FmkTables module: {name}" :: violations
    | .thmInfo _ =>
      theoremCount := theoremCount + 1
      for v in checkAxiomsForDecl env "theorem" name do
        violations := v :: violations
    | .defnInfo _ =>
      if isCompilerLcnfStage name then
        continue
      defnCount := defnCount + 1
      for v in checkAxiomsForDecl env "definition" name do
        violations := v :: violations
    | .opaqueInfo _ =>
      opaqueCount := opaqueCount + 1
      for v in checkAxiomsForDecl env "opaque declaration" name do
        violations := v :: violations
    | _ =>
      pure ()

  IO.println s!"AxiomAudit: checked {theoremCount} theorems, {defnCount} definitions, {opaqueCount} opaques, {customAxioms.length} custom axioms in FmkTables modules."
  if theoremCount == 0 then
    throw <| IO.userError "AxiomAudit FAILED: zero theorems found in FmkTables!"
  if !violations.isEmpty then
    for v in violations.reverse do
      IO.eprintln v
    throw <| IO.userError s!"AxiomAudit FAILED with {violations.length} violation(s)."
  IO.println "AxiomAudit PASSED: 0 non-standard axioms."

#eval main
