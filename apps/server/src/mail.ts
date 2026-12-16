// Outgoing email. Postmark in production; in development, codes are printed to the server log.

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  send(mail: Mail): Promise<void>;
}

/** Sends through Postmark's API: https://postmarkapp.com/developer/api/email-api */
export function postmarkMailer(serverToken: string, from: string): Mailer {
  return {
    async send({ to, subject, text }) {
      const res = await fetch("https://api.postmarkapp.com/email", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "X-Postmark-Server-Token": serverToken,
        },
        body: JSON.stringify({ From: from, To: to, Subject: subject, TextBody: text, MessageStream: "outbound" }),
      });
      if (!res.ok) throw new Error(`Postmark ${res.status}: ${await res.text()}`);
    },
  };
}

/** For local development only: writes each email to the console instead of sending it. */
export function consoleMailer(): Mailer {
  return {
    async send({ to, subject, text }) {
      console.log(`\n  ✉️  Email to ${to}: ${subject}\n${text.replace(/^/gm, "     ")}\n`);
    },
  };
}
