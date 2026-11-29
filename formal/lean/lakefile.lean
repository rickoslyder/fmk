import Lake
open Lake DSL

package fmkTables where
  leanOptions := #[
    ⟨`autoImplicit, false⟩
  ]

@[default_target]
lean_lib FmkTables where
  roots := #[`FmkTables]
