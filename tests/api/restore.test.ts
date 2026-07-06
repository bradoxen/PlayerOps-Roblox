import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import { randomBytes } from "node:crypto";
import { RobloxApiError } from "@/lib/roblox/errors";
import profilestoreOld from "@/tests/fixtures/diff/profilestore-old.json";
import profilestoreCurrent from "@/tests/fixtures/diff/profilestore-current.json";

const dbMock = vi.hoisted(() => ({
  prisma: {
    session: { findUnique: vi.fn(), delete: vi.fn() },
    game: { findUnique: vi.fn(), findMany: vi.fn() },
    backup: { create: vi.fn(), findUnique: vi.fn() },
    restoreOperation: {
      create: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
    },
    auditLog: { create: vi.fn() },
  },
}));

const factoryMock = vi.hoisted(() => ({
  createClientForGame: vi.fn(),
}));

vi.mock("@/lib/db", () => dbMock);
vi.mock("@/lib/roblox/factory", () => factoryMock);

import { POST as prepareRoute } from "@/app/api/games/[gameId]/players/[userId]/restore/prepare/route";
import { POST as executeRoute } from "@/app/api/games/[gameId]/players/[userId]/restore/execute/route";
import { createConfirmationToken } from "@/lib/security/confirm";
import {
  createSessionCookieValue,
  SESSION_COOKIE_NAME,
} from "@/lib/security/session";
import { resetRateLimits } from "@/lib/security/rateLimit";
import { buildRestorePayload } from "@/lib/services/restore";
import { HttpError } from "@/lib/security/errors";

const GAME_ID = "game_1";
const OWNER_ID = "user_1";
const USER_ID = "261000";

function sessionRow(options: { lastAuthMinutesAgo?: number } = {}) {
  const now = Date.now();
  return {
    id: "sess_1",
    tokenHash: "hash",
    userId: "user_2",
    expiresAt: new Date(now + 60_000),
    lastAuthenticatedAt: new Date(
      now - (options.lastAuthMinutesAgo ?? 0) * 60_000
    ),
    createdAt: new Date(now),
    user: {
      id: "user_2",
      email: "support@example.com",
      passwordHash: "irrelevant",
      role: "SUPPORT",
      workspaceOwnerId: OWNER_ID,
      createdAt: new Date(now),
    },
  };
}

function gameRowWithConfig(configOverrides: Record<string, unknown> = {}) {
  return {
    id: GAME_ID,
    name: "My Game",
    universeId: 987654321n,
    encryptedApiKey: "encrypted-blob",
    keyLastFour: "yz9",
    ownerId: OWNER_ID,
    createdAt: new Date(),
    config: {
      id: "cfg_1",
      gameId: GAME_ID,
      dataStoreName: "PlayerData",
      scope: "global",
      keyTemplate: "Player_{userId}",
      libraryType: "PROFILESTORE",
      ...configOverrides,
    },
  };
}

function authedRequest(
  path: string,
  options: { method?: string; body?: unknown } = {}
): Request {
  return new Request(`http://localhost${path}`, {
    method: options.method ?? "GET",
    headers: {
      cookie: `${SESSION_COOKIE_NAME}=${createSessionCookieValue("token")}`,
      ...(options.body !== undefined
        ? { "content-type": "application/json" }
        : {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
}

function ctx() {
  return { params: Promise.resolve({ gameId: GAME_ID, userId: USER_ID }) };
}

function entryRecord(overrides: Record<string, unknown> = {}) {
  return {
    key: `Player_${USER_ID}`,
    value: profilestoreCurrent,
    versionId: "cur-1",
    versionCreateTime: "2026-07-03T10:00:00Z",
    createTime: "2026-07-01T00:00:00Z",
    state: "ACTIVE",
    etag: "e",
    users: ["users/261000"],
    attributes: null,
    ...overrides,
  };
}

function stubClient(overrides: Partial<Record<string, Mock>> = {}) {
  const client = {
    getEntry: vi.fn(),
    getEntryVersion: vi.fn(),
    updateEntry: vi.fn(),
    getUserInfo: vi.fn().mockResolvedValue({
      userId: USER_ID,
      username: "bandit",
      displayName: "Bandit",
    }),
    ...overrides,
  };
  factoryMock.createClientForGame.mockReturnValue(client);
  return client;
}

/** In-memory fake for RestoreOperation and Backup rows. */
function wireDataStore(seedOperations: Record<string, unknown>[] = []) {
  const operations: Record<string, unknown>[] = [...seedOperations];
  const backups: Record<string, unknown>[] = [];

  dbMock.prisma.restoreOperation.findUnique.mockImplementation(
    async ({ where }: { where: Record<string, unknown> }) =>
      operations.find((operation) =>
        where.id !== undefined
          ? operation.id === where.id
          : operation.idempotencyKey === where.idempotencyKey
      ) ?? null
  );
  dbMock.prisma.restoreOperation.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => {
      if (
        operations.some(
          (operation) => operation.idempotencyKey === data.idempotencyKey
        )
      ) {
        const conflict = new Error("Unique constraint");
        (conflict as Error & { code: string }).code = "P2002";
        throw conflict;
      }
      const row = {
        id: `op_${operations.length + 1}`,
        createdAt: new Date(),
        updatedAt: new Date(),
        detailsJson: null,
        ...data,
      };
      operations.push(row);
      return row;
    }
  );
  dbMock.prisma.restoreOperation.update.mockImplementation(
    async ({
      where,
      data,
    }: {
      where: { id: string };
      data: Record<string, unknown>;
    }) => {
      const row = operations.find((operation) => operation.id === where.id);
      if (!row) {
        throw new Error("not found");
      }
      Object.assign(row, data);
      return { ...row };
    }
  );
  dbMock.prisma.backup.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => {
      const row = { id: `bak_${backups.length + 1}`, createdAt: new Date(), ...data };
      backups.push(row);
      return row;
    }
  );
  dbMock.prisma.backup.findUnique.mockImplementation(
    async ({ where }: { where: { id: string } }) =>
      backups.find((backup) => backup.id === where.id) ?? null
  );
  return { operations, backups };
}

function validToken(
  sourceType: string,
  sourceId: string,
  currentVersionId: string | null = "cur-1",
  fields: string[] | null = null
): string {
  return createConfirmationToken({
    g: GAME_ID,
    u: USER_ID,
    st: sourceType,
    sid: sourceId,
    cv: currentVersionId,
    f: fields ? [...fields].sort().join(",") : null,
  }).token;
}

function auditActions(): string[] {
  return dbMock.prisma.auditLog.create.mock.calls.map(
    (call) => call[0].data.action
  );
}

const SPLICED = { ...profilestoreCurrent, Data: profilestoreOld.Data };
const CURRENT_META = (
  profilestoreCurrent as unknown as { MetaData: Record<string, unknown> }
).MetaData;
const CURRENT_DATA = (
  profilestoreCurrent as unknown as { Data: Record<string, unknown> }
).Data;

beforeAll(() => {
  process.env.SESSION_SECRET = randomBytes(32).toString("base64");
  process.env.MASTER_KEY = randomBytes(32).toString("base64");
});

beforeEach(() => {
  vi.clearAllMocks();
  resetRateLimits();
  dbMock.prisma.auditLog.create.mockResolvedValue({});
  dbMock.prisma.session.findUnique.mockResolvedValue(sessionRow());
  dbMock.prisma.game.findUnique.mockResolvedValue(gameRowWithConfig());
});

describe("buildRestorePayload (splice correctness)", () => {
  it("splices the selected version's Data into the current envelope", () => {
    const payload = buildRestorePayload(
      profilestoreCurrent,
      profilestoreOld,
      "PROFILESTORE"
    ) as Record<string, unknown>;
    expect(payload).toEqual(SPLICED);
    expect(payload.MetaData).toBe(
      (profilestoreCurrent as Record<string, unknown>).MetaData
    );
    expect(payload.Data).toBe(
      (profilestoreOld as Record<string, unknown>).Data
    );
  });

  it("writes PLAIN values wholesale", () => {
    expect(buildRestorePayload({ a: 1 }, { coins: 5 }, "PLAIN")).toEqual({
      coins: 5,
    });
  });

  it("refuses to splice when either side lacks an envelope Data object", () => {
    expect(() =>
      buildRestorePayload({ notAnEnvelope: true }, profilestoreOld, "PROFILESTORE")
    ).toThrow(HttpError);
    expect(() =>
      buildRestorePayload(profilestoreCurrent, { Data: "not-an-object" }, "PROFILESTORE")
    ).toThrow("Cannot splice");
  });

  it("per-field restore takes only the named field, keeping every other current value", () => {
    const current = {
      Data: { coins: 50, inventory: [], level: 9 },
      MetaData: { x: 1 },
    };
    const source = {
      Data: { coins: 1700, inventory: ["sword"], level: 1 },
      MetaData: { x: 999 },
    };
    const payload = buildRestorePayload(current, source, "PROFILESTORE", [
      "coins",
    ]) as Record<string, unknown>;
    // only coins comes from source; inventory, level and envelope stay current
    expect(payload.Data).toEqual({ coins: 1700, inventory: [], level: 9 });
    expect(payload.MetaData).toEqual({ x: 1 });
  });

  it("per-field restore of a field absent in the source removes it from current", () => {
    const current = { Data: { coins: 50, temp: true }, MetaData: {} };
    const source = { Data: { coins: 1700 }, MetaData: {} };
    const payload = buildRestorePayload(current, source, "PROFILESTORE", [
      "temp",
    ]) as Record<string, unknown>;
    expect(payload.Data).toEqual({ coins: 50 });
  });
});

describe("executeRestore state machine", () => {
  it("runs the full pipeline for SUPPORT: check, backup, confirm, splice-write, verify", async () => {
    wireDataStore();
    const client = stubClient();
    client.getEntry
      .mockResolvedValueOnce(entryRecord()) // CHECK
      .mockResolvedValueOnce(entryRecord()) // RECHECK guard (unchanged)
      .mockResolvedValueOnce(entryRecord({ value: SPLICED, versionId: "new-9" })); // VERIFY
    client.getEntryVersion.mockResolvedValue(
      entryRecord({ value: profilestoreOld, versionId: "rev-old" })
    );
    client.updateEntry.mockResolvedValue(
      entryRecord({ value: SPLICED, versionId: "new-9" })
    );

    const response = await executeRoute(
      authedRequest(`/api/games/${GAME_ID}/players/${USER_ID}/restore/execute`, {
        method: "POST",
        body: {
          versionId: "rev-old",
          confirmToken: validToken("version", "rev-old"),
          idempotencyKey: "idem-happy-1",
        },
      }),
      ctx()
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.result.status).toBe("VERIFIED");
    expect(body.result.toVersionId).toBe("new-9");
    expect(body.result.warning).toBeNull();
    expect(body.result.replayed).toBe(false);

    // Backup stored the full pre-write value and version id.
    const backupData = dbMock.prisma.backup.create.mock.calls[0][0].data;
    expect(backupData.valueJson).toEqual(profilestoreCurrent);
    expect(backupData.preRestoreVersionId).toBe("cur-1");

    // The write spliced old Data into the CURRENT envelope, kept metadata.
    expect(client.updateEntry).toHaveBeenCalledTimes(1);
    const [dataStore, key, payload, options] =
      client.updateEntry.mock.calls[0];
    expect(dataStore).toBe("PlayerData");
    expect(key).toBe(`Player_${USER_ID}`);
    expect(payload).toEqual(SPLICED);
    expect(options.users).toEqual(["users/261000"]);
    expect(options.idempotencyKey).toBe("idem-happy-1");

    expect(auditActions()).toEqual([
      "restore.started",
      "restore.backup_created",
      "restore.confirmed",
      "restore.written",
      "restore.verified",
    ]);
  });

  it("per-field restore writes only the chosen field and keeps the rest current", async () => {
    wireDataStore();
    const currentVal = {
      Data: { coins: 50, inventory: [] },
      MetaData: { m: 1 },
      GlobalUpdates: [0, []],
    };
    const oldVal = {
      Data: { coins: 1700, inventory: ["sword"] },
      MetaData: { m: 2 },
      GlobalUpdates: [1, []],
    };
    const merged = { ...currentVal, Data: { coins: 1700, inventory: [] } };
    const client = stubClient();
    client.getEntry
      .mockResolvedValueOnce(entryRecord({ value: currentVal })) // CHECK
      .mockResolvedValueOnce(entryRecord({ value: currentVal })) // RECHECK guard
      .mockResolvedValueOnce(entryRecord({ value: merged, versionId: "new-1" })); // VERIFY
    client.getEntryVersion.mockResolvedValue(
      entryRecord({ value: oldVal, versionId: "rev-old" })
    );
    client.updateEntry.mockResolvedValue(
      entryRecord({ value: merged, versionId: "new-1" })
    );

    const response = await executeRoute(
      authedRequest(`/api/games/${GAME_ID}/players/${USER_ID}/restore/execute`, {
        method: "POST",
        body: {
          versionId: "rev-old",
          fields: ["coins"],
          confirmToken: validToken("version", "rev-old", "cur-1", ["coins"]),
          idempotencyKey: "idem-field-1",
        },
      }),
      ctx()
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.result.status).toBe("VERIFIED");
    const payload = client.updateEntry.mock.calls[0][2] as Record<string, unknown>;
    // coins came from the old version; inventory + envelope stayed current
    expect(payload.Data).toEqual({ coins: 1700, inventory: [] });
    expect(payload.MetaData).toEqual({ m: 1 });
  });

  it("rejects a per-field execute whose token was issued for a full restore", async () => {
    wireDataStore();
    const client = stubClient();
    client.getEntry.mockResolvedValue(entryRecord());
    client.getEntryVersion.mockResolvedValue(
      entryRecord({ value: profilestoreOld, versionId: "rev-old" })
    );

    const response = await executeRoute(
      authedRequest(`/api/games/${GAME_ID}/players/${USER_ID}/restore/execute`, {
        method: "POST",
        body: {
          versionId: "rev-old",
          fields: ["coins"],
          confirmToken: validToken("version", "rev-old"), // f = null (full)
          idempotencyKey: "idem-fieldtamper-1",
        },
      }),
      ctx()
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.result.status).toBe("FAILED");
    expect(body.result.failureReason).toContain("Confirmation token");
    expect(client.updateEntry).not.toHaveBeenCalled();
  });

  it("blocks the write if the entry changes between the check and the write (player rejoined)", async () => {
    wireDataStore();
    const client = stubClient();
    client.getEntry
      .mockResolvedValueOnce(entryRecord()) // CHECK: inactive, cur-1
      .mockResolvedValueOnce(entryRecord({ versionId: "cur-2" })); // RECHECK: version changed!
    client.getEntryVersion.mockResolvedValue(
      entryRecord({ value: profilestoreOld, versionId: "rev-old" })
    );

    const response = await executeRoute(
      authedRequest(`/api/games/${GAME_ID}/players/${USER_ID}/restore/execute`, {
        method: "POST",
        body: {
          versionId: "rev-old",
          confirmToken: validToken("version", "rev-old"),
          idempotencyKey: "idem-recheck-1",
        },
      }),
      ctx()
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.result.status).toBe("FAILED");
    expect(body.result.failureReason).toMatch(/changed a moment ago|came online/);
    expect(client.updateEntry).not.toHaveBeenCalled();
    // A backup was still taken (before the guard); no write happened.
    expect(dbMock.prisma.backup.create).toHaveBeenCalledTimes(1);
  });

  it("blocks the write if a live session lock appears at the final re-check", async () => {
    wireDataStore();
    const liveEnvelope = {
      ...profilestoreCurrent,
      MetaData: {
        ...CURRENT_META,
        ActiveSession: [123456, "job-live", "sess-live"],
        LastUpdate: Math.floor(Date.now() / 1000) - 5,
      },
    };
    const client = stubClient();
    client.getEntry
      .mockResolvedValueOnce(entryRecord()) // CHECK: inactive
      .mockResolvedValueOnce(entryRecord({ value: liveEnvelope })); // RECHECK: now ACTIVE
    client.getEntryVersion.mockResolvedValue(
      entryRecord({ value: profilestoreOld, versionId: "rev-old" })
    );

    const response = await executeRoute(
      authedRequest(`/api/games/${GAME_ID}/players/${USER_ID}/restore/execute`, {
        method: "POST",
        body: {
          versionId: "rev-old",
          confirmToken: validToken("version", "rev-old"),
          idempotencyKey: "idem-recheck-2",
        },
      }),
      ctx()
    );

    const body = await response.json();
    expect(body.result.status).toBe("FAILED");
    expect(body.result.failureReason).toContain("came online");
    expect(client.updateEntry).not.toHaveBeenCalled();
  });

  it("aborts on an ACTIVE session lock before any backup or write", async () => {
    wireDataStore();
    const client = stubClient();
    const liveEnvelope = {
      ...profilestoreCurrent,
      MetaData: {
        ...CURRENT_META,
        ActiveSession: [123456, "job-live", "sess-live"],
        LastUpdate: Math.floor(Date.now() / 1000) - 10,
      },
    };
    client.getEntry.mockResolvedValue(entryRecord({ value: liveEnvelope }));

    const response = await executeRoute(
      authedRequest(`/api/games/${GAME_ID}/players/${USER_ID}/restore/execute`, {
        method: "POST",
        body: {
          versionId: "rev-old",
          confirmToken: validToken("version", "rev-old"),
          idempotencyKey: "idem-active-1",
        },
      }),
      ctx()
    );

    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.code).toBe("SESSION_ACTIVE");
    expect(dbMock.prisma.backup.create).not.toHaveBeenCalled();
    expect(dbMock.prisma.restoreOperation.create).not.toHaveBeenCalled();
    expect(client.updateEntry).not.toHaveBeenCalled();
    expect(auditActions()).toEqual(["restore.failed"]);
  });

  it("aborts on UNKNOWN lock status (unparseable envelope)", async () => {
    wireDataStore();
    const client = stubClient();
    client.getEntry.mockResolvedValue(
      entryRecord({ value: { Data: 5, MetaData: "corrupted" } })
    );

    const response = await executeRoute(
      authedRequest(`/api/games/${GAME_ID}/players/${USER_ID}/restore/execute`, {
        method: "POST",
        body: {
          versionId: "rev-old",
          confirmToken: validToken("version", "rev-old"),
          idempotencyKey: "idem-unknown-1",
        },
      }),
      ctx()
    );

    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.code).toBe("SESSION_UNKNOWN");
    expect(client.updateEntry).not.toHaveBeenCalled();
    expect(dbMock.prisma.backup.create).not.toHaveBeenCalled();
  });

  it("aborts the whole operation when the backup write fails", async () => {
    wireDataStore();
    dbMock.prisma.backup.create.mockRejectedValue(new Error("db down"));
    const client = stubClient();
    client.getEntry.mockResolvedValue(entryRecord());
    client.getEntryVersion.mockResolvedValue(
      entryRecord({ value: profilestoreOld, versionId: "rev-old" })
    );

    const response = await executeRoute(
      authedRequest(`/api/games/${GAME_ID}/players/${USER_ID}/restore/execute`, {
        method: "POST",
        body: {
          versionId: "rev-old",
          confirmToken: validToken("version", "rev-old"),
          idempotencyKey: "idem-backupfail-1",
        },
      }),
      ctx()
    );

    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.code).toBe("BACKUP_FAILED");
    expect(dbMock.prisma.restoreOperation.create).not.toHaveBeenCalled();
    expect(client.updateEntry).not.toHaveBeenCalled();
    expect(auditActions()).toContain("restore.failed");
  });

  it("marks the operation FAILED when verify re-fetch does not match", async () => {
    wireDataStore();
    const client = stubClient();
    client.getEntry
      .mockResolvedValueOnce(entryRecord()) // CHECK
      .mockResolvedValueOnce(entryRecord()) // RECHECK guard
      .mockResolvedValueOnce(entryRecord({ value: profilestoreCurrent })); // VERIFY: unchanged!
    client.getEntryVersion.mockResolvedValue(
      entryRecord({ value: profilestoreOld, versionId: "rev-old" })
    );
    client.updateEntry.mockResolvedValue(
      entryRecord({ value: SPLICED, versionId: "new-9" })
    );

    const response = await executeRoute(
      authedRequest(`/api/games/${GAME_ID}/players/${USER_ID}/restore/execute`, {
        method: "POST",
        body: {
          versionId: "rev-old",
          confirmToken: validToken("version", "rev-old"),
          idempotencyKey: "idem-mismatch-1",
        },
      }),
      ctx()
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.result.status).toBe("FAILED");
    expect(body.result.failureReason).toContain("does not match");
    expect(client.updateEntry).toHaveBeenCalledTimes(1);
    expect(auditActions()).toEqual([
      "restore.started",
      "restore.backup_created",
      "restore.confirmed",
      "restore.written",
      "restore.failed",
    ]);
  });

  it("flags a prominent warning when a session becomes ACTIVE between CHECK and VERIFY", async () => {
    wireDataStore();
    const client = stubClient();
    const verifiedWithLiveSession = {
      ...SPLICED,
      MetaData: {
        ...CURRENT_META,
        ActiveSession: [123456, "job-live", "sess-live"],
        LastUpdate: Math.floor(Date.now() / 1000) - 5,
      },
    };
    client.getEntry
      .mockResolvedValueOnce(entryRecord()) // CHECK: inactive (stale)
      .mockResolvedValueOnce(entryRecord()) // RECHECK guard: still inactive
      .mockResolvedValueOnce(
        entryRecord({ value: verifiedWithLiveSession, versionId: "new-9" })
      );
    client.getEntryVersion.mockResolvedValue(
      entryRecord({ value: profilestoreOld, versionId: "rev-old" })
    );
    client.updateEntry.mockResolvedValue(
      entryRecord({ value: SPLICED, versionId: "new-9" })
    );

    const response = await executeRoute(
      authedRequest(`/api/games/${GAME_ID}/players/${USER_ID}/restore/execute`, {
        method: "POST",
        body: {
          versionId: "rev-old",
          confirmToken: validToken("version", "rev-old"),
          idempotencyKey: "idem-warn-1",
        },
      }),
      ctx()
    );

    const body = await response.json();
    expect(body.result.status).toBe("VERIFIED");
    expect(body.result.warning).toContain("Re-run the restore");
  });

  it("undoes a VERIFIED operation through the same pipeline and marks it UNDONE", async () => {
    const originalOperation = {
      id: "op_orig",
      gameId: GAME_ID,
      robloxUserId: BigInt(USER_ID),
      fromVersionId: "rev-old",
      backupId: "bak_orig",
      idempotencyKey: "idem-original",
      status: "VERIFIED",
      actorId: "user_2",
      detailsJson: { sourceType: "version", sourceId: "rev-old" },
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    wireDataStore([originalOperation]);
    // Seed the original backup (what current looked like before the restore).
    dbMock.prisma.backup.findUnique.mockResolvedValue({
      id: "bak_orig",
      gameId: GAME_ID,
      robloxUserId: BigInt(USER_ID),
      dataStoreName: "PlayerData",
      key: `Player_${USER_ID}`,
      valueJson: profilestoreCurrent,
      preRestoreVersionId: "cur-0",
      createdById: "user_2",
      createdAt: new Date(),
    });

    const client = stubClient();
    const nowCurrent = entryRecord({ value: SPLICED, versionId: "cur-2" });
    const undone = { ...SPLICED, Data: CURRENT_DATA };
    client.getEntry
      .mockResolvedValueOnce(nowCurrent) // CHECK
      .mockResolvedValueOnce(nowCurrent) // RECHECK guard (unchanged)
      .mockResolvedValueOnce(entryRecord({ value: undone, versionId: "new-10" }));
    client.updateEntry.mockResolvedValue(
      entryRecord({ value: undone, versionId: "new-10" })
    );

    const response = await executeRoute(
      authedRequest(`/api/games/${GAME_ID}/players/${USER_ID}/restore/execute`, {
        method: "POST",
        body: {
          undoOperationId: "op_orig",
          confirmToken: validToken("backup", "bak_orig", "cur-2"),
          idempotencyKey: "idem-undo-1",
        },
      }),
      ctx()
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.result.status).toBe("VERIFIED");

    // Fresh backup of the pre-undo state was taken.
    const backupData = dbMock.prisma.backup.create.mock.calls[0][0].data;
    expect(backupData.valueJson).toEqual(SPLICED);

    // The write restored the ORIGINAL backup's Data into the live envelope.
    const payload = client.updateEntry.mock.calls[0][2] as Record<string, unknown>;
    expect(payload.Data).toEqual(
      (profilestoreCurrent as Record<string, unknown>).Data
    );

    // Original operation flipped to UNDONE.
    const undoneUpdate = dbMock.prisma.restoreOperation.update.mock.calls.find(
      (call) => call[0].where.id === "op_orig"
    );
    expect(undoneUpdate?.[0].data.status).toBe("UNDONE");
    expect(auditActions()).toContain("restore.undone");
  });

  it("replaying the same idempotency key returns the stored result without any Roblox call", async () => {
    wireDataStore([
      {
        id: "op_done",
        gameId: GAME_ID,
        robloxUserId: BigInt(USER_ID),
        fromVersionId: "rev-old",
        backupId: "bak_1",
        idempotencyKey: "idem-replay-1",
        status: "VERIFIED",
        actorId: "user_2",
        detailsJson: { toVersionId: "new-9" },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    const client = stubClient();

    const response = await executeRoute(
      authedRequest(`/api/games/${GAME_ID}/players/${USER_ID}/restore/execute`, {
        method: "POST",
        body: {
          versionId: "rev-old",
          confirmToken: validToken("version", "rev-old"),
          idempotencyKey: "idem-replay-1",
        },
      }),
      ctx()
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.result.replayed).toBe(true);
    expect(body.result.status).toBe("VERIFIED");
    expect(body.result.toVersionId).toBe("new-9");
    expect(factoryMock.createClientForGame).not.toHaveBeenCalled();
    expect(client.updateEntry).not.toHaveBeenCalled();
    expect(dbMock.prisma.backup.create).not.toHaveBeenCalled();
  });

  it("fails at CONFIRM on a mismatched token: backup kept, nothing written", async () => {
    wireDataStore();
    const client = stubClient();
    client.getEntry.mockResolvedValue(entryRecord());
    client.getEntryVersion.mockResolvedValue(
      entryRecord({ value: profilestoreOld, versionId: "rev-old" })
    );

    const response = await executeRoute(
      authedRequest(`/api/games/${GAME_ID}/players/${USER_ID}/restore/execute`, {
        method: "POST",
        body: {
          versionId: "rev-old",
          confirmToken: validToken("version", "a-DIFFERENT-version"),
          idempotencyKey: "idem-badtoken-1",
        },
      }),
      ctx()
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.result.status).toBe("FAILED");
    expect(body.result.failureReason).toContain("Confirmation token");
    expect(client.updateEntry).not.toHaveBeenCalled();
    expect(dbMock.prisma.backup.create).toHaveBeenCalledTimes(1);
    expect(auditActions()).toEqual([
      "restore.started",
      "restore.backup_created",
      "restore.failed",
    ]);
  });

  it("fails at CONFIRM when the entry changed after the diff was shown (stale cv)", async () => {
    wireDataStore();
    const client = stubClient();
    client.getEntry.mockResolvedValue(entryRecord({ versionId: "cur-2" }));
    client.getEntryVersion.mockResolvedValue(
      entryRecord({ value: profilestoreOld, versionId: "rev-old" })
    );

    const response = await executeRoute(
      authedRequest(`/api/games/${GAME_ID}/players/${USER_ID}/restore/execute`, {
        method: "POST",
        body: {
          versionId: "rev-old",
          confirmToken: validToken("version", "rev-old", "cur-1"),
          idempotencyKey: "idem-stale-cv-1",
        },
      }),
      ctx()
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.result.status).toBe("FAILED");
    expect(body.result.failureReason).toContain("changed after the diff");
    expect(client.updateEntry).not.toHaveBeenCalled();
  });

  it("rejects an idempotency key that belongs to another game or player", async () => {
    wireDataStore([
      {
        id: "op_foreign",
        gameId: "other_game",
        robloxUserId: 999n,
        fromVersionId: "rev-x",
        backupId: "bak_x",
        idempotencyKey: "idem-foreign-1",
        status: "VERIFIED",
        actorId: "someone_else",
        detailsJson: { toVersionId: "secret-version" },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    const client = stubClient();

    const response = await executeRoute(
      authedRequest(`/api/games/${GAME_ID}/players/${USER_ID}/restore/execute`, {
        method: "POST",
        body: {
          versionId: "rev-old",
          confirmToken: validToken("version", "rev-old"),
          idempotencyKey: "idem-foreign-1",
        },
      }),
      ctx()
    );

    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.code).toBe("IDEMPOTENCY_KEY_REUSED");
    expect(JSON.stringify(body)).not.toContain("secret-version");
    expect(client.updateEntry).not.toHaveBeenCalled();
    expect(dbMock.prisma.backup.create).not.toHaveBeenCalled();
  });

  it("rejects stale re-auth at the route with zero side effects", async () => {
    wireDataStore();
    dbMock.prisma.session.findUnique.mockResolvedValue(
      sessionRow({ lastAuthMinutesAgo: 11 })
    );
    stubClient();

    const response = await executeRoute(
      authedRequest(`/api/games/${GAME_ID}/players/${USER_ID}/restore/execute`, {
        method: "POST",
        body: {
          versionId: "rev-old",
          confirmToken: validToken("version", "rev-old"),
          idempotencyKey: "idem-stale-1",
        },
      }),
      ctx()
    );

    expect(response.status).toBe(403);
    const body = await response.json();
    expect(body.code).toBe("REAUTH_REQUIRED");
    expect(factoryMock.createClientForGame).not.toHaveBeenCalled();
    expect(dbMock.prisma.backup.create).not.toHaveBeenCalled();
    expect(dbMock.prisma.restoreOperation.create).not.toHaveBeenCalled();
  });
});

describe("prepareRestore", () => {
  it("returns token, target identity, lock status, and the diff", async () => {
    wireDataStore();
    const client = stubClient();
    client.getEntry.mockResolvedValue(entryRecord());
    client.getEntryVersion.mockResolvedValue(
      entryRecord({ value: profilestoreOld, versionId: "rev-old" })
    );

    const response = await prepareRoute(
      authedRequest(`/api/games/${GAME_ID}/players/${USER_ID}/restore/prepare`, {
        method: "POST",
        body: { versionId: "rev-old" },
      }),
      ctx()
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.confirmToken).toBeTruthy();
    expect(body.target).toEqual({
      userId: USER_ID,
      username: "bandit",
      displayName: "Bandit",
    });
    expect(body.sessionLock.status).toBe("INACTIVE");
    expect(body.reauthActive).toBe(true);
    expect(body.diff.dataField).toBe("Data");
    expect(body.diff.dataDiff.length).toBeGreaterThan(0);
    expect(auditActions()).toEqual(["restore.prepared"]);
  });

  it("blocks preparation while a session is ACTIVE", async () => {
    wireDataStore();
    const client = stubClient();
    client.getEntry.mockResolvedValue(
      entryRecord({
        value: {
          ...profilestoreCurrent,
          MetaData: {
            ...CURRENT_META,
            ActiveSession: [123456, "job-live", "sess-live"],
            LastUpdate: Math.floor(Date.now() / 1000),
          },
        },
      })
    );

    const response = await prepareRoute(
      authedRequest(`/api/games/${GAME_ID}/players/${USER_ID}/restore/prepare`, {
        method: "POST",
        body: { versionId: "rev-old" },
      }),
      ctx()
    );

    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.code).toBe("SESSION_ACTIVE");
  });
});
