import { useEffect, useState, useSyncExternalStore } from "react";
import { settings, isNative } from "./settings";
import { authConfig, describeError, signIn } from "./account";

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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // Ask the server whether new accounts are allowed, to hide "Create account" if not.
  useEffect(() => {
    if (!server.trim()) return;
    let alive = true;
    authConfig(server)
      .then((c) => {
        if (!alive) return;
        setAllowSignups(c.allowSignups);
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
    setBusy(true);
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

  const signup = mode === "signup";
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

        <button className="primary-btn" type="submit" disabled={busy}>
          {busy ? (signup ? "Creating account…" : "Signing in…") : signup ? "Create Account" : "Sign In"}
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
