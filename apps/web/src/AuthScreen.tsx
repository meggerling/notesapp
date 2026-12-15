import { useEffect, useState, useSyncExternalStore } from "react";
import { settings, isNative } from "./settings";
import { authConfig, describeError, requestPasswordReset, resetPassword, signIn } from "./account";

type Mode = "login" | "signup" | "forgot" | "reset";

interface Props {
  /** The session ended on its own (expired, password changed elsewhere). */
  signedOut?: boolean;
  /** Present when the screen was opened on purpose and can be dismissed. */
  onClose?: () => void;
}

export function AuthScreen({ signedOut, onClose }: Props) {
  const s = useSyncExternalStore(settings.subscribe, settings.get);
  const [mode, setMode] = useState<Mode>(s.username ? "login" : "signup");
  const [username, setUsername] = useState(s.username);
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [server, setServer] = useState(s.serverUrl);
  const [editServer, setEditServer] = useState(isNative && !s.serverUrl);
  const [allowSignups, setAllowSignups] = useState(true);
  const [emailOn, setEmailOn] = useState(false);
  const [notice, setNotice] = useState("");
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
        setEmailOn(!!c.email);
        if (!c.allowSignups) setMode((m) => (m === "signup" ? "login" : m));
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
      if (mode === "forgot") {
        await requestPasswordReset(server, email);
        setNotice(`If ${email.trim()} belongs to a Quill account with a verified email, a 6-digit code is on its way.`);
        setCode("");
        setPassword("");
        setMode("reset");
        return;
      }
      if (mode === "reset") await resetPassword(server, email, code, password);
      else await signIn(mode, server, username, password, email);
      onClose?.();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  const signup = mode === "signup";
  const go = (m: Mode) => {
    setMode(m);
    setError("");
    setNotice("");
    setPassword("");
    // Carry a typed email address over to the reset form.
    if (m === "forgot" && username.includes("@")) setEmail(username.trim());
  };
  const title = { login: "Sign in to Quill", signup: "Create your account", forgot: "Reset your password", reset: "Enter your code" }[mode];
  const button = {
    login: busy ? "Signing in…" : "Sign In",
    signup: busy ? "Creating account…" : "Create Account",
    forgot: busy ? "Sending…" : "Send Code",
    reset: busy ? "Saving…" : "Set Password and Sign In",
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
              : signedOut
                ? "You've been signed out. Sign in again to keep syncing. Notes on this device are safe."
                : signup
                  ? "Your notes sync across your devices and work offline."
                  : "Welcome back."}
        </p>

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
          {button}
        </button>

        {(mode === "forgot" || mode === "reset") && (
          <p className="auth-switch">
            {mode === "reset" && (
              <>
                <button type="button" className="link-btn" disabled={busy} onClick={() => go("forgot")}>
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
            {signup ? "Already have an account?" : "New to Quill?"}{" "}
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
            <button type="button" className="link-btn muted" onClick={() => settings.set({ localOnly: true })}>
              {signedOut ? "Continue offline" : "Use without an account"}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
