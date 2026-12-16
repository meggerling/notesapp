import { useEffect, useState, useSyncExternalStore } from "react";
import { settings, isNative } from "./settings";
import { authConfig, describeError, signIn, signInWithApple } from "./account";
import { AppleCanceled, appleSignInAvailable } from "./appleSignIn";

interface Props {
  /** The session ended on its own (expired, password changed elsewhere). */
  signedOut?: boolean;
  /** Present when the screen was opened on purpose and can be dismissed. */
  onClose?: () => void;
}

export function AuthScreen({ signedOut, onClose }: Props) {
  const s = useSyncExternalStore(settings.subscribe, settings.get);
  const [mode, setMode] = useState<"login" | "signup">(s.username ? "login" : "signup");
  const [username, setUsername] = useState(s.username);
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [server, setServer] = useState(s.serverUrl);
  const [editServer, setEditServer] = useState(isNative && !s.serverUrl);
  const [allowSignups, setAllowSignups] = useState(true);
  const [appleOnServer, setAppleOnServer] = useState(false);
  const [busy, setBusy] = useState<false | "form" | "apple">(false);
  const [error, setError] = useState("");

  // Ask the server whether new accounts are allowed, to hide "Create account" if not.
  useEffect(() => {
    if (!server.trim()) return;
    let alive = true;
    authConfig(server)
      .then((c) => {
        if (!alive) return;
        setAllowSignups(c.allowSignups);
        setAppleOnServer(!!c.apple);
        if (!c.allowSignups) setMode("login");
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [server]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!server.trim()) {
      setEditServer(true);
      return setError("Enter your server address.");
    }
    setBusy("form");
    setError("");
    try {
      await signIn(mode, server, username, password);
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
        <h1 id="auth-title">{signup ? "Create your account" : "Sign in to Quill"}</h1>
        <p className="muted auth-sub">
          {signedOut
            ? "You've been signed out. Sign in again to keep syncing. Notes on this device are safe."
            : signup
              ? "Your notes sync across your devices and work offline."
              : "Welcome back."}
        </p>

        {showApple && (
          <>
            <AppleButton label={signup ? "Sign up with Apple" : "Sign in with Apple"} disabled={!!busy} onClick={apple} />
            <div className="auth-or" aria-hidden="true">
              <span>or use a username</span>
            </div>
          </>
        )}

        <label className="field">
          <span>Username</span>
          <input
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            required
            minLength={3}
            maxLength={32}
            pattern="[A-Za-z0-9._\-]{3,32}"
            title="3–32 characters: letters, numbers, dots, dashes or underscores"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoFocus
          />
        </label>
        <label className="field">
          <span>Password</span>
          <div className="password-row">
            <input
              name="password"
              type={showPassword ? "text" : "password"}
              autoComplete={signup ? "new-password" : "current-password"}
              required
              minLength={signup ? 8 : 1}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <button type="button" className="text-btn" onClick={() => setShowPassword((v) => !v)}>
              {showPassword ? "Hide" : "Show"}
            </button>
          </div>
          {signup && <small className="muted">At least 8 characters.</small>}
        </label>

        {editServer ? (
          <label className="field">
            <span>Server</span>
            <input
              value={server}
              onChange={(e) => setServer(e.target.value)}
              placeholder="https://quill-notes.onrender.com"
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
          {busy === "form" ? (signup ? "Creating account…" : "Signing in…") : signup ? "Create Account" : "Sign In"}
        </button>

        {allowSignups && (
          <p className="auth-switch">
            {signup ? "Already have an account?" : "New to Quill?"}{" "}
            <button
              type="button"
              className="link-btn"
              onClick={() => {
                setMode(signup ? "login" : "signup");
                setError("");
              }}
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
            <button type="button" className="link-btn muted" onClick={() => settings.set({ localOnly: true })}>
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
