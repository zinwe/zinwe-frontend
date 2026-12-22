/**
 * Build step (L77 F7/F9 (5)): the web app's version comes from package.json's `version`. vite.config.ts puts it in
 * `VITE_APP_VERSION` (unless the shell or a `.env*` file already set one), so `src/lib/appVersion.ts` sends `X-Zinwe-App: web/<version>`.
 * The lead bumps package.json at each release.
 */
import { readFileSync } from 'node:fs'

/** `version` from a package.json text; "" when it has none. */
export function packageVersion(json: string): string {
  try {
    const v = (JSON.parse(json) as { version?: unknown }).version
    return typeof v === 'string' ? v.trim() : ''
  } catch {
    return ''
  }
}

/**
 * Set `VITE_APP_VERSION` once. Order (int17 review 3/10): a shell / CI variable, then a `.env*` file's value (`fileEnv`,
 * read by vite.config.ts with Vite's `loadEnv`), then package.json's `version`. Without `fileEnv`, a `.env` value would
 * lose: Vite ranks process.env above `.env` files, and this writes process.env. Returns the value used.
 */
export function applyAppVersion(
  env: Record<string, string | undefined>,
  packageJsonPath: URL | string,
  fileEnv: Record<string, string | undefined> = {},
): string {
  const given = env.VITE_APP_VERSION?.trim()
  if (given) return given
  const fromFile = fileEnv.VITE_APP_VERSION?.trim()
  if (fromFile) {
    env.VITE_APP_VERSION = fromFile
    return fromFile
  }
  const v = packageVersion(readFileSync(packageJsonPath, 'utf8'))
  if (v) env.VITE_APP_VERSION = v
  return v
}
