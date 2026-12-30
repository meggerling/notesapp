// Sharing a note with other people (docs/sharing-plan.md): invite by email or username, see and
// remove members, change their role, leave, accept invites sent to an address, and (with edit
// sharing on) an edit link anyone signed in can join with.
import type { Express, RequestHandler, Response } from "express";
import { noteTitle, type NoteRole } from "@quill/shared";
import type { NotesDB, User } from "./db.ts";
import { RateLimiter, newSecret, normalizeEmail, sha256 } from "./auth.ts";

export interface SharingOptions {
  db: NotesDB;
  publicUrl: string;
  requireSession: RequestHandler;
  /** Sends in the background; undefined when email is off. */
  sendMail?: (to: string, subject: string, text: string) => void;
  /**
   * Allow sharing with edit access. Off until note bodies merge (Yjs, phase B): with whole-note sync,
   * two people editing the same note make conflicted copies.
   */
  editSharing?: boolean;
}

const INVITE_TTL = 14 * 86_400_000;
/** Generous for a household or a team, small enough to stop a note being used as a mailing list. */
export const MAX_MEMBERS = 50;

const nameOf = (u: Pick<User, "displayName" | "username">) => u.displayName ?? u.username;

export function sharingRoutes(app: Express, { db, publicUrl, requireSession, sendMail, editSharing = false }: SharingOptions) {
  const fail = (res: Response, status: number, message: string) => void res.status(status).json({ error: message });
  // Invites send email to addresses the sender chooses: limit both ends.
  const perSender = new RateLimiter(50, 86_400_000);
  const perRecipient = new RateLimiter(5, 86_400_000);
  const joins = new RateLimiter(50, 86_400_000);
  const shareRoles: NoteRole[] = editSharing ? ["viewer", "editor"] : ["viewer"];
  const linkUrl = (token: string) => `${publicUrl}/#/join/${token}`;

  const noteLink = (id: string) => `${publicUrl}/#/note/${id}`;
  const titleOf = (noteId: string, userId: string) => noteTitle(db.getNote(userId, noteId)?.body ?? "");

  /**
   * What the share sheet shows. Pending invites, the edit link and who joined with it only for the
   * owner. `editLink` is left out where the server doesn't offer edit sharing.
   */
  const sharingInfo = (noteId: string, userId: string) => {
    const role = db.roleOf(noteId, userId)!;
    const owner = role === "owner";
    const viaLink = owner ? db.joinedByLink(noteId) : new Set<string>();
    const link = owner && editSharing ? db.editLink(noteId) : undefined;
    return {
      role,
      members: db.listMembers(noteId).map((m) => (viaLink.has(m.userId) ? { ...m, joinedByLink: true } : m)),
      invites: owner ? db.pendingInvites(noteId).map(({ id, email, role, expiresAt }) => ({ id, email, role, expiresAt })) : [],
      shareRoles: owner ? shareRoles : [],
      ...(owner && editSharing ? { editLink: link ? { url: linkUrl(link.token), createdAt: link.createdAt } : null } : {}),
    };
  };

  /** The caller's role on the note, or a reply sent (not found, or not the owner when `owner`). */
  const access = (req: { params: Record<string, unknown> }, res: Response, ownerOnly: string | false) => {
    const noteId = String(req.params.id);
    const role = db.roleOf(noteId, res.locals.userId);
    if (!role) return void fail(res, 404, "Note not found.");
    if (ownerOnly && role !== "owner") return void fail(res, 403, ownerOnly);
    return noteId;
  };

  app.get("/api/notes/:id/sharing", requireSession, (req, res) => {
    const noteId = String(req.params.id);
    if (!db.roleOf(noteId, res.locals.userId)) return fail(res, 404, "Note not found.");
    res.json(sharingInfo(noteId, res.locals.userId));
  });

  // { to: email or username, role }. For an address, the answer is the same whether or not it has an
  // account, so this can't be used to find out who uses the app.
  app.post("/api/notes/:id/sharing", requireSession, (req, res) => {
    const noteId = String(req.params.id);
    const me: string = res.locals.userId;
    const myRole = db.roleOf(noteId, me);
    if (!myRole) return fail(res, 404, "Note not found.");
    if (myRole !== "owner") return fail(res, 403, "Only the note's owner can share it.");
    const { to, role = "viewer" } = req.body ?? {};
    if (typeof to !== "string" || !to.trim()) return fail(res, 400, "Enter an email address or username.");
    if (!shareRoles.includes(role)) return fail(res, 400, "Notes can only be shared view-only for now.");
    if (db.listMembers(noteId).length + db.pendingInvites(noteId).length >= MAX_MEMBERS) {
      return fail(res, 400, `A note can be shared with up to ${MAX_MEMBERS} people.`);
    }
    const wait = perSender.hit(me);
    if (wait) return fail(res, 429, "You've sent a lot of invites today. Try again tomorrow.");

    const sender = db.getUser(me)!;
    const title = titleOf(noteId, me);
    const target = to.trim();

    if (target.includes("@")) {
      const email = normalizeEmail(target);
      if (!email) return fail(res, 400, "Enter a valid email address.");
      if (perRecipient.hit(email)) return void res.json({ ...sharingInfo(noteId, me), invited: email });
      const user = db.findUserByVerifiedEmail(email);
      if (user?.id === me) return fail(res, 400, "That's you.");
      if (user) {
        if (!db.roleOf(noteId, user.id)) {
          db.addMember(noteId, user.id, role, me);
          sendMail?.(
            email,
            `${nameOf(sender)} shared “${title}” with you`,
            `${nameOf(sender)} shared the note “${title}” with you on ProperNotes. It's in your notes now:\n\n${noteLink(noteId)}`,
          );
        }
      } else {
        const token = newSecret("qi_");
        db.putInvite(noteId, email, role, sha256(token), me, INVITE_TTL);
        sendMail?.(
          email,
          `${nameOf(sender)} shared “${title}” with you`,
          `${nameOf(sender)} shared the note “${title}” with you on ProperNotes, a notes app.\n\n` +
            `Open this link to create a free account (or sign in) and see it:\n\n${publicUrl}/#/invite/${token}\n\n` +
            `The invite works for 14 days. Sign up or sign in with this email address (${email}) to accept it. ` +
            `If you weren't expecting this, you can ignore this email.`,
        );
      }
      return void res.json({ ...sharingInfo(noteId, me), invited: email });
    }

    // Usernames are public (sign-up already says which are taken), so an unknown one can be named.
    const user = db.findUserByName(target);
    if (!user) return fail(res, 404, `No one uses the username “${target}”.`);
    if (user.id === me) return fail(res, 400, "That's you.");
    if (!db.roleOf(noteId, user.id)) {
      db.addMember(noteId, user.id, role, me);
      if (user.email && user.emailVerified) {
        sendMail?.(
          user.email,
          `${nameOf(sender)} shared “${title}” with you`,
          `${nameOf(sender)} shared the note “${title}” with you on ProperNotes. It's in your notes now:\n\n${noteLink(noteId)}`,
        );
      }
    }
    res.json({ ...sharingInfo(noteId, me), invited: user.username });
  });

  // The owner removes someone, or a member removes themselves (leaves).
  app.delete("/api/notes/:id/members/:userId", requireSession, (req, res) => {
    const noteId = String(req.params.id);
    const target = String(req.params.userId);
    const me: string = res.locals.userId;
    const myRole = db.roleOf(noteId, me);
    if (!myRole) return fail(res, 404, "Note not found.");
    if (target !== me && myRole !== "owner") return fail(res, 403, "Only the note's owner can remove people.");
    if (db.roleOf(noteId, target) === "owner") return fail(res, 400, "The owner can't leave their own note. Delete it instead.");
    db.removeMember(noteId, target, target !== me);
    if (target === me) return void res.sendStatus(204);
    res.json(sharingInfo(noteId, me));
  });

  // { role }: the owner makes a member an editor or a viewer. Open editors pick it up at once
  // (collab.ts closes their connection, and they come back with the new role).
  app.patch("/api/notes/:id/members/:userId", requireSession, (req, res) => {
    const noteId = access(req, res, "Only the note's owner can change who can edit.");
    if (!noteId) return;
    const target = String(req.params.userId);
    const role = req.body?.role;
    if (!shareRoles.includes(role) || role === "owner") return fail(res, 400, "Notes can only be shared view-only for now.");
    const current = db.roleOf(noteId, target);
    if (!current) return fail(res, 404, "They don't have access to this note.");
    if (current === "owner") return fail(res, 400, "The owner's access can't be changed.");
    if (current !== role) db.addMember(noteId, target, role, res.locals.userId);
    res.json(sharingInfo(noteId, res.locals.userId));
  });

  // The edit link: on (POST, keeping the link it has) and off (DELETE). Only where edit sharing is on.
  app.post("/api/notes/:id/edit-link", requireSession, (req, res) => {
    if (!editSharing) return fail(res, 404, "Edit links aren't available on this server.");
    const noteId = access(req, res, "Only the note's owner can make an edit link.");
    if (!noteId) return;
    db.makeEditLink(noteId, res.locals.userId, newSecret("qe_"));
    res.json(sharingInfo(noteId, res.locals.userId));
  });
  app.delete("/api/notes/:id/edit-link", requireSession, (req, res) => {
    if (!editSharing) return fail(res, 404, "Edit links aren't available on this server.");
    const noteId = access(req, res, "Only the note's owner can turn the edit link off.");
    if (!noteId) return;
    db.revokeEditLink(noteId);
    res.json(sharingInfo(noteId, res.locals.userId));
  });

  // Opening an edit link: who it's from, before signing in. Not the note's title: a link can be
  // passed on, and the note isn't theirs to read until they join.
  const LINK_GONE = "This link was turned off, or the note was deleted. Ask for a new one.";
  app.get("/api/links/:token", (req, res) => {
    const link = editSharing ? db.editLinkByToken(String(req.params.token)) : undefined;
    if (!link) return fail(res, 404, LINK_GONE);
    const from = link.createdBy ? db.getUser(link.createdBy) : undefined;
    res.json({ from: from ? nameOf(from) : "Someone" });
  });

  app.post("/api/links/:token/join", requireSession, (req, res) => {
    const me: string = res.locals.userId;
    const link = editSharing ? db.editLinkByToken(String(req.params.token)) : undefined;
    if (!link) return fail(res, 404, LINK_GONE);
    const { noteId } = link;
    const current = db.roleOf(noteId, me);
    if (current === "owner" || current === "editor") return res.json({ noteId });
    if (!current && db.listMembers(noteId).length + db.pendingInvites(noteId).length >= MAX_MEMBERS) {
      return fail(res, 400, `This note is shared with as many people as it can be (${MAX_MEMBERS}).`);
    }
    if (joins.hit(me)) return fail(res, 429, "You've joined a lot of notes today. Try again tomorrow.");
    if (!db.joinWithLink(noteId, me, link.createdBy)) {
      return fail(res, 403, "The note's owner removed you from it, so this link doesn't work for you. Ask them to share it with you again.");
    }
    res.json({ noteId });
  });

  // Version history: for the owner and editors (a viewer sees the note as it is).
  const HISTORY_EDITORS = "Only people who can edit this note can see its history.";
  app.get("/api/notes/:id/versions", requireSession, (req, res) => {
    const noteId = access(req, res, false);
    if (!noteId) return;
    if (db.roleOf(noteId, res.locals.userId) === "viewer") return fail(res, 403, HISTORY_EDITORS);
    // Without their text: a long note's versions add up. Each is fetched when it's looked at.
    res.json({ versions: db.listVersions(noteId, res.locals.userId).map(({ body: _, ...v }) => v) });
  });
  app.get("/api/notes/:id/versions/:version", requireSession, (req, res) => {
    const noteId = access(req, res, false);
    if (!noteId) return;
    if (db.roleOf(noteId, res.locals.userId) === "viewer") return fail(res, 403, HISTORY_EDITORS);
    const version = db.listVersions(noteId, res.locals.userId).find((v) => v.id === Number(req.params.version));
    if (!version) return fail(res, 404, "That version isn't kept any more.");
    res.json({ body: version.body });
  });
  app.post("/api/notes/:id/versions/:version/restore", requireSession, (req, res) => {
    const noteId = access(req, res, false);
    if (!noteId) return;
    if (db.roleOf(noteId, res.locals.userId) === "viewer") return fail(res, 403, HISTORY_EDITORS);
    if (!db.restoreVersion(noteId, res.locals.userId, Number(req.params.version))) return fail(res, 404, "That version isn't kept any more.");
    res.sendStatus(204);
  });

  app.delete("/api/notes/:id/invites/:inviteId", requireSession, (req, res) => {
    const noteId = String(req.params.id);
    const me: string = res.locals.userId;
    const myRole = db.roleOf(noteId, me);
    if (!myRole) return fail(res, 404, "Note not found.");
    if (myRole !== "owner") return fail(res, 403, "Only the note's owner can withdraw invites.");
    db.deleteInvite(noteId, String(req.params.inviteId));
    res.json(sharingInfo(noteId, me));
  });

  // The emailed link. Shows who sent it (not the note) before signing in.
  app.get("/api/invites/:token", (req, res) => {
    const inv = db.inviteByToken(sha256(String(req.params.token)));
    if (!inv) return fail(res, 404, "This invite has expired or was withdrawn. Ask for a new one.");
    const from = db.getUser(inv.invitedBy);
    res.json({ from: from ? nameOf(from) : "Someone", email: inv.email });
  });

  // Accepting needs an account that has verified the address the invite went to, so a forwarded
  // or leaked link doesn't hand the note to someone else.
  app.post("/api/invites/:token/accept", requireSession, (req, res) => {
    const inv = db.inviteByToken(sha256(String(req.params.token)), true);
    const user = db.getUser(res.locals.userId)!;
    // Already accepted (opening the link again, or claimed when the address was verified at sign-up).
    if (inv?.acceptedBy) {
      if (inv.acceptedBy === user.id && db.roleOf(inv.noteId, user.id)) return res.json({ noteId: inv.noteId });
      return fail(res, 404, "This invite has already been used.");
    }
    if (!inv) return fail(res, 404, "This invite has expired or was withdrawn. Ask for a new one.");
    if (!user.emailVerified || user.email !== inv.email) {
      return fail(res, 403, `This invite was sent to ${inv.email}. Add and verify that address in Settings to accept it.`);
    }
    db.acceptInvite(inv.id, user.id);
    res.json({ noteId: inv.noteId });
  });
}

