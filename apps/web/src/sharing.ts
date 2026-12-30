// Sharing a note with other people: the server's /api/notes/:id/sharing routes.
import type { NoteMember, NoteRole } from "@quill/shared";
import { api } from "./api";
import { db, type LocalNote } from "./db";
import { syncNow } from "./sync";

export interface SharingInfo {
  role: NoteRole;
  members: NoteMember[];
  /** Email invites waiting for someone to sign up (owner only). */
  invites: { id: string; email: string; role: NoteRole; expiresAt: number }[];
  /** Roles the owner can share with; empty for everyone else. */
  shareRoles: NoteRole[];
  /** The owner's edit link (null when off). Absent where the server doesn't offer edit sharing. */
  editLink?: { url: string; createdAt: number } | null;
}

/** Uploads the note first, so a note just written on this device can be shared straight away. */
export async function loadSharing(noteId: string): Promise<SharingInfo> {
  await syncNow();
  return api<SharingInfo>(`/api/notes/${noteId}/sharing`);
}

/** `to` is an email address or a username. */
export async function shareNote(noteId: string, to: string, role: NoteRole = "viewer"): Promise<SharingInfo & { invited: string }> {
  const res = await api<SharingInfo & { invited: string }>(`/api/notes/${noteId}/sharing`, { body: { to, role } });
  void syncNow(); // the note's member list
  return res;
}

export async function removeMember(noteId: string, userId: string): Promise<SharingInfo> {
  const res = await api<SharingInfo>(`/api/notes/${noteId}/members/${userId}`, { method: "DELETE" });
  void syncNow();
  return res;
}

/** The owner makes someone an editor or a viewer. */
export async function setMemberRole(noteId: string, userId: string, role: NoteRole): Promise<SharingInfo> {
  const res = await api<SharingInfo>(`/api/notes/${noteId}/members/${userId}`, { method: "PATCH", body: { role } });
  void syncNow();
  return res;
}

export const makeEditLink = (noteId: string) => api<SharingInfo>(`/api/notes/${noteId}/edit-link`, { body: {} });
export const stopEditLink = (noteId: string) => api<SharingInfo>(`/api/notes/${noteId}/edit-link`, { method: "DELETE" });

export async function withdrawInvite(noteId: string, inviteId: string): Promise<SharingInfo> {
  return api<SharingInfo>(`/api/notes/${noteId}/invites/${inviteId}`, { method: "DELETE" });
}

/** Removes a note someone shared with this account, from this account. */
export async function leaveNote(noteId: string, myId: string) {
  await api(`/api/notes/${noteId}/members/${myId}`, { method: "DELETE" });
  await db.notes.delete(noteId);
  void syncNow();
}

/**
 * A link waiting to be used: an emailed invite (#/invite/<token>) or an edit link (#/join/<token>).
 * Kept through sign-in or sign-up, and on a reload, until it's used or turns out not to work.
 */
export type LinkKind = "invite" | "join";
const PENDING = "pendingInvite";
export const pendingInvite = {
  get: (): { kind: LinkKind; token: string } | null => {
    const v = localStorage.getItem(PENDING);
    if (!v) return null;
    const [kind, token] = v.includes(":") ? v.split(":", 2) : ["invite", v]; // older builds kept the bare token
    return { kind: kind as LinkKind, token };
  },
  set: (kind: LinkKind, token: string) => localStorage.setItem(PENDING, `${kind}:${token}`),
  clear: () => localStorage.removeItem(PENDING),
};

export interface InvitePreview {
  kind: LinkKind;
  token: string;
  /** Who shared the note. */
  from: string;
  /** The address an emailed invite was sent to (none for an edit link). */
  email?: string;
}

/** Who a link is from (and for an invite, where it was sent); works signed out. */
export async function previewInvite(kind: LinkKind, token: string, serverUrl: string): Promise<InvitePreview> {
  const base = serverUrl.trim().replace(/\/$/, "");
  const path = kind === "join" ? "links" : "invites";
  const r = await api<{ from: string; email?: string }>(`/api/${path}/${encodeURIComponent(token)}`, { base, token: "" });
  return { kind, token, ...r };
}

/** Accepts an emailed invite, or joins with an edit link. Returns the note to open. */
export async function acceptInvite(kind: LinkKind, token: string): Promise<string> {
  const path = kind === "join" ? `links/${encodeURIComponent(token)}/join` : `invites/${encodeURIComponent(token)}/accept`;
  const { noteId } = await api<{ noteId: string }>(`/api/${path}`, { body: {} });
  await syncNow();
  return noteId;
}

export const ROLE_LABEL: Record<NoteRole, string> = { owner: "Owner", editor: "Can edit", viewer: "Can view" };

// ---- version history -----------------------------------------------------------------

export interface NoteVersion {
  id: number;
  editorId: string | null;
  /** Who wrote it (their name now), or null when their account is gone. */
  editor: string | null;
  /** The AI tool that wrote it, if one did. */
  editedBy: LocalNote["editedBy"];
  editedAt: number;
}

/** Uploads this device's changes first, so what's there now is what a restore replaces (and keeps). */
export async function loadVersions(noteId: string): Promise<NoteVersion[]> {
  await syncNow();
  return (await api<{ versions: NoteVersion[] }>(`/api/notes/${noteId}/versions`)).versions;
}
export const loadVersion = async (noteId: string, id: number) => (await api<{ body: string }>(`/api/notes/${noteId}/versions/${id}`)).body;
export async function restoreVersion(noteId: string, id: number) {
  await syncNow();
  await api(`/api/notes/${noteId}/versions/${id}/restore`, { method: "POST" });
  await syncNow();
}

// ---- publish to web ------------------------------------------------------------------

export interface PublishInfo {
  /** The note's public page, or null when it isn't published. */
  published: { url: string; createdAt: number; views: number } | null;
  /** A page for this note was removed for breaking the rules; it can't be published again. */
  takenDown: boolean;
}

export const loadPublish = (noteId: string) => api<PublishInfo>(`/api/notes/${noteId}/publish`);
export const publishNote = (noteId: string) => api<PublishInfo>(`/api/notes/${noteId}/publish`, { body: {} });
export const unpublishNote = (noteId: string) => api<PublishInfo>(`/api/notes/${noteId}/publish`, { method: "DELETE" });
