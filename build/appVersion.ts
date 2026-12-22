/**
 * Build step (L77 F7/F9 (5)): the web app's version comes from package.json's `version`. vite.config.ts puts it in
 * `VITE_APP_VERSION` (unless the build already set one), so `src/lib/appVersion.ts` sends `X-Zinwe-App: web/<version>`.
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

/** Set `VITE_APP_VERSION` from package.json once (an explicit environment value wins). Returns the value used. */
export function applyAppVersion(env: Record<string, string | undefined>, packageJsonPath: URL | string): string {
  const given = env.VITE_APP_VERSION?.trim()
  if (given) return given
  const v = packageVersion(readFileSync(packageJsonPath, 'utf8'))
  if (v) env.VITE_APP_VERSION = v
  return v
}
