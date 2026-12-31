import { useEffect, useState, useSyncExternalStore } from "react";
import { BUILT_IN_LIST_RULES, LIST_ORDERS, LIST_ORDER_NAMES, isFlagCount, isListOrder } from "@quill/shared";
import { FlagDots, FlagEditor } from "./FlagOptions";
import { FLAG_COUNTS, flagList, isNative, settings } from "./settings";
import { ensureNotificationPermission } from "./notifications";
import { Sheet, SheetHeader, confirmDialog } from "./ui";
import { keysOf, run } from "./commands";
import { GoogleLogo } from "./icons";
import {
  type AccountUser,
  type Confirmation,
  type ConnectedApp,
  type ConnectorInfo,
  type LinkedIdentity,
  type ProviderInfo,
  authConfig,
  changePassword,
  currentAccount,
  currentUser,
  providerSignInAvailable,
  sendConfirmCode,
  startProviderSignIn,
  unlinkProvider,
  resendEmailCode,
  setDisplayName,
  setEmail,
  verifyEmail,
  connectedApps,
  connectorInfo,
  createConnectorLink,
  disconnectApp,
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
            <NameSection />
            <label className="switch-row">
              <span>
                Work Offline
                <small>Pause syncing. Changes are kept on this device and upload when you turn this off.</small>
              </span>
              <input type="checkbox" checked={s.offline} onChange={(e) => settings.set({ offline: e.target.checked })} data-command="sync.offline" />
            </label>
            {s.appleAccount ? (
              <>
                <SignOutButton onDone={onClose} />
                <DeleteAppleAccount onDone={onClose} />
              </>
            ) : (
              <AccountDetails onDone={onClose} />
            )}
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
        <p className="muted">
          For notes that haven't chosen for themselves. To change a folder's notes, use the folder's menu ▸ List Options; one note, its ••• menu ▸ Lists.
        </p>
        <label className="switch-row">
          <span>
            Flagged Items on Top
            <small>Most urgent flag first, above the rest of each list.</small>
          </span>
          <input
            type="checkbox"
            checked={s.listDefaults.flagsFirst}
            onChange={(e) => settings.set({ listDefaults: { ...s.listDefaults, flagsFirst: e.target.checked } })}
          />
        </label>
        <label className="switch-row">
          <span>
            Number of Flags
            <small>
              <FlagDots rules={s.listDefaults} /> {flagList(s.listDefaults)}.
            </small>
          </span>
          <select
            className="keys-select"
            aria-label="Number of flags"
            value={s.listDefaults.flagCount}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (isFlagCount(n)) settings.set({ listDefaults: { ...s.listDefaults, flagCount: n } });
            }}
          >
            {FLAG_COUNTS.map((n) => (
              <option key={n} value={n}>
                {n} Flags
              </option>
            ))}
          </select>
        </label>
        <div className="settings-flags">
          <span className="settings-flags-label">
            Flag Colours and Names
            <small>Most urgent first. A folder or a note can change them for itself.</small>
          </span>
          <FlagEditor
            outer={BUILT_IN_LIST_RULES}
            own={s.listDefaults.flags}
            count={s.listDefaults.flagCount}
            outerName="the built-in one"
            onChange={(flags) => settings.set({ listDefaults: { ...s.listDefaults, flags: flags ?? {} } })}
          />
        </div>
        <label className="switch-row">
          <span>
            Checked Items at Bottom
            <small>When you check off an item, it moves below the items still to do.</small>
          </span>
          <input
            type="checkbox"
            checked={s.listDefaults.checkedLast}
            onChange={(e) => settings.set({ listDefaults: { ...s.listDefaults, checkedLast: e.target.checked } })}
          />
        </label>
        <label className="switch-row">
          <span>
            Keep Lists Sorted
            <small>The order within those groups. Manually: items stay where you put them.</small>
          </span>
          <select
            className="keys-select"
            aria-label="Keep lists sorted"
            value={s.listDefaults.order}
            onChange={(e) => isListOrder(e.target.value) && settings.set({ listDefaults: { ...s.listDefaults, order: e.target.value } })}
          >
            {LIST_ORDERS.map((o) => (
              <option key={o} value={o}>
                {LIST_ORDER_NAMES[o]}
              </option>
            ))}
          </select>
        </label>
        <label className="switch-row">
          <span>
            New Items Keep the Flag
            <small>Return in a flagged item makes the next one with the same flag. Sub-items start without one.</small>
          </span>
          <input
            type="checkbox"
            checked={s.carryFlags}
            onChange={(e) => settings.set({ carryFlags: e.target.checked })}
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

      {signedIn && <ConnectedAppsSection serverUrl={s.serverUrl} />}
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

interface AccountState {
  user: AccountUser;
  identities: LinkedIdentity[];
  emailOn: boolean;
  providers: ProviderInfo[];
}

/** Email, password, sign-in methods and account deletion: everything that needs the account's details. */
function AccountDetails({ onDone }: { onDone: () => void }) {
  const [account, setAccount] = useState<AccountState | null>(null);
  const load = async () => {
    const [{ user, identities }, config] = await Promise.all([
      currentAccount(),
      authConfig(settings.get().serverUrl).catch(() => ({ email: false, providers: [] as ProviderInfo[] })),
    ]);
    setAccount({ user, identities, emailOn: !!config.email, providers: config.providers ?? [] });
  };
  useEffect(() => {
    load().catch(() => {});
  }, []);
  const setUser = (user: AccountUser) => setAccount((a) => (a ? { ...a, user } : a));

  return (
    <>
      {account && <EmailSection account={account} setUser={setUser} />}
      {account && <SignInMethods account={account} reload={load} />}
      <PasswordForm user={account?.user ?? null} onSet={() => load().catch(() => {})} />
      <SignOutButton onDone={onDone} />
      <DeleteAccount account={account} onDone={onDone} />
    </>
  );
}

/**
 * Confirms a sensitive change. With a password: the password. Without one (a Google account):
 * an optional code emailed to the verified address; the server also accepts a sign-in from the last
 * few minutes, and says what to do otherwise.
 */
function ConfirmField({ account, label, onChange }: { account: AccountState | null; label: string; onChange: (c: Confirmation) => void }) {
  const [value, setValue] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");
  const user = account?.user;
  if (!user || user.hasPassword) {
    return (
      <label className="field">
        <span>{label}</span>
        <input
          type="password"
          autoComplete="current-password"
          required
          value={value}
          onChange={(e) => (setValue(e.target.value), onChange({ password: e.target.value }))}
        />
      </label>
    );
  }
  if (!account.emailOn || !user.email || !user.emailVerified) return null;
  if (!sent) {
    return (
      <div className="field">
        <span>To confirm it's you, we can email a code to {user.email}.</span>
        <div className="row-buttons start">
          <button
            type="button"
            className="text-btn"
            onClick={() => sendConfirmCode().then(() => setSent(true), (err) => setError(describeError(err)))}
          >
            Email Me a Code
          </button>
        </div>
        {error && <p className="error">{error}</p>}
      </div>
    );
  }
  return (
    <label className="field">
      <span>Code from the email to {user.email}</span>
      <input
        inputMode="numeric"
        autoComplete="one-time-code"
        required
        value={value}
        onChange={(e) => (setValue(e.target.value), onChange({ code: e.target.value }))}
        autoFocus
      />
    </label>
  );
}

function DeleteAccount({ account, onDone }: { account: AccountState | null; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<Confirmation>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const needsPassword = !account || account.user.hasPassword;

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
          await deleteAccount(confirm);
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
      <ConfirmField account={account} label="Enter your password to confirm" onChange={setConfirm} />
      {error && <p className="error">{error}</p>}
      <div className="row-buttons">
        <button type="button" className="text-btn" onClick={() => setOpen(false)}>
          Cancel
        </button>
        <button className="primary-btn small destructive" disabled={busy || (needsPassword && !("password" in confirm && confirm.password))}>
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
/** The name people see when you share a note with them. */
function NameSection() {
  const [user, setUser] = useState<AccountUser | null>(null);
  const [name, setName] = useState("");
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    currentUser()
      .then((u) => {
        setUser(u);
        setName(u.displayName ?? "");
      })
      .catch(() => {});
  }, []);

  if (!user) return null;
  const saved = user.displayName ?? "";

  return (
    <form
      className="name-form"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setStatus(null);
        setDisplayName(name)
          .then((u) => {
            setUser(u);
            setName(u.displayName ?? "");
            setStatus({ ok: true, text: u.displayName ? "Saved." : "People will see your username." });
          })
          .catch((err) => setStatus({ ok: false, text: describeError(err) }))
          .finally(() => setBusy(false));
      }}
    >
      <label className="field">
        <span>Your name</span>
        <div className="code-row">
          <input
            type="text"
            autoComplete="name"
            maxLength={60}
            placeholder={user.username}
            value={name}
            onChange={(e) => (setName(e.target.value), setStatus(null))}
          />
          <button className="primary-btn small" disabled={busy || name.trim() === saved}>
            Save
          </button>
        </div>
        <small>Shown to people you share notes with.</small>
      </label>
      {status && <p className={status.ok ? "success" : "error"}>{status.text}</p>}
    </form>
  );
}

function EmailSection({ account, setUser }: { account: AccountState; setUser: (u: AccountUser) => void }) {
  const { user, emailOn } = account;
  const [editing, setEditing] = useState(false);
  const [address, setAddress] = useState("");
  const [confirm, setConfirm] = useState<Confirmation>({});
  const [code, setCode] = useState("");
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  if (!emailOn) return null;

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
            const u = await setEmail(address, confirm);
            setUser(u);
            setEditing(false);
            setConfirm({});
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
        <ConfirmField account={account} label="Your password" onChange={setConfirm} />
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

/** Google (and later Apple / Microsoft) accounts that can sign in to this one. */
function SignInMethods({ account, reload }: { account: AccountState; reload: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const canConnect = providerSignInAvailable ? account.providers : [];
  const names = new Map(account.providers.map((p) => [p.id, p.name]));
  if (!account.identities.length && !canConnect.length) return null;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="email-box">
      {account.identities.map((i) => {
        const name = names.get(i.provider) ?? i.provider;
        return (
          <div key={i.provider} className="identity-row">
            {i.provider === "google" && <GoogleLogo />}
            <span className="grow">
              {name}
              {i.email && <span className="muted"> · {i.email}</span>}
            </span>
            <button
              className="text-btn danger"
              disabled={busy}
              onClick={async () => {
                const ok = await confirmDialog({
                  title: `Remove ${name} sign-in?`,
                  message: `You won't be able to sign in to this account with ${name} any more.`,
                  confirmLabel: "Remove",
                  destructive: true,
                });
                if (ok) await run(async () => (await unlinkProvider(i.provider), await reload()));
              }}
            >
              Remove
            </button>
          </div>
        );
      })}
      {canConnect
        .filter((p) => !account.identities.some((i) => i.provider === p.id))
        .map((p) => (
          <button
            key={p.id}
            className="provider-btn"
            disabled={busy}
            onClick={() => void run(() => startProviderSignIn(settings.get().serverUrl, p.id, true))}
          >
            {p.id === "google" && <GoogleLogo />}
            Connect {p.name}
          </button>
        ))}
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/** Changes the password, or adds one to an account made with Google. */
function PasswordForm({ user, onSet }: { user: AccountUser | null; onSet: () => void }) {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const hasPassword = user?.hasPassword ?? true;

  if (!open) {
    return (
      <button className="text-btn" onClick={() => setOpen(true)}>
        {hasPassword ? "Change Password…" : "Set a Password…"}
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
          setStatus({
            ok: true,
            text: hasPassword
              ? "Password changed. Your other devices have been signed out."
              : "Password set. You can now sign in with it too. Your other devices have been signed out.",
          });
          setCurrent("");
          setNext("");
          if (!hasPassword) onSet();
        } catch (err) {
          setStatus({ ok: false, text: describeError(err) });
        } finally {
          setBusy(false);
        }
      }}
    >
      {/* Hidden username lets password managers update the right saved login. */}
      <input type="text" name="username" autoComplete="username" value={settings.get().username} readOnly hidden />
      {hasPassword && (
        <label className="field">
          <span>Current password</span>
          <input type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
        </label>
      )}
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
          {busy ? "Saving…" : hasPassword ? "Change Password" : "Set Password"}
        </button>
      </div>
    </form>
  );
}

/** Assistants that signed in with OAuth and were allowed in, with a way to cut each one off. */
function ConnectedAppsSection({ serverUrl }: { serverUrl: string }) {
  // undefined: loading; null: the server is too old for connected apps, so the section stays hidden.
  const [apps, setApps] = useState<ConnectedApp[] | null | undefined>(undefined);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    connectedApps()
      .then(setApps)
      .catch((e) => {
        setApps([]);
        setError(describeError(e));
      });
  }, []);

  if (apps === null) return null;

  const disconnect = async (app: ConnectedApp) => {
    const ok = await confirmDialog({
      title: `Disconnect ${app.name}?`,
      message: `${app.name} loses access to your notes right away. To use it again, you'll connect it and allow it again.`,
      confirmLabel: "Disconnect",
      destructive: true,
    });
    if (!ok) return;
    setBusy(app.id);
    setError("");
    try {
      await disconnectApp(app.id);
      setApps((list) => list?.filter((a) => a.id !== app.id));
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(null);
    }
  };

  const mcpUrl = `${serverUrl.replace(/\/$/, "")}/mcp`;

  return (
    <section className="sheet-section">
      <h3>Connected Apps</h3>
      <p className="muted">
        Assistants you've allowed to search, read and write your notes. To connect one, add this address in ChatGPT or
        Claude and sign in when it asks.
      </p>
      <CopyField value={mcpUrl} />

      {apps === undefined ? (
        <p className="muted">Loading…</p>
      ) : apps.length === 0 ? (
        !error && <p className="muted">No apps connected yet.</p>
      ) : (
        <div className="email-box">
          {apps.map((app) => (
            <div key={app.id} className="identity-row">
              <span className="grow">
                {app.name}
                <span className="muted">
                  {" "}
                  · Connected {new Date(app.connectedAt).toLocaleDateString(undefined, { dateStyle: "medium" })}
                </span>
              </span>
              <button className="text-btn danger" disabled={busy === app.id} onClick={() => void disconnect(app)}>
                {busy === app.id ? "Disconnecting…" : "Disconnect"}
              </button>
            </div>
          ))}
        </div>
      )}
      {error && <p className="error">{error}</p>}
    </section>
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
    // Servers from before accounts could have several links replace the one there is.
    if (
      info &&
      info.count === undefined &&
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
      setInfo({ createdAt: Date.now(), count: info?.count === undefined && info ? undefined : (info?.count ?? 0) + 1 });
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  const links = info ? (info.count ?? 1) : 0;
  const revoke = async () => {
    const ok = await confirmDialog({
      title: links > 1 ? `Turn off all ${links} connector links?` : "Turn off your connector link?",
      message: "Every assistant using a link loses access to your notes. Apps you signed in to stay connected.",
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
      <h3>Connector Link</h3>
      <p className="muted">
        For tools that can't sign in (like Claude Code), use a private link instead. Anyone with the link can reach
        your notes, so keep it to yourself. Make one for each assistant: a new link leaves the others working.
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
          {links > 1 ? `${links} connector links, the newest created` : "Connector link created"}{" "}
          {new Date(info.createdAt).toLocaleDateString(undefined, { dateStyle: "medium" })}.
        </p>
      ) : null}

      {error && <p className="error">{error}</p>}

      {info !== undefined && (
        <div className="row-buttons start">
          <button className={info ? "text-btn" : "primary-btn small"} disabled={busy} onClick={create}>
            {busy ? "Creating…" : !info ? "Create Connector Link" : info.count === undefined ? "Replace Link…" : "New Link"}
          </button>
          {info && (
            <button className="text-btn danger" onClick={revoke}>
              {links > 1 ? "Turn Off All" : "Turn Off"}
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

