import { Google } from "arctic";
import { createRemoteJWKSet, jwtVerify } from "jose";

/** Who the provider says signed in. */
export interface ProviderProfile {
  /** The provider's stable account id (`sub`). Identities are keyed by this, never by email. */
  subject: string;
  email: string | null;
  /** The provider vouches that this person controls `email`. */
  emailVerified: boolean;
  name: string | null;
}

export interface OAuthProvider {
  id: string;
  /** Shown on buttons: "Continue with Google". */
  name: string;
  /**
   * Sign in to an existing account whose verified email matches the provider's verified email.
   * Only for providers whose email claim can be trusted (Google yes; Microsoft never).
   */
  autoLinkByEmail: boolean;
  authorizationUrl(state: string, codeVerifier: string, nonce: string): URL;
  /** Swaps the callback's code for tokens and returns the checked profile. Throws on anything off. */
  profile(code: string, codeVerifier: string, nonce: string): Promise<ProviderProfile>;
}

const GOOGLE_JWKS = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));

export function googleProvider(opts: { clientId: string; clientSecret: string; redirectUri: string }): OAuthProvider {
  const google = new Google(opts.clientId, opts.clientSecret, opts.redirectUri);
  return {
    id: "google",
    name: "Google",
    autoLinkByEmail: true,
    authorizationUrl(state, codeVerifier, nonce) {
      const url = google.createAuthorizationURL(state, codeVerifier, ["openid", "email", "profile"]);
      url.searchParams.set("nonce", nonce);
      url.searchParams.set("prompt", "select_account");
      return url;
    },
    async profile(code, codeVerifier, nonce) {
      const tokens = await google.validateAuthorizationCode(code, codeVerifier);
      // The ID token came straight from Google over TLS, but check its signature, audience and nonce anyway.
      const { payload } = await jwtVerify(tokens.idToken(), GOOGLE_JWKS, {
        issuer: ["https://accounts.google.com", "accounts.google.com"],
        audience: opts.clientId,
      });
      if (payload.nonce !== nonce) throw new Error("ID token nonce doesn't match");
      if (typeof payload.sub !== "string" || !payload.sub) throw new Error("ID token has no subject");
      const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : null;
      return {
        subject: payload.sub,
        email,
        emailVerified: !!email && payload.email_verified === true,
        name: typeof payload.name === "string" ? payload.name : null,
      };
    },
  };
}
