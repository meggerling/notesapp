// Phase A of sharing: the HTTP API for inviting people to a note, members, leaving and invites by email.
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import type { Note, SharedNote } from "@quill/shared";
import { NotesDB } from "../src/db.ts";
import { createApp, type AppOptions } from "../src/app.ts";

type Mail = { to: string; subject: string; text: string };

async function start(opts: Partial<AppOptions> = {}) {
  const sent: Mail[] = [];
  const db = new NotesDB(":memory:");
  const server: Server = createApp({
    db,
    publicUrl: "http://notes.test",
    rateLimits: { perIp: 10_000, perUsername: 10 },
    mailer: { send: async (m) => void sent.push(m) },
    ...opts,
  }).listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const call = async (method: string, path: string, body?: unknown, token?: string) => {
    const r = await fetch(`${base}${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : undefined };
  };
  const mails = async (to: string) => {
    await new Promise((r) => setTimeout(r, 10)); // mail goes out in the background
    return sent.filter((m) => m.to === to);
  };
  /** Signs up, optionally with an email address it then verifies. */
  const person = async (username: string, email?: string) => {
    const r = await call("POST", "/api/auth/signup", { username, password: "correct horse battery", email });
    assert.equal(r.status, 201, `signup ${username}: ${JSON.stringify(r.body)}`);
    const p = { id: r.body.user.id as string, token: r.body.token as string, username };
    if (email) {
      const code = (await mails(email)).at(-1)!.text.match(/\b\d{6}\b/)![0];
      assert.equal((await call("POST", "/api/me/email/verify", { code }, p.token)).status, 200);
    }
    return p;
  };
  const newNote = async (owner: { token: string }, title = "Groceries") => {
    const n: Note = {
      id: crypto.randomUUID(),
      folderId: null,
      body: `<h1>${title}</h1><p>milk</p>`,
      pinned: false,
      createdAt: 1000,
      updatedAt: 1000,
      trashedAt: null,
      deleted: false,
    };
    await call("POST", "/api/v2/sync", { folders: [], notes: [{ ...n, baseUpdatedAt: null }] }, owner.token);
    return n;
  };
  const notesOf = async (p: { token: string }) =>
    ((await call("GET", "/api/v2/sync?since=0", undefined, p.token)).body.notes as SharedNote[]).filter((n) => !n.deleted);

  return { server, db, sent, call, mails, person, newNote, notesOf };
}

let s: Awaited<ReturnType<typeof start>>;
before(async () => (s = await start()));
after(() => s.server.close());

describe("sharing a note", () => {
  test("by username: the note shows up for them, view-only, and the share sheet lists them", async () => {
    const ann = await s.person("ann.a", "ann@example.com");
    const ben = await s.person("ben.b", "ben@example.com");
    const n = await s.newNote(ann);

    const r = await s.call("POST", `/api/notes/${n.id}/sharing`, { to: "BEN.B" }, ann.token);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.members.map((m: any) => [m.name, m.role]), [["ann.a", "owner"], ["ben.b", "viewer"]]);
    assert.deepEqual(r.body.shareRoles, ["viewer"], "edit access waits for merging (phase B)");

    const theirs = await s.notesOf(ben);
    assert.deepEqual(theirs.map((x) => [x.id, x.role]), [[n.id, "viewer"]]);
    const mail = (await s.mails("ben@example.com")).at(-1)!;
    assert.match(mail.subject, /ann\.a shared “Groceries” with you/);
    assert.match(mail.text, new RegExp(`#/note/${n.id}`));

    const theirSheet = await s.call("GET", `/api/notes/${n.id}/sharing`, undefined, ben.token);
    assert.equal(theirSheet.body.role, "viewer");
    assert.deepEqual([theirSheet.body.invites, theirSheet.body.shareRoles], [[], []], "members don't see invites or share");
  });

  test("only the owner shares, only view-only for now, never with yourself, and unknown usernames say so", async () => {
    const cat = await s.person("cat.c");
    const dan = await s.person("dan.d");
    const eve = await s.person("eve.e");
    const n = await s.newNote(cat);
    assert.equal((await s.call("POST", `/api/notes/${n.id}/sharing`, { to: "dan.d", role: "editor" }, cat.token)).status, 400);
    assert.equal((await s.call("POST", `/api/notes/${n.id}/sharing`, { to: "cat.c" }, cat.token)).status, 400);
    assert.equal((await s.call("POST", `/api/notes/${n.id}/sharing`, { to: "nobody-here" }, cat.token)).status, 404);
    assert.equal((await s.call("POST", `/api/notes/${n.id}/sharing`, { to: "dan.d" }, cat.token)).status, 200);
    assert.equal((await s.call("POST", `/api/notes/${n.id}/sharing`, { to: "eve.e" }, dan.token)).status, 403, "viewers can't re-share");
    assert.equal((await s.call("POST", `/api/notes/${n.id}/sharing`, { to: "dan.d" }, eve.token)).status, 404, "strangers can't tell it exists");
    assert.equal((await s.call("GET", `/api/notes/${n.id}/sharing`, undefined, eve.token)).status, 404);
  });

  test("by email: an address with no account gets the same answer and an invite link", async () => {
    const fay = await s.person("fay.f", "fay@example.com");
    await s.person("gil.g", "gil@example.com");
    const n = await s.newNote(fay, "Trip");

    const known = await s.call("POST", `/api/notes/${n.id}/sharing`, { to: "Gil@Example.com" }, fay.token);
    const unknown = await s.call("POST", `/api/notes/${n.id}/sharing`, { to: "hal@example.com" }, fay.token);
    assert.deepEqual([known.status, unknown.status], [200, 200]);
    assert.equal(known.body.invited, "gil@example.com");
    assert.equal(unknown.body.invited, "hal@example.com", "same answer: can't be used to find out who has an account");
    assert.deepEqual(unknown.body.invites.map((i: any) => i.email), ["hal@example.com"]);

    const invite = (await s.mails("hal@example.com")).at(-1)!;
    assert.match(invite.subject, /fay\.f shared “Trip” with you/);
    const token = invite.text.match(/#\/invite\/(qi_[\w-]+)/)![1];
    const preview = await s.call("GET", `/api/invites/${token}`);
    assert.deepEqual(preview.body, { from: "fay.f", email: "hal@example.com" });
    assert.equal((await s.call("GET", "/api/invites/qi_made_up")).status, 404);
  });

  test("an email invite is claimed when that address is verified on a new account", async () => {
    const ida = await s.person("ida.i");
    const n = await s.newNote(ida);
    await s.call("POST", `/api/notes/${n.id}/sharing`, { to: "jon@example.com" }, ida.token);

    const jon = await s.person("jon.j", "jon@example.com"); // signs up with the address and verifies it
    assert.deepEqual((await s.notesOf(jon)).map((x) => [x.id, x.role]), [[n.id, "viewer"]]);
    const sheet = await s.call("GET", `/api/notes/${n.id}/sharing`, undefined, ida.token);
    assert.deepEqual(sheet.body.invites, [], "no longer pending");
    assert.equal(sheet.body.members.length, 2);
  });

  test("an invite link only works for an account that verified the address it went to", async () => {
    const kim = await s.person("kim.k");
    const n = await s.newNote(kim);
    await s.call("POST", `/api/notes/${n.id}/sharing`, { to: "lou@example.com" }, kim.token);
    const token = (await s.mails("lou@example.com")).at(-1)!.text.match(/#\/invite\/(qi_[\w-]+)/)![1];

    const someoneElse = await s.person("max.m", "max@example.com");
    const refused = await s.call("POST", `/api/invites/${token}/accept`, {}, someoneElse.token);
    assert.equal(refused.status, 403, "a forwarded link doesn't hand over the note");
    assert.match(refused.body.error, /lou@example\.com/);
    assert.equal((await s.notesOf(someoneElse)).length, 0);

    // Lou already had an account (no email yet), adds the address and verifies it, then opens the link.
    const lou = await s.person("lou.l");
    assert.equal((await s.call("POST", "/api/me/email", { email: "lou@example.com", password: "correct horse battery" }, lou.token)).status, 200);
    const code = (await s.mails("lou@example.com")).at(-1)!.text.match(/\b\d{6}\b/)![0];
    await s.call("POST", "/api/me/email/verify", { code }, lou.token); // this alone claims it...
    assert.equal((await s.notesOf(lou)).length, 1);
    const again = await s.call("POST", `/api/invites/${token}/accept`, {}, lou.token);
    assert.deepEqual([again.status, again.body.noteId], [200, n.id], "...and opening the link again just opens the note");
    const late = await s.call("POST", `/api/invites/${token}/accept`, {}, someoneElse.token);
    assert.equal(late.status, 404, "for anyone else the link is used up");
    assert.equal((await s.notesOf(someoneElse)).length, 0);
  });

  test("signing up from an invite link with the invited address verifies it and opens the note", async () => {
    const pat = await s.person("pat.p");
    const n = await s.newNote(pat, "Recipes");
    await s.call("POST", `/api/notes/${n.id}/sharing`, { to: "rae@example.com" }, pat.token);
    const token = (await s.mails("rae@example.com")).at(-1)!.text.match(/#\/invite\/(qi_[\w-]+)/)![1];
    const before = (await s.mails("rae@example.com")).length;

    const r = await s.call("POST", "/api/auth/signup", { username: "rae.inv", password: "correct horse battery", email: "Rae@Example.com", invite: token });
    assert.equal(r.status, 201);
    assert.equal(r.body.user.emailVerified, true, "the link was emailed there, so it proves the address");
    assert.equal((await s.mails("rae@example.com")).length, before, "no verification code to type");
    assert.deepEqual((await s.notesOf(r.body)).map((x) => [x.id, x.role]), [[n.id, "viewer"]]);
    const opened = await s.call("POST", `/api/invites/${token}/accept`, {}, r.body.token);
    assert.deepEqual([opened.status, opened.body.noteId], [200, n.id]);

    // A different address, or a made-up token, is an ordinary sign-up: unverified, nothing shared.
    await s.call("POST", `/api/notes/${n.id}/sharing`, { to: "sam@example.com" }, pat.token);
    const samToken = (await s.mails("sam@example.com")).at(-1)!.text.match(/#\/invite\/(qi_[\w-]+)/)![1];
    for (const [username, email, invite] of [["sid.inv", "sid@example.com", samToken], ["sam.inv", "sam@example.com", "qi_made_up"]]) {
      const o = await s.call("POST", "/api/auth/signup", { username, password: "correct horse battery", email, invite });
      assert.equal(o.status, 201);
      assert.equal(o.body.user.emailVerified, false, username);
      assert.equal((await s.notesOf(o.body)).length, 0, username);
    }
  });

  test("the owner can withdraw an invite and remove people; members can leave", async () => {
    const ned = await s.person("ned.n");
    const oli = await s.person("oli.o");
    const pam = await s.person("pam.p");
    const n = await s.newNote(ned);
    await s.call("POST", `/api/notes/${n.id}/sharing`, { to: "oli.o" }, ned.token);
    await s.call("POST", `/api/notes/${n.id}/sharing`, { to: "pam.p" }, ned.token);
    const invited = await s.call("POST", `/api/notes/${n.id}/sharing`, { to: "quin@example.com" }, ned.token);
    const inviteId = invited.body.invites[0].id;

    assert.equal((await s.call("DELETE", `/api/notes/${n.id}/invites/${inviteId}`, undefined, oli.token)).status, 403);
    const withdrawn = await s.call("DELETE", `/api/notes/${n.id}/invites/${inviteId}`, undefined, ned.token);
    assert.deepEqual(withdrawn.body.invites, []);
    const token = (await s.mails("quin@example.com")).at(-1)!.text.match(/#\/invite\/(qi_[\w-]+)/)![1];
    assert.equal((await s.call("GET", `/api/invites/${token}`)).status, 404, "a withdrawn link stops working");

    assert.equal((await s.call("DELETE", `/api/notes/${n.id}/members/${pam.id}`, undefined, oli.token)).status, 403);
    const removed = await s.call("DELETE", `/api/notes/${n.id}/members/${pam.id}`, undefined, ned.token);
    assert.deepEqual(removed.body.members.map((m: any) => m.name), ["ned.n", "oli.o"]);
    assert.equal((await s.notesOf(pam)).length, 0);

    assert.equal((await s.call("DELETE", `/api/notes/${n.id}/members/${oli.id}`, undefined, oli.token)).status, 204);
    assert.equal((await s.notesOf(oli)).length, 0);
    assert.equal((await s.call("DELETE", `/api/notes/${n.id}/members/${ned.id}`, undefined, ned.token)).status, 400, "owners delete, not leave");
  });

  test("invites are rate-limited per recipient without telling the sender", async () => {
    const rae = await s.person("rae.r");
    for (let i = 0; i < 7; i++) {
      const n = await s.newNote(rae, `Note ${i}`);
      assert.equal((await s.call("POST", `/api/notes/${n.id}/sharing`, { to: "spam@example.com" }, rae.token)).status, 200);
    }
    assert.equal((await s.mails("spam@example.com")).length, 5, "no more than 5 invite emails a day to one address");
  });
});

test("with edit sharing on, the owner can share with edit access", async () => {
  const t = await start({ editSharing: true });
  try {
    const sam = await t.person("sam.s");
    const tia = await t.person("tia.t");
    const n = await t.newNote(sam);
    const r = await t.call("POST", `/api/notes/${n.id}/sharing`, { to: "tia.t", role: "editor" }, sam.token);
    assert.deepEqual(r.body.shareRoles, ["viewer", "editor"]);
    assert.equal((await t.notesOf(tia))[0].role, "editor");
  } finally {
    t.server.close();
  }
});

describe("role changes and edit links (edit sharing on)", () => {
  let t: Awaited<ReturnType<typeof start>>;
  before(async () => (t = await start({ editSharing: true })));
  after(() => t.server.close());

  test("the owner makes a viewer an editor and back; no one else can, and the owner stays the owner", async () => {
    const own = await t.person("rc.owner");
    const ed = await t.person("rc.member");
    const n = await t.newNote(own);
    await t.call("POST", `/api/notes/${n.id}/sharing`, { to: "rc.member" }, own.token);
    const up = await t.call("PATCH", `/api/notes/${n.id}/members/${ed.id}`, { role: "editor" }, own.token);
    assert.equal(up.status, 200);
    assert.equal(up.body.members.find((m: any) => m.userId === ed.id).role, "editor");
    assert.equal((await t.notesOf(ed))[0].role, "editor");

    assert.equal((await t.call("PATCH", `/api/notes/${n.id}/members/${own.id}`, { role: "viewer" }, ed.token)).status, 403);
    assert.equal((await t.call("PATCH", `/api/notes/${n.id}/members/${own.id}`, { role: "viewer" }, own.token)).status, 400);
    assert.equal((await t.call("PATCH", `/api/notes/${n.id}/members/${ed.id}`, { role: "owner" }, own.token)).status, 400);
    const stranger = await t.person("rc.stranger");
    assert.equal((await t.call("PATCH", `/api/notes/${n.id}/members/${stranger.id}`, { role: "editor" }, own.token)).status, 404);

    await t.call("PATCH", `/api/notes/${n.id}/members/${ed.id}`, { role: "viewer" }, own.token);
    assert.equal((await t.notesOf(ed))[0].role, "viewer");
    // The text stays theirs to read; pushing an edit as a viewer changes nothing.
    assert.equal((await t.notesOf(ed))[0].body, n.body);
  });

  test("an edit link: anyone signed in joins as an editor; the owner sees who and can turn it off", async () => {
    const own = await t.person("el.owner");
    const n = await t.newNote(own, "Trip");
    const off = await t.call("GET", `/api/notes/${n.id}/sharing`, undefined, own.token);
    assert.equal(off.body.editLink, null);

    const on = await t.call("POST", `/api/notes/${n.id}/edit-link`, {}, own.token);
    const url: string = on.body.editLink.url;
    assert.match(url, /^http:\/\/notes\.test\/#\/join\/qe_[\w-]{40,}$/);
    // Turning it on again keeps the same link.
    assert.equal((await t.call("POST", `/api/notes/${n.id}/edit-link`, {}, own.token)).body.editLink.url, url);
    const token = url.split("/join/")[1];

    // Signed out: who it's from, not the note.
    const preview = await t.call("GET", `/api/links/${token}`);
    assert.deepEqual(preview.body, { from: "el.owner" });

    const kim = await t.person("el.kim");
    const joined = await t.call("POST", `/api/links/${token}/join`, {}, kim.token);
    assert.deepEqual(joined.body, { noteId: n.id });
    assert.equal((await t.notesOf(kim))[0].role, "editor");
    // Joining again is fine; the owner joining their own link changes nothing.
    assert.equal((await t.call("POST", `/api/links/${token}/join`, {}, kim.token)).status, 200);
    assert.equal((await t.call("POST", `/api/links/${token}/join`, {}, own.token)).status, 200);
    assert.equal((await t.notesOf(own))[0].role, "owner");

    const sheet = (await t.call("GET", `/api/notes/${n.id}/sharing`, undefined, own.token)).body;
    assert.equal(sheet.members.find((m: any) => m.userId === kim.id).joinedByLink, true);
    assert.equal(sheet.members.find((m: any) => m.userId === own.id).joinedByLink, undefined);
    // Members don't see the link or who came in with it.
    const theirs = (await t.call("GET", `/api/notes/${n.id}/sharing`, undefined, kim.token)).body;
    assert.equal("editLink" in theirs, false);
    assert.equal(theirs.members.some((m: any) => m.joinedByLink), false);
    // Only the owner turns it on or off.
    assert.equal((await t.call("POST", `/api/notes/${n.id}/edit-link`, {}, kim.token)).status, 403);
    assert.equal((await t.call("DELETE", `/api/notes/${n.id}/edit-link`, undefined, kim.token)).status, 403);

    // Off: the link is dead for new people, those who joined keep access, and a new link is a new one.
    assert.equal((await t.call("DELETE", `/api/notes/${n.id}/edit-link`, undefined, own.token)).body.editLink, null);
    const lee = await t.person("el.lee");
    assert.equal((await t.call("POST", `/api/links/${token}/join`, {}, lee.token)).status, 404);
    assert.equal((await t.call("GET", `/api/links/${token}`)).status, 404);
    assert.equal((await t.notesOf(kim)).length, 1);
    const again = await t.call("POST", `/api/notes/${n.id}/edit-link`, {}, own.token);
    assert.notEqual(again.body.editLink.url, url);
  });

  test("a viewer who opens the edit link becomes an editor", async () => {
    const own = await t.person("ev.owner");
    const vi = await t.person("ev.viewer");
    const n = await t.newNote(own);
    await t.call("POST", `/api/notes/${n.id}/sharing`, { to: "ev.viewer" }, own.token);
    const token = (await t.call("POST", `/api/notes/${n.id}/edit-link`, {}, own.token)).body.editLink.url.split("/join/")[1];
    await t.call("POST", `/api/links/${token}/join`, {}, vi.token);
    assert.equal((await t.notesOf(vi))[0].role, "editor");
  });

  test("someone the owner removed can't come back with the link, until the owner shares with them again; leaving isn't removal", async () => {
    const own = await t.person("ek.owner");
    const kick = await t.person("ek.kicked");
    const quit = await t.person("ek.left");
    const n = await t.newNote(own);
    const token = (await t.call("POST", `/api/notes/${n.id}/edit-link`, {}, own.token)).body.editLink.url.split("/join/")[1];
    await t.call("POST", `/api/links/${token}/join`, {}, kick.token);
    await t.call("POST", `/api/links/${token}/join`, {}, quit.token);

    await t.call("DELETE", `/api/notes/${n.id}/members/${kick.id}`, undefined, own.token);
    const back = await t.call("POST", `/api/links/${token}/join`, {}, kick.token);
    assert.equal(back.status, 403);
    assert.match(back.body.error, /removed you/);
    assert.equal((await t.notesOf(kick)).length, 0);

    await t.call("DELETE", `/api/notes/${n.id}/members/${quit.id}`, undefined, quit.token);
    assert.equal((await t.call("POST", `/api/links/${token}/join`, {}, quit.token)).status, 200);

    await t.call("POST", `/api/notes/${n.id}/sharing`, { to: "ek.kicked" }, own.token);
    await t.call("DELETE", `/api/notes/${n.id}/members/${kick.id}`, undefined, kick.token); // leaves this time
    assert.equal((await t.call("POST", `/api/links/${token}/join`, {}, kick.token)).status, 200);
  });

  test("a deleted note's link stops working; signing in is needed to join", async () => {
    const own = await t.person("ed.owner");
    const n = await t.newNote(own);
    const token = (await t.call("POST", `/api/notes/${n.id}/edit-link`, {}, own.token)).body.editLink.url.split("/join/")[1];
    assert.equal((await t.call("POST", `/api/links/${token}/join`, {})).status, 401);
    await t.call("POST", "/api/v2/sync", { folders: [], notes: [{ ...n, deleted: true, updatedAt: 2000, baseUpdatedAt: 1000 }] }, own.token);
    assert.equal((await t.call("GET", `/api/links/${token}`)).status, 404);
  });
});

test("without edit sharing, there are no edit links and members can't be made editors", async () => {
  const own = await s.person("ne.owner");
  const vi = await s.person("ne.viewer");
  const n = await s.newNote(own);
  await s.call("POST", `/api/notes/${n.id}/sharing`, { to: "ne.viewer" }, own.token);
  assert.equal((await s.call("PATCH", `/api/notes/${n.id}/members/${vi.id}`, { role: "editor" }, own.token)).status, 400);
  assert.equal((await s.call("POST", `/api/notes/${n.id}/edit-link`, {}, own.token)).status, 404);
  assert.equal("editLink" in (await s.call("GET", `/api/notes/${n.id}/sharing`, undefined, own.token)).body, false);
});
