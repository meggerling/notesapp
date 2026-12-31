/**
 * Export All Notes (Settings ▸ Data): every note as a Markdown file, in a folder per ProperNotes folder,
 * in one .zip. The zip is written here (stored, not compressed: notes are small text), so there's no
 * dependency for it.
 */
import { htmlToMarkdown, noteTitle } from "@quill/shared";
import { db } from "./db";

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of data) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A .zip of `files` (path → text), stored. */
export function zip(files: { path: string; text: string; modified: number }[]): Blob {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.path);
    const data = enc.encode(f.text);
    const crc = crc32(data);
    const d = new Date(f.modified);
    const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const date = ((Math.max(d.getFullYear(), 1980) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    const header = (sig: number, extra: number[]) => {
      const fixed = [
        ...(sig === 0x02014b50 ? [20] : []), // version made by
        20, // version needed
        0x0800, // names are UTF-8
        0, // stored
        time,
        date,
      ];
      const buf = new DataView(new ArrayBuffer(4 + fixed.length * 2 + 12 + 4 + extra.length * 2 + (sig === 0x02014b50 ? 8 : 0)));
      let p = 0;
      buf.setUint32(p, sig, true), (p += 4);
      for (const v of fixed) buf.setUint16(p, v, true), (p += 2);
      buf.setUint32(p, crc, true), (p += 4);
      buf.setUint32(p, data.length, true), (p += 4);
      buf.setUint32(p, data.length, true), (p += 4);
      buf.setUint16(p, name.length, true), (p += 2);
      buf.setUint16(p, 0, true), (p += 2); // extra field
      for (const v of extra) buf.setUint16(p, v, true), (p += 2);
      if (sig === 0x02014b50) {
        buf.setUint32(p, 0, true), (p += 4); // external attributes
        buf.setUint32(p, offset, true);
      }
      return new Uint8Array(buf.buffer);
    };
    const local = header(0x04034b50, []);
    central.push(header(0x02014b50, [0, 0, 0]), name); // comment length, disk, internal attributes
    parts.push(local, name, data);
    offset += local.length + name.length + data.length;
  }
  const size = central.reduce((n, c) => n + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)] as BlobPart[], { type: "application/zip" });
}

/** A file or folder name any system takes. */
const safe = (name: string) => name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().replace(/^\.+/, "").slice(0, 80) || "Untitled";

/** Every note that isn't in the Trash, as Markdown files by folder. Returns how many. */
export async function exportAllNotes(): Promise<number> {
  const folders = new Map((await db.folders.toArray()).filter((f) => !f.deleted).map((f) => [f.id, f.name]));
  const notes = (await db.notes.toArray()).filter((n) => !n.deleted && !n.trashedAt);
  const used = new Set<string>();
  const files = notes.map((n) => {
    const dir = n.template ? "Templates/" : n.folderId && folders.has(n.folderId) ? `${safe(folders.get(n.folderId)!)}/` : "";
    const base = dir + safe(noteTitle(n.body) || "Untitled");
    let path = `${base}.md`;
    for (let i = 2; used.has(path.toLowerCase()); i++) path = `${base} ${i}.md`;
    used.add(path.toLowerCase());
    return { path: `ProperNotes/${path}`, text: htmlToMarkdown(n.body), modified: n.updatedAt };
  });
  if (!files.length) return 0;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(zip(files));
  a.download = `ProperNotes ${new Date().toISOString().slice(0, 10)}.zip`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  return files.length;
}
