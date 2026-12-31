import { useEffect, useState, useSyncExternalStore } from "react";
import { welcome } from "./welcome";
import { settings, isNative } from "./settings";
import {
  type ProviderInfo,
  authConfig,
  consumeProviderResult,
  describeError,
  finishProviderSignIn,
  providerSignInAvailable,
  requestPasswordReset,
  resetPassword,
  signIn,
  signInWithApple,
  startProviderSignIn,
} from "./account";
import { GoogleLogo } from "./icons";
import { AppleCanceled, appleSignInAvailable } from "./appleSignIn";
import type { InvitePreview } from "./sharing";

type Mode = "login" | "signup" | "forgot" | "reset";

interface Props {
  /** The session ended on its own (expired, password changed elsewhere). */
  signedOut?: boolean;
  /** Present when the screen was opened on purpose and can be dismissed. */
  onClose?: () => void;
  /** Opened from an invite link: says who shared a note, and suggests the invited address. */
  invite?: InvitePreview | null;
}

export function AuthScreen({ signedOut, onClose, invite }: Props) {
  const s = useSyncExternalStore(settings.subscribe, settings.get);
  const [mode, setMode] = useState<Mode>(s.username && !invite ? "login" : "signup");
  const [username, setUsername] = useState(s.username);
  const [email, setEmail] = useState(invite?.email ?? "");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [server, setServer] = useState(s.serverUrl);
  const [editServer, setEditServer] = useState(isNative && !s.serverUrl);
  const [allowSignups, setAllowSignups] = useState(true);
  const [emailOn, setEmailOn] = useState(false);
  const [appleOnServer, setAppleOnServer] = useState(false);
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState<false | "form" | "apple" | "provider">(false);
  const [error, setError] = useState("");

  // Ask the server whether new accounts are allowed, to hide "Create account" if not.
  useEffect(() => {
    if (!server.trim()) return;
    let alive = true;
    authConfig(server)
      .then((c) => {
        if (!alive) return;
        setAllowSignups(c.allowSignups);
        setEmailOn(!!c.email);
        setAppleOnServer(!!c.apple);
        setProviders(providerSignInAvailable ? (c.providers ?? []) : []);
        if (!c.allowSignups) setMode((m) => (m === "signup" ? "login" : m));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [server]);

  // Back from Google: swap the one-time code for a session, or show why it didn't work.
  useEffect(() => {
    const result = consumeProviderResult();
    if (!result) return;
    if ("error" in result) return setError(result.error);
    if (!("loginCode" in result)) return;
    setBusy("provider");
    finishProviderSignIn(result.loginCode)
      .then(() => onClose?.())
      .catch((err) => setError(describeError(err)))
      .finally(() => setBusy(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function continueWith(provider: ProviderInfo) {
    setBusy("provider");
    setError("");
    try {
      await startProviderSignIn(server, provider.id);
      // The page is leaving for the provider; stay busy until it does.
    } catch (err) {
      setError(describeError(err));
      setBusy(false);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!server.trim()) {
      setEditServer(true);
      return setError("Enter your server address.");
    }
    setBusy("form");
    setError("");
    try {
      if (mode === "forgot") {
        await requestPasswordReset(server, email);
        setNotice(`If ${email.trim()} belongs to a ProperNotes account with a verified email, a 6-digit code is on its way.`);
        setCode("");
        setPassword("");
        setMode("reset");
        return;
      }
      if (mode === "reset") await resetPassword(server, email, code, password);
      else await signIn(mode, server, username, password, email, invite?.kind === "invite" ? invite.token : undefined);
      // A new account starts with a few notes to try things in (not someone arriving by an invitation to a note).
      if (mode === "signup" && !invite) void welcome();
      onClose?.();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  async function apple() {
    if (!server.trim()) {
      setEditServer(true);
      return setError("Enter your server address.");
    }
    setBusy("apple");
    setError("");
    try {
      await signInWithApple(server);
      onClose?.();
    } catch (err) {
      if (!(err instanceof AppleCanceled)) setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  const signup = mode === "signup";
  const showApple = appleSignInAvailable && appleOnServer;
  const go = (m: Mode) => {
    setMode(m);
    setError("");
    setNotice("");
    setPassword("");
    // Carry a typed email address over to the reset form.
    if (m === "forgot" && username.includes("@")) setEmail(username.trim());
  };
  const title = { login: "Sign in to ProperNotes", signup: "Create your account", forgot: "Reset your password", reset: "Enter your code" }[mode];
  const button = {
    login: busy === "form" ? "Signing in…" : "Sign In",
    signup: busy === "form" ? "Creating account…" : "Create Account",
    forgot: busy === "form" ? "Sending…" : "Send Code",
    reset: busy === "form" ? "Saving…" : "Set Password and Sign In",
  }[mode];
  let host = server;
  try {
    host = new URL(server).host;
  } catch {
    /* not a full URL yet */
  }

  return (
    <div className="auth-screen" role="dialog" aria-modal="true" aria-labelledby="auth-title">
      <form className="auth-card" onSubmit={submit}>
        {onClose && (
          <button type="button" className="text-btn auth-cancel" onClick={onClose}>
            Cancel
          </button>
        )}
        <img src="/icon.svg" alt="" className="auth-icon" width={72} height={72} />
        <h1 id="auth-title">{title}</h1>
        <p className="muted auth-sub">
          {mode === "forgot"
            ? "Enter the email address on your account and we'll send you a code."
            : mode === "reset"
              ? notice
              : invite && (mode === "login" || signup)
                ? invite.kind === "join"
                  ? `${invite.from} invited you to edit a note with them. ${signup ? "Create a free account to open it, or sign in if you have one." : "Sign in to open it."}`
                  : signup
                    ? `${invite.from} shared a note with you. Create an account with ${invite.email} to open it, or sign in if you have one.`
                    : `${invite.from} shared a note with you. Sign in to open it.`
                : signedOut
                ? "You've been signed out. Sign in again to keep syncing. Notes on this device are safe."
                : signup
                  ? "Your notes sync across your devices and work offline."
                  : "Welcome back."}
        </p>

        {(mode === "login" || signup) && (showApple || providers.length > 0) && (
          <div className="provider-buttons">
            {showApple && (
              <AppleButton label={signup ? "Sign up with Apple" : "Sign in with Apple"} disabled={!!busy} onClick={apple} />
            )}
            {providers.map((p) => (
              <button key={p.id} type="button" className="provider-btn" disabled={!!busy} onClick={() => continueWith(p)}>
                {p.id === "google" && <GoogleLogo />}
                Continue with {p.name}
              </button>
            ))}
            <div className="auth-or" aria-hidden="true">
              <span>{emailOn ? "or use your email" : "or use a username"}</span>
            </div>
          </div>
        )}

        {(mode === "login" || signup) && (
          <label className="field">
            <span>{signup ? "Username" : emailOn ? "Email or username" : "Username"}</span>
            <input
              name="username"
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              required
              {...(signup
                ? {
                    minLength: 3,
                    maxLength: 32,
                    pattern: "[A-Za-z0-9._\\-]{3,32}",
                    title: "3–32 characters: letters, numbers, dots, dashes or underscores",
                  }
                : {})}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoFocus
            />
          </label>
        )}

        {((signup && emailOn) || mode === "forgot") && (
          <label className="field">
            <span>Email</span>
            <input
              name="email"
              type="email"
              autoComplete="email"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoFocus={mode === "forgot"}
            />
            {signup && <small className="muted">Lets you reset your password if you forget it.</small>}
          </label>
        )}

        {mode === "reset" && (
          <>
            {/* Lets password managers save the new password under the right login. */}
            <input type="email" name="email" autoComplete="username" value={email} readOnly hidden />
            <label className="field">
              <span>Code</span>
              <input
                name="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                required
                pattern="\s*\d{3}\s?\d{3}\s*"
                title="The 6-digit code from the email"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                autoFocus
              />
            </label>
          </>
        )}

        {mode !== "forgot" && (
        <label className="field">
          <span>{mode === "reset" ? "New password" : "Password"}</span>
          <div className="password-row">
            <input
              name="password"
              type={showPassword ? "text" : "password"}
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              required
              minLength={mode === "login" ? 1 : 8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <button type="button" className="text-btn" onClick={() => setShowPassword((v) => !v)}>
              {showPassword ? "Hide" : "Show"}
            </button>
          </div>
          {mode !== "login" && <small className="muted">At least 8 characters.</small>}
          {mode === "login" && emailOn && (
            <button type="button" className="link-btn muted forgot-link" onClick={() => go("forgot")}>
              Forgot password?
            </button>
          )}
        </label>
        )}

        {editServer ? (
          <label className="field">
            <span>Server</span>
            <input
              value={server}
              onChange={(e) => setServer(e.target.value)}
              placeholder="https://app.propernotes.app"
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
            />
          </label>
        ) : null}

        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}

        <button className="primary-btn" type="submit" disabled={!!busy}>
          {button}
        </button>

        {(mode === "forgot" || mode === "reset") && (
          <p className="auth-switch">
            {mode === "reset" && (
              <>
                <button type="button" className="link-btn" disabled={!!busy} onClick={() => go("forgot")}>
                  Send a new code
                </button>
                {" · "}
              </>
            )}
            <button type="button" className="link-btn" onClick={() => go("login")}>
              Back to sign in
            </button>
          </p>
        )}

        {allowSignups && (mode === "login" || signup) && (
          <p className="auth-switch">
            {signup ? "Already have an account?" : "New to ProperNotes?"}{" "}
            <button
              type="button"
              className="link-btn"
              onClick={() => go(signup ? "login" : "signup")}
            >
              {signup ? "Sign in" : "Create an account"}
            </button>
          </p>
        )}

        <div className="auth-footer">
          {!editServer && (
            <button type="button" className="link-btn muted" onClick={() => setEditServer(true)}>
              Server: {host || "not set"}
            </button>
          )}
          {!onClose && (
            <button type="button" className="link-btn muted" 
              onClick={() => {
                if (!signedOut) void welcome();
                settings.set({ localOnly: true });
              }}
            >
              {signedOut ? "Continue offline" : "Use without an account"}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}

/**
 * Apple's button, per its Human Interface Guidelines: Apple logo plus "Sign in/up with Apple",
 * black on light backgrounds and white in dark mode, as large as the other sign-in button.
 */
function AppleButton({ label, disabled, onClick }: { label: string; disabled: boolean; onClick: () => void }) {
  return (
    <button type="button" className="apple-btn" disabled={disabled} onClick={onClick}>
      <svg viewBox="0 0 814 1000" aria-hidden="true" focusable="false">
        <path d="M788.1 340.9c-5.8 4.5-108.2 62.2-108.2 190.5 0 148.4 130.3 200.9 134.2 202.2-.6 3.2-20.7 71.9-68.7 141.9-42.8 61.6-87.5 123.1-155.5 123.1s-85.5-39.5-164-39.5c-76.5 0-103.7 40.8-165.9 40.8s-105.6-57-155.5-127C46.7 790.7 0 663 0 541.8c0-194.4 126.4-297.5 250.8-297.5 66.1 0 121.2 43.4 162.7 43.4 39.5 0 101.1-46 176.3-46 28.5 0 130.9 2.6 198.3 99.2zm-234-181.5c31.1-36.9 53.1-88.1 53.1-139.3 0-7.1-.6-14.3-1.9-20.1-50.6 1.9-110.8 33.7-147.1 75.8-28.5 32.4-55.1 83.6-55.1 135.5 0 7.8 1.3 15.6 1.9 18.1 3.2.6 8.4 1.3 13.6 1.3 45.4 0 102.5-30.4 135.5-71.3z" />
      </svg>
      {label}
    </button>
  );
}
