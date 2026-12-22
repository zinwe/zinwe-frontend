/**
 * BE-07 (core §6, member-api M5): the web app's version, sent as `X-Zinwe-App: web/<version>` by the member web.
 * A build may set `VITE_APP_VERSION`; otherwise this constant is used. Bump it with each web release that the
 * server's `web` row may require (an old tab then gets 426 `update_required` and asks for a reload).
 */
export const WEB_VERSION = "1.7.0";

/** `web/1.7.0` (core §6 header format for the web). */
export function webAppHeader(version: string): string {
  const v = version.trim() || WEB_VERSION;
  return `web/${v}`.slice(0, 60);
}
