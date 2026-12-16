// Sets a new password for an account, for when its owner is locked out.
// Run it on the machine that holds the database:
//   npm run reset-password -w @quill/server -- <username>
// It asks for the new password without echoing it, so it stays out of shell history.
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { NotesDB } from "../src/db.ts";
import { hashPassword, validatePassword } from "../src/auth.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const DATA_DIR = resolve(process.env.DATA_DIR ?? join(here, "../../../data"));

function askHidden(question: string): Promise<string> {
  return new Promise((done) => {
    const stdin = process.stdin;
    process.stdout.write(question);
    if (!stdin.isTTY) {
      // Piped input: take the first line.
      let buf = "";
      stdin.setEncoding("utf8");
      stdin.on("data", (c) => (buf += c));
      stdin.on("end", () => done(buf.split(/\r?\n/)[0]));
      return;
    }
    let answer = "";
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    const onData = (ch: string) => {
      for (const c of ch) {
        if (c === "\r" || c === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          process.stdout.write("\n");
          return done(answer);
        }
        if (c === "\u0003") process.exit(130); // Ctrl-C
        if (c === "\u007f") answer = answer.slice(0, -1);
        else answer += c;
      }
    };
    stdin.on("data", onData);
  });
}

const username = process.argv[2];
if (!username) {
  console.error("Usage: reset-password <username>");
  process.exit(1);
}

const db = new NotesDB(join(DATA_DIR, "notes.db"));
const user = db.findUserByName(username);
if (!user) {
  console.error(`No account named "${username}" in ${DATA_DIR}/notes.db.`);
  process.exit(1);
}

const password = await askHidden("New password: ");
const problem = validatePassword(password);
if (problem) {
  console.error(problem);
  process.exit(1);
}
if (process.stdin.isTTY && (await askHidden("Again: ")) !== password) {
  console.error("Passwords don't match.");
  process.exit(1);
}

db.setPassword(user.id, await hashPassword(password));
console.log(`Password updated for ${username}. Sign in with it in the app.`);
