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

  it("closes all 14 cold-review TypeScript AST ratchet bypasses individually", () => {
    const cases: Array<{ name: string; code: string; expectedRule: string }> = [
      // 1-5: no-dynamic-code bypasses
      {
        name: 'window["eval"] alias',
        code: `const e = window["eval"]; e("1");`,
        expectedRule: "no-dynamic-code",
      },
      {
        name: "standalone Function identifier alias",
        code: `const F = Function; new F("return 1")();`,
        expectedRule: "no-dynamic-code",
      },
      {
        name: "globalThis.Function property alias",
        code: `const F = globalThis.Function; F("return 1")();`,
        expectedRule: "no-dynamic-code",
      },
      {
        name: 'new window["Function"] bracket construct',
        code: `new window["Function"]("return 1")();`,
        expectedRule: "no-dynamic-code",
      },
      {
        name: "destructured eval and Function from globalThis",
        code: `const { eval: e, Function: F } = globalThis; e("1"); F("1")();`,
        expectedRule: "no-dynamic-code",
      },
      // 6-9: no-raw-fetch bypasses
      {
        name: "parenthesized (globalThis).fetch",
        code: `(globalThis).fetch("https://evil.com");`,
        expectedRule: "no-raw-fetch",
      },
      {
        name: "as-cast (globalThis as typeof globalThis).fetch",
        code: `(globalThis as typeof globalThis).fetch("https://evil.com");`,
        expectedRule: "no-raw-fetch",
      },
      {
        name: 'computed property destructuring { ["fetch"]: f } = globalThis',
        code: `const { ["fetch"]: f } = globalThis; f("https://evil.com");`,
        expectedRule: "no-raw-fetch",
      },
      {
        name: "parenthesized initializer destructuring { fetch: f } = (globalThis)",
        code: `const { fetch: f } = (globalThis); f("https://evil.com");`,
        expectedRule: "no-raw-fetch",
      },
      // 10-14: no-dangerous-sink bypasses
      {
        name: 'quoted "dangerouslySetInnerHTML" in JSX spread',
        code: `export const X = () => <div {...{ "dangerouslySetInnerHTML": { __html: "<b>x</b>" } }} />;`,
        expectedRule: "no-dangerous-sink",
      },
      {
        name: 'computed ["dangerouslySetInnerHTML"] in JSX spread',
        code: `export const X = () => <div {...{ ["dangerouslySetInnerHTML"]: { __html: "<b>x</b>" } }} />;`,
        expectedRule: "no-dangerous-sink",
      },
      {
        name: "el.innerHTML assignment",
        code: `export function f(el: HTMLElement, s: string) { el.innerHTML = s; }`,
        expectedRule: "no-dangerous-sink",
      },
      {
        name: 'unsafe literal JSX <a href="javascript:alert(1)">',
        code: `export const X = () => <a href="javascript:alert(1)">click</a>;`,
        expectedRule: "no-dangerous-sink",
      },
      {
        name: 'unsafe literal JSX <img src="data:image/svg+xml;base64,...">',
        code: `export const X = () => <img src="data:image/svg+xml;base64,PHN2Zz4=" alt="" />;`,
        expectedRule: "no-dangerous-sink",
      },
    ];

    for (const tc of cases) {
      const violations = scanTypeScriptSource(tc.code, "src/components/Probe.tsx");
      assert.ok(
        violations.some((v) => v.rule === tc.expectedRule),
        `Bypass not caught [${tc.name}]: expected rule '${tc.expectedRule}', got ${JSON.stringify(violations)}`
      );
    }

    // Also verify extra DOM sinks & assignment destructuring
    assert.ok(
      scanTypeScriptSource(
        `export function f(el: HTMLElement, s: string) { el.outerHTML = s; el.insertAdjacentHTML("beforeend", s); document.write(s); }`,
        "src/components/Extra.tsx"
      ).filter((v) => v.rule === "no-dangerous-sink").length >= 3
    );
    assert.ok(
      scanTypeScriptSource(
        `let e: unknown; ({ eval: e } = (globalThis as typeof globalThis));`,
        "src/components/Extra.tsx"
      ).some((v) => v.rule === "no-dynamic-code")
    );
    // Safe literal JSX href/src must NOT false-positive
    assert.equal(
      scanTypeScriptSource(
        `export const Safe = () => <><a href="https://example.com">ok</a><img src="data:image/png;base64,iVBORw0KGgo=" alt="" /></>;`,
        "src/components/Safe.tsx"
      ).length,
      0
    );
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

  it("catches admit, whitespace/comment s! \"...\" interpolations, anonymous examples, and guillemet-quoted cheats", () => {
    const bypassLean = `
      theorem badAdmit : False := by admit
      example : False := by sorry
      example : False := by admit
      def spaceInterp : String := s! "{(by sorry : Nat)}"
      def newlineInterp : String := s!
        "{(by admit : Nat)}"
      def commentInterp : String := s! /- comment -/ "{sorryAx}"
      def guillemetCheat := «ofReduceBool»
    `;
    const violations = scanLeanSource(bypassLean, "formal/lean/Bypass.lean");
    assert.equal(
      violations.length,
      7,
      `expected 7 violations, got ${violations.length}: ${JSON.stringify(violations)}`
    );
    const details = violations.map((v) => v.detail);
    assert.ok(details.some((d) => d.includes("'admit'")));
    assert.ok(details.some((d) => d.includes("'sorry'")));
    assert.ok(details.some((d) => d.includes("'sorryAx'")));
    assert.ok(details.some((d) => d.includes("'ofReduceBool'")));

    // Whitespace s! "..." with NO interpolation must remain clean (0 false positives)
    const safeSpaceInterp = `
      def msg : String := s! "literal sorry and admit without interpolation"
    `;
    assert.deepEqual(scanLeanSource(safeSpaceInterp, "formal/lean/SafeSpace.lean"), []);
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
