"use client";

import { useState, type FormEvent } from "react";
import { AppShell } from "@/components/AppShell";
import { PlayerDataView } from "@/components/PlayerData";
import { friendlyError } from "@/lib/ui/errorMessages";

const TEMPLATE_PRESETS = ["{userId}", "Player_{userId}", "User_{userId}"];

const KEY_SCOPES = [
  "universe-datastores.control:list",
  "universe-datastores.objects:read",
  "universe-datastores.objects:update",
  "universe-datastores.versions:read",
  "universe-datastores.versions:list",
];

type ApiErrorBody = { error?: string; code?: string };

type Verification = {
  entryKey: string;
  value: unknown;
  versionId: string | null;
  versionCreateTime: string | null;
};

type KeyMatch = { key: string; suggestedTemplate: string };

async function readError(response: Response): Promise<ApiErrorBody> {
  return (await response.json().catch(() => ({}))) as ApiErrorBody;
}

function Steps({ current }: { current: number }) {
  const labels = ["API key", "Data store", "Verify"];
  return (
    <div className="steps">
      {labels.map((labelText, index) => {
        const number = index + 1;
        const state =
          number < current ? "done" : number === current ? "current" : "";
        return (
          <div key={labelText} style={{ display: "flex", alignItems: "center", gap: 10 }}>
            {index > 0 && <div className="step-bar" />}
            <div className={`step ${state}`}>
              <span className="step-dot">{number < current ? "✓" : number}</span>
              {labelText}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function ErrorNote({ error }: { error: ApiErrorBody }) {
  return (
    <div style={{ marginBottom: 14 }}>
      <p className="error-text">{friendlyError(error)}</p>
      {(error.code || error.error) && (
        <details>
          <summary className="hint" style={{ cursor: "pointer" }}>
            Advanced details
          </summary>
          <p className="mono" style={{ fontSize: 12, color: "var(--faint)", marginTop: 6 }}>
            {error.code ? `code: ${error.code}` : ""}
            {error.code && error.error ? " · " : ""}
            {error.error ?? ""}
          </p>
        </details>
      )}
    </div>
  );
}

export default function ConnectGamePage() {
  const [step, setStep] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiErrorBody | null>(null);

  // Step 1 state
  const [name, setName] = useState("");
  const [universeId, setUniverseId] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [gameId, setGameId] = useState<string | null>(null);
  const [keyLastFour, setKeyLastFour] = useState("");

  // Step 2 state
  const [dataStores, setDataStores] = useState<{ name: string }[]>([]);
  const [nextPageToken, setNextPageToken] = useState<string | null>(null);
  const [dataStoreName, setDataStoreName] = useState("");
  const [scope, setScope] = useState("global");
  const [templateChoice, setTemplateChoice] = useState(TEMPLATE_PRESETS[0]);
  const [customTemplate, setCustomTemplate] = useState("");
  const [libraryType, setLibraryType] = useState("PROFILESTORE");

  // Step 3 state
  const [testUserId, setTestUserId] = useState("");
  const [verification, setVerification] = useState<Verification | null>(null);
  const [saved, setSaved] = useState(false);
  const [matches, setMatches] = useState<KeyMatch[] | null>(null);
  const [showSearchOffer, setShowSearchOffer] = useState(false);

  const keyTemplate =
    templateChoice === "custom" ? customTemplate : templateChoice;

  async function loadDataStores(id: string, pageToken?: string) {
    const url = pageToken
      ? `/api/games/${id}/datastores?pageToken=${encodeURIComponent(pageToken)}`
      : `/api/games/${id}/datastores`;
    const response = await fetch(url);
    if (!response.ok) {
      setError(await readError(response));
      return;
    }
    const body = await response.json();
    setDataStores((existing) =>
      pageToken ? [...existing, ...body.dataStores] : body.dataStores
    );
    setNextPageToken(body.nextPageToken);
  }

  async function handleConnect(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const response = await fetch("/api/games", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, universeId, apiKey }),
    });
    if (!response.ok) {
      setError(await readError(response));
      setBusy(false);
      return;
    }
    const body = await response.json();
    setGameId(body.game.id);
    setKeyLastFour(body.game.keyLastFour);
    setApiKey("");
    setStep(2);
    setBusy(false);
    await loadDataStores(body.game.id);
  }

  async function handleVerify(event: FormEvent) {
    event.preventDefault();
    if (!gameId) return;
    setBusy(true);
    setError(null);
    setMatches(null);
    setShowSearchOffer(false);
    const response = await fetch(`/api/games/${gameId}/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        dataStoreName,
        scope,
        keyTemplate,
        libraryType,
        testUserId,
      }),
    });
    if (!response.ok) {
      const body = await readError(response);
      setError(body);
      if (body.code === "ENTRY_NOT_FOUND") {
        setShowSearchOffer(true);
      }
      setBusy(false);
      return;
    }
    const body = await response.json();
    setVerification(body.verification);
    setSaved(true);
    setBusy(false);
  }

  async function handleSearchKeys() {
    if (!gameId) return;
    setBusy(true);
    const response = await fetch(`/api/games/${gameId}/config/search-keys`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dataStoreName, scope, testUserId }),
    });
    if (response.ok) {
      const body = await response.json();
      setMatches(body.matches);
    } else {
      setError(await readError(response));
    }
    setBusy(false);
  }

  return (
    <AppShell>
      <h1 className="page-title">Connect a game</h1>
      <p className="page-sub">
        Validate a least-privilege Open Cloud key, pick the player data store,
        and verify against a real player before anything saves.
      </p>
      <Steps current={step} />
      {error && <ErrorNote error={error} />}

      {step === 1 && (
        <form onSubmit={handleConnect}>
          <div className="card rise" style={{ marginBottom: 16 }}>
            <strong>Create a least-privilege Open Cloud API key first</strong>
            <ol style={{ color: "var(--dim)", fontSize: 14, lineHeight: 1.9 }}>
              <li>
                Go to <code>create.roblox.com</code> → Open Cloud → API Keys →
                Create API Key.
              </li>
              <li>
                Add the <strong>DataStores</strong> API system, scoped to{" "}
                <strong>this experience only</strong>.
              </li>
              <li>
                Grant exactly these operations:
                <div className="scope-chips">
                  {KEY_SCOPES.map((s) => (
                    <code key={s}>{s}</code>
                  ))}
                </div>
                <strong style={{ color: "var(--danger-2)" }}>
                  Do NOT grant create or delete.
                </strong>
              </li>
              <li>
                Under Security, add this server&apos;s IP to the allowed list.
                Avoid 0.0.0.0/0.
              </li>
              <li>Set an expiration date and rotate the key when it expires.</li>
            </ol>
          </div>
          <div className="card rise">
            <div className="field">
              <label className="label">Game name</label>
              <input
                className="input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </div>
            <div className="field">
              <label className="label">Universe ID</label>
              <input
                className="input"
                value={universeId}
                onChange={(e) => setUniverseId(e.target.value)}
                required
                pattern="\d+"
              />
              <p className="hint" style={{ marginTop: 6 }}>
                This is your experience&apos;s Universe ID, not the Place ID. In
                Creator Hub, open your experience, and copy the Universe ID
                (⋯ menu → Copy Universe ID).
              </p>
            </div>
            <div className="field">
              <label className="label">Open Cloud API key</label>
              <input
                className="input"
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                required
                autoComplete="off"
              />
            </div>
            <button className="btn" type="submit" disabled={busy}>
              {busy ? "Validating key..." : "Validate and connect"}
            </button>
          </div>
        </form>
      )}

      {step === 2 && (
        <div>
          <div className="banner banner-green rise">
            Key stored encrypted (ends in <code>...{keyLastFour}</code>). Now
            pick the player data store.
          </div>
          <div className="card rise">
            <div className="field">
              <span className="label">Data store</span>
              {dataStores.length === 0 && (
                <p className="empty">No data stores found yet.</p>
              )}
              {dataStores.map((store) => (
                <label key={store.name} style={{ display: "block", padding: "3px 0" }}>
                  <input
                    type="radio"
                    name="dataStore"
                    checked={dataStoreName === store.name}
                    onChange={() => setDataStoreName(store.name)}
                  />{" "}
                  <code>{store.name}</code>
                </label>
              ))}
              {nextPageToken && (
                <button
                  className="btn btn-ghost btn-sm"
                  type="button"
                  onClick={() => gameId && loadDataStores(gameId, nextPageToken)}
                >
                  Load more
                </button>
              )}
            </div>
            <div className="field">
              <label className="label">Scope</label>
              <input
                className="input"
                style={{ maxWidth: 220 }}
                value={scope}
                onChange={(e) => setScope(e.target.value)}
              />
            </div>
            <div className="field">
              <span className="label">Key template</span>
              {TEMPLATE_PRESETS.map((preset) => (
                <label key={preset} style={{ display: "block", padding: "3px 0" }}>
                  <input
                    type="radio"
                    name="template"
                    checked={templateChoice === preset}
                    onChange={() => setTemplateChoice(preset)}
                  />{" "}
                  <code>{preset}</code>
                </label>
              ))}
              <label style={{ display: "block", padding: "3px 0" }}>
                <input
                  type="radio"
                  name="template"
                  checked={templateChoice === "custom"}
                  onChange={() => setTemplateChoice("custom")}
                />{" "}
                Custom:{" "}
                <input
                  className="input"
                  style={{ maxWidth: 260, display: "inline-block", width: "auto" }}
                  value={customTemplate}
                  onChange={(e) => setCustomTemplate(e.target.value)}
                  placeholder="e.g. Profile_{userId}"
                />
              </label>
              {templateChoice === "custom" &&
                customTemplate.length > 0 &&
                !customTemplate.includes("{userId}") && (
                  <p className="error-text">
                    Custom template must contain {"{userId}"}
                  </p>
                )}
            </div>
            <div className="field">
              <label className="label">Save library</label>
              <select
                className="select"
                style={{ maxWidth: 260 }}
                value={libraryType}
                onChange={(e) => setLibraryType(e.target.value)}
              >
                <option value="PROFILESTORE">ProfileStore</option>
                <option value="PROFILESERVICE">ProfileService</option>
                <option value="PLAIN">Plain DataStore</option>
              </select>
            </div>
            <button
              className="btn"
              type="button"
              disabled={
                !dataStoreName ||
                (templateChoice === "custom" &&
                  !customTemplate.includes("{userId}"))
              }
              onClick={() => {
                setError(null);
                setStep(3);
              }}
            >
              Continue to verification
            </button>
          </div>
        </div>
      )}

      {step === 3 && (
        <div>
          <div className="card rise" style={{ marginBottom: 14 }}>
            <p style={{ margin: 0 }}>
              Verify against a real player before the config saves. Data store{" "}
              <code>{dataStoreName}</code> · scope <code>{scope}</code> ·
              template <code>{keyTemplate}</code>
            </p>
          </div>
          <div className="card rise">
            <form onSubmit={handleVerify}>
              <div className="field">
                <label className="label">Known test UserId</label>
                <input
                  className="input"
                  style={{ maxWidth: 220 }}
                  value={testUserId}
                  onChange={(e) => setTestUserId(e.target.value)}
                  required
                  pattern="\d+"
                />
              </div>
              <button className="btn" type="submit" disabled={busy || saved}>
                {busy ? "Fetching entry..." : "Verify and save config"}
              </button>
            </form>

            {showSearchOffer && !saved && (
              <div style={{ marginTop: 14 }}>
                <p className="hint">
                  No entry at that key. Search the data store for keys
                  containing this UserId?
                </p>
                <button
                  className="btn btn-ghost"
                  type="button"
                  onClick={handleSearchKeys}
                  disabled={busy}
                >
                  Search keys for this UserId
                </button>
              </div>
            )}

            {matches && (
              <div style={{ marginTop: 14 }}>
                {matches.length === 0 ? (
                  <p className="empty">
                    No keys containing that UserId were found.
                  </p>
                ) : (
                  <>
                    <p className="hint">
                      Found possible matches. Selecting one fills the template;
                      nothing is applied until you verify again.
                    </p>
                    {matches.map((match) => (
                      <div key={match.key} className="rowline">
                        <code>{match.key}</code> → template{" "}
                        <code>{match.suggestedTemplate}</code>{" "}
                        <button
                          className="btn btn-ghost btn-sm"
                          type="button"
                          onClick={() => {
                            setTemplateChoice("custom");
                            setCustomTemplate(match.suggestedTemplate);
                            setMatches(null);
                          }}
                        >
                          Use this template
                        </button>
                      </div>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>

          {saved && verification && (
            <div className="banner banner-green rise" style={{ marginTop: 14 }}>
              <strong>Connected. Found the player&apos;s save (showing a few fields).</strong>
              <div style={{ marginTop: 12 }}>
                <PlayerDataView data={verification.value} />
              </div>
              <details style={{ marginTop: 14 }}>
                <summary className="hint" style={{ cursor: "pointer" }}>
                  Advanced details (raw data &amp; version id)
                </summary>
                <p className="hint" style={{ marginTop: 8 }}>
                  Entry <code>{verification.entryKey}</code>
                  {verification.versionId && (
                    <>
                      {" "}· version <code>{verification.versionId}</code>
                    </>
                  )}
                </p>
                <pre
                  className="mono"
                  style={{
                    background: "var(--bg)",
                    border: "1px solid var(--line-soft)",
                    borderRadius: 8,
                    padding: 12,
                    overflowX: "auto",
                    maxHeight: 320,
                    fontSize: 12,
                  }}
                >
                  {JSON.stringify(verification.value, null, 2)?.slice(0, 4000)}
                </pre>
              </details>
              <div style={{ marginTop: 12 }}>
                <a href="/dashboard">Back to dashboard</a>
              </div>
            </div>
          )}
        </div>
      )}
    </AppShell>
  );
}
