/**
 * BE-07 (core §6, member-api M5): the web app's version, sent as `X-Zinwe-App: web/<version>` by the member web.
 * The build sets `VITE_APP_VERSION` from package.json's `version` (vite.config.ts, L77 F7/F9 (5)); the lead bumps
 * package.json at each release. A build without it (or with a placeholder like 0.0.0) uses `WEB_VERSION`.
 * If the server's `web` row ever asks for more than this, an old tab gets 426 `update_required` and asks for a reload.
 */
export const WEB_VERSION = "1.7.0";

/** The version a build carries: a real `x.y.z` (with an optional `-tag`), else `WEB_VERSION`. */
export function pickAppVersion(raw: string | undefined | null): string {
  const v = (raw ?? "").trim();
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(v) || /^0\.0\.0(?:\D|$)/.test(v)) return WEB_VERSION;
  return v;
}

/** This build's version. `import.meta.env` is Vite's; under plain Node (the unit tests) it is absent. */
export const APP_VERSION: string = pickAppVersion((import.meta as { env?: { VITE_APP_VERSION?: string } }).env?.VITE_APP_VERSION);

/** `web/1.7.0` (core §6 header format for the web). */
export function webAppHeader(version: string): string {
  const v = version.trim() || WEB_VERSION;
  return `web/${v}`.slice(0, 60);
}
