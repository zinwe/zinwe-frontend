/**
 * F9 (BE-03, core §4.1; board MemberSignIn): email → code → which team (several memberships) → signed in.
 * The consent step (L49) shows inside the member layout right after, so a refreshed tab sees it too.
 * "The web app is off for you" for app_access_off / plan_no_app / member_inactive.
 */
import { useEffect, useState, type FormEvent, type ReactElement } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { usePageMeta } from "../../hooks/usePageMeta";
import { clientInfo, MemberApiError, requestMemberCode, selectMemberTeam, verifyMemberCode } from "../../lib/api/member";
import { cx } from "../../lib/cx";
import { getMemberToken, setMemberToken } from "../../lib/memberSession";
import { AuthShell } from "../../portal/components/AuthShell";
import { FormAlert } from "../../portal/components/FormAlert";
import { OtpInput } from "../../portal/components/OtpInput";
import { otpDigits } from "../../portal/otp";
import { useCountdown } from "../../portal/useCountdown";
import { ZField } from "../../portal/v13/ZField";
import { SIGNIN_COPY, countdown, deviceName, offView, parseVerify, refusalView, validEmail, type TeamChoice } from "../model";
import "../member.css";

const POINTS = ["See what is due today and tick it off", "Chat with your team, same as in the Zinwe app on your PC", "No password. We email you a code each time"] as const;

type Step = { s: "email" } | { s: "code" } | { s: "pick"; pickToken: string; teams: TeamChoice[] } | { s: "off"; code: string; detail: string; company: string; owner: string };

function messageOf(error: unknown): string {
  if (error instanceof MemberApiError) {
    if (error.kind === "network") return SIGNIN_COPY.network;
    if (error.kind === "rate_limited") return SIGNIN_COPY.tooMany;
    return error.message || SIGNIN_COPY.server;
  }
  return SIGNIN_COPY.server;
}

const MailMark = () => (
  <span className="zau-mailmark" aria-hidden="true">
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 6h16v12H4z" />
      <path d="m4 7 8 6 8-6" />
    </svg>
  </span>
);

export default function MemberSignInPage(): ReactElement {
  usePageMeta({ title: "Sign in to your team — Zinwe", description: "Team members: see your tasks and chat with your team in any browser." });
  const navigate = useNavigate();
  const location = useLocation();
  const ended = (location.state as { ended?: string } | null)?.ended ?? "";
  const [step, setStep] = useState<Step>({ s: "email" });
  const [email, setEmail] = useState("");
  const [emailErr, setEmailErr] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const cooldown = useCountdown(0);

  // A wrong code: the boxes were disabled while checking, so put the cursor back in the first one for the next try.
  useEffect(() => {
    if (step.s === "code" && error && !pending) document.getElementById("mb-otp")?.focus();
  }, [step.s, error, pending]);

  if (getMemberToken() && step.s !== "off") return <Navigate to="/member" replace />;

  const signedIn = (raw: unknown) => {
    const v = parseVerify(raw);
    if (v.kind === "signed") {
      setMemberToken(v.data.token);
      navigate("/member", { replace: true });
      return;
    }
    if (v.kind === "choose") {
      setStep({ s: "pick", pickToken: v.pickToken, teams: v.teams });
      return;
    }
    setError(SIGNIN_COPY.server);
  };

  const refused = (e: unknown, company = "", owner = "") => {
    if (e instanceof MemberApiError && e.code) {
      const view = refusalView(e.code, e.message);
      if (view.screen === "off") {
        setStep({ s: "off", code: e.code, detail: e.message, company, owner });
        return;
      }
      if (view.screen === "email") setStep({ s: "email" });
      setError(view.text);
      return;
    }
    setError(messageOf(e));
  };

  const sendCode = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!validEmail(email)) {
      setEmailErr(SIGNIN_COPY.emailBad);
      return;
    }
    setEmailErr("");
    setError(null);
    setPending(true);
    try {
      const out = await requestMemberCode(email.trim());
      cooldown.start(Number(out?.retry_after) || 60);
      setCode("");
      setStep({ s: "code" });
    } catch (e) {
      if (e instanceof MemberApiError && e.kind === "rate_limited") {
        cooldown.start(e.retryAfter ?? 60);
        if (step.s === "email") setStep({ s: "code" });
      }
      setError(messageOf(e));
    } finally {
      setPending(false);
    }
  };

  const verify = async (full: string) => {
    const digits = otpDigits(full);
    if (digits.length !== 6 || pending) return;
    setError(null);
    setPending(true);
    try {
      signedIn(await verifyMemberCode(email.trim(), digits, clientInfo(deviceName(navigator.userAgent))));
    } catch (e) {
      setCode("");
      refused(e);
    } finally {
      setPending(false);
    }
  };

  const pick = async (pickToken: string, team: TeamChoice) => {
    setError(null);
    setPending(true);
    try {
      signedIn(await selectMemberTeam(pickToken, team.memberId, clientInfo(deviceName(navigator.userAgent))));
    } catch (e) {
      refused(e, team.company, team.ownerFirst);
    } finally {
      setPending(false);
    }
  };

  const restart = () => {
    setStep({ s: "email" });
    setCode("");
    setError(null);
  };

  let body: ReactElement;
  if (step.s === "off") {
    const view = offView(step.code, step.detail, step.company, step.owner);
    body = (
      <div className="zau-form mb-off">
        <span className="zau-mailmark mb-off__mark" aria-hidden="true">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="9" />
            <path d="M5.6 5.6 18.4 18.4" />
          </svg>
        </span>
        <div className="zau-head">
          <h1 className="zau-title sm">{view.title}</h1>
          <p className="zau-lede">{view.body}</p>
          {view.ask ? <p className="zau-lede">{view.ask}</p> : null}
        </div>
        <button type="button" className="zau-btn sec full" onClick={restart}>
          Use another email
        </button>
      </div>
    );
  } else if (step.s === "pick") {
    body = (
      <div className="zau-form">
        <div className="zau-head">
          <h1 className="zau-title sm">Which team?</h1>
          <p className="zau-lede">Your email is on more than one team. Pick the one to open now. You can switch later by signing in again.</p>
        </div>
        <ul className="mb-teams">
          {step.teams.map((t) => (
            <li key={t.memberId}>
              <button type="button" className="mb-team" disabled={pending} onClick={() => void pick(step.pickToken, t)}>
                <span className="mb-team__av" aria-hidden="true">
                  {t.company.slice(0, 1).toUpperCase()}
                </span>
                <span className="mb-team__txt">
                  <b>{t.company}</b>
                  {t.ownerFirst ? <span>Owner: {t.ownerFirst}</span> : null}
                </span>
                <span className="mb-team__go" aria-hidden="true">
                  ›
                </span>
              </button>
            </li>
          ))}
        </ul>
        <FormAlert message={error} id="mb-pick-error" />
        <p className="zau-resend">
          <button type="button" className="zau-link" onClick={restart}>
            Use another email
          </button>
        </p>
      </div>
    );
  } else if (step.s === "code") {
    const waiting = cooldown.seconds > 0;
    body = (
      <form
        className="zau-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void verify(code);
        }}
      >
        <MailMark />
        <div className="zau-head">
          <h1 className="zau-title sm">Check your email</h1>
          <p className="zau-lede">
            If <b className="zau-email">{email.trim()}</b> belongs to a Zinwe team member, we sent a code. It works for 10 minutes.
          </p>
        </div>
        <div className="zau-field">
          <OtpInput
            idPrefix="mb-otp"
            label="Code"
            value={code}
            onChange={(next) => {
              setCode(next);
              if (error) setError(null);
            }}
            onComplete={(full) => void verify(full)}
            invalid={Boolean(error)}
            errorId={error ? "mb-otp-error" : undefined}
            disabled={pending}
            autoFocus
          />
        </div>
        <FormAlert message={error} id="mb-otp-error" />
        <button type="submit" className="zau-btn pri full" disabled={pending}>
          {pending ? <span className="zau-spin" aria-hidden="true" /> : null}
          {pending ? "Checking…" : "Sign in"}
        </button>
        <p className="zau-resend">
          No email after a minute? Check spam, or{" "}
          <button type="button" className="zau-link" onClick={() => void sendCode()} disabled={waiting || pending}>
            {waiting ? (
              <>
                Send a new code in <span className="zau-clock">{countdown(cooldown.seconds)}</span>
              </>
            ) : (
              "Send a new code"
            )}
          </button>{" "}
          ·{" "}
          <button type="button" className="zau-link" onClick={restart}>
            Change email
          </button>
        </p>
      </form>
    );
  } else {
    body = (
      <form className="zau-form" onSubmit={(e) => void sendCode(e)} noValidate>
        <MailMark />
        <div className="zau-head">
          <h1 className="zau-title">Sign in to your team</h1>
          <p className="zau-lede">Enter your work email. We will send you a 6-digit code.</p>
        </div>
        {ended ? (
          <p className="zau-note" role="status">
            {ended}
          </p>
        ) : null}
        <ZField error={emailErr} errorId="mb-email-error">
          <label className="zau-lab" htmlFor="mb-email">
            Work email
          </label>
          <input
            id="mb-email"
            name="email"
            type="email"
            inputMode="email"
            autoComplete="username"
            autoFocus
            className={cx("zau-inp", emailErr && "err")}
            placeholder="you@company.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={emailErr ? true : undefined}
            aria-describedby={emailErr ? "mb-email-error" : undefined}
          />
        </ZField>
        <FormAlert message={error} id="mb-email-form-error" />
        <button type="submit" className="zau-btn pri full" disabled={pending}>
          {pending ? <span className="zau-spin" aria-hidden="true" /> : null}
          {pending ? "Sending…" : "Send me a code"}
        </button>
      </form>
    );
  }

  return (
    <AuthShell
      sideTitle="Your tasks and team chat, in any browser."
      points={POINTS}
      sideSmall={
        <>
          For team members. Owners sign in at <Link to="/login">zinwe.io/login</Link>.
        </>
      }
      footer={
        step.s === "email" ? (
          <>
            Team owner? <Link to="/login">Log in to the dashboard</Link>
          </>
        ) : undefined
      }
    >
      {body}
    </AuthShell>
  );
}
