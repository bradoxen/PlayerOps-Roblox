import { describe, expect, it } from "vitest";
import { detectEnvelope } from "./envelope";

/**
 * Shaped like a real ProfileStore save from the test harness place:
 * template data under Data, library metadata beside it.
 */
const PROFILESTORE_FIXTURE = {
  Data: {
    coins: 350,
    level: 1,
    inventory: ["sword"],
    joinCount: 3,
  },
  MetaData: {
    ProfileCreateTime: 1751200000,
    SessionLoadCount: 3,
    ActiveSession: { PlaceId: 123456, JobId: "af8f2f6b-1d68-4b6f" },
    ForceLoadSession: null,
    LastUpdate: 1751500000,
  },
  GlobalUpdates: [0, []],
  RobloxMetaData: {},
  UserIds: [261000],
};

const PROFILESERVICE_FIXTURE = {
  Data: { coins: 100 },
  MetaData: {
    ProfileCreateTime: 1700000000,
    SessionLoadCount: 12,
    ActiveSession: null,
    MetaTags: {},
  },
  GlobalUpdates: [2, []],
};

describe("detectEnvelope", () => {
  it("detects a ProfileStore envelope and separates Data from the envelope", () => {
    const result = detectEnvelope(PROFILESTORE_FIXTURE, "PROFILESTORE");
    expect(result.detected).toBe(true);
    expect(result.dataField).toBe("Data");
    expect(result.envelopeFields).toEqual([
      "MetaData",
      "GlobalUpdates",
      "RobloxMetaData",
      "UserIds",
    ]);
  });

  it("detects a ProfileService envelope", () => {
    const result = detectEnvelope(PROFILESERVICE_FIXTURE, "PROFILESERVICE");
    expect(result.detected).toBe(true);
    expect(result.envelopeFields).toEqual(["MetaData", "GlobalUpdates"]);
  });

  it("never splits when libraryType is PLAIN, even for envelope-shaped data", () => {
    const result = detectEnvelope(PROFILESTORE_FIXTURE, "PLAIN");
    expect(result.detected).toBe(false);
    expect(result.envelopeFields).toEqual([]);
  });

  it("does not detect a plain save without library metadata", () => {
    const result = detectEnvelope(
      { coins: 100, inventory: ["sword"] },
      "PROFILESTORE"
    );
    expect(result.detected).toBe(false);
  });

  it("does not detect when Data exists without any known sibling", () => {
    const result = detectEnvelope(
      { Data: { coins: 1 }, somethingElse: true },
      "PROFILESTORE"
    );
    expect(result.detected).toBe(false);
  });

  it("handles non-object values", () => {
    expect(detectEnvelope(null, "PROFILESTORE").detected).toBe(false);
    expect(detectEnvelope("string", "PROFILESTORE").detected).toBe(false);
    expect(detectEnvelope([1, 2], "PROFILESTORE").detected).toBe(false);
    expect(detectEnvelope(42, "PROFILESTORE").detected).toBe(false);
  });

  it("does not detect when Data is not an object", () => {
    const result = detectEnvelope(
      { Data: "not-an-object", MetaData: {} },
      "PROFILESTORE"
    );
    expect(result.detected).toBe(false);
  });
});
