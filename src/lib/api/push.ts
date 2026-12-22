/**
 * Phone push settings (BE-04, `_v2/contracts/core.md` §5.1): `GET` / `PATCH /api/push/settings/` with the owner's token.
 * For an owner `kinds` are the same switches as `notifications/settings/` (browser and phone follow one set), so the
 * Notifications page keeps saving those there and uses this only for quiet hours and the message preview.
 */
import { authedRequest } from "./http";

export type QuietMode = "off" | "work_hours" | "custom";

export interface PushSettings {
  /** False while the server has no Firebase keys: phones then rely on the live channel only. */
  enabled: boolean;
  kinds: { chat: boolean; task: boolean; approval: boolean; alert: boolean };
  quiet: { mode: QuietMode; start: string; end: string };
  /** Show the message text in the phone notification. */
  preview: boolean;
}

export interface PushSettingsPatch {
  quiet?: Partial<PushSettings["quiet"]>;
  preview?: boolean;
  kinds?: Partial<PushSettings["kinds"]>;
}

export function getPushSettings(signal?: AbortSignal): Promise<PushSettings> {
  return authedRequest<PushSettings>("/api/push/settings/", { signal });
}

export function savePushSettings(patch: PushSettingsPatch): Promise<PushSettings> {
  return authedRequest<PushSettings>("/api/push/settings/", { method: "PATCH", body: patch });
}
