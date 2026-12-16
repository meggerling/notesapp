import { Capacitor, registerPlugin } from "@capacitor/core";

/** The native plugin in the iOS app target (ios/App/App/AppleSignInPlugin.swift). */
interface AppleSignInPlugin {
  authorize(opts: { nonce: string; requestName?: boolean }): Promise<{
    identityToken: string;
    authorizationCode?: string;
    user: string;
    givenName?: string;
    familyName?: string;
  }>;
}
const AppleSignIn = registerPlugin<AppleSignInPlugin>("AppleSignIn");

/** Sign in with Apple is offered in the iOS app only (the web would need a Services ID). */
export const appleSignInAvailable = Capacitor.getPlatform() === "ios";

/** What the server needs to verify a Sign in with Apple (see POST /api/auth/apple). */
export interface AppleProof {
  identityToken: string;
  authorizationCode?: string;
  /** The raw nonce. Apple only saw its SHA-256, which it put in the token. */
  nonce: string;
  givenName?: string;
}

export class AppleCanceled extends Error {}

async function sha256Hex(s: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Shows Apple's sign-in sheet. Throws AppleCanceled if the person closes it. */
export async function authorizeWithApple(requestName = true): Promise<AppleProof> {
  const nonce = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
  try {
    const r = await AppleSignIn.authorize({ nonce: await sha256Hex(nonce), requestName });
    return { identityToken: r.identityToken, authorizationCode: r.authorizationCode, nonce, givenName: r.givenName };
  } catch (err) {
    if ((err as { code?: string }).code === "CANCELED") throw new AppleCanceled("Canceled");
    throw err;
  }
}
