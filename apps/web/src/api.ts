import { settings } from "./settings";

/** The server rejected the session (expired, signed out elsewhere, password changed). */
export class AuthError extends Error {}

/** Couldn't reach the server at all (offline, wrong URL, server down). */
export class NetworkError extends Error {
  constructor() {
    super("Couldn't reach the server. Check your connection and try again.");
  }
}

/** JSON request to the sync server, using the saved session unless told otherwise. */
export async function api<T = unknown>(
  path: string,
  init: { method?: string; body?: unknown; token?: string; base?: string; timeoutMs?: number } = {},
): Promise<T> {
  const base = (init.base ?? settings.get().serverUrl).replace(/\/$/, "");
  const token = init.token ?? settings.get().token;
  // A weak connection (plane, train) can leave a request hanging for minutes; give up and retry instead.
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), init.timeoutMs ?? 20_000);
  let res: Response;
  let text: string;
  try {
    res = await fetch(base + path, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: abort.signal,
    });
    text = res.status === 204 ? "" : await res.text();
  } catch {
    throw new NetworkError();
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 204) return undefined as T;
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    // Not our server: typically a Wi-Fi sign-in page (planes, hotels) answering every request.
    // Never treat that as success, or unsynced edits would be marked as uploaded.
    if (res.ok) throw new NetworkError();
    data = {};
  }
  const message = data.error && data.error !== "signed_out" ? data.error : (data.message ?? `Server returned ${res.status}`);
  if (res.status === 401) throw new AuthError(message);
  if (!res.ok) throw new ServerError(message, res.status);
  return data as T;
}

/** The server answered with an error (not a connection problem). */
export class ServerError extends Error {
  constructor(
    message: string,
    /** The HTTP status, e.g. 404 from a server too old to have the feature. */
    readonly status?: number,
  ) {
    super(message);
  }
}
