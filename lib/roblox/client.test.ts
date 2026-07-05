import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import { RobloxOpenCloudClient } from "./client";
import { RobloxApiError } from "./errors";

const API_KEY =
  "OpenCloudTestKey0123456789AbCdEfGhIjKlMnOpQrStUvWxYz0123456789";
const UNIVERSE_ID = "987654321";

function jsonResponse(
  body: unknown,
  init: { status?: number; headers?: Record<string, string> } = {}
): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { "content-type": "application/json", ...init.headers },
  });
}

function makeClient(fetchMock: Mock) {
  const sleepCalls: number[] = [];
  const getDecryptedKey = vi.fn(async () => API_KEY);
  const client = new RobloxOpenCloudClient({
    universeId: UNIVERSE_ID,
    getDecryptedKey,
    fetchImpl: fetchMock as unknown as typeof fetch,
    sleep: async (ms) => {
      sleepCalls.push(ms);
    },
  });
  return { client, sleepCalls, getDecryptedKey };
}

function requestUrl(fetchMock: Mock, call = 0): string {
  return String(fetchMock.mock.calls[call][0]);
}

function requestInit(fetchMock: Mock, call = 0): RequestInit {
  return fetchMock.mock.calls[call][1] as RequestInit;
}

describe("RobloxOpenCloudClient", () => {
  it("lists data stores with the API key header", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        dataStores: [
          { path: `universes/${UNIVERSE_ID}/data-stores/PlayerData`, id: "PlayerData" },
        ],
        nextPageToken: "",
      })
    );
    const { client, getDecryptedKey } = makeClient(fetchMock);

    const result = await client.listDataStores();

    expect(result).toEqual({
      dataStores: [{ name: "PlayerData" }],
      nextPageToken: null,
    });
    expect(requestUrl(fetchMock)).toBe(
      `https://apis.roblox.com/cloud/v2/universes/${UNIVERSE_ID}/data-stores`
    );
    const headers = requestInit(fetchMock).headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe(API_KEY);
    expect(getDecryptedKey).toHaveBeenCalledTimes(1);
  });

  it("gets an entry with value, metadata, and version info", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        path: `universes/${UNIVERSE_ID}/data-stores/PlayerData/entries/261`,
        id: "261",
        value: { Data: { coins: 350 }, MetaData: { SessionLockId: null } },
        etag: "etag-1",
        state: "ACTIVE",
        createTime: "2026-07-01T10:00:00Z",
        revisionId: "rev-9",
        revisionCreateTime: "2026-07-03T10:00:00Z",
        users: ["users/261"],
        attributes: {},
      })
    );
    const { client } = makeClient(fetchMock);

    const entry = await client.getEntry("PlayerData", "261");

    expect(entry).toEqual({
      key: "261",
      value: { Data: { coins: 350 }, MetaData: { SessionLockId: null } },
      versionId: "rev-9",
      versionCreateTime: "2026-07-03T10:00:00Z",
      createTime: "2026-07-01T10:00:00Z",
      state: "ACTIVE",
      etag: "etag-1",
      users: ["users/261"],
      attributes: {},
    });
    expect(requestUrl(fetchMock)).toContain(
      `/universes/${UNIVERSE_ID}/data-stores/PlayerData/entries/261`
    );
  });

  it("normalizes 401 as non-retryable UNAUTHENTICATED", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(
        { code: "UNAUTHENTICATED", message: "API key not valid" },
        { status: 401 }
      )
    );
    const { client } = makeClient(fetchMock);

    const error = await client.listDataStores().catch((e) => e);

    expect(error).toBeInstanceOf(RobloxApiError);
    expect(error.status).toBe(401);
    expect(error.code).toBe("UNAUTHENTICATED");
    expect(error.retryable).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("normalizes 403 as non-retryable PERMISSION_DENIED", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(
        { code: "PERMISSION_DENIED", message: "Missing universe-datastores.objects:read scope" },
        { status: 403 }
      )
    );
    const { client } = makeClient(fetchMock);

    const error = await client.getEntry("PlayerData", "261").catch((e) => e);

    expect(error).toBeInstanceOf(RobloxApiError);
    expect(error.status).toBe(403);
    expect(error.code).toBe("PERMISSION_DENIED");
    expect(error.retryable).toBe(false);
  });

  it("normalizes 404 as non-retryable NOT_FOUND even without a JSON body", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response("not found", { status: 404 }));
    const { client } = makeClient(fetchMock);

    const error = await client.getEntry("PlayerData", "ghost").catch((e) => e);

    expect(error).toBeInstanceOf(RobloxApiError);
    expect(error.status).toBe(404);
    expect(error.code).toBe("NOT_FOUND");
    expect(error.retryable).toBe(false);
  });

  it("retries 429 with Retry-After and exponential backoff, then succeeds", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({}, { status: 429, headers: { "retry-after": "2" } })
      )
      .mockResolvedValueOnce(jsonResponse({}, { status: 429 }))
      .mockResolvedValueOnce(
        jsonResponse({ dataStores: [], nextPageToken: "" })
      );
    const { client, sleepCalls, getDecryptedKey } = makeClient(fetchMock);

    const result = await client.listDataStores();

    expect(result.dataStores).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sleepCalls).toEqual([2000, 1000]);
    expect(getDecryptedKey).toHaveBeenCalledTimes(3);
  });

  it("gives up after 3 retries on persistent 429", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(async () => jsonResponse({}, { status: 429 }));
    const { client, sleepCalls } = makeClient(fetchMock);

    const error = await client.listDataStores().catch((e) => e);

    expect(error).toBeInstanceOf(RobloxApiError);
    expect(error.status).toBe(429);
    expect(error.retryable).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(sleepCalls).toEqual([500, 1000, 2000]);
  });

  it("paginates entries across 3 pages via pageToken cursors", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          dataStoreEntries: [{ id: "Player_1" }],
          nextPageToken: "page-2",
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          dataStoreEntries: [{ id: "Player_2" }],
          nextPageToken: "page-3",
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          dataStoreEntries: [{ id: "Player_3" }],
          nextPageToken: "",
        })
      );
    const { client } = makeClient(fetchMock);

    const keys: string[] = [];
    let pageToken: string | undefined;
    do {
      const page = await client.listEntries("PlayerData", {
        prefix: "Player_",
        pageToken,
      });
      keys.push(...page.entries.map((entry) => entry.key));
      pageToken = page.nextPageToken ?? undefined;
    } while (pageToken);

    expect(keys).toEqual(["Player_1", "Player_2", "Player_3"]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(requestUrl(fetchMock, 0)).toContain("filter=");
    expect(requestUrl(fetchMock, 0)).not.toContain("pageToken");
    expect(requestUrl(fetchMock, 1)).toContain("pageToken=page-2");
    expect(requestUrl(fetchMock, 2)).toContain("pageToken=page-3");
  });

  it("lists entry versions normalized from revisions", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        dataStoreEntries: [
          {
            id: "261",
            revisionId: "rev-2",
            revisionCreateTime: "2026-07-02T00:00:00Z",
            state: "ACTIVE",
          },
          {
            id: "261",
            revisionId: "rev-1",
            revisionCreateTime: "2026-07-01T00:00:00Z",
            state: "ACTIVE",
          },
        ],
        nextPageToken: "",
      })
    );
    const { client } = makeClient(fetchMock);

    const result = await client.listEntryVersions("PlayerData", "261", {
      maxPageSize: 50,
    });

    expect(result.versions).toEqual([
      { versionId: "rev-2", createTime: "2026-07-02T00:00:00Z", state: "ACTIVE" },
      { versionId: "rev-1", createTime: "2026-07-01T00:00:00Z", state: "ACTIVE" },
    ]);
    expect(result.nextPageToken).toBeNull();
    expect(requestUrl(fetchMock)).toContain("/entries/261:listRevisions");
    // The live API rejects every tested filter format; never send one.
    expect(requestUrl(fetchMock)).not.toContain("filter=");
  });

  it("gets a specific entry version", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        id: "261",
        value: { Data: { coins: 200 } },
        revisionId: "rev-1",
        revisionCreateTime: "2026-07-01T00:00:00Z",
      })
    );
    const { client } = makeClient(fetchMock);

    const entry = await client.getEntryVersion("PlayerData", "261", "rev-1");

    expect(entry.versionId).toBe("rev-1");
    expect(entry.value).toEqual({ Data: { coins: 200 } });
    // Documented revision addressing: entries/{key}@{revisionId}.
    expect(requestUrl(fetchMock)).toContain("/entries/261@rev-1");
    expect(requestUrl(fetchMock)).not.toContain("revisionId=");
  });

  it("resolves a username to a userId without sending the API key", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        data: [
          {
            requestedUsername: "builderman",
            id: 156,
            name: "builderman",
            displayName: "builderman",
          },
        ],
      })
    );
    const { client, getDecryptedKey } = makeClient(fetchMock);

    const resolved = await client.resolveUsername("builderman");

    expect(resolved).toEqual({
      userId: "156",
      username: "builderman",
      displayName: "builderman",
    });
    expect(requestUrl(fetchMock)).toBe(
      "https://users.roblox.com/v1/usernames/users"
    );
    const init = requestInit(fetchMock);
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      usernames: ["builderman"],
      excludeBannedUsers: true,
    });
    const headers = init.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBeUndefined();
    expect(getDecryptedKey).not.toHaveBeenCalled();
  });

  it("returns null for an unknown username", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: [] }));
    const { client } = makeClient(fetchMock);

    await expect(client.resolveUsername("no_such_user_xyz")).resolves.toBeNull();
  });

  it("updateEntry PATCHes value with preserved users/attributes and is the only write method", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        id: "261",
        value: { Data: { coins: 5000 } },
        revisionId: "rev-new",
        revisionCreateTime: "2026-07-04T00:00:00Z",
      })
    );
    const { client } = makeClient(fetchMock);

    const result = await client.updateEntry(
      "PlayerData",
      "261",
      { Data: { coins: 5000 } },
      {
        idempotencyKey: "idem-123",
        users: ["users/261"],
        attributes: { source: "playerops" },
      }
    );

    expect(result.versionId).toBe("rev-new");
    expect(requestUrl(fetchMock)).toContain(
      `/universes/${UNIVERSE_ID}/data-stores/PlayerData/entries/261`
    );
    const init = requestInit(fetchMock);
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(String(init.body))).toEqual({
      value: { Data: { coins: 5000 } },
      users: ["users/261"],
      attributes: { source: "playerops" },
    });
    const headers = init.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe(API_KEY);

    const surface = client as unknown as Record<string, unknown>;
    expect(surface.createEntry).toBeUndefined();
    expect(surface.deleteEntry).toBeUndefined();
    expect(surface.setEntry).toBeUndefined();
    expect(surface.incrementEntry).toBeUndefined();
  });

  it("updateEntry refuses to run without an idempotency key", async () => {
    const fetchMock = vi.fn();
    const { client } = makeClient(fetchMock);
    await expect(
      client.updateEntry("PlayerData", "261", {}, { idempotencyKey: "" })
    ).rejects.toThrow("idempotency key");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("getUserInfo fetches the public users API without the API key", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ id: 261, name: "bandit", displayName: "Bandit" })
    );
    const { client, getDecryptedKey } = makeClient(fetchMock);

    const info = await client.getUserInfo("261");

    expect(info).toEqual({
      userId: "261",
      username: "bandit",
      displayName: "Bandit",
    });
    expect(requestUrl(fetchMock)).toBe("https://users.roblox.com/v1/users/261");
    expect(getDecryptedKey).not.toHaveBeenCalled();
  });

  it("getUserInfo returns null for unknown user ids", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        jsonResponse({ code: "NOT_FOUND", message: "no user" }, { status: 404 })
      );
    const { client } = makeClient(fetchMock);
    await expect(client.getUserInfo("999999999")).resolves.toBeNull();
  });
});

describe("API key never appears in logs or errors", () => {
  const consoleMethods = ["log", "info", "warn", "error", "debug"] as const;
  let spies: Mock[];

  beforeEach(() => {
    spies = consoleMethods.map(
      (method) =>
        vi.spyOn(console, method).mockImplementation(() => {}) as unknown as Mock
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps the key out of console output, thrown errors, and the instance", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ dataStores: [], nextPageToken: "" })
      )
      .mockResolvedValueOnce(
        jsonResponse(
          { code: "UNAUTHENTICATED", message: "API key not valid" },
          { status: 401 }
        )
      );
    const { client } = makeClient(fetchMock);

    await client.listDataStores();
    const error = (await client.listDataStores().catch((e) => e)) as Error;

    for (const spy of spies) {
      for (const call of spy.mock.calls) {
        expect(String(call.map(String).join(" "))).not.toContain(API_KEY);
      }
    }
    expect(String(error.message)).not.toContain(API_KEY);
    expect(String(error.stack ?? "")).not.toContain(API_KEY);
    expect(JSON.stringify(client)).not.toContain(API_KEY);
    expect(JSON.stringify(error)).not.toContain(API_KEY);
  });
});
