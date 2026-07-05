import { describe, expect, it } from "vitest";
import { diffJson, partitionDiffByField } from "./diff";
import profilestoreOld from "../../tests/fixtures/diff/profilestore-old.json";
import profilestoreCurrent from "../../tests/fixtures/diff/profilestore-current.json";
import profilestoreGolden from "../../tests/fixtures/diff/profilestore-diff.golden.json";

describe("diffJson basics", () => {
  it("returns no entries for deeply equal values", () => {
    const value = { a: 1, b: { c: [1, 2, { d: null }] } };
    expect(diffJson(value, structuredClone(value))).toEqual([]);
  });

  it("reports a changed leaf with its dotted path", () => {
    expect(
      diffJson({ Data: { coins: 5000 } }, { Data: { coins: 0 } })
    ).toEqual([{ path: "Data.coins", kind: "changed", before: 5000, after: 0 }]);
  });

  it("reports added and removed keys with subtree values", () => {
    const entries = diffJson(
      { keep: 1, gone: { nested: true } },
      { keep: 1, fresh: [1, 2] }
    );
    expect(entries).toEqual([
      { path: "gone", kind: "removed", before: { nested: true } },
      { path: "fresh", kind: "added", after: [1, 2] },
    ]);
  });

  it("diffs a root-level primitive change with an empty path", () => {
    expect(diffJson(1, 2)).toEqual([
      { path: "", kind: "changed", before: 1, after: 2 },
    ]);
  });
});

describe("null vs absent distinction", () => {
  it("null -> absent is removed with before null", () => {
    expect(diffJson({ a: null }, {})).toEqual([
      { path: "a", kind: "removed", before: null },
    ]);
  });

  it("absent -> null is added with after null", () => {
    expect(diffJson({}, { a: null })).toEqual([
      { path: "a", kind: "added", after: null },
    ]);
  });

  it("null -> value is changed, not added", () => {
    expect(diffJson({ a: null }, { a: 5 })).toEqual([
      { path: "a", kind: "changed", before: null, after: 5 },
    ]);
  });

  it("null equals null", () => {
    expect(diffJson({ a: null }, { a: null })).toEqual([]);
  });
});

describe("type changes", () => {
  it("number -> string is one changed leaf", () => {
    expect(diffJson({ v: 5 }, { v: "5" })).toEqual([
      { path: "v", kind: "changed", before: 5, after: "5" },
    ]);
  });

  it("object -> array is one changed node carrying both values", () => {
    expect(diffJson({ v: { a: 1 } }, { v: [1] })).toEqual([
      { path: "v", kind: "changed", before: { a: 1 }, after: [1] },
    ]);
  });

  it("object -> null is one changed node", () => {
    expect(diffJson({ v: { a: 1 } }, { v: null })).toEqual([
      { path: "v", kind: "changed", before: { a: 1 }, after: null },
    ]);
  });
});

describe("arrays (index-based)", () => {
  it("diffs changed elements by index", () => {
    expect(diffJson({ inv: ["sword", "bow"] }, { inv: ["sword", "axe"] })).toEqual(
      [{ path: "inv[1]", kind: "changed", before: "bow", after: "axe" }]
    );
  });

  it("reports appended elements as added", () => {
    expect(diffJson({ inv: ["a"] }, { inv: ["a", "b"] })).toEqual([
      { path: "inv[1]", kind: "added", after: "b" },
    ]);
  });

  it("reports truncated elements as removed", () => {
    expect(diffJson({ inv: ["a", "b", "c"] }, { inv: ["a"] })).toEqual([
      { path: "inv[1]", kind: "removed", before: "b" },
      { path: "inv[2]", kind: "removed", before: "c" },
    ]);
  });

  it("recurses into objects inside arrays", () => {
    expect(
      diffJson({ pets: [{ name: "Rex", lvl: 1 }] }, { pets: [{ name: "Rex", lvl: 2 }] })
    ).toEqual([{ path: "pets[0].lvl", kind: "changed", before: 1, after: 2 }]);
  });

  it("documents the middle-insertion limitation: later indexes all change", () => {
    expect(diffJson({ inv: ["a", "b"] }, { inv: ["x", "a", "b"] })).toEqual([
      { path: "inv[0]", kind: "changed", before: "a", after: "x" },
      { path: "inv[1]", kind: "changed", before: "b", after: "a" },
      { path: "inv[2]", kind: "added", after: "b" },
    ]);
  });

  it("diffs a root-level array", () => {
    expect(diffJson([1], [1, 2])).toEqual([
      { path: "[1]", kind: "added", after: 2 },
    ]);
  });
});

describe("partitionDiffByField", () => {
  it("splits Data paths from envelope paths without matching prefixes like DataStore", () => {
    const entries = diffJson(
      { Data: { coins: 1 }, DataStore: "x", MetaData: { n: 1 } },
      { Data: { coins: 2 }, DataStore: "y", MetaData: { n: 2 } }
    );
    const { inField, outside } = partitionDiffByField(entries, "Data");
    expect(inField).toEqual([
      { path: "Data.coins", kind: "changed", before: 1, after: 2 },
    ]);
    expect(outside.map((entry) => entry.path)).toEqual([
      "DataStore",
      "MetaData.n",
    ]);
  });

  it("includes a change of the field itself and indexed children", () => {
    const entries = [
      { path: "Data", kind: "changed" as const, before: 1, after: 2 },
      { path: "Data[0]", kind: "added" as const, after: 1 },
      { path: "Meta", kind: "added" as const, after: 1 },
    ];
    const { inField, outside } = partitionDiffByField(entries, "Data");
    expect(inField.map((entry) => entry.path)).toEqual(["Data", "Data[0]"]);
    expect(outside.map((entry) => entry.path)).toEqual(["Meta"]);
  });
});

describe("golden file: real ProfileStore envelope", () => {
  it("matches the golden diff for old version -> corrupted current", () => {
    const entries = diffJson(profilestoreOld, profilestoreCurrent);
    expect(entries).toEqual(profilestoreGolden);
  });

  it("partitions the golden diff into Data vs envelope sections", () => {
    const entries = diffJson(profilestoreOld, profilestoreCurrent);
    const { inField, outside } = partitionDiffByField(entries, "Data");
    expect(inField).toHaveLength(6);
    expect(outside.map((entry) => entry.path)).toEqual([
      "MetaData.SessionLoadCount",
      "MetaData.ActiveSession",
      "MetaData.LastUpdate",
    ]);
  });
});
