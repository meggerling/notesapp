import { useState, useSyncExternalStore } from "react";
import { settings, isNative } from "./settings";
import { resetForNewServer, syncNow } from "./sync";

export function SettingsSheet({ onClose }: { onClose: () => void }) {
  const s = useSyncExternalStore(settings.subscribe, settings.get);
  const [url, setUrl] = useState(s.serverUrl);
  const [token, setToken] = useState(s.token);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const connected = !!s.token;

  async function connect() {
    setBusy(true);
    setError("");
    const base = url.trim().replace(/\/$/, "");
    try {
      const res = await fetch(`${base}/api/me`, { headers: { Authorization: `Bearer ${token.trim()}` } });
      if (res.status === 401) throw new Error("That token was rejected by the server.");
      if (!res.ok) throw new Error(`The server responded with ${res.status}.`);
      await resetForNewServer();
      settings.set({ serverUrl: base, token: token.trim(), offline: false });
      await syncNow();
    } catch (e) {
      setError(e instanceof TypeError ? "Couldn't reach that server. Check the URL and your connection." : String((e as Error).message));
    } finally {
      setBusy(false);
    }
  }

  const mcpBase = `${s.serverUrl.replace(/\/$/, "") || location.origin}/mcp`;
  // Encode so tokens containing "/", "+" or "=" survive inside a URL.
  const secretUrl = `${mcpBase}/${encodeURIComponent(s.token)}`;
  const copy = (text: string) => void navigator.clipboard?.writeText(text);

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label="Settings" onClick={(e) => e.stopPropagation()}>
        <header className="sheet-header">
          <h2>Settings</h2>
          <button className="text-btn" onClick={onClose}>
            Done
          </button>
        </header>

        <section className="sheet-section">
          <h3>Sync</h3>
          {connected ? (
            <>
              <p className="muted">
                Syncing with <strong>{s.serverUrl || location.origin}</strong>. Notes are always stored on this device
                too, so everything keeps working offline.
              </p>
              <label className="switch-row">
                <span>
                  Work Offline
                  <small>Pause syncing. Changes are kept here and upload when you turn this off.</small>
                </span>
                <input type="checkbox" checked={s.offline} onChange={(e) => settings.set({ offline: e.target.checked })} />
              </label>
              <button
                className="text-btn danger"
                onClick={() => {
                  if (confirm("Stop syncing with this server? Your notes stay on this device.")) settings.set({ token: "" });
                }}
              >
                Disconnect
              </button>
            </>
          ) : (
            <>
              <p className="muted">
                Your notes are only on this device. Connect to your Quill server to sync across devices and use them from
                Claude and ChatGPT.
              </p>
              <label className="field">
                <span>Server URL</span>
                <input
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://notes.example.com"
                  inputMode="url"
                  autoCapitalize="off"
                  autoCorrect="off"
                />
              </label>
              <label className="field">
                <span>Access token</span>
                <input
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  type="password"
                  placeholder="Printed when the server starts"
                  autoCapitalize="off"
                />
              </label>
              {error && <p className="error">{error}</p>}
              <button className="primary-btn" disabled={busy || !token.trim() || (isNative && !url.trim())} onClick={connect}>
                {busy ? "Connecting…" : "Connect"}
              </button>
            </>
          )}
        </section>

        {connected && (
          <section className="sheet-section">
            <h3>Claude & ChatGPT</h3>
            <p className="muted">
              Let AI assistants search, read and write your notes. Anyone with these links can access your notes, so
              keep them private.
            </p>
            <div className="connector">
              <strong>Claude.ai / Claude Desktop</strong>
              <small>Settings → Connectors → Add custom connector, and paste:</small>
              <CopyField value={secretUrl} masked={!showSecret} onCopy={copy} />
            </div>
            <div className="connector">
              <strong>ChatGPT</strong>
              <small>Settings → Apps & Connectors → Advanced → Developer mode, then Create, with no authentication:</small>
              <CopyField value={secretUrl} masked={!showSecret} onCopy={copy} />
            </div>
            <div className="connector">
              <strong>Claude Code</strong>
              <CopyField
                value={`claude mcp add --transport http quill ${mcpBase} --header "Authorization: Bearer ${s.token}"`}
                masked={!showSecret}
                onCopy={copy}
              />
            </div>
            <label className="switch-row">
              <span>Show secrets</span>
              <input type="checkbox" checked={showSecret} onChange={(e) => setShowSecret(e.target.checked)} />
            </label>
          </section>
        )}
      </div>
    </div>
  );
}

function CopyField({ value, masked, onCopy }: { value: string; masked: boolean; onCopy: (v: string) => void }) {
  const [copied, setCopied] = useState(false);
  const token = settings.get().token;
  const dots = "•".repeat(8);
  const shown = masked && token ? value.split(encodeURIComponent(token)).join(dots).split(token).join(dots) : value;
  return (
    <div className="copy-field">
      <code>{shown}</code>
      <button
        className="text-btn"
        onClick={() => {
          onCopy(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}
