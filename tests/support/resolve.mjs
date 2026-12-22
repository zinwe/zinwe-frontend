/** Test-only resolver: lets node import the app's extensionless `./x` and `./dir` (-> index.ts) specifiers. */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

export async function resolve(specifier, context, next) {
  if ((specifier.startsWith("./") || specifier.startsWith("../")) && !/\.[a-z]+$/i.test(specifier) && context.parentURL) {
    const base = new URL(specifier, context.parentURL);
    for (const suffix of [".ts", "/index.ts"]) {
      const url = new URL(base.href + suffix);
      if (existsSync(fileURLToPath(url))) return next(url.href, context);
    }
  }
  return next(specifier, context);
}

/** Vite's `import.meta.env` does not exist under node: read it as an empty object (TypeScript is stripped after). */
export async function load(url, context, next) {
  const result = await next(url, context);
  if (url.includes("/src/") && result.source) {
    const text = String(result.source);
    if (text.includes("import.meta.env")) return { ...result, source: text.replaceAll("import.meta.env", "({})") };
  }
  return result;
}
