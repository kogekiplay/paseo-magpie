import { readFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";

const require = createRequire(import.meta.url);
let compiler: typeof import("typescript") | undefined;

// Node strips types from .ts files. JSX in .tsx files needs a separate transform.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.startsWith("file:") || !new URL(url).pathname.endsWith(".tsx")) return nextLoad(url, context);
    const file = new URL(url);
    const ts = compiler ??= require("typescript") as typeof import("typescript");
    const source = ts.transpileModule(readFileSync(file, "utf8"), {
      fileName: file.pathname,
      compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    return { format: "module", shortCircuit: true, source };
  },
});
