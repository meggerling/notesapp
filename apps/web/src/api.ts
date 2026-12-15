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
  init: { method?: string; body?: unknown; token?: string; base?: string } = {},
): Promise<T> {
  const base = (init.base ?? settings.get().serverUrl).replace(/\/$/, "");
  const token = init.token ?? settings.get().token;
  let res: Response;
  try {
    res = await fetch(base + path, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    throw new NetworkError();
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  const message = data.error && data.error !== "signed_out" ? data.error : (data.message ?? `Server returned ${res.status}`);
  if (res.status === 401) throw new AuthError(message);
  if (!res.ok) throw new Error(message);
  return data as T;
}
