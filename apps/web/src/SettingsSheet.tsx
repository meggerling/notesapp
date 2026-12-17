import { useEffect, useState, useSyncExternalStore } from "react";
import { isNative, settings } from "./settings";
import { ensureNotificationPermission } from "./notifications";
import { Sheet, SheetHeader, confirmDialog } from "./ui";
import { keysOf, run } from "./commands";
import {
  type AccountUser,
  type ConnectorInfo,
  authConfig,
  changePassword,
  currentUser,
  resendEmailCode,
  setEmail,
  verifyEmail,
  connectorInfo,
  createConnectorLink,
  deleteAccount,
  describeError,
  revokeConnectorLink,
  signOut,
  unsyncedCount,
} from "./account";
import { AppleCanceled, appleSignInAvailable, authorizeWithApple } from "./appleSignIn";
import type { QuickNoteKeys } from "./desktopMenu";

export function SettingsSheet({ onClose, onSignIn }: { onClose: () => void; onSignIn: () => void }) {
  const s = useSyncExternalStore(settings.subscribe, settings.get);
  const signedIn = !!s.token;
  let host = s.serverUrl;
  try {
    host = new URL(s.serverUrl).host;
  } catch {
    /* keep as typed */
  }

  return (
    <Sheet label="Settings" onClose={onClose}>
      <SheetHeader title="Settings" />

      <section className="sheet-section">
        <h3>Account</h3>
        {signedIn ? (
          <>
            <p className="account-line">
              Signed in as <strong>{s.username}</strong>
              {s.appleAccount && <span className="muted"> with Apple</span>}
              <span className="muted"> · {host}</span>
            </p>
            <label className="switch-row">
              <span>
                Work Offline
                <small>Pause syncing. Changes are kept on this device and upload when you turn this off.</small>
              </span>
              <input type="checkbox" checked={s.offline} onChange={(e) => settings.set({ offline: e.target.checked })} data-command="sync.offline" />
            </label>
            {!s.appleAccount && (
              <>
                <EmailSection />
                <PasswordForm />
              </>
            )}
            <SignOutButton onDone={onClose} />
            {s.appleAccount ? <DeleteAppleAccount onDone={onClose} /> : <DeleteAccount onDone={onClose} />}
          </>
        ) : (
          <>
            <p className="muted">
              You're using ProperNotes without an account, so your notes are only on this device. Sign in to sync them
              across your devices and use them from Claude and ChatGPT.
            </p>
            <button className="primary-btn" onClick={onSignIn}>
              Sign In or Create Account
            </button>
          </>
        )}
      </section>

      <section className="sheet-section">
        <h3>Lists</h3>
        <label className="switch-row">
          <span>
            Move Checked Items to Bottom
            <small>When you check off an item, it moves below the items still to do.</small>
          </span>
          <input
            type="checkbox"
            checked={s.sinkChecked}
            onChange={(e) => settings.set({ sinkChecked: e.target.checked })}
          />
        </label>
      </section>

      <section className="sheet-section">
        <h3>Keyboard</h3>
        <label className="switch-row">
          <span>
            Single-Key Shortcuts
            <small>
              When you aren't typing: N for a new note, / to search, ? for all shortcuts, G then E for Everything.
              With them off, typing in the note list jumps to a title.
            </small>
          </span>
          <input type="checkbox" checked={s.singleKeys} onChange={(e) => settings.set({ singleKeys: e.target.checked })} />
        </label>
        <button
          className="text-btn"
          data-command="app.shortcuts"
          onClick={() => {
            onClose();
            run("app.shortcuts");
          }}
        >
          Show All Shortcuts <kbd className="hide-touch">{keysOf("app.shortcuts")}</kbd>
        </button>
      </section>

      {window.quillDesktop?.quickNote && <QuickNoteSection />}

      {signedIn && isNative && (
        <section className="sheet-section">
          <h3>Notifications</h3>
          <label className="switch-row">
            <span>
              Notes Changed on Other Devices
              <small>
                Show a notification when a note changes on another device or in Claude or ChatGPT. Notes stay in sync
                either way.
              </small>
            </span>
            <input
              type="checkbox"
              checked={s.changeAlerts}
              onChange={async (e) => {
                const on = e.target.checked;
                if (on && !(await ensureNotificationPermission())) {
                  void confirmDialog({
                    title: "Notifications are off",
                    message: "Turn on notifications for ProperNotes in the iPhone's Settings app first.",
                    confirmLabel: "OK",
                  });
                  return;
                }
                settings.set({ changeAlerts: on });
              }}
            />
          </label>
        </section>
      )}

      {signedIn && <ConnectorSection />}
    </Sheet>
  );
}

function SignOutButton({ onDone }: { onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      className="text-btn danger"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        const pending = await unsyncedCount();
        const ok = await confirmDialog(
          pending
            ? {
                title: "Sign out and lose unsynced changes?",
                message: `${pending} change${pending === 1 ? " hasn't" : "s haven't"} synced yet and will be lost if you sign out now.`,
                confirmLabel: "Sign Out Anyway",
                destructive: true,
              }
            : {
                title: "Sign out?",
                message: "Your notes will be removed from this device. They stay safe in your account.",
                confirmLabel: "Sign Out",
              },
        );
        if (ok) {
          await signOut();
          onDone();
        }
        setBusy(false);
      }}
    >
      {busy ? "Checking…" : "Sign Out"}
    </button>
  );
}

function DeleteAccount({ onDone }: { onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  if (!open) {
    return (
      <button className="text-btn danger" onClick={() => setOpen(true)}>
        Delete Account…
      </button>
    );
  }
  return (
    <form
      className="password-form"
      onSubmit={async (e) => {
        e.preventDefault();
        const ok = await confirmDialog({
          title: "Delete your account?",
          message: "Your account and all of its notes are deleted permanently. This can't be undone.",
          confirmLabel: "Delete Account",
          destructive: true,
        });
        if (!ok) return;
        setBusy(true);
        setError("");
        try {
          await deleteAccount({ password });
          onDone();
        } catch (err) {
          setError(describeError(err));
          setBusy(false);
        }
      }}
    >
      <p className="notice">
        This permanently deletes <strong>{settings.get().username}</strong> and every note and folder in it, on all your
        devices. Claude and ChatGPT lose access too. This can't be undone.
      </p>
      <input type="text" name="username" autoComplete="username" value={settings.get().username} readOnly hidden />
      <label className="field">
        <span>Enter your password to confirm</span>
        <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      {error && <p className="error">{error}</p>}
      <div className="row-buttons">
        <button type="button" className="text-btn" onClick={() => setOpen(false)}>
          Cancel
        </button>
        <button className="primary-btn small destructive" disabled={busy || !password}>
          {busy ? "Deleting…" : "Delete Account"}
        </button>
      </div>
    </form>
  );
}

/** Accounts made with Sign in with Apple have no password: deleting one is confirmed with Apple instead. */
function DeleteAppleAccount({ onDone }: { onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  if (!open) {
    return (
      <button className="text-btn danger" onClick={() => setOpen(true)}>
        Delete Account…
      </button>
    );
  }
  return (
    <div className="password-form">
      <p className="notice">
        This permanently deletes <strong>{settings.get().username}</strong> and every note and folder in it, on all your
        devices. Claude and ChatGPT lose access too, and ProperNotes is removed from your Apple ID's sign-in list. This can't
        be undone.
      </p>
      {!appleSignInAvailable && (
        <p className="muted">This account uses Sign in with Apple. Open ProperNotes on your iPhone or iPad to delete it.</p>
      )}
      {error && <p className="error">{error}</p>}
      <div className="row-buttons">
        <button type="button" className="text-btn" onClick={() => setOpen(false)}>
          Cancel
        </button>
        <button
          className="primary-btn small destructive"
          disabled={busy || !appleSignInAvailable}
          onClick={async () => {
            const ok = await confirmDialog({
              title: "Delete your account?",
              message: "Your account and all of its notes are deleted permanently. This can't be undone.",
              confirmLabel: "Continue with Apple",
              destructive: true,
            });
            if (!ok) return;
            setBusy(true);
            setError("");
            try {
              // Signing in with Apple again proves it's the account holder, not just whoever has the phone.
              await deleteAccount({ apple: await authorizeWithApple(false) });
              onDone();
            } catch (err) {
              if (!(err instanceof AppleCanceled)) setError(describeError(err));
              setBusy(false);
            }
          }}
        >
          {busy ? "Deleting…" : "Confirm with Apple & Delete"}
        </button>
      </div>
    </div>
  );
}

/** The account's email: add one, verify it with the emailed code, or change it. */
function EmailSection() {
  const [user, setUser] = useState<AccountUser | null>(null);
  const [emailOn, setEmailOn] = useState(false);
  const [editing, setEditing] = useState(false);
  const [address, setAddress] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    currentUser().then(setUser).catch(() => {});
    authConfig(settings.get().serverUrl)
      .then((c) => setEmailOn(!!c.email))
      .catch(() => {});
  }, []);

  if (!user || !emailOn) return null;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setStatus(null);
    try {
      await fn();
    } catch (err) {
      setStatus({ ok: false, text: describeError(err) });
    } finally {
      setBusy(false);
    }
  };

  if (editing || !user.email) {
    if (!editing) {
      return (
        <div className="email-box">
          <p className="notice">Add an email address so you can reset your password if you ever forget it.</p>
          <button className="primary-btn small" onClick={() => setEditing(true)}>
            Add Email…
          </button>
        </div>
      );
    }
    return (
      <form
        className="password-form"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            const u = await setEmail(address, password);
            setUser(u);
            setEditing(false);
            setPassword("");
            setCode("");
            setStatus(u.emailVerified ? null : { ok: true, text: `We sent a 6-digit code to ${u.email}.` });
          });
        }}
      >
        <input type="text" name="username" autoComplete="username" value={settings.get().username} readOnly hidden />
        <label className="field">
          <span>{user.email ? "New email" : "Email"}</span>
          <input type="email" autoComplete="email" required value={address} onChange={(e) => setAddress(e.target.value)} autoFocus />
        </label>
        <label className="field">
          <span>Your password</span>
          <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {status && <p className={status.ok ? "success" : "error"}>{status.text}</p>}
        <div className="row-buttons">
          <button type="button" className="text-btn" onClick={() => (setEditing(false), setStatus(null))}>
            Cancel
          </button>
          <button className="primary-btn small" disabled={busy}>
            {busy ? "Saving…" : "Send Code"}
          </button>
        </div>
      </form>
    );
  }

  return (
    <div className="email-box">
      <p className="account-line">
        Email <strong>{user.email}</strong>{" "}
        <span className={user.emailVerified ? "muted" : "warning"}>· {user.emailVerified ? "Verified" : "Not verified"}</span>
      </p>
      {!user.emailVerified && (
        <form
          className="code-row"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              setUser(await verifyEmail(code));
              setStatus({ ok: true, text: "Email verified. You can now use it to sign in and reset your password." });
            });
          }}
        >
          <input
            aria-label="Verification code"
            placeholder="6-digit code"
            inputMode="numeric"
            autoComplete="one-time-code"
            required
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
          <button className="primary-btn small" disabled={busy}>
            Verify
          </button>
        </form>
      )}
      {status && <p className={status.ok ? "success" : "error"}>{status.text}</p>}
      <div className="row-buttons start">
        {!user.emailVerified && (
          <button
            className="text-btn"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await resendEmailCode();
                setStatus({ ok: true, text: `We sent a new code to ${user.email}.` });
              })
            }
          >
            Resend Code
          </button>
        )}
        <button className="text-btn" onClick={() => (setEditing(true), setAddress(""), setStatus(null))}>
          Change Email…
        </button>
      </div>
    </div>
  );
}

function PasswordForm() {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  if (!open) {
    return (
      <button className="text-btn" onClick={() => setOpen(true)}>
        Change Password…
      </button>
    );
  }
  return (
    <form
      className="password-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setStatus(null);
        try {
          await changePassword(current, next);
          setStatus({ ok: true, text: "Password changed. Your other devices have been signed out." });
          setCurrent("");
          setNext("");
        } catch (err) {
          setStatus({ ok: false, text: describeError(err) });
        } finally {
          setBusy(false);
        }
      }}
    >
      {/* Hidden username lets password managers update the right saved login. */}
      <input type="text" name="username" autoComplete="username" value={settings.get().username} readOnly hidden />
      <label className="field">
        <span>Current password</span>
        <input type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
      </label>
      <label className="field">
        <span>New password</span>
        <input type="password" autoComplete="new-password" required minLength={8} value={next} onChange={(e) => setNext(e.target.value)} />
        <small className="muted">At least 8 characters.</small>
      </label>
      {status && <p className={status.ok ? "success" : "error"}>{status.text}</p>}
      <div className="row-buttons">
        <button type="button" className="text-btn" onClick={() => setOpen(false)}>
          Cancel
        </button>
        <button className="primary-btn small" disabled={busy}>
          {busy ? "Saving…" : "Change Password"}
        </button>
      </div>
    </form>
  );
}

function ConnectorSection() {
  const [info, setInfo] = useState<ConnectorInfo | null | undefined>(undefined);
  const [fresh, setFresh] = useState<{ key: string; mcpUrl: string } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    connectorInfo()
      .then(setInfo)
      .catch((e) => setError(describeError(e)));
  }, []);

  const create = async () => {
    if (
      info &&
      !(await confirmDialog({
        title: "Replace your connector link?",
        message: "The current link stops working, so you'll need to update it in Claude and ChatGPT.",
        confirmLabel: "Replace Link",
        destructive: true,
      }))
    )
      return;
    setBusy(true);
    setError("");
    try {
      const r = await createConnectorLink();
      setFresh(r);
      setInfo({ createdAt: Date.now() });
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async () => {
    const ok = await confirmDialog({
      title: "Turn off your connector link?",
      message: "Claude and ChatGPT lose access to your notes.",
      confirmLabel: "Turn Off",
      destructive: true,
    });
    if (!ok) return;
    try {
      await revokeConnectorLink();
      setInfo(null);
      setFresh(null);
    } catch (e) {
      setError(describeError(e));
    }
  };

  const mcpBase = fresh ? fresh.mcpUrl.slice(0, fresh.mcpUrl.lastIndexOf("/")) : "";

  return (
    <section className="sheet-section">
      <h3>Claude & ChatGPT</h3>
      <p className="muted">
        Let AI assistants search, read and write your notes through a private link. Anyone with the link can reach your
        notes, so keep it to yourself.
      </p>

      {fresh ? (
        <>
          <p className="notice">Copy your link now. For your security it won't be shown again.</p>
          <div className="connector">
            <strong>Claude.ai and ChatGPT</strong>
            <small>
              Claude: Settings → Connectors → Add custom connector. ChatGPT: Settings → Apps & Connectors → Create (no
              authentication).
            </small>
            <CopyField value={fresh.mcpUrl} />
          </div>
          <div className="connector">
            <strong>Claude Code</strong>
            <CopyField value={`claude mcp add --transport http propernotes ${mcpBase} --header "Authorization: Bearer ${fresh.key}"`} />
          </div>
        </>
      ) : info ? (
        <p className="account-line">
          Connector link created {new Date(info.createdAt).toLocaleDateString(undefined, { dateStyle: "medium" })}.
        </p>
      ) : null}

      {error && <p className="error">{error}</p>}

      {info !== undefined && (
        <div className="row-buttons start">
          <button className={info ? "text-btn" : "primary-btn small"} disabled={busy} onClick={create}>
            {busy ? "Creating…" : info ? "Replace Link…" : "Create Connector Link"}
          </button>
          {info && (
            <button className="text-btn danger" onClick={revoke}>
              Turn Off
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function CopyField({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="copy-field">
      <code>{value}</code>
      <button
        className="text-btn"
        onClick={() => {
          void navigator.clipboard?.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

/** "Control+Alt+Command+N" as the Mac writes it: ⌃⌥⌘N. */
const macKeys = (accel: string) =>
  accel
    .split("+")
    .map((k) => ({ Control: "⌃", Alt: "⌥", Shift: "⇧", Command: "⌘", Space: "Space" })[k] ?? k)
    .join("");

/** The Mac app's Quick Note shortcut (QuickNote.tsx): which one, or none. */
function QuickNoteSection() {
  const bridge = window.quillDesktop!.quickNote!;
  const [state, setState] = useState<QuickNoteKeys | null>(null);
  useEffect(() => void bridge.get().then(setState), [bridge]);
  if (!state) return null;
  return (
    <section className="sheet-section">
      <h3>Quick Note</h3>
      <label className="switch-row">
        <span>
          Shortcut in Any App
          <small>
            Opens a small window over whatever you're doing, to jot a note. It goes in Unfiled, or the folder you pick
            there.
          </small>
        </span>
        <select
          className="keys-select"
          value={state.keys ?? ""}
          onChange={async (e) => setState(await bridge.set(e.target.value || null))}
        >
          {state.choices.map((k) => (
            <option key={k} value={k}>
              {macKeys(k)}
            </option>
          ))}
          <option value="">Off</option>
        </select>
      </label>
      {state.keys && !state.active && (
        <p className="error" role="alert">
          {macKeys(state.keys)} is taken by another app. Choose another.
        </p>
      )}
    </section>
  );
}
