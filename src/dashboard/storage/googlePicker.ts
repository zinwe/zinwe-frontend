/**
 * v1.8 U9 (Should): "Add from Google Drive" with Google's own Picker (spec v18 §3.6). The access token comes from
 * Google Identity Services in this browser, lives in memory for the one pick, and never reaches our server (v18 §2
 * rule 5; there is no server Picker token). Our server only gets the ids the owner picked (`import-drive/`), and
 * opens them with its own `drive.file` grant, which the Picker extends to exactly those files.
 *
 * Off unless GET /api/drive/ says `picker.enabled` with a client id, API key and app id (the config flag).
 */
import type { DrivePicker } from "../../lib/api/drive";

export const GIS_SRC = "https://accounts.google.com/gsi/client";
export const GAPI_SRC = "https://apis.google.com/js/api.js";
export const PICKER_SCOPE = "https://www.googleapis.com/auth/drive.file";
/** import-drive takes at most 20 ids (v18 §3.9.3). */
export const PICKER_MAX = 20;

interface TokenAnswer {
  access_token?: string;
  error?: string;
}
interface TokenClient {
  requestAccessToken(opts?: { prompt?: string }): void;
}
interface PickerDoc {
  id?: string;
  name?: string;
  mimeType?: string;
}
interface PickerData {
  action?: string;
  docs?: PickerDoc[];
}
interface PickerBuilder {
  addView(v: unknown): PickerBuilder;
  enableFeature(f: unknown): PickerBuilder;
  setMaxItems(n: number): PickerBuilder;
  setOAuthToken(t: string): PickerBuilder;
  setDeveloperKey(k: string): PickerBuilder;
  setAppId(a: string): PickerBuilder;
  setTitle(t: string): PickerBuilder;
  setCallback(fn: (d: PickerData) => void): PickerBuilder;
  build(): { setVisible(v: boolean): void };
}
interface GoogleNs {
  accounts: {
    oauth2: {
      initTokenClient(cfg: {
        client_id: string;
        scope: string;
        login_hint?: string;
        callback: (r: TokenAnswer) => void;
        error_callback?: (e: { type?: string }) => void;
      }): TokenClient;
    };
  };
  picker: {
    PickerBuilder: new () => PickerBuilder;
    DocsView: new (viewId?: unknown) => { setIncludeFolders(v: boolean): unknown; setSelectFolderEnabled(v: boolean): unknown };
    ViewId: { DOCS: unknown };
    Feature: { MULTISELECT_ENABLED: unknown };
    Action: { PICKED: string; CANCEL: string };
  };
}
interface GapiNs {
  load(name: string, cb: { callback: () => void; onerror?: () => void }): void;
}

type GoogleWindow = Window & { google?: GoogleNs; gapi?: GapiNs };

const loading = new Map<string, Promise<void>>();

function loadScript(src: string): Promise<void> {
  const had = loading.get(src);
  if (had) return had;
  const p = new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      loading.delete(src);
      reject(new Error("Google's file picker couldn't load. Check your connection and try again."));
    };
    document.head.appendChild(s);
  });
  loading.set(src, p);
  return p;
}

let pickerReady: Promise<void> | null = null;

/** Load Google's two scripts and the Picker module. Called as the target sheet opens, so the tap keeps its gesture. */
export function preparePicker(): Promise<void> {
  if (pickerReady) return pickerReady;
  pickerReady = Promise.all([loadScript(GIS_SRC), loadScript(GAPI_SRC)])
    .then(
      () =>
        new Promise<void>((resolve, reject) => {
          const g = (window as GoogleWindow).gapi;
          if (!g) return reject(new Error("Google's file picker couldn't load. Try again."));
          g.load("picker", { callback: () => resolve(), onerror: () => reject(new Error("Google's file picker couldn't load. Try again.")) });
        }),
    )
    .catch((e: unknown) => {
      pickerReady = null;
      throw e;
    });
  return pickerReady;
}

/**
 * Ask Google for a short `drive.file` token for this browser, then show the Picker. → the picked Drive file ids and
 * the names of picked Google Docs / Sheets / Slides that were left out (empty when the owner cancels). The token is
 * dropped when this returns (never stored, never sent to Zinwe).
 */
export async function pickDriveFiles(cfg: DrivePicker, loginHint: string | null): Promise<PickAnswer> {
  if (!cfg.enabled) return { ids: [], left: [] };
  await preparePicker();
  const google = (window as GoogleWindow).google;
  if (!google?.accounts?.oauth2 || !google.picker) throw new Error("Google's file picker couldn't load. Try again.");
  const token = await new Promise<string>((resolve, reject) => {
    const client = google.accounts.oauth2.initTokenClient({
      client_id: cfg.client_id,
      scope: PICKER_SCOPE,
      login_hint: loginHint ?? undefined,
      callback: (r) => (r.access_token ? resolve(r.access_token) : reject(new Error("Google didn't allow the file picker. Nothing was added."))),
      error_callback: () => reject(new Error("The Google window was closed. Nothing was added.")),
    });
    client.requestAccessToken({ prompt: "" });
  });
  return new Promise<PickAnswer>((resolve) => {
    const view = new google.picker.DocsView(google.picker.ViewId.DOCS);
    view.setIncludeFolders(false);
    view.setSelectFolderEnabled(false);
    const picker = new google.picker.PickerBuilder()
      .addView(view)
      .enableFeature(google.picker.Feature.MULTISELECT_ENABLED)
      .setMaxItems(PICKER_MAX)
      .setOAuthToken(token)
      .setDeveloperKey(cfg.api_key)
      .setAppId(cfg.app_id)
      .setTitle("Pick files to add to Zinwe")
      .setCallback((data) => {
        if (data.action === google.picker.Action.PICKED) {
          resolve(pickAnswer(data));
        } else if (data.action === google.picker.Action.CANCEL) {
          resolve({ ids: [], left: [] });
        }
      })
      .build();
    picker.setVisible(true);
  });
}

export interface PickAnswer {
  /** Drive file ids to send to import-drive (unique, at most 20). */
  ids: string[];
  /** Names of picked files Zinwe can't add (Google Docs, Sheets, Slides, folders: no bytes to download). */
  left: string[];
}

/**
 * Google's own formats (Docs, Sheets, Slides, Forms …) and folders have no bytes to download, and be-drive refuses
 * them (`_picked`: every `application/vnd.google-apps.*`). import-drive is all or nothing, so one of them in the pick
 * would fail the whole batch with `not_picked`; they are left out here and named to the owner instead.
 */
export function isGoogleFormat(mimeType: unknown): boolean {
  return typeof mimeType === "string" && mimeType.startsWith("application/vnd.google-apps.");
}

/** A Picker answer → the ids to import and the names left out. Exported for tests. */
export function pickAnswer(data: { docs?: Array<{ id?: unknown; name?: unknown; mimeType?: unknown }> }): PickAnswer {
  const ids: string[] = [];
  const left: string[] = [];
  for (const d of data.docs ?? []) {
    if (typeof d.id !== "string" || !/^[A-Za-z0-9_-]{5,200}$/.test(d.id)) continue;
    if (isGoogleFormat(d.mimeType)) {
      const name = typeof d.name === "string" && d.name.trim() ? d.name.trim() : "A Google Docs file";
      if (!left.includes(name)) left.push(name);
      continue;
    }
    if (!ids.includes(d.id) && ids.length < PICKER_MAX) ids.push(d.id);
  }
  return { ids, left };
}

/** The ids in a Picker answer (unique, at most 20, Google formats left out). Exported for tests. */
export function pickedIds(data: { docs?: Array<{ id?: unknown; mimeType?: unknown }> }): string[] {
  return pickAnswer(data).ids;
}

/** The owner-facing line for files left out of a pick. */
export function leftOutText(left: readonly string[]): string {
  if (!left.length) return "";
  const names = left.length <= 3 ? left.join(", ") : `${left.slice(0, 3).join(", ")} and ${left.length - 3} more`;
  return `Left out: ${names}. Google Docs, Sheets and Slides can’t be added. Download one from Google Drive as a PDF or Office file, then pick that.`;
}
