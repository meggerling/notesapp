// Sharing a note with other people: the server's /api/notes/:id/sharing routes.
import type { NoteMember, NoteRole } from "@quill/shared";
import { api } from "./api";
import { db } from "./db";
import { syncNow } from "./sync";

export interface SharingInfo {
  role: NoteRole;
  members: NoteMember[];
  /** Email invites waiting for someone to sign up (owner only). */
  invites: { id: string; email: string; role: NoteRole; expiresAt: number }[];
  /** Roles the owner can share with; empty for everyone else. */
  shareRoles: NoteRole[];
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
 * An invite link (#/invite/<token>) waiting to be accepted: kept through sign-in or sign-up, and
 * on a reload, until it's accepted or turns out not to work.
 */
const PENDING = "pendingInvite";
export const pendingInvite = {
  get: () => localStorage.getItem(PENDING),
  set: (token: string) => localStorage.setItem(PENDING, token),
  clear: () => localStorage.removeItem(PENDING),
};

export interface InvitePreview {
  token: string;
  /** Who shared the note. */
  from: string;
  /** The address the invite was sent to. */
  email: string;
}

/** Who an invite is from and where it was sent; works signed out. */
export async function previewInvite(token: string, serverUrl: string): Promise<InvitePreview> {
  const base = serverUrl.trim().replace(/\/$/, "");
  const r = await api<{ from: string; email: string }>(`/api/invites/${encodeURIComponent(token)}`, { base, token: "" });
  return { token, ...r };
}

/** Accepts an emailed invite (#/invite/<token>). Returns the note to open. */
export async function acceptInvite(token: string): Promise<string> {
  const { noteId } = await api<{ noteId: string }>(`/api/invites/${encodeURIComponent(token)}/accept`, { body: {} });
  await syncNow();
  return noteId;
}

export const ROLE_LABEL: Record<NoteRole, string> = { owner: "Owner", editor: "Can edit", viewer: "Can view" };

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
