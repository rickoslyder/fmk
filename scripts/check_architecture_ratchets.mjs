#!/usr/bin/env node
/**
 * AST & Lexical Architecture Ratchets for FMK.
 *
 * Enforces:
 *  1. 0 explicit `any` in src/ (TypeScript Compiler API AST)
 *  2. 0 `eval`, `Function(...)`, `new Function(...)`, `dangerouslySetInnerHTML` in src/
 *  3. 0 raw `fetch` (including globalThis.fetch, self.fetch, window.fetch, aliases, destructuring)
 *     outside the Layer-0 HTTP primitive (src/lib/core/http.ts)
 *  4. 0 hardcoded `/home/...` paths anywhere in source, scripts, tests, formal, or workflows
 *  5. Full Lean 4 lexer banning `sorry`, `axiom`, `native_decide`, `sorryAx`,
 *     `ofReduceBool`, `trustCompiler` across all Lean files under formal/lean while accurately handling:
 *       - nested block comments `/- ... /- ... -/ ... -/` and line comments `-- ...`
 *       - raw strings `r"..."`, `r#"..."#`, `r##"..."##`
 *       - interpolated strings `s!"...{expr}..."` WITHOUT blanking `{...}` interpolations
 *       - hex/escape sequences (`\x22`, `\"`, `\\`) and char literals (`'"'`, `'\''`)
 *  6. Live Lean export drift check (`scripts/export_state_tables.mjs --check`)
 *  7. Lean AxiomAudit execution (`lake env lean AxiomAudit.lean`)
 *  8. TLA+ v1.7.4 + exact SHA-256 pin verification
 */

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

export const EXCLUDED_DIRS = new Set([
  "node_modules",
  ".next",
  ".lake",
  "__pycache__",
  "states",
  ".git",
  "out",
  "coverage",
]);

export const SOLE_FETCH_OWNER_REL = path.normalize("src/lib/core/http.ts");
export const EXPECTED_TLA_VERSION = "tla2tools-v1.7.4.jar";
export const EXPECTED_TLA_SHA256 =
  "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";

export const FORBIDDEN_LEAN_IDENTIFIERS = new Set([
  "sorry",
  "admit",
  "axiom",
  "native_decide",
  "sorryAx",
  "ofReduceBool",
  "trustCompiler",
]);

const GLOBAL_OBJECTS = new Set(["globalThis", "window", "self", "global"]);
const DYNAMIC_CODE_NAMES = new Set(["eval", "Function"]);
const DANGEROUS_DOM_SINKS = new Set([
  "innerHTML",
  "outerHTML",
  "insertAdjacentHTML",
]);
const UNSAFE_URI_PREFIXES = [
  "javascript:",
  "vbscript:",
  "data:image/svg+xml",
  "data:text/html",
  "data:application/javascript",
  "data:text/javascript",
  "data:application/xhtml+xml",
];

function unwrapExpr(expr) {
  let cur = expr;
  while (cur) {
    if (
      ts.isParenthesizedExpression(cur) ||
      ts.isAsExpression(cur) ||
      ts.isTypeAssertionExpression(cur) ||
      ts.isNonNullExpression(cur) ||
      ts.isSatisfiesExpression(cur)
    ) {
      cur = cur.expression;
      continue;
    }
    break;
  }
  return cur;
}

function getStaticStringValue(expr) {
  const inner = unwrapExpr(expr);
  if (!inner) return null;
  if (ts.isStringLiteral(inner) || ts.isNoSubstitutionTemplateLiteral(inner)) {
    return inner.text;
  }
  return null;
}

function getStaticPropertyName(nameNode) {
  if (!nameNode) return null;
  if (ts.isIdentifier(nameNode)) return nameNode.text;
  if (ts.isStringLiteral(nameNode) || ts.isNoSubstitutionTemplateLiteral(nameNode)) {
    return nameNode.text;
  }
  if (ts.isComputedPropertyName(nameNode)) {
    return getStaticStringValue(nameNode.expression);
  }
  return null;
}

function isUnsafeLiteralUri(raw) {
  if (typeof raw !== "string") return false;
  const normalized = raw.replace(/[\u0000-\u0020]+/g, "").toLowerCase();
  return UNSAFE_URI_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

function getLineCol(sourceFile, pos) {
  const { line, character } = sourceFile.getLineAndCharacterOfPosition(pos);
  return { line: line + 1, col: character + 1 };
}

function isPropertyOrTypeNamePosition(node) {
  const parent = node.parent;
  if (!parent) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return true;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return true;
  if (ts.isPropertySignature(parent) && parent.name === node) return true;
  if (ts.isPropertyDeclaration(parent) && parent.name === node) return true;
  if (ts.isMethodDeclaration(parent) && parent.name === node) return true;
  if (ts.isMethodSignature(parent) && parent.name === node) return true;
  if (ts.isTypeReferenceNode(parent) && parent.typeName === node) return true;
  if (ts.isTypeQueryNode(parent) && parent.exprName === node) return true;
  if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)) return true;
  if (ts.isBindingElement(parent) && parent.propertyName === node) return true;
  if (ts.isJsxAttribute(parent) && parent.name === node) return true;
  if (ts.isLabeledStatement(parent) && parent.label === node) return true;
  return false;
}

function isDeclarationName(node) {
  const parent = node.parent;
  if (!parent) return false;
  if (ts.isFunctionDeclaration(parent) && parent.name === node) return true;
  if (ts.isClassDeclaration(parent) && parent.name === node) return true;
  if (ts.isInterfaceDeclaration(parent) && parent.name === node) return true;
  if (ts.isTypeAliasDeclaration(parent) && parent.name === node) return true;
  if (ts.isParameter(parent) && parent.name === node) return true;
  if (ts.isVariableDeclaration(parent) && parent.name === node) return true;
  if (ts.isBindingElement(parent) && parent.name === node && !parent.propertyName) {
    return false; // handled specifically for destructuring from globalThis/self/window
  }
  return false;
}

function isGlobalObjectExpr(expr) {
  const inner = unwrapExpr(expr);
  return Boolean(inner && ts.isIdentifier(inner) && GLOBAL_OBJECTS.has(inner.text));
}

function isDocumentObjectExpr(expr) {
  const inner = unwrapExpr(expr);
  if (!inner) return false;
  if (ts.isIdentifier(inner) && inner.text === "document") return true;
  if (
    ts.isPropertyAccessExpression(inner) &&
    isGlobalObjectExpr(inner.expression) &&
    inner.name.text === "document"
  ) {
    return true;
  }
  return false;
}

/**
 * Pure TypeScript AST scanner used by both the CLI ratchet and unit tests.
 */
export function scanTypeScriptSource(code, relFilePath) {
  const normalizedRel = path.normalize(relFilePath);
  const allowRawFetch = normalizedRel === SOLE_FETCH_OWNER_REL;
  const scriptKind = normalizedRel.endsWith(".tsx")
    ? ts.ScriptKind.TSX
    : ts.ScriptKind.TS;

  const sourceFile = ts.createSourceFile(
    normalizedRel,
    code,
    ts.ScriptTarget.Latest,
    true,
    scriptKind
  );

  const violations = [];
  const push = (rule, node, detail) => {
    const { line, col } = getLineCol(sourceFile, node.getStart(sourceFile));
    violations.push({
      file: normalizedRel,
      line,
      col,
      rule,
      detail,
    });
  };

  function visit(node) {
    // 1. Zero explicit `any`
    if (node.kind === ts.SyntaxKind.AnyKeyword) {
      push("no-explicit-any", node, "Explicit `any` type is forbidden");
    }

    // 2. Zero dangerouslySetInnerHTML, DOM HTML sinks, and unsafe literal JSX href/src
    if (ts.isJsxAttribute(node)) {
      const attrName = ts.isIdentifier(node.name)
        ? node.name.text
        : node.name.getText(sourceFile);
      if (attrName === "dangerouslySetInnerHTML") {
        push("no-dangerous-sink", node, "dangerouslySetInnerHTML is forbidden");
      } else if ((attrName === "href" || attrName === "src") && node.initializer) {
        let literalValue = null;
        if (ts.isStringLiteral(node.initializer)) {
          literalValue = node.initializer.text;
        } else if (
          ts.isJsxExpression(node.initializer) &&
          node.initializer.expression
        ) {
          literalValue = getStaticStringValue(node.initializer.expression);
        }
        if (literalValue !== null && isUnsafeLiteralUri(literalValue)) {
          push(
            "no-dangerous-sink",
            node,
            `Unsafe literal JSX ${attrName} URI is forbidden`
          );
        }
      }
    }

    if (ts.isPropertyAssignment(node)) {
      const propName = getStaticPropertyName(node.name);
      if (propName === "dangerouslySetInnerHTML") {
        push("no-dangerous-sink", node, "dangerouslySetInnerHTML is forbidden");
      } else if (propName === "href" || propName === "src") {
        const val = getStaticStringValue(node.initializer);
        if (val !== null && isUnsafeLiteralUri(val)) {
          push(
            "no-dangerous-sink",
            node,
            `Unsafe literal ${propName} URI in object literal is forbidden`
          );
        }
      }
    }

    if (
      ts.isShorthandPropertyAssignment(node) &&
      node.name.text === "dangerouslySetInnerHTML"
    ) {
      push("no-dangerous-sink", node, "dangerouslySetInnerHTML is forbidden");
    }

    if (ts.isPropertyAccessExpression(node)) {
      const prop = node.name.text;
      if (prop === "dangerouslySetInnerHTML") {
        push("no-dangerous-sink", node, "dangerouslySetInnerHTML is forbidden");
      } else if (DANGEROUS_DOM_SINKS.has(prop)) {
        push("no-dangerous-sink", node, `DOM HTML sink .${prop} is forbidden`);
      } else if (
        (prop === "write" || prop === "writeln") &&
        isDocumentObjectExpr(node.expression)
      ) {
        push("no-dangerous-sink", node, `document.${prop}() is forbidden`);
      }
    }

    if (ts.isElementAccessExpression(node)) {
      const key = getStaticStringValue(node.argumentExpression);
      if (key === "dangerouslySetInnerHTML") {
        push("no-dangerous-sink", node, "dangerouslySetInnerHTML is forbidden");
      } else if (key !== null && DANGEROUS_DOM_SINKS.has(key)) {
        push("no-dangerous-sink", node, `DOM HTML sink ["${key}"] is forbidden`);
      } else if (
        (key === "write" || key === "writeln") &&
        isDocumentObjectExpr(node.expression)
      ) {
        push("no-dangerous-sink", node, `document["${key}"]() is forbidden`);
      }
    }

    // 3. Zero eval / Function constructor (calls, new, aliases, property/bracket access, destructuring)
    if (
      ts.isIdentifier(node) &&
      DYNAMIC_CODE_NAMES.has(node.text) &&
      !isPropertyOrTypeNamePosition(node) &&
      !isDeclarationName(node)
    ) {
      const parent = node.parent;
      const isBindingName = parent && ts.isBindingElement(parent) && parent.name === node;
      if (!isBindingName) {
        push("no-dynamic-code", node, `Reference/call to ${node.text} is forbidden`);
      }
    }

    if (
      ts.isPropertyAccessExpression(node) &&
      isGlobalObjectExpr(node.expression) &&
      DYNAMIC_CODE_NAMES.has(node.name.text)
    ) {
      push(
        "no-dynamic-code",
        node,
        `Access to ${node.expression.getText(sourceFile)}.${node.name.text} is forbidden`
      );
    }

    if (
      ts.isElementAccessExpression(node) &&
      isGlobalObjectExpr(node.expression)
    ) {
      const key = getStaticStringValue(node.argumentExpression);
      if (key !== null && DYNAMIC_CODE_NAMES.has(key)) {
        push(
          "no-dynamic-code",
          node,
          `Bracket access to ${node.expression.getText(sourceFile)}["${key}"] is forbidden`
        );
      }
    }

    // Destructuring from globalThis / window / self / global (variable declarations)
    if (
      ts.isVariableDeclaration(node) &&
      ts.isObjectBindingPattern(node.name) &&
      node.initializer &&
      isGlobalObjectExpr(node.initializer)
    ) {
      for (const elem of node.name.elements) {
        const propName = elem.propertyName
          ? getStaticPropertyName(elem.propertyName)
          : ts.isIdentifier(elem.name)
            ? elem.name.text
            : null;
        if (propName !== null && DYNAMIC_CODE_NAMES.has(propName)) {
          push(
            "no-dynamic-code",
            elem,
            `Destructuring ${propName} from ${node.initializer.getText(sourceFile)} is forbidden`
          );
        }
        if (!allowRawFetch && propName === "fetch") {
          push(
            "no-raw-fetch",
            elem,
            `Destructuring fetch from ${node.initializer.getText(sourceFile)} is forbidden outside ${SOLE_FETCH_OWNER_REL}`
          );
        }
      }
    }

    // Assignment destructuring from globalThis / window / self / global: ({ fetch: f, eval: e } = globalThis)
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isObjectLiteralExpression(node.left) &&
      isGlobalObjectExpr(node.right)
    ) {
      for (const prop of node.left.properties) {
        const propName =
          ts.isPropertyAssignment(prop)
            ? getStaticPropertyName(prop.name)
            : ts.isShorthandPropertyAssignment(prop)
              ? prop.name.text
              : null;
        if (propName !== null && DYNAMIC_CODE_NAMES.has(propName)) {
          push(
            "no-dynamic-code",
            prop,
            `Destructuring ${propName} from ${node.right.getText(sourceFile)} is forbidden`
          );
        }
        if (!allowRawFetch && propName === "fetch") {
          push(
            "no-raw-fetch",
            prop,
            `Destructuring fetch from ${node.right.getText(sourceFile)} is forbidden outside ${SOLE_FETCH_OWNER_REL}`
          );
        }
      }
    }

    // 4. Zero raw fetch outside src/lib/core/http.ts
    if (!allowRawFetch) {
      // 4a. globalThis.fetch / window.fetch / self.fetch / global.fetch (including wrapped/cast expressions)
      if (
        ts.isPropertyAccessExpression(node) &&
        isGlobalObjectExpr(node.expression) &&
        node.name.text === "fetch"
      ) {
        push(
          "no-raw-fetch",
          node,
          `Direct access to ${node.expression.getText(sourceFile)}.fetch is forbidden outside ${SOLE_FETCH_OWNER_REL}`
        );
      }

      // 4b. globalThis["fetch"] / self["fetch"] / window["fetch"] (including wrapped/cast expressions)
      if (
        ts.isElementAccessExpression(node) &&
        isGlobalObjectExpr(node.expression) &&
        getStaticStringValue(node.argumentExpression) === "fetch"
      ) {
        push(
          "no-raw-fetch",
          node,
          `Bracket access to ${node.expression.getText(sourceFile)}["fetch"] is forbidden outside ${SOLE_FETCH_OWNER_REL}`
        );
      }

      // 4c. Standalone identifier `fetch` in value position (direct call or alias like `const f = fetch`)
      if (
        ts.isIdentifier(node) &&
        node.text === "fetch" &&
        !isPropertyOrTypeNamePosition(node) &&
        !isDeclarationName(node)
      ) {
        const parent = node.parent;
        const isBindingName = parent && ts.isBindingElement(parent) && parent.name === node;
        if (!isBindingName) {
          push(
            "no-raw-fetch",
            node,
            `Raw fetch reference/call is forbidden outside ${SOLE_FETCH_OWNER_REL}`
          );
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return violations;
}

function isLeanIdentStart(ch) {
  return (
    (ch >= "a" && ch <= "z") ||
    (ch >= "A" && ch <= "Z") ||
    ch === "_"
  );
}

function isLeanIdentPart(ch) {
  return (
    isLeanIdentStart(ch) ||
    (ch >= "0" && ch <= "9") ||
    ch === "'" ||
    ch === "!" ||
    ch === "?"
  );
}

/**
 * Full Lean 4 lexical scanner that extracts all code-level identifier tokens
 * with 1-based line numbers while properly handling:
 *  - nested block comments `/- ... /- ... -/ ... -/`
 *  - line comments `-- ...`
 *  - raw strings `r"..."`, `r#"..."#`, `r##"..."##`
 *  - interpolated strings `s!"...{expr}..."` WITHOUT blanking `{...}` interpolations
 *  - normal string literals `"..."` with `\"`, `\\`, `\x22`, `\uXXXX` escapes
 *  - character literals `'"'`, `'\''`, `'\x22'`, `'a'`
 */
export function lexLeanIdentifiers(source) {
  const tokens = [];
  const len = source.length;
  let i = 0;
  let line = 1;

  // Stack of active interpolated string contexts: each entry tracks brace depth
  // inside an active `{...}` interpolation of an interpolated string (`s!"..."`).
  const interpBraceStack = [];

  function advance(n = 1) {
    for (let k = 0; k < n && i < len; k++) {
      if (source[i] === "\n") line += 1;
      i += 1;
    }
  }

  function skipLineComment() {
    while (i < len && source[i] !== "\n") {
      advance(1);
    }
  }

  function skipNestedBlockComment() {
    let depth = 1;
    advance(2); // skip "/-"
    while (i < len && depth > 0) {
      if (source[i] === "/" && i + 1 < len && source[i + 1] === "-") {
        depth += 1;
        advance(2);
      } else if (source[i] === "-" && i + 1 < len && source[i + 1] === "/") {
        depth -= 1;
        advance(2);
      } else {
        advance(1);
      }
    }
  }

  function skipEscapeInLiteral() {
    // Assumes source[i] === "\\"
    advance(1);
    if (i >= len) return;
    const esc = source[i];
    if (esc === "x") {
      advance(1);
      for (let h = 0; h < 2 && i < len && /[0-9a-fA-F]/.test(source[i]); h++) {
        advance(1);
      }
    } else if (esc === "u") {
      advance(1);
      for (let h = 0; h < 4 && i < len && /[0-9a-fA-F]/.test(source[i]); h++) {
        advance(1);
      }
    } else {
      advance(1);
    }
  }

  function skipNormalString() {
    advance(1); // opening '"'
    while (i < len) {
      if (source[i] === "\\") {
        skipEscapeInLiteral();
      } else if (source[i] === '"') {
        advance(1);
        return;
      } else {
        advance(1);
      }
    }
  }

  function trySkipRawString() {
    // Matches r"...", r#"..."#, r##"..."##
    if (source[i] !== "r") return false;
    let j = i + 1;
    let hashes = 0;
    while (j < len && source[j] === "#") {
      hashes += 1;
      j += 1;
    }
    if (j >= len || source[j] !== '"') return false;

    // Advance past r###"
    advance(j - i + 1);
    while (i < len) {
      if (source[i] === '"') {
        let match = true;
        for (let h = 1; h <= hashes; h++) {
          if (i + h >= len || source[i + h] !== "#") {
            match = false;
            break;
          }
        }
        if (match) {
          advance(1 + hashes);
          return true;
        }
      }
      advance(1);
    }
    return true;
  }

  function scanInterpolatedStringBody() {
    // Scans string content of s!"..." until unescaped '"' (end of string)
    // OR unescaped '{' (which starts an interpolation expression to be lexed as Lean code!).
    while (i < len) {
      if (source[i] === "\\") {
        skipEscapeInLiteral();
      } else if (source[i] === '"') {
        advance(1);
        return;
      } else if (source[i] === "{") {
        advance(1);
        interpBraceStack.push(0); // entering interpolation expression at inner brace depth 0
        return;
      } else {
        advance(1);
      }
    }
  }

  function trySkipCharLiteral() {
    // Lean char literal: 'a', '"', '\'', '\x22', '\u0022', '\n'
    // Must not mistake trailing prime in identifier (identifiers are already lexed as a whole).
    if (source[i] !== "'") return false;
    if (i + 1 >= len) return false;

    const saveI = i;
    const saveLine = line;
    advance(1); // opening '
    if (source[i] === "\\") {
      skipEscapeInLiteral();
    } else if (source[i] !== "'" && source[i] !== "\n") {
      advance(1);
    } else {
      i = saveI;
      line = saveLine;
      return false;
    }
    if (i < len && source[i] === "'") {
      advance(1);
      return true;
    }
    i = saveI;
    line = saveLine;
    return false;
  }

  while (i < len) {
    const ch = source[i];

    // Nested block comment /- ... -/
    if (ch === "/" && i + 1 < len && source[i + 1] === "-") {
      skipNestedBlockComment();
      continue;
    }

    // Line comment -- ...
    if (ch === "-" && i + 1 < len && source[i + 1] === "-") {
      skipLineComment();
      continue;
    }

    // Braces while inside a string interpolation `{ ... }`
    if (interpBraceStack.length > 0) {
      if (ch === "{") {
        interpBraceStack[interpBraceStack.length - 1] += 1;
        advance(1);
        continue;
      }
      if (ch === "}") {
        const top = interpBraceStack[interpBraceStack.length - 1];
        if (top === 0) {
          interpBraceStack.pop();
          advance(1);
          // Resume scanning the enclosing interpolated string literal!
          scanInterpolatedStringBody();
          continue;
        }
        interpBraceStack[interpBraceStack.length - 1] = top - 1;
        advance(1);
        continue;
      }
    }

    // Raw string r"..." or r#"..."#
    if (ch === "r" && trySkipRawString()) {
      continue;
    }

    // Normal string literal "..."
    if (ch === '"') {
      skipNormalString();
      continue;
    }

    // Character literal 'c' / '"' / '\x22'
    if (ch === "'" && trySkipCharLiteral()) {
      continue;
    }

    // Guillemet-quoted Lean identifier «...» (e.g. «sorry», «admit»)
    if (ch === "«") {
      const startLine = line;
      advance(1);
      const innerStart = i;
      while (i < len && source[i] !== "»") {
        advance(1);
      }
      const ident = source.slice(innerStart, i);
      if (i < len && source[i] === "»") {
        advance(1);
      }
      if (ident.length > 0) {
        tokens.push({ ident, line: startLine });
      }
      continue;
    }

    // Identifier (also detects interpolated string prefixes like s!"...", s! "...", m!"...", f!"...")
    if (isLeanIdentStart(ch)) {
      const startLine = line;
      const start = i;
      advance(1);
      while (i < len && isLeanIdentPart(source[i])) {
        advance(1);
      }
      const ident = source.slice(start, i);

      // Interpolated string prefix: `<ident>!\s*"..."` (including whitespace or comments between `!` and `"`)
      if (ident.endsWith("!")) {
        const savedI = i;
        const savedLine = line;
        while (i < len) {
          const c = source[i];
          if (c === " " || c === "\t" || c === "\r" || c === "\n") {
            advance(1);
          } else if (c === "-" && i + 1 < len && source[i + 1] === "-") {
            skipLineComment();
          } else if (c === "/" && i + 1 < len && source[i + 1] === "-") {
            skipNestedBlockComment();
          } else {
            break;
          }
        }
        if (i < len && source[i] === '"') {
          advance(1); // consume opening '"'
          scanInterpolatedStringBody();
          continue;
        }
        i = savedI;
        line = savedLine;
      }

      tokens.push({ ident, line: startLine });
      continue;
    }

    advance(1);
  }

  return tokens;
}

/**
 * Pure Lean file scanner checking for forbidden soundness-breaking identifiers.
 */
export function scanLeanSource(code, relFilePath) {
  const normalizedRel = path.normalize(relFilePath);
  const violations = [];
  const tokens = lexLeanIdentifiers(code);

  for (const tok of tokens) {
    if (FORBIDDEN_LEAN_IDENTIFIERS.has(tok.ident)) {
      violations.push({
        file: normalizedRel,
        line: tok.line,
        col: 1,
        rule: "lean-no-forbidden-token",
        detail: `Forbidden Lean token '${tok.ident}' found in code`,
      });
    }
  }

  return violations;
}

const HARDCODED_HOME_RE = /\/home\/[A-Za-z0-9._-]+/g;

/**
 * Scans text for hardcoded `/home/<user>` paths.
 */
export function scanHardcodedHomePaths(code, relFilePath) {
  const normalizedRel = path.normalize(relFilePath);
  const violations = [];
  const lines = code.split(/\r?\n/);
  for (let idx = 0; idx < lines.length; idx++) {
    HARDCODED_HOME_RE.lastIndex = 0;
    const match = HARDCODED_HOME_RE.exec(lines[idx]);
    if (match) {
      violations.push({
        file: normalizedRel,
        line: idx + 1,
        col: match.index + 1,
        rule: "no-hardcoded-home-path",
        detail: `Hardcoded local home path '${match[0]}' is forbidden`,
      });
    }
  }
  return violations;
}

/**
 * Verifies scripts/run_tla.py pins tla2tools-v1.7.4.jar and exact SHA-256.
 */
export function checkTlaPin(runTlaSource, relFilePath) {
  const violations = [];
  if (!runTlaSource.includes(EXPECTED_TLA_VERSION)) {
    violations.push({
      file: relFilePath,
      line: 1,
      col: 1,
      rule: "tla-version-pin",
      detail: `Missing pinned TLA+ JAR version ${EXPECTED_TLA_VERSION}`,
    });
  }
  if (!runTlaSource.includes(EXPECTED_TLA_SHA256)) {
    violations.push({
      file: relFilePath,
      line: 1,
      col: 1,
      rule: "tla-sha256-pin",
      detail: `Missing pinned TLA+ SHA-256 ${EXPECTED_TLA_SHA256}`,
    });
  }
  return violations;
}

function walkFiles(rootDir, predicate, results = []) {
  if (!fs.existsSync(rootDir)) return results;
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (EXCLUDED_DIRS.has(entry.name)) continue;
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, predicate, results);
    } else if (entry.isFile() && predicate(full)) {
      results.push(full);
    }
  }
  return results;
}

export function runAllRatchets(options = {}) {
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const runExternalTools = options.runExternalTools ?? true;
  const violations = [];

  // 1. TypeScript AST scan over src/**/*.{ts,tsx}
  const tsFiles = walkFiles(
    path.join(repoRoot, "src"),
    (p) => p.endsWith(".ts") || p.endsWith(".tsx")
  );
  for (const full of tsFiles) {
    const rel = path.relative(repoRoot, full);
    const code = fs.readFileSync(full, "utf8");
    violations.push(...scanTypeScriptSource(code, rel));
  }

  // 2. Full Lean lexical scan over formal/lean/**/*.lean
  const leanFiles = walkFiles(
    path.join(repoRoot, "formal", "lean"),
    (p) => p.endsWith(".lean")
  );
  if (leanFiles.length === 0) {
    violations.push({
      file: "formal/lean",
      line: 1,
      col: 1,
      rule: "lean-present",
      detail: "No Lean files found under formal/lean",
    });
  }
  for (const full of leanFiles) {
    const rel = path.relative(repoRoot, full);
    const code = fs.readFileSync(full, "utf8");
    violations.push(...scanLeanSource(code, rel));
  }

  // 3. Hardcoded /home/... path scan across repo text files
  const scanRoots = ["src", "scripts", "tests", "formal", ".github"];
  const textExts = new Set([".ts", ".tsx", ".js", ".mjs", ".py", ".lean", ".tla", ".cfg", ".yml", ".yaml", ".json"]);
  for (const sub of scanRoots) {
    const files = walkFiles(path.join(repoRoot, sub), (p) =>
      textExts.has(path.extname(p))
    );
    for (const full of files) {
      const rel = path.relative(repoRoot, full);
      // Skip the ratchet script & its own test where the regex/sample literal is tested intentionally
      if (
        path.normalize(rel) === path.normalize("scripts/check_architecture_ratchets.mjs") ||
        path.normalize(rel) === path.normalize("tests/ratchets.test.ts")
      ) {
        continue;
      }
      const code = fs.readFileSync(full, "utf8");
      violations.push(...scanHardcodedHomePaths(code, rel));
    }
  }

  // 4. TLA+ v1.7.4 + SHA256 pin check (scripts/run_tla.py and .github/workflows/ci.yml)
  for (const relPinPath of ["scripts/run_tla.py", ".github/workflows/ci.yml"]) {
    const absPinPath = path.join(repoRoot, relPinPath);
    if (!fs.existsSync(absPinPath)) {
      violations.push({
        file: relPinPath,
        line: 1,
        col: 1,
        rule: "tla-pin-file-present",
        detail: `Missing ${relPinPath}`,
      });
    } else {
      violations.push(
        ...checkTlaPin(fs.readFileSync(absPinPath, "utf8"), relPinPath)
      );
    }
  }

  // 5. External formal gates: Lean export --check & Lean AxiomAudit
  if (runExternalTools) {
    try {
      execFileSync(
        process.execPath,
        [path.join(repoRoot, "scripts", "export_state_tables.mjs"), "--check"],
        { cwd: repoRoot, stdio: "pipe" }
      );
    } catch (err) {
      violations.push({
        file: "formal/lean/FmkTables/Generated.lean",
        line: 1,
        col: 1,
        rule: "lean-export-drift",
        detail: `Lean table export drift check failed: ${err.stderr?.toString() || err.message}`,
      });
    }

    const leanDir = path.join(repoRoot, "formal", "lean");
    try {
      // Ensure compiled .olean artifacts are always fresh before running AxiomAudit
      execFileSync("lake", ["build"], {
        cwd: leanDir,
        stdio: "pipe",
      });
      execFileSync("lake", ["env", "lean", "AxiomAudit.lean"], {
        cwd: leanDir,
        stdio: "pipe",
      });
    } catch (err) {
      violations.push({
        file: "formal/lean/AxiomAudit.lean",
        line: 1,
        col: 1,
        rule: "lean-axiom-audit",
        detail: `Lean build / AxiomAudit failed: ${err.stderr?.toString() || err.message}`,
      });
    }
  }

  return {
    ok: violations.length === 0,
    tsFilesScanned: tsFiles.length,
    leanFilesScanned: leanFiles.length,
    violations,
  };
}

// Execute CLI only when invoked directly
const isDirectMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectMain) {
  const skipExternal = process.argv.includes("--static-only");
  const result = runAllRatchets({ runExternalTools: !skipExternal });

  if (!result.ok) {
    console.error(
      `Architecture ratchets FAILED with ${result.violations.length} violation(s):`
    );
    for (const v of result.violations) {
      console.error(`  [${v.rule}] ${v.file}:${v.line}:${v.col} — ${v.detail}`);
    }
    process.exit(1);
  }

  console.log(
    `Architecture ratchets PASSED: ${result.tsFilesScanned} TS/TSX files, ${result.leanFilesScanned} Lean files, 0 violations.`
  );
}
