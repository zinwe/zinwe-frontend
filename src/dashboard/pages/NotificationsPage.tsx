import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import { usePageMeta } from "../../hooks/usePageMeta";
import {
  errorMessage,
  getNotificationPrefs,
  getPushSettings,
  saveNotificationPrefs,
  savePushSettings,
  type AlertNotifyLevel,
  type NotificationPrefs,
  type PushSettings,
} from "../../lib/api";
import { pushAvailable } from "../../lib/webPush";
import {
  browserNotifyOn,
  needsHomeScreen,
  NOTIFY_SWITCH_EVENT,
  notifyPermission,
  showNotification,
  turnOffHere,
  turnOnHere,
  type NotifyPermission,
} from "../features/browserNotify";
import { useEntitlements } from "../features/entitlements";
import { applyPatch, halfHours, quietPatch, quietSummary, QUIET_CHOICES, withCurrent } from "../features/phoneNotify";
import { SAMPLES_ON } from "../fixtures";
import { getNotifyExtras, saveNotifyExtras, type NotifyExtras } from "../fixtures/settings";
import { ErrorBlock, Sk } from "../ui/States";
import { loadWorkHours } from "../rules/rulesData";
import { useResource } from "../useResource";

/** The two alert switches on the board, as the account's one alert level (server: notifications/settings/). */
function needsOn(level: AlertNotifyLevel): boolean {
  return level !== "off";
}

function worthOn(level: AlertNotifyLevel): boolean {
  return level === "warning" || level === "all";
}

function Toggle({
  label,
  desc,
  on,
  onFlip,
  disabled,
}: {
  label: string;
  desc: string;
  on: boolean;
  onFlip: () => void;
  disabled?: boolean;
}): ReactElement {
  return (
    <div className="zp-nrow">
      <span>
        <b>{label}</b>
        <br />
        <span className="zp-k">{desc}</span>
      </span>
      <button type="button" className="zp-toggle" role="switch" aria-checked={on} aria-label={label} onClick={onFlip} disabled={disabled}>
        <span />
      </button>
    </div>
  );
}

/**
 * Settings → Notifications (board DashSettings #tab=notifications, FR-15): browser notifications in this browser,
 * and what they're for. Replies, Break and End day requests and the alert level are saved on the account (they
 * follow the owner to every browser); the on/off in this browser is per browser, and turning it off here also stops
 * web push here. Daily email: SAMPLE (fixtures/settings).
 */
export default function NotificationsPage(): ReactElement {
  usePageMeta({ title: "Notifications — Settings", description: "What Zinwe notifies you about." });
  const load = useCallback((signal: AbortSignal) => getNotificationPrefs(signal), []);
  const prefs = useResource(load);
  const loadExtras = useCallback((signal: AbortSignal) => getNotifyExtras(signal), []);
  const extras = useResource(loadExtras);
  const { has } = useEntitlements();
  const [saved, setSaved] = useState<NotificationPrefs | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [permission, setPermission] = useState<NotifyPermission>(notifyPermission);
  const [here, setHere] = useState(browserNotifyOn);
  const [whenClosed, setWhenClosed] = useState(false);
  // BE-04: quiet hours and the message preview for the phone app. An older server has no /api/push/: the block stays hidden.
  const loadPush = useCallback((signal: AbortSignal) => getPushSettings(signal), []);
  const push = useResource(loadPush);
  const [pushSaved, setPushSaved] = useState<PushSettings | null>(null);
  const [pushError, setPushError] = useState<string | null>(null);
  const phone = pushSaved ?? push.data;
  // The company's work hours, for the quiet-hours sentence (Rules owns them). Not loaded or refused: the short sentence.
  const loadHours = useCallback((signal: AbortSignal) => loadWorkHours("company", null, signal).catch(() => null), []);
  const hours = useResource(loadHours);
  const saveSeq = useRef(0);

  // The banner can turn them on while this page is open.
  useEffect(() => {
    const sync = () => {
      setPermission(notifyPermission());
      setHere(browserNotifyOn());
    };
    window.addEventListener(NOTIFY_SWITCH_EVENT, sync);
    return () => window.removeEventListener(NOTIFY_SWITCH_EVENT, sync);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void pushAvailable(controller.signal).then((yes) => {
      if (!controller.signal.aborted) setWhenClosed(yes);
    });
    return () => controller.abort();
  }, []);

  const current = saved ?? prefs.data;
  const say = quietSummary(phone?.quiet ?? { mode: "off", start: "", end: "" }, hours.data?.effective ?? null, current ? needsOn(current.alerts) : true);

  const save = async (patch: Partial<NotificationPrefs>) => {
    if (!current) return;
    setError(null);
    setSaved({ ...current, ...patch }); // show it at once; roll back on failure
    try {
      setSaved(await saveNotificationPrefs(patch));
    } catch (err) {
      setSaved(current);
      setError(errorMessage(err));
    }
  };

  const savePhone = async (patch: Parameters<typeof applyPatch>[1]) => {
    if (!phone) return;
    const mine = ++saveSeq.current;
    setPushError(null);
    setPushSaved(applyPatch(phone, patch)); // show it at once; on failure ask the server what it holds
    try {
      const answer = await savePushSettings(patch);
      if (mine === saveSeq.current) setPushSaved(answer);
    } catch (err) {
      if (mine !== saveSeq.current) return; // a later save is in charge of the screen now
      setPushError(errorMessage(err));
      try {
        setPushSaved(await getPushSettings());
      } catch {
        setPushSaved(phone); // the server cannot be asked: the state from before this change
      }
    }
  };

  const saveExtras = async (patch: Partial<NotifyExtras>) => {
    if (!extras.data) return;
    extras.setData({ ...extras.data, ...patch });
    extras.setData(await saveNotifyExtras(patch));
  };

  const turnOn = async () => {
    setPermission(await turnOnHere());
    setHere(browserNotifyOn());
  };

  const on = permission === "granted" && here;
  const browserNote =
    permission === "unsupported"
      ? needsHomeScreen()
        ? "On iPhone and iPad, notifications only work from the Home Screen. In Safari tap Share, then Add to Home Screen, then open Zinwe from there and sign in."
        : "This browser can't show notifications. Try Chrome, Edge or Firefox."
      : permission === "denied"
        ? `Blocked for ${window.location.hostname} in this browser. To allow them, click the icon just left of the address, open the site's settings or permissions, set Notifications to Allow, then reload this page.`
        : on
          ? whenClosed
            ? "You’ll get a notification even when Zinwe is closed."
            : "You’ll get a notification even when Zinwe is in a background tab."
          : whenClosed
            ? "Get a notification even when Zinwe is closed."
            : "Get a notification while Zinwe is open in a background tab.";

  return (
    <section className="z-card zp-card mid" aria-label="Notifications">
      <div className="zp-browser">
        <span>
          <b>Browser notifications</b>
          <br />
          <span className="zp-k">{browserNote}</span>
        </span>
        {permission === "unsupported" ? null : (
          <span className="zp-browser__acts">
            {on ? (
              <>
                <button
                  type="button"
                  className="zp-linkbtn"
                  onClick={() => showNotification("Notifications are on", "This is how Zinwe will let you know.", "zinwe-test")}
                >
                  Send a test
                </button>
                <button
                  type="button"
                  className="zp-linkbtn"
                  onClick={() => {
                    turnOffHere();
                    setHere(false);
                  }}
                >
                  Turn off here
                </button>
              </>
            ) : null}
            <button type="button" className="z-btn sm dark" onClick={() => void turnOn()} disabled={on || permission === "denied"}>
              {on ? "On in this browser" : permission === "denied" ? "Blocked" : "Turn on"}
            </button>
          </span>
        )}
      </div>

      {/* Same three lines, word for word, as the legend on Alerts. */}
      <div role="note" aria-label="How alerts are sorted" className="zp-legend">
        <b style={{ fontSize: 14 }}>How alerts are sorted</b>
        <span>
          <i aria-hidden="true" style={{ background: "#C0331C" }} />
          <span>
            <b>Needs you</b> — a transfer over your limit, a remote-control session, or anything blocked that someone tried again.
          </span>
        </span>
        <span>
          <i aria-hidden="true" style={{ background: "#A84505" }} />
          <span>
            <b>Worth a look</b> — small copies, new software, and blocked sites.
          </span>
        </span>
        <span>
          <i aria-hidden="true" style={{ background: "#404040" }} />
          <span>
            <b>Info</b> — normal activity, nothing to do.
          </span>
        </span>
      </div>

      {error ? (
        <div className="zp-bad" role="alert">
          {error}
        </div>
      ) : null}

      {current === undefined ? (
        prefs.error ? (
          <ErrorBlock title="We couldn't load your choices" message={errorMessage(prefs.error)} onRetry={prefs.reload} />
        ) : (
          <div role="status" aria-busy="true" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <span className="z-sr">Loading your choices…</span>
            {Array.from({ length: 4 }, (_, i) => (
              <div key={i} className="zp-nrow">
                <span style={{ flex: 1, display: "flex", flexDirection: "column", gap: 6 }}>
                  <Sk w="35%" h={12} />
                  <Sk w="60%" h={10} />
                </span>
                <Sk w={44} h={26} style={{ borderRadius: 999 }} />
              </div>
            ))}
          </div>
        )
      ) : (
        <>
          <div className="n7-h">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM11 18h2" />
            </svg>
            <span>
              <b>What Zinwe tells you about</b>
              <span>One set of switches for this browser and the Zinwe app on your phone.</span>
            </span>
          </div>
          {has("team_chat") ? (
            <Toggle label="Replies from your team" desc="When someone answers you in Chat." on={current.chat} onFlip={() => void save({ chat: !current.chat })} />
          ) : null}
          {has("team_chat") ? (
            <Toggle
              label="Tasks"
              desc="When someone asks for help with a task, or finishes one and waits for your OK."
              on={current.tasks ?? true}
              onFlip={() => void save({ tasks: !(current.tasks ?? true) })}
            />
          ) : null}
          {has("work_time") ? (
            <Toggle
              label="Break and End day requests"
              desc="When someone is waiting for your OK. On by default so nobody waits."
              on={current.approvals}
              onFlip={() => void save({ approvals: !current.approvals })}
            />
          ) : null}
          <Toggle
            label="Needs you alerts"
            desc="Tell me as soon as one happens."
            on={needsOn(current.alerts)}
            onFlip={() => void save({ alerts: needsOn(current.alerts) ? "off" : worthOn(current.alerts) ? "warning" : "critical" })}
          />
          <Toggle
            label="Worth a look alerts"
            desc={SAMPLES_ON ? "When off, they wait in Alerts and the daily email." : "When off, they wait in Alerts."}
            on={worthOn(current.alerts)}
            onFlip={() => void save({ alerts: worthOn(current.alerts) ? (needsOn(current.alerts) ? "critical" : "off") : "warning" })}
          />
          {/* No digest preference in the API yet (sample, fixtures/settings.ts): not in production builds. */}
          {SAMPLES_ON ? (
            <Toggle
              label="Daily email summary"
              desc="One email at 7 PM with the day’s alerts and hours. Info alerts only show here and in Alerts."
              on={extras.data?.digest ?? false}
              disabled={extras.data === undefined}
              onFlip={() => void saveExtras({ digest: !(extras.data?.digest ?? false) })}
            />
          ) : null}
          {phone ? (
            <>
              <Toggle
                label="Show the message in phone notifications"
                desc="When off, the phone only says “New message from Priya”, without the text."
                on={phone.preview}
                onFlip={() => void savePhone({ preview: !phone.preview })}
              />
              <div className="n7-q" role="group" aria-label="Quiet hours on your phone">
                <span>
                  <b className="t">Quiet hours on your phone</b>
                  <span className="s">In quiet hours, phone notifications arrive without sound or vibration. Nothing is held back or lost.</span>
                </span>
                <div className="n7-seg" role="group" aria-label="When quiet hours apply">
                  {QUIET_CHOICES.map((o) => (
                    <button key={o.value} type="button" aria-pressed={phone.quiet.mode === o.value} onClick={() => phone.quiet.mode !== o.value && void savePhone(quietPatch(phone.quiet, o.value))}>
                      {o.label}
                    </button>
                  ))}
                </div>
                {phone.quiet.mode === "custom" ? (
                  <div className="n7-time">
                    <label htmlFor="n7-from">From</label>
                    <select
                      id="n7-from"
                      value={phone.quiet.start}
                      onChange={(e) => (e.target.value === phone.quiet.end ? setPushError("Pick two different times.") : void savePhone({ quiet: { start: e.target.value } }))}
                    >
                      {withCurrent(halfHours(), phone.quiet.start).map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                    <label htmlFor="n7-to">to</label>
                    <select
                      id="n7-to"
                      value={phone.quiet.end}
                      onChange={(e) => (e.target.value === phone.quiet.start ? setPushError("Pick two different times.") : void savePhone({ quiet: { end: e.target.value } }))}
                    >
                      {withCurrent(halfHours(), phone.quiet.end).map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                    <span>every day</span>
                  </div>
                ) : null}
                {phone.quiet.mode === "off" ? (
                  <span className="s">{quietSummary(phone.quiet).text}</span>
                ) : (
                  <div className="n7-say" role="status">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5Z" />
                    </svg>
                    <span>
                      {say.text} {say.rings ? <b>Needs you alerts still ring.</b> : null}
                    </span>
                  </div>
                )}
                {pushError ? (
                  <div className="zp-bad" role="alert">
                    {pushError}
                  </div>
                ) : null}
              </div>
            </>
          ) : null}
        </>
      )}
    </section>
  );
}
