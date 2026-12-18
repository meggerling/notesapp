import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { noteTitle } from "@quill/shared";
import type { LocalNote } from "./db";
import { describeError } from "./account";
import { settings } from "./settings";
import { confirmDialog, toast } from "./ui";
import {
  ROLE_LABEL,
  type PublishInfo,
  type SharingInfo,
  leaveNote,
  loadPublish,
  loadSharing,
  publishNote,
  removeMember,
  shareNote,
  unpublishNote,
  withdrawInvite,
} from "./sharing";

/**
 * Who a note is shared with. The owner invites people by email or username and removes them;
 * anyone else sees the members and can leave.
 */
export function ShareSheet({ note, onClose, onLeft }: { note: LocalNote; onClose: () => void; onLeft: () => void }) {
  const me = useSyncExternalStore(settings.subscribe, settings.get).userId;
  const [info, setInfo] = useState<SharingInfo | null>(null);
  const [pub, setPub] = useState<PublishInfo | null>(null);
  const [loadError, setLoadError] = useState("");
  const [to, setTo] = useState("");
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const title = noteTitle(note.body);

  useEffect(() => {
    loadSharing(note.id).then(
      (i) => {
        setInfo(i);
        if (i.role === "owner") loadPublish(note.id).then(setPub, () => {});
      },
      (e) => setLoadError(describeError(e)),
    );
  }, [note.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setStatus(null);
    try {
      await fn();
    } catch (e) {
      setStatus({ ok: false, text: describeError(e) });
    } finally {
      setBusy(false);
    }
  };

  const owner = info?.role === "owner";

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet share-sheet" role="dialog" aria-modal="true" aria-label={`Share “${title}”`} onClick={(e) => e.stopPropagation()}>
        <header className="sheet-header">
          <h2>Share</h2>
          <button className="text-btn" onClick={onClose}>
            Done
          </button>
        </header>
        <p className="share-title">{title}</p>

        {!info && !loadError && <p className="muted share-loading">Loading…</p>}
        {loadError && <p className="error">{loadError}</p>}

        {info && owner && (
          <form
            className="share-invite"
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                const res = await shareNote(note.id, to.trim());
                setInfo(res);
                setTo("");
                setStatus({
                  ok: true,
                  text: res.invited.includes("@")
                    ? `Invited ${res.invited}. If they don't have an account yet, the email explains how to get one.`
                    : `Shared with ${res.invited}.`,
                });
              });
            }}
          >
            <label className="field">
              <span>Add people by email or username</span>
              <div className="code-row">
                <input
                  type="text"
                  inputMode="email"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder="name@example.com"
                  value={to}
                  onChange={(e) => setTo(e.target.value)}
                  autoFocus
                />
                <button className="primary-btn small" disabled={busy || !to.trim()}>
                  {busy ? "Sharing…" : "Share"}
                </button>
              </div>
            </label>
            <p className="notice">People you add can read this note. Shared editing is coming.</p>
          </form>
        )}
        {status && <p className={status.ok ? "success" : "error"}>{status.text}</p>}

        {info && (
          <section className="sheet-section">
            <h3>People with access</h3>
            <ul className="member-list">
              {info.members.map((m) => (
                <li key={m.userId}>
                  <span className="avatar" aria-hidden="true">
                    {m.name.slice(0, 1).toUpperCase()}
                  </span>
                  <span className="member-name">
                    {m.name}
                    {m.userId === me && <span className="muted"> (you)</span>}
                  </span>
                  <span className="muted member-role">{ROLE_LABEL[m.role]}</span>
                  {owner && m.role !== "owner" && (
                    <button
                      className="text-btn danger"
                      disabled={busy}
                      aria-label={`Remove ${m.name}`}
                      onClick={() => void run(async () => setInfo(await removeMember(note.id, m.userId)))}
                    >
                      Remove
                    </button>
                  )}
                </li>
              ))}
              {info.invites.map((i) => (
                <li key={i.id}>
                  <span className="avatar pending" aria-hidden="true">
                    @
                  </span>
                  <span className="member-name">{i.email}</span>
                  <span className="muted member-role">Invited</span>
                  <button
                    className="text-btn"
                    disabled={busy}
                    aria-label={`Withdraw the invite to ${i.email}`}
                    onClick={() => void run(async () => setInfo(await withdrawInvite(note.id, i.id)))}
                  >
                    Withdraw
                  </button>
                </li>
              ))}
            </ul>
            {info.members.length < 2 && !info.invites.length && !pub?.published && <p className="muted">Only you can see this note.</p>}
          </section>
        )}

        {info && owner && pub && <PublishSection noteId={note.id} pub={pub} setPub={setPub} busy={busy} run={run} />}

        {info && !owner && (
          <section className="sheet-section">
            <button
              className="text-btn danger"
              disabled={busy}
              onClick={async () => {
                const ok = await confirmDialog({
                  title: `Leave “${title}”?`,
                  message: "It will be removed from your notes on all your devices. The owner can share it with you again.",
                  confirmLabel: "Leave",
                  destructive: true,
                });
                if (!ok) return;
                void run(async () => {
                  await leaveNote(note.id, me);
                  toast(`You left “${title}”`);
                  onLeft();
                });
              }}
            >
              Leave this note
            </button>
          </section>
        )}
      </div>
    </div>
  );
}

/** The owner's "Publish to web": a read-only page anyone with the link can open. */
function PublishSection({
  noteId,
  pub,
  setPub,
  busy,
  run,
}: {
  noteId: string;
  pub: PublishInfo;
  setPub: (p: PublishInfo) => void;
  busy: boolean;
  run: (fn: () => Promise<void>) => Promise<void>;
}) {
  const page = pub.published;
  const input = useRef<HTMLInputElement>(null);
  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      toast("Link copied");
    } catch {
      input.current?.select(); // no clipboard access: leave it selected to copy by hand
    }
  };

  return (
    <section className="sheet-section publish-section">
      <h3>Publish to web</h3>
      {pub.takenDown ? (
        <p className="error">This note's page was taken down for breaking the rules, so it can't be published again.</p>
      ) : page ? (
        <>
          <p>Anyone with the link can read this note, without an account. Your changes show up on the page. Search engines don't list it.</p>
          <div className="code-row publish-link">
            <input readOnly value={page.url} aria-label="Page link" ref={input} onFocus={(e) => e.currentTarget.select()} />
            <button className="primary-btn small" onClick={() => void copy(page.url)}>
              Copy
            </button>
          </div>
          <p className="muted publish-meta">
            <a href={page.url} target="_blank" rel="noopener noreferrer">
              Open page
            </a>
            <span aria-hidden="true"> · </span>
            {page.views === 1 ? "1 view" : `${page.views.toLocaleString()} views`}
            <span aria-hidden="true"> · </span>
            <button
              className="text-btn danger"
              disabled={busy}
              onClick={async () => {
                const ok = await confirmDialog({
                  title: "Stop publishing?",
                  message: "The link stops working right away. If you publish again, the note gets a new link.",
                  confirmLabel: "Stop Publishing",
                  destructive: true,
                });
                if (ok) void run(async () => setPub(await unpublishNote(noteId)));
              }}
            >
              Stop publishing
            </button>
          </p>
        </>
      ) : (
        <>
          <p>Make a read-only page of this note that anyone with the link can open, without an account. Search engines don't list it.</p>
          <button className="primary-btn small" disabled={busy} onClick={() => void run(async () => setPub(await publishNote(noteId)))}>
            Publish
          </button>
        </>
      )}
    </section>
  );
}
