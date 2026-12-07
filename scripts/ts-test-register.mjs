import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { registerHooks } from "node:module";
import ts from "typescript";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC_ROOT = path.join(REPO_ROOT, "src");

const CANDIDATE_EXTENSIONS = [".ts", ".tsx", ".mts", ".js", ".mjs", ".json"];

function resolveFilePath(basePath) {
  if (fs.existsSync(basePath) && fs.statSync(basePath).isFile()) {
    return basePath;
  }
  for (const ext of CANDIDATE_EXTENSIONS) {
    const withExt = basePath + ext;
    if (fs.existsSync(withExt) && fs.statSync(withExt).isFile()) {
      return withExt;
    }
  }
  if (fs.existsSync(basePath) && fs.statSync(basePath).isDirectory()) {
    for (const ext of [".ts", ".tsx", ".mts", ".js", ".mjs"]) {
      const idx = path.join(basePath, "index" + ext);
      if (fs.existsSync(idx) && fs.statSync(idx).isFile()) {
        return idx;
      }
    }
  }
  return null;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    // Handle @/* path alias from tsconfig.json
    if (specifier.startsWith("@/")) {
      const candidate = resolveFilePath(path.join(SRC_ROOT, specifier.slice(2)));
      if (candidate) {
        return {
          url: pathToFileURL(candidate).href,
          shortCircuit: true,
        };
      }
    }

    // Handle extensionless relative imports in TypeScript files
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL &&
      context.parentURL.startsWith("file:")
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const candidate = resolveFilePath(path.resolve(parentDir, specifier));
      if (candidate) {
        return {
          url: pathToFileURL(candidate).href,
          shortCircuit: true,
        };
      }
    }

    // Handle extensionless next/* subpath imports in ESM (e.g., next/server -> next/server.js)
    if (specifier.startsWith("next/") && !specifier.endsWith(".js") && !specifier.endsWith(".mjs")) {
      try {
        return nextResolve(specifier + ".js", context);
      } catch {
        // Fall through to default resolution
      }
    }

    return nextResolve(specifier, context);
  },

  load(url, context, nextLoad) {
    if (url.startsWith("file:")) {
      const filePath = fileURLToPath(url);
      if (filePath.endsWith(".ts") || filePath.endsWith(".tsx") || filePath.endsWith(".mts")) {
        const source = fs.readFileSync(filePath, "utf8");
        const transpiled = ts.transpileModule(source, {
          fileName: filePath,
          compilerOptions: {
            module: ts.ModuleKind.ESNext,
            target: ts.ScriptTarget.ES2022,
            jsx: ts.JsxEmit.ReactJSX,
            esModuleInterop: true,
            isolatedModules: true,
            sourceMap: false,
          },
        });
        return {
          format: "module",
          source: transpiled.outputText,
          shortCircuit: true,
        };
      }

      if (filePath.endsWith(".json") && !filePath.includes(`${path.sep}node_modules${path.sep}`)) {
        const source = fs.readFileSync(filePath, "utf8");
        return {
          format: "module",
          source: `export default ${source};`,
          shortCircuit: true,
        };
      }
    }

    return nextLoad(url, context);
  },
});
