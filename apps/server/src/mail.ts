// Outgoing email. Resend in production; in development, codes are printed to the server log.

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  send(mail: Mail): Promise<void>;
}

/** Sends through Resend's API: https://resend.com/docs/api-reference/emails/send-email */
export function resendMailer(apiKey: string, from: string): Mailer {
  return {
    async send({ to, subject, text }) {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from, to: [to], subject, text }),
      });
      if (!res.ok) throw new Error(`Resend ${res.status}: ${await res.text()}`);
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
