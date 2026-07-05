import { codeForStatus, isRetryableStatus, RobloxApiError } from "./errors";
import type {
  EntryRecord,
  EntryVersionSummary,
  ListDataStoresResult,
  ListEntriesResult,
  ListEntryVersionsResult,
  ResolvedUser,
  WireEntry,
  WireListDataStoresResponse,
  WireListEntriesResponse,
  WireUsernameLookupResponse,
} from "./types";

const OPEN_CLOUD_BASE_URL = "https://apis.roblox.com/cloud/v2";
const USERS_API_BASE_URL = "https://users.roblox.com/v1";
const USERNAME_LOOKUP_URL = `${USERS_API_BASE_URL}/usernames/users`;
const GLOBAL_SCOPE = "global";
const MAX_RETRIES = 3;
const BASE_RETRY_DELAY_MS = 500;
const ERROR_MESSAGE_LIMIT = 500;

export type RobloxClientOptions = {
  universeId: string | number | bigint;
  /**
   * Returns the decrypted Open Cloud API key. Called once per HTTP attempt;
   * the key exists only in request-local scope and is never stored on the
   * instance or logged.
   */
  getDecryptedKey: () => Promise<string> | string;
  /** Injectable for tests. Defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /** Injectable for tests. Defaults to setTimeout-based sleep. */
  sleep?: (ms: number) => Promise<void>;
};

type PageOptions = { pageToken?: string; maxPageSize?: number };

function retryDelayMs(retryAfterHeader: string | null, attempt: number): number {
  if (retryAfterHeader) {
    const seconds = Number(retryAfterHeader);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return seconds * 1000;
    }
  }
  return BASE_RETRY_DELAY_MS * 2 ** attempt;
}

async function buildApiError(response: Response): Promise<RobloxApiError> {
  let code: string | undefined;
  let message = `Roblox API request failed with status ${response.status}`;
  try {
    const text = await response.text();
    if (text) {
      try {
        const body = JSON.parse(text) as { code?: unknown; message?: unknown };
        if (typeof body.code === "string") {
          code = body.code;
        }
        if (typeof body.message === "string") {
          message = body.message;
        }
      } catch {
        message = text;
      }
    }
  } catch {
    // Body unreadable; keep the status-based message.
  }
  return new RobloxApiError({
    status: response.status,
    code: code ?? codeForStatus(response.status),
    message: message.slice(0, ERROR_MESSAGE_LIMIT),
    retryable: isRetryableStatus(response.status),
  });
}

function entryKeyFromWire(entry: WireEntry): string {
  if (entry.id) {
    return entry.id;
  }
  if (entry.path) {
    const segments = entry.path.split("/");
    return segments[segments.length - 1] ?? "";
  }
  return "";
}

function toEntryRecord(wire: WireEntry): EntryRecord {
  return {
    key: entryKeyFromWire(wire),
    value: wire.value,
    versionId: wire.revisionId ?? null,
    versionCreateTime: wire.revisionCreateTime ?? null,
    createTime: wire.createTime ?? null,
    state: wire.state ?? null,
    etag: wire.etag ?? null,
    users: wire.users ?? [],
    attributes: wire.attributes ?? null,
  };
}

function toVersionSummary(wire: WireEntry): EntryVersionSummary {
  return {
    versionId: wire.revisionId ?? "",
    createTime: wire.revisionCreateTime ?? wire.createTime ?? null,
    state: wire.state ?? null,
  };
}

function normalizePageToken(token: string | undefined): string | null {
  return token ? token : null;
}

// TODO(VERIFY): filter grammar for ListDataStoreEntries prefix matching is
// not confirmed; assumed `id_prefix:"<prefix>"`. Fix here only if wrong.
function buildPrefixFilter(prefix: string): string {
  return `id_prefix:"${prefix.replace(/"/g, '\\"')}"`;
}

// VERIFIED 2026-07-05 against the live API: every attempted time filter on
// :listRevisions was rejected with INVALID_ARGUMENT — camelCase
// (`revisionCreateTime >= "<iso>"`), snake_case with millisecond and with
// second precision (`revision_create_time >= "<iso>"`), despite the docs
// mentioning revision_create_time. No filter is sent; callers window by
// createTime after fetching.

export class RobloxOpenCloudClient {
  private readonly universeId: string;
  private readonly getDecryptedKey: () => Promise<string> | string;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(options: RobloxClientOptions) {
    this.universeId = String(options.universeId);
    this.getDecryptedKey = options.getDecryptedKey;
    this.fetchImpl =
      options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.sleep =
      options.sleep ??
      ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async listDataStores(
    options: PageOptions = {}
  ): Promise<ListDataStoresResult> {
    const url = this.buildUrl(`universes/${this.universeId}/data-stores`, {
      pageToken: options.pageToken,
      maxPageSize: options.maxPageSize,
    });
    const body = await this.requestJson<WireListDataStoresResponse>(url);
    return {
      dataStores: (body.dataStores ?? []).map((store) => ({
        name: store.id ?? store.path?.split("/").pop() ?? "",
      })),
      nextPageToken: normalizePageToken(body.nextPageToken),
    };
  }

  async listEntries(
    dataStore: string,
    options: PageOptions & { prefix?: string; scope?: string } = {}
  ): Promise<ListEntriesResult> {
    const url = this.buildUrl(
      `${this.dataStorePath(dataStore, options.scope)}/entries`,
      {
        pageToken: options.pageToken,
        maxPageSize: options.maxPageSize,
        filter:
          options.prefix !== undefined
            ? buildPrefixFilter(options.prefix)
            : undefined,
      }
    );
    const body = await this.requestJson<WireListEntriesResponse>(url);
    return {
      entries: (body.dataStoreEntries ?? []).map((entry) => ({
        key: entryKeyFromWire(entry),
      })),
      nextPageToken: normalizePageToken(body.nextPageToken),
    };
  }

  async getEntry(
    dataStore: string,
    entryKey: string,
    options: { scope?: string } = {}
  ): Promise<EntryRecord> {
    const url = this.buildUrl(
      this.entryPath(dataStore, entryKey, options.scope)
    );
    const body = await this.requestJson<WireEntry>(url);
    return toEntryRecord(body);
  }

  async listEntryVersions(
    dataStore: string,
    entryKey: string,
    options: PageOptions & { scope?: string } = {}
  ): Promise<ListEntryVersionsResult> {
    const url = this.buildUrl(
      `${this.entryPath(dataStore, entryKey, options.scope)}:listRevisions`,
      {
        pageToken: options.pageToken,
        maxPageSize: options.maxPageSize,
      }
    );
    const body = await this.requestJson<WireListEntriesResponse>(url);
    return {
      versions: (body.dataStoreEntries ?? []).map(toVersionSummary),
      nextPageToken: normalizePageToken(body.nextPageToken),
    };
  }

  async getEntryVersion(
    dataStore: string,
    entryKey: string,
    versionId: string,
    options: { scope?: string } = {}
  ): Promise<EntryRecord> {
    // VERIFIED 2026-07-05: a revisionId query parameter is silently
    // IGNORED by the live API (returns the latest entry). The working
    // form is AIP-162 revision addressing: entries/{key}@{revisionId}.
    const url = this.buildUrl(
      `${this.entryPath(dataStore, entryKey, options.scope)}@${encodeURIComponent(versionId)}`
    );
    const body = await this.requestJson<WireEntry>(url);
    return toEntryRecord(body);
  }

  /**
   * The ONLY write method in this codebase. Updates an existing entry's
   * value. There are deliberately no create or delete methods.
   *
   * TODO(VERIFY): UpdateDataStoreEntry is assumed to be
   * PATCH .../entries/{key} with body { value, users, attributes }.
   * Open Cloud has no documented idempotency header; options.idempotencyKey
   * is enforced app-side (RestoreOperation.idempotencyKey unique) and is
   * NOT sent to Roblox.
   */
  async updateEntry(
    dataStore: string,
    entryKey: string,
    value: unknown,
    options: {
      idempotencyKey: string;
      scope?: string;
      users?: string[];
      attributes?: Record<string, unknown> | null;
    }
  ): Promise<EntryRecord> {
    if (!options.idempotencyKey) {
      throw new Error("updateEntry requires an idempotency key");
    }
    const url = this.buildUrl(
      this.entryPath(dataStore, entryKey, options.scope)
    );
    const payload: Record<string, unknown> = { value };
    if (options.users !== undefined) {
      payload.users = options.users;
    }
    if (options.attributes !== undefined && options.attributes !== null) {
      payload.attributes = options.attributes;
    }
    const body = await this.requestJson<WireEntry>(url, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
    return toEntryRecord(body);
  }

  /** Public users API; no API key involved. */
  async getUserInfo(userId: string): Promise<ResolvedUser | null> {
    try {
      const body = await this.requestJson<{
        id?: number;
        name?: string;
        displayName?: string;
      }>(`${USERS_API_BASE_URL}/users/${encodeURIComponent(userId)}`, {
        useApiKey: false,
      });
      if (body.id === undefined) {
        return null;
      }
      return {
        userId: String(body.id),
        username: body.name ?? "",
        displayName: body.displayName ?? body.name ?? "",
      };
    } catch (error) {
      if (error instanceof RobloxApiError && error.status === 404) {
        return null;
      }
      throw error;
    }
  }

  async resolveUsername(username: string): Promise<ResolvedUser | null> {
    const body = await this.requestJson<WireUsernameLookupResponse>(
      USERNAME_LOOKUP_URL,
      {
        method: "POST",
        body: JSON.stringify({
          usernames: [username],
          excludeBannedUsers: true,
        }),
        useApiKey: false,
      }
    );
    const match = body.data?.[0];
    if (!match || match.id === undefined) {
      return null;
    }
    return {
      userId: String(match.id),
      username: match.name ?? username,
      displayName: match.displayName ?? match.name ?? username,
    };
  }

  private dataStorePath(dataStore: string, scope?: string): string {
    const base = `universes/${this.universeId}/data-stores/${encodeURIComponent(dataStore)}`;
    const effectiveScope = scope ?? GLOBAL_SCOPE;
    // TODO(VERIFY): assumes the un-scoped entries path addresses the
    // "global" scope and non-global scopes use the scopes sub-resource.
    if (effectiveScope === GLOBAL_SCOPE) {
      return base;
    }
    return `${base}/scopes/${encodeURIComponent(effectiveScope)}`;
  }

  private entryPath(
    dataStore: string,
    entryKey: string,
    scope?: string
  ): string {
    return `${this.dataStorePath(dataStore, scope)}/entries/${encodeURIComponent(entryKey)}`;
  }

  private buildUrl(
    path: string,
    query: Record<string, string | number | undefined> = {}
  ): string {
    const url = new URL(`${OPEN_CLOUD_BASE_URL}/${path}`);
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) {
        url.searchParams.set(key, String(value));
      }
    }
    return url.toString();
  }

  private async requestJson<T>(
    url: string,
    init: { method?: string; body?: string; useApiKey?: boolean } = {}
  ): Promise<T> {
    const method = init.method ?? "GET";
    const useApiKey = init.useApiKey ?? true;
    let attempt = 0;
    for (;;) {
      const headers: Record<string, string> = { accept: "application/json" };
      if (init.body !== undefined) {
        headers["content-type"] = "application/json";
      }
      if (useApiKey) {
        headers["x-api-key"] = await this.getDecryptedKey();
      }
      const response = await this.fetchImpl(url, {
        method,
        headers,
        body: init.body,
      });
      if (response.status === 429 && attempt < MAX_RETRIES) {
        await this.sleep(
          retryDelayMs(response.headers.get("retry-after"), attempt)
        );
        attempt += 1;
        continue;
      }
      if (!response.ok) {
        throw await buildApiError(response);
      }
      return (await response.json()) as T;
    }
  }
}
