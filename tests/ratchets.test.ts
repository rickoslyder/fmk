import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  scanTypeScriptSource,
  lexLeanIdentifiers,
  scanLeanSource,
  scanHardcodedHomePaths,
  checkTlaPin,
  runAllRatchets,
  EXPECTED_TLA_SHA256,
  EXPECTED_TLA_VERSION,
} from "../scripts/check_architecture_ratchets.mjs";

describe("Architecture Ratchets: TypeScript AST Scanner", () => {
  it("flags explicit any, eval, Function, and dangerouslySetInnerHTML", () => {
    const badCode = `
      const x: any = 1;
      const y = (0, eval)("1+1");
      const fn = new Function("return 1");
      const fn2 = globalThis.Function("return 2");
      const el = <div dangerouslySetInnerHTML={{ __html: "x" }} />;
    `;
    const violations = scanTypeScriptSource(badCode, "src/example.tsx");
    const rules = new Set(violations.map((v) => v.rule));
    assert.equal(rules.has("no-explicit-any"), true);
    assert.equal(rules.has("no-dynamic-code"), true);
    assert.equal(rules.has("no-dangerous-sink"), true);
    assert.ok(violations.length >= 5);
  });

  it("catches raw fetch, globalThis.fetch, self.fetch, bracket access, aliases, and destructuring outside http.ts", () => {
    const badFetchCode = `
      export async function leak() {
        await fetch("https://example.com");
        await globalThis.fetch("https://example.com");
        await self.fetch("https://example.com");
        await window["fetch"]("https://example.com");
        const alias = fetch;
        const { fetch: stolen } = globalThis;
        return [alias, stolen];
      }
    `;
    const violations = scanTypeScriptSource(badFetchCode, "src/lib/rogue.ts");
    const fetchViolations = violations.filter((v) => v.rule === "no-raw-fetch");
    assert.ok(
      fetchViolations.length >= 6,
      `expected >=6 fetch violations, got ${fetchViolations.length}: ${JSON.stringify(fetchViolations)}`
    );

    // Allowed exclusively inside Layer-0 HTTP primitive src/lib/core/http.ts
    const allowedInHttp = scanTypeScriptSource(
      `export async function ok() { return fetch("https://image.tmdb.org"); }`,
      "src/lib/core/http.ts"
    );
    assert.equal(allowedInHttp.length, 0);

    // Does NOT false-positive on `refetch()` or `type Foo = { fetch?: boolean }`
    const cleanCode = `
      interface Opts { fetch?: boolean; }
      export function run(refetch: () => void, opts: Opts) {
        if (opts.fetch) refetch();
      }
    `;
    assert.equal(scanTypeScriptSource(cleanCode, "src/components/clean.ts").length, 0);
  });
});

describe("Architecture Ratchets: Full Lean 4 Lexer", () => {
  it("ignores forbidden words inside comments, normal/escaped strings, raw strings, and non-interpolated s! text", () => {
    const safeLean = `
      -- sorry axiom native_decide sorryAx ofReduceBool trustCompiler
      /- outer comment
         /- nested sorry axiom -/
         still inside outer: native_decide ofReduceBool trustCompiler
      -/
      def s1 : String := "sorry axiom native_decide"
      def s2 : String := "\\x22 sorry \\" axiom \\\\"
      def s3 : String := r"sorry native_decide"
      def s4 : String := r#" "sorry" axiom "#
      def s5 : String := r##" r#" sorry "# native_decide "##
      def s6 : String := s!"literal sorry and escaped \\{ axiom }"
      def c1 : Char := '"'
      def c2 : Char := '\\''
      theorem ok : 1 + 1 = 2 := by decide
    `;
    const violations = scanLeanSource(safeLean, "formal/lean/Safe.lean");
    assert.deepEqual(violations, []);
  });

  it("catches forbidden tokens INSIDE s!\"{...}\" interpolations and nested braces without blanking interpolations", () => {
    const sneakyInterp = `
      def bad1 : String := s!"value = {sorry}"
      def bad2 : String := s!"nested = { { val := native_decide } } trailing"
      def bad3 : String := s!"double = { s!"inner {trustCompiler}" }"
    `;
    const violations = scanLeanSource(sneakyInterp, "formal/lean/SneakyInterp.lean");
    const caught = violations.map((v) => v.detail);
    assert.equal(violations.length, 3, `expected 3 violations, got: ${JSON.stringify(caught)}`);
    assert.ok(caught.some((d) => d.includes("'sorry'")));
    assert.ok(caught.some((d) => d.includes("'native_decide'")));
    assert.ok(caught.some((d) => d.includes("'trustCompiler'")));
  });

  it("catches forbidden tokens immediately following char literal '\"' and \\x22 escapes", () => {
    const trickyLiterals = `
      def quoteChar : Char := '"'
      theorem badAfterChar : True := sorry
      def escapedQuote : String := "\\x22"
      axiom badAfterHexEscape : False
      def badKernelFlag := Lean.ofReduceBool
      def badSorryAx := sorryAx
    `;
    const violations = scanLeanSource(trickyLiterals, "formal/lean/Tricky.lean");
    const idents = lexLeanIdentifiers(trickyLiterals).map((t) => t.ident);
    assert.ok(idents.includes("sorry"));
    assert.ok(idents.includes("axiom"));
    assert.ok(idents.includes("ofReduceBool"));
    assert.ok(idents.includes("sorryAx"));
    assert.equal(violations.length, 4);
  });
});

describe("Architecture Ratchets: Home Path Guard, TLA+ Pin & Live Repo Check", () => {
  it("flags hardcoded /home/<user> paths and missing TLA+ v1.7.4 SHA256 pin", () => {
    const homePrefix = "/" + "home" + "/alice/secret";
    const pathViolations = scanHardcodedHomePaths(
      `const p = "${homePrefix}";`,
      "scripts/bad.mjs"
    );
    assert.equal(pathViolations.length, 1);
    assert.equal(pathViolations[0].rule, "no-hardcoded-home-path");

    assert.equal(checkTlaPin("no jar here", "scripts/run_tla.py").length, 2);
    assert.equal(
      checkTlaPin(`${EXPECTED_TLA_VERSION} ${EXPECTED_TLA_SHA256}`, "scripts/run_tla.py").length,
      0
    );
  });

  it("passes live static ratchets across the entire repository with 0 violations", () => {
    const res = runAllRatchets({ runExternalTools: false });
    assert.equal(res.ok, true, `unexpected violations: ${JSON.stringify(res.violations)}`);
    assert.ok(res.tsFilesScanned > 50);
    assert.ok(res.leanFilesScanned >= 4);
  });
});
