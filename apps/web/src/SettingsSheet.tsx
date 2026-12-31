import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { Drawer } from "@base-ui/react/drawer";
import { noteTitle } from "@quill/shared";
import { db } from "./db";
import { TEXT_SIZES, isNative, settings, type Settings, type Theme } from "./settings";
import { ensureNotificationPermission } from "./notifications";
import { Sheet, confirmDialog, toast, useCloseSheet } from "./ui";
import { keysOf, run } from "./commands";
import { isMobile } from "./panes";
import { LevelOptions, describeOwn } from "./LevelSettings";
import { setFolderLists, setNoteLists } from "./actions";
import { exportAllNotes } from "./exportNotes";
import * as I from "./icons";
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

type PaneId = "account" | "lists" | "appearance" | "writing" | "keyboard" | "notifications" | "assistants" | "quicknote" | "data";
interface Pane {
  id: PaneId;
  title: string;
  icon: (p: { width?: number; height?: number }) => ReactNode;
  /** Which devices the pane's settings apply to. */
  follows: string | ((s: Settings) => string);
  /** What the pane is set to, in a few words (the phone's list shows it). */
  value?: (s: Settings) => string;
  show?: (s: Settings) => boolean;
}
/** Settings that follow the account once you're signed in (see prefs.ts in shared). */
const synced = (s: Settings) => (s.token ? "All your devices" : thisDevice);
const thisDevice = isNative ? "This iPhone" : window.quillDesktop ? "This Mac" : "This browser";
const THEME_NAMES: Record<Theme, string> = { system: "System", light: "Paper", dark: "Midnight" };

const PANES: Pane[] = [
  { id: "account", title: "Account", icon: I.Person, follows: "Your account", value: (s) => (s.token ? s.username : "Not signed in") },
  { id: "lists", title: "Lists & Notes", icon: I.Checklist, follows: synced },
  { id: "appearance", title: "Appearance", icon: I.Palette, follows: thisDevice, value: (s) => THEME_NAMES[s.theme] },
  { id: "writing", title: "Writing", icon: I.Pencil, follows: synced },
  { id: "keyboard", title: "Keyboard", icon: I.Keyboard, follows: thisDevice },
  { id: "notifications", title: "Notifications", icon: I.Bell, follows: thisDevice, show: (s) => !!s.token && isNative, value: (s) => (s.changeAlerts ? "On" : "Off") },
  { id: "assistants", title: "Claude & ChatGPT", icon: I.Link, follows: "Your account", show: (s) => !!s.token },
  { id: "quicknote", title: "Quick Note", icon: I.Compose, follows: "This Mac", show: () => !!window.quillDesktop?.quickNote },
  { id: "data", title: "Data", icon: I.Box, follows: thisDevice },
];

/** Every setting by name, for the search field: where it is, and other words for it. */
const INDEX: { pane: PaneId; id?: string; label: string; words?: string }[] = [
  { pane: "account", label: "Sign In, Email, Password", words: "account sign out apple google name delete" },
  { pane: "lists", id: "flagsFirst", label: "Flagged Items on Top", words: "priority sort urgent" },
  { pane: "lists", id: "checkedLast", label: "Checked Items at Bottom", words: "done completed sink checklist" },
  { pane: "lists", id: "order", label: "Keep Lists Sorted", words: "order alphabetical a-z newest oldest manual" },
  { pane: "lists", id: "flags", label: "Flags: Number, Colours and Names", words: "colors priority red yellow green blue" },
  { pane: "lists", id: "fullWidth", label: "Full Width", words: "wide column margins layout" },
  { pane: "lists", id: "template", label: "New Notes Start From", words: "template blank default new note" },
  { pane: "lists", id: "assistants", label: "Visible to Claude & ChatGPT", words: "ai assistant private hide hidden privacy connector" },
  { pane: "lists", id: "carryFlags", label: "New Items Keep the Flag", words: "return enter carry" },
  { pane: "lists", id: "own", label: "Folders and Notes With Their Own Settings", words: "overrides exceptions changed reset" },
  { pane: "appearance", id: "theme", label: "Theme", words: "dark light mode paper midnight night" },
  { pane: "appearance", id: "textSize", label: "Text Size", words: "font bigger smaller zoom" },
  { pane: "appearance", id: "noteFont", label: "Note Typeface", words: "font serif sans mono monospace" },
  { pane: "appearance", id: "lineWidth", label: "Line Width", words: "column narrow wide margins" },
  { pane: "writing", id: "smartPunctuation", label: "Smart Punctuation", words: "curly quotes dashes ellipsis typography" },
  { pane: "writing", id: "spellcheck", label: "Check Spelling", words: "spell underline misspelled" },
  { pane: "keyboard", id: "singleKeys", label: "Single-Key Shortcuts", words: "letters hotkeys" },
  { pane: "keyboard", id: "shortcuts", label: "Show All Shortcuts", words: "keys cheat sheet" },
  { pane: "notifications", id: "changeAlerts", label: "Notes Changed on Other Devices", words: "alerts push" },
  { pane: "assistants", label: "Connected Apps", words: "claude chatgpt ai assistant mcp disconnect" },
  { pane: "assistants", label: "Connector Link", words: "claude chatgpt ai assistant mcp url" },
  { pane: "quicknote", label: "Shortcut in Any App", words: "global hotkey capture" },
  { pane: "data", id: "offline", label: "Work Offline", words: "sync pause" },
  { pane: "data", id: "export", label: "Export All Notes", words: "markdown backup download zip" },
];

/**
 * Settings (docs/ux-update-plan.md §2.4): panes, each saying which devices it applies to. On a wide
 * screen the panes are listed down the left with a search field; on a phone they're a list that opens
 * each one. It opens on the pane you last used.
 */
export function SettingsSheet({ onClose, onSignIn, onOpenLevel }: { onClose: () => void; onSignIn: () => void; onOpenLevel: (kind: "note" | "folder", id: string) => void }) {
  const s = useSyncExternalStore(settings.subscribe, settings.get);
  const panes = PANES.filter((p) => !p.show || p.show(s));
  const remembered = panes.find((p) => p.id === s.settingsPane)?.id ?? "account";
  // A phone starts at the list of panes; a wider screen shows the list and a pane side by side.
  const [open, setOpen] = useState<PaneId | null>(isMobile() ? null : remembered);
  const [query, setQuery] = useState("");
  const [flash, setFlash] = useState<string | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const pane = panes.find((p) => p.id === open) ?? null;

  const go = (id: PaneId, setting?: string) => {
    setOpen(id);
    setQuery("");
    settings.set({ settingsPane: id });
    setFlash(setting ?? null);
  };
  // Coming from a search result: bring the setting into view and mark it for a moment.
  useEffect(() => {
    if (!flash) return;
    const row = body.current?.querySelector(`[data-setting="${flash}"]`);
    row?.scrollIntoView({ block: "center" });
    row?.classList.add("found");
    const t = setTimeout(() => {
      row?.classList.remove("found");
      setFlash(null);
    }, 1600);
    return () => clearTimeout(t);
  }, [flash, open]);

  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = words.length
    ? INDEX.filter((e) => panes.some((p) => p.id === e.pane) && words.every((w) => `${e.label} ${e.words ?? ""} ${PANES.find((p) => p.id === e.pane)!.title}`.toLowerCase().includes(w)))
    : null;

  return (
    <Sheet label="Settings" onClose={onClose} className={"settings" + (open ? " in-pane" : "")}>
      <nav className="settings-nav" aria-label="Settings">
        <header className="settings-nav-head">
          <h2>Settings</h2>
          <DoneButton className="mobile-only" />
        </header>
        <label className="settings-search">
          <I.Search width={15} height={15} />
          <input type="search" placeholder="Search settings" aria-label="Search settings" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        {found ? (
          <ul className="settings-found" aria-label="Matching settings">
            {found.map((e) => (
              <li key={e.pane + e.label}>
                <button className="settings-pane-btn" onClick={() => go(e.pane, e.id)}>
                  <span>
                    {e.label}
                    <small>{PANES.find((p) => p.id === e.pane)!.title}</small>
                  </span>
                </button>
              </li>
            ))}
            {!found.length && <li className="muted settings-none">No settings match “{query}”.</li>}
          </ul>
        ) : (
          <ul className="settings-panes">
            {panes.map((p) => (
              <li key={p.id}>
                <button className="settings-pane-btn" aria-current={open === p.id ? "page" : undefined} onClick={() => go(p.id)}>
                  <p.icon width={17} height={17} />
                  <span>{p.title}</span>
                  {p.value && <small className="settings-pane-value mobile-only">{p.value(s)}</small>}
                  <I.Chevron width={14} height={14} className="settings-pane-chev mobile-only" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </nav>
      {pane && (
        <div className="settings-body" ref={body}>
          <header className="settings-head">
            <button className="icon-btn mobile-only back" onClick={() => setOpen(null)} aria-label="Back to Settings">
              <I.Back /> <span>Settings</span>
            </button>
            <div className="settings-title">
              <Drawer.Title render={<h2 />}>{pane.title}</Drawer.Title>
              <small className="muted">{typeof pane.follows === "string" ? pane.follows : pane.follows(s)}</small>
            </div>
            <DoneButton />
          </header>
          {pane.id === "account" && <AccountPane s={s} onClose={onClose} onSignIn={onSignIn} />}
          {pane.id === "lists" && (
            <>
              <section className="sheet-section">
                <p className="muted">
                  Your defaults. A folder or a note can choose for itself: the folder's menu ▸ Folder Settings, or the note's menu ▸ Note Settings.
                </p>
                <LevelOptions level={{ kind: "defaults" }} />
                <label className="switch-row" data-setting="carryFlags">
                  <span>
                    New Items Keep the Flag
                    <small>Return in a flagged item makes the next one with the same flag. Sub-items start without one.</small>
                  </span>
                  <input type="checkbox" checked={s.carryFlags} onChange={(e) => settings.set({ carryFlags: e.target.checked })} />
                </label>
              </section>
              <OwnSettings
                onOpen={(kind, id) => {
                  onClose();
                  onOpenLevel(kind, id);
                }}
              />
            </>
          )}
          {pane.id === "appearance" && (
            <section className="sheet-section">
              <div className="switch-row" data-setting="theme">
                <span>
                  Theme
                  <small>System follows your device's light and dark mode.</small>
                </span>
                <Segmented label="Theme" value={s.theme} choices={THEME_NAMES} onChange={(theme) => settings.set({ theme })} />
              </div>
              <label className="switch-row" data-setting="textSize">
                <span>
                  Text Size
                  <small>Of a note's text. Headings grow with it.</small>
                </span>
                <select className="keys-select" value={s.textSize} onChange={(e) => settings.set({ textSize: Number(e.target.value) })}>
                  {TEXT_SIZES.map((n) => (
                    <option key={n} value={n}>
                      {n === 16 ? "16 (Standard)" : n}
                    </option>
                  ))}
                </select>
              </label>
              <div className="switch-row" data-setting="noteFont">
                <span>
                  Note Typeface
                  <small>Titles stay in the serif.</small>
                </span>
                <Segmented label="Note typeface" value={s.noteFont} choices={{ sans: "Sans", serif: "Serif", mono: "Mono" }} onChange={(noteFont) => settings.set({ noteFont })} />
              </div>
              <div className="switch-row" data-setting="lineWidth">
                <span>
                  Line Width
                  <small>How wide a note's text runs on a large screen. A note set to Full Width ignores it.</small>
                </span>
                <Segmented label="Line width" value={s.lineWidth} choices={{ narrow: "Narrow", medium: "Medium", wide: "Wide" }} onChange={(lineWidth) => settings.set({ lineWidth })} />
              </div>
            </section>
          )}
          {pane.id === "writing" && (
            <section className="sheet-section">
              <label className="switch-row" data-setting="smartPunctuation">
                <span>
                  Smart Punctuation
                  <small>Curly quotes, — for two hyphens and … for three full stops, as you type.</small>
                </span>
                <input type="checkbox" checked={s.smartPunctuation} onChange={(e) => settings.set({ smartPunctuation: e.target.checked })} />
              </label>
              <label className="switch-row" data-setting="spellcheck">
                <span>
                  Check Spelling
                  <small>Underlines words that look misspelled.</small>
                </span>
                <input type="checkbox" checked={s.spellcheck} onChange={(e) => settings.set({ spellcheck: e.target.checked })} />
              </label>
              <p className="muted">Changes here apply from the next note you open.</p>
            </section>
          )}
          {pane.id === "keyboard" && (
            <section className="sheet-section">
              <label className="switch-row" data-setting="singleKeys">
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
                data-setting="shortcuts"
                onClick={() => {
                  onClose();
                  run("app.shortcuts");
                }}
              >
                Show All Shortcuts <kbd className="hide-touch">{keysOf("app.shortcuts")}</kbd>
              </button>
            </section>
          )}
          {pane.id === "notifications" && (
            <section className="sheet-section">
              <label className="switch-row" data-setting="changeAlerts">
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
          {pane.id === "assistants" && (
            <>
              <section className="sheet-section">
                <p className="muted">
                  Assistants you connect can find, read and change your notes.{" "}
                  {s.listDefaults.assistants ? "A folder or a note can be hidden from them" : "Your notes are hidden from them unless a folder or a note says otherwise"}: its
                  settings ▸ Visible to Claude &amp; ChatGPT.
                </p>
                <button className="text-btn" onClick={() => go("lists", "assistants")}>
                  Change the Default…
                </button>
              </section>
              <ConnectedAppsSection serverUrl={s.serverUrl} />
              <ConnectorSection />
            </>
          )}
          {pane.id === "quicknote" && <QuickNoteSection />}
          {pane.id === "data" && <DataPane s={s} />}
        </div>
      )}
    </Sheet>
  );
}

function DoneButton({ className }: { className?: string }) {
  const close = useCloseSheet();
  return (
    <button className={"text-btn settings-done" + (className ? ` ${className}` : "")} onClick={close}>
      Done
    </button>
  );
}

/** A few choices side by side, one of them on. */
function Segmented<T extends string>(props: { label: string; value: T; choices: Record<T, string>; onChange: (v: T) => void }) {
  return (
    <div className="flag-counts segmented" role="radiogroup" aria-label={props.label}>
      {(Object.keys(props.choices) as T[]).map((v) => (
        <button key={v} type="button" className="flag-count" role="radio" aria-checked={props.value === v} onClick={() => props.onChange(v)}>
          {props.choices[v]}
        </button>
      ))}
    </div>
  );
}

function AccountPane({ s, onClose, onSignIn }: { s: Settings; onClose: () => void; onSignIn: () => void }) {
  let host = s.serverUrl;
  try {
    host = new URL(s.serverUrl).host;
  } catch {
    /* keep as typed */
  }
  return (
    <section className="sheet-section">
      {s.token ? (
        <>
          <p className="account-line">
            Signed in as <strong>{s.username}</strong>
            {s.appleAccount && <span className="muted"> with Apple</span>}
            <span className="muted"> · {host}</span>
          </p>
          <NameSection />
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
  );
}

/** Settings ▸ Data: syncing on this device, and a copy of everything to keep. */
function DataPane({ s }: { s: Settings }) {
  const [exported, setExported] = useState<string | null>(null);
  return (
    <section className="sheet-section">
      {!!s.token && (
        <label className="switch-row" data-setting="offline">
          <span>
            Work Offline
            <small>Pause syncing. Changes are kept on this device and upload when you turn this off.</small>
          </span>
          <input type="checkbox" checked={s.offline} onChange={(e) => settings.set({ offline: e.target.checked })} data-command="sync.offline" />
        </label>
      )}
      {/* The iPhone app can't save a file from here; its notes export from the web or the Mac. */}
      {!isNative && (
        <div className="switch-row" data-setting="export">
          <span>
            Export All Notes
            <small>{exported ?? "Every note as a Markdown file, in a folder for each of your folders, in one .zip."}</small>
          </span>
          <button
            className="text-btn"
            onClick={async () => {
              const n = await exportAllNotes();
              setExported(n ? `Exported ${n} ${n === 1 ? "note" : "notes"}.` : "There are no notes to export.");
            }}
          >
            Export…
          </button>
        </div>
      )}
      {isNative && <p className="muted">To export your notes as Markdown, open ProperNotes on the web or on a Mac.</p>}
    </section>
  );
}

/**
 * The folders and notes that have settings of their own (docs/ux-update-plan.md §2.1, rule 6), so a
 * setting changed somewhere can be found, and put back, from here.
 */
function OwnSettings({ onOpen }: { onOpen: (kind: "note" | "folder", id: string) => void }) {
  const folders = useLiveQuery(() => db.folders.filter((f) => !f.deleted && !!f.lists).toArray(), [], []);
  const notes = useLiveQuery(() => db.notes.filter((n) => !n.deleted && !n.trashedAt && !!n.lists).toArray(), [], []);
  const rows = [
    ...folders.map((f) => ({ kind: "folder" as const, id: f.id, name: f.name, own: f.lists! })),
    ...notes.map((n) => ({ kind: "note" as const, id: n.id, name: noteTitle(n.body) || "Untitled", own: n.lists! })),
  ];
  const reset = async (r: (typeof rows)[number]) => {
    const undo = r.kind === "folder" ? await setFolderLists(r.id, null) : await setNoteLists(r.id, null);
    toast(`“${r.name}” follows ${r.kind === "folder" ? "your defaults" : "its folder and your defaults"}`, undo);
  };
  return (
    <section className="sheet-section" data-setting="own">
      <h3>With Their Own Settings</h3>
      {rows.length ? (
        <ul className="own-list">
          {rows.map((r) => (
            <li key={r.kind + r.id} className="own-row">
              <button className="own-open" onClick={() => onOpen(r.kind, r.id)}>
                {r.kind === "folder" ? <I.FolderIcon width={16} height={16} /> : <I.Pages width={16} height={16} />}
                <span>
                  {r.name}
                  <small>{describeOwn(r.own)}</small>
                </span>
              </button>
              <button className="icon-btn own-reset" onClick={() => void reset(r)} aria-label={`Reset “${r.name}” to ${r.kind === "folder" ? "your defaults" : "its folder's settings"}`} title="Reset">
                <I.Close width={15} height={15} />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">No folder or note has changed these. When one does, it's listed here.</p>
      )}
    </section>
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
      <h3>Connector Link</h3>
      <p className="muted">
        For tools that can't sign in (like Claude Code), use a private link instead. Anyone with the link can reach
        your notes, so keep it to yourself.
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

