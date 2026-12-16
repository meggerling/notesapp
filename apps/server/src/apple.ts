import { createHash, createPrivateKey, createPublicKey, sign, verify, type JsonWebKey, type KeyObject } from "node:crypto";

/**
 * Sign in with Apple, server side.
 *
 * - The app gets an identity token (a JWT signed by Apple) and a one-time authorization code.
 * - We verify the token against Apple's published keys (JWKS) and use its `sub` as the account link.
 *   Email is never used: people can hide it, and it can change.
 * - With a Sign in with Apple private key configured, the code is exchanged for a refresh token,
 *   which lets account deletion revoke the app's access at Apple (App Store guideline 5.1.1(v)).
 *
 * No dependencies: node:crypto handles RS256 (Apple's tokens) and ES256 (our client secret).
 */

export const APPLE_ISSUER = "https://appleid.apple.com";

export interface AppleOptions {
  /** Accepted `aud` values: the iOS bundle ID, plus a Services ID if the web app ever gets the button. */
  clientIds: string[];
  /** Needed only for the code exchange and revocation: from the Apple developer portal. */
  teamId?: string;
  keyId?: string;
  /** The .p8 key's PEM text. */
  privateKey?: string;
  /** Where Apple's endpoints live. Only tests change this. */
  baseUrl?: string;
}

export interface AppleIdentity {
  sub: string;
  /** The client ID the token was issued to (its `aud`). Codes must be redeemed with the same one. */
  clientId: string;
  email?: string;
}

export class AppleAuthError extends Error {}

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");

/** The value the app hands Apple as `nonce`: the SHA-256 (hex) of a random string only the app knows. */
export function hashNonce(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

export class AppleAuth {
  private keys = new Map<string, KeyObject>();
  private keysFetchedAt = 0;
  private signingKey?: KeyObject;
  readonly baseUrl: string;

  constructor(private opts: AppleOptions) {
    this.baseUrl = (opts.baseUrl ?? APPLE_ISSUER).replace(/\/$/, "");
    if (opts.privateKey) this.signingKey = createPrivateKey(opts.privateKey);
  }

  /** True when a private key is set up, so codes can be exchanged and access revoked. */
  get canRevoke(): boolean {
    return !!(this.signingKey && this.opts.teamId && this.opts.keyId);
  }

  private async publicKey(kid: string): Promise<KeyObject> {
    // Apple rotates keys now and then: refetch on an unknown kid, but at most once a minute.
    if (!this.keys.has(kid) && Date.now() - this.keysFetchedAt > 60_000) {
      const res = await fetch(`${this.baseUrl}/auth/keys`);
      if (!res.ok) throw new AppleAuthError(`Apple keys unavailable (${res.status})`);
      const { keys } = (await res.json()) as { keys: (JsonWebKey & { kid: string })[] };
      this.keys = new Map(keys.map((k) => [k.kid, createPublicKey({ key: k, format: "jwk" })]));
      this.keysFetchedAt = Date.now();
    }
    const key = this.keys.get(kid);
    if (!key) throw new AppleAuthError("Unknown Apple signing key");
    return key;
  }

  /**
   * Checks an identity token: Apple's signature, issuer, audience, expiry, and that its nonce is
   * the hash of `rawNonce`, so a token lifted from somewhere else can't be replayed here.
   */
  async verifyIdentityToken(token: unknown, rawNonce: unknown): Promise<AppleIdentity> {
    if (typeof token !== "string" || typeof rawNonce !== "string" || !rawNonce) {
      throw new AppleAuthError("Missing identity token or nonce");
    }
    const parts = token.split(".");
    if (parts.length !== 3) throw new AppleAuthError("Malformed token");
    let header: { alg?: string; kid?: string };
    let claims: Record<string, unknown>;
    try {
      header = JSON.parse(Buffer.from(parts[0], "base64url").toString());
      claims = JSON.parse(Buffer.from(parts[1], "base64url").toString());
    } catch {
      throw new AppleAuthError("Malformed token");
    }
    if (header.alg !== "RS256" || typeof header.kid !== "string") throw new AppleAuthError("Unexpected token algorithm");
    const key = await this.publicKey(header.kid);
    const ok = verify("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], "base64url"));
    if (!ok) throw new AppleAuthError("Bad signature");

    const now = Date.now() / 1000;
    const skew = 60;
    if (claims.iss !== APPLE_ISSUER) throw new AppleAuthError("Wrong issuer");
    const aud = claims.aud;
    if (typeof aud !== "string" || !this.opts.clientIds.includes(aud)) throw new AppleAuthError("Wrong audience");
    if (typeof claims.exp !== "number" || claims.exp + skew < now) throw new AppleAuthError("Token expired");
    if (typeof claims.iat === "number" && claims.iat - skew > now) throw new AppleAuthError("Token issued in the future");
    if (claims.nonce !== hashNonce(rawNonce)) throw new AppleAuthError("Nonce mismatch");
    if (typeof claims.sub !== "string" || !claims.sub) throw new AppleAuthError("Missing subject");
    return { sub: claims.sub, clientId: aud, email: typeof claims.email === "string" ? claims.email : undefined };
  }

  /** The short-lived ES256 JWT Apple wants as `client_secret`. */
  private clientSecret(clientId: string): string {
    if (!this.canRevoke) throw new AppleAuthError("Sign in with Apple key is not configured");
    const iat = Math.floor(Date.now() / 1000);
    const head = b64url(JSON.stringify({ alg: "ES256", kid: this.opts.keyId }));
    const body = b64url(JSON.stringify({ iss: this.opts.teamId, iat, exp: iat + 300, aud: APPLE_ISSUER, sub: clientId }));
    const sig = sign("SHA256", Buffer.from(`${head}.${body}`), { key: this.signingKey!, dsaEncoding: "ieee-p1363" });
    return `${head}.${body}.${b64url(sig)}`;
  }

  private async post(path: string, form: Record<string, string>) {
    return fetch(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form),
    });
  }

  /** Redeems a one-time authorization code for a long-lived refresh token. */
  async exchangeCode(code: string, clientId: string): Promise<string> {
    const res = await this.post("/auth/token", {
      client_id: clientId,
      client_secret: this.clientSecret(clientId),
      code,
      grant_type: "authorization_code",
    });
    const body = (await res.json().catch(() => ({}))) as { refresh_token?: string; error?: string };
    if (!res.ok || !body.refresh_token) throw new AppleAuthError(`Code exchange failed: ${body.error ?? res.status}`);
    return body.refresh_token;
  }

  /** Revokes the app's access for this Apple ID (it leaves "Apps Using Apple ID" in Settings). */
  async revoke(refreshToken: string, clientId: string): Promise<void> {
    const res = await this.post("/auth/revoke", {
      client_id: clientId,
      client_secret: this.clientSecret(clientId),
      token: refreshToken,
      token_type_hint: "refresh_token",
    });
    if (!res.ok) throw new AppleAuthError(`Revoke failed (${res.status})`);
  }
}
