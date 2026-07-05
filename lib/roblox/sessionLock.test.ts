import { describe, expect, it } from "vitest";
import {
  detectSessionLock,
  PROFILESERVICE_ASSUME_DEAD_SECONDS,
  PROFILESTORE_ASSUME_DEAD_SECONDS,
} from "./sessionLock";
import profilestoreActive from "../../tests/fixtures/session-lock/profilestore-active.json";
import profilestoreReleased from "../../tests/fixtures/session-lock/profilestore-released.json";
import profilestoreStale from "../../tests/fixtures/session-lock/profilestore-stale.json";
import profileserviceActive from "../../tests/fixtures/session-lock/profileservice-active.json";
import plainSave from "../../tests/fixtures/session-lock/plain-save.json";
import garbage from "../../tests/fixtures/session-lock/garbage.json";

// Fixtures pin LastUpdate values relative to this moment.
const NOW = new Date("2026-07-04T12:00:00Z"); // epoch 1783166400

describe("detectSessionLock fixtures", () => {
  it("detects an active ProfileStore session with server details", () => {
    const result = detectSessionLock(profilestoreActive, "PROFILESTORE", NOW);
    expect(result.status).toBe("ACTIVE");
    expect(result.details.placeId).toBe(123456789);
    expect(result.details.jobId).toBe("8f2c6b1a-4d0e-4f5a-9c3b-7e1d2a6b0c9d");
    expect(result.details.sessionId).toBe(
      "d4c02f6e-55aa-4b2c-8d1e-90ab34cd56ef"
    );
    expect(result.details.secondsSinceUpdate).toBe(100);
    expect(result.details.staleLock).toBe(false);
  });

  it("detects a released session (ActiveSession absent, as Lua nil serializes)", () => {
    const result = detectSessionLock(profilestoreReleased, "PROFILESTORE", NOW);
    expect(result.status).toBe("INACTIVE");
    expect(result.details.staleLock).toBe(false);
    expect(result.details.reason).toContain("released");
  });

  it("treats a stale lock as INACTIVE with staleLock flagged", () => {
    const result = detectSessionLock(profilestoreStale, "PROFILESTORE", NOW);
    expect(result.status).toBe("INACTIVE");
    expect(result.details.staleLock).toBe(true);
    expect(result.details.secondsSinceUpdate).toBe(7200);
    expect(result.details.placeId).toBe(123456789);
  });

  it("detects an active ProfileService session (2-element ActiveSession)", () => {
    const result = detectSessionLock(
      profileserviceActive,
      "PROFILESERVICE",
      NOW
    );
    expect(result.status).toBe("ACTIVE");
    expect(result.details.jobId).toBe("b71f9a2c-3e4d-4a5b-8c6d-7e8f9a0b1c2d");
    expect(result.details.sessionId).toBeNull();
    expect(result.details.assumeDeadSeconds).toBe(
      PROFILESERVICE_ASSUME_DEAD_SECONDS
    );
  });

  it("applies per-library thresholds: 900s-old lock is live for ProfileService but stale for ProfileStore", () => {
    const asProfileService = detectSessionLock(
      profileserviceActive,
      "PROFILESERVICE",
      NOW
    );
    const asProfileStore = detectSessionLock(
      profileserviceActive,
      "PROFILESTORE",
      NOW
    );
    expect(asProfileService.status).toBe("ACTIVE");
    expect(asProfileStore.status).toBe("INACTIVE");
    expect(asProfileStore.details.staleLock).toBe(true);
  });

  it("returns UNKNOWN for PLAIN saves regardless of shape", () => {
    expect(detectSessionLock(plainSave, "PLAIN", NOW).status).toBe("UNKNOWN");
    expect(detectSessionLock(profilestoreActive, "PLAIN", NOW).status).toBe(
      "UNKNOWN"
    );
  });

  it("returns UNKNOWN for garbage data", () => {
    expect(detectSessionLock(garbage, "PROFILESTORE", NOW).status).toBe(
      "UNKNOWN"
    );
    expect(detectSessionLock("a string", "PROFILESTORE", NOW).status).toBe(
      "UNKNOWN"
    );
    expect(detectSessionLock(42, "PROFILESTORE", NOW).status).toBe("UNKNOWN");
    expect(detectSessionLock(null, "PROFILESTORE", NOW).status).toBe(
      "UNKNOWN"
    );
    expect(detectSessionLock([1, 2, 3], "PROFILESTORE", NOW).status).toBe(
      "UNKNOWN"
    );
  });

  it("returns UNKNOWN for a plain envelope-less save under a Profile library", () => {
    expect(detectSessionLock(plainSave, "PROFILESTORE", NOW).status).toBe(
      "UNKNOWN"
    );
  });
});

describe("detectSessionLock edge cases", () => {
  function envelope(metaData: Record<string, unknown>) {
    return { Data: {}, MetaData: metaData, GlobalUpdates: [0, []] };
  }

  it("boundary: exactly at the threshold is still ACTIVE, one second past is stale", () => {
    const nowSeconds = Math.floor(NOW.getTime() / 1000);
    const atThreshold = envelope({
      ActiveSession: [1, "job"],
      LastUpdate: nowSeconds - PROFILESTORE_ASSUME_DEAD_SECONDS,
    });
    const pastThreshold = envelope({
      ActiveSession: [1, "job"],
      LastUpdate: nowSeconds - PROFILESTORE_ASSUME_DEAD_SECONDS - 1,
    });
    expect(detectSessionLock(atThreshold, "PROFILESTORE", NOW).status).toBe(
      "ACTIVE"
    );
    const stale = detectSessionLock(pastThreshold, "PROFILESTORE", NOW);
    expect(stale.status).toBe("INACTIVE");
    expect(stale.details.staleLock).toBe(true);
  });

  it("UNKNOWN when ActiveSession is an object instead of an array", () => {
    const result = detectSessionLock(
      envelope({ ActiveSession: { PlaceId: 1, JobId: "x" }, LastUpdate: 0 }),
      "PROFILESTORE",
      NOW
    );
    expect(result.status).toBe("UNKNOWN");
  });

  it("UNKNOWN when placeId/jobId are the wrong types", () => {
    const result = detectSessionLock(
      envelope({ ActiveSession: ["not-a-number", 5], LastUpdate: 0 }),
      "PROFILESTORE",
      NOW
    );
    expect(result.status).toBe("UNKNOWN");
  });

  it("UNKNOWN when a lock exists but LastUpdate is missing or invalid", () => {
    expect(
      detectSessionLock(
        envelope({ ActiveSession: [1, "job"] }),
        "PROFILESTORE",
        NOW
      ).status
    ).toBe("UNKNOWN");
    expect(
      detectSessionLock(
        envelope({ ActiveSession: [1, "job"], LastUpdate: "yesterday" }),
        "PROFILESTORE",
        NOW
      ).status
    ).toBe("UNKNOWN");
  });

  it("treats a slightly future LastUpdate (clock skew) as ACTIVE", () => {
    const nowSeconds = Math.floor(NOW.getTime() / 1000);
    const result = detectSessionLock(
      envelope({ ActiveSession: [1, "job"], LastUpdate: nowSeconds + 30 }),
      "PROFILESTORE",
      NOW
    );
    expect(result.status).toBe("ACTIVE");
  });
});
