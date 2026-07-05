import type { LibraryType } from "@prisma/client";

/**
 * Top-level fields ProfileStore/ProfileService save next to "Data".
 * Shape taken from the library sources and confirmed against the fixture in
 * envelope.test.ts. Session lock fields inside MetaData are deliberately not
 * interpreted here (see VERIFY.md item 16).
 */
const ENVELOPE_SIBLING_FIELDS = [
  "MetaData",
  "GlobalUpdates",
  "RobloxMetaData",
  "UserIds",
];

export type EnvelopeInfo = {
  detected: boolean;
  dataField: string | null;
  envelopeFields: string[];
};

export function emptyEnvelope(): EnvelopeInfo {
  return { detected: false, dataField: null, envelopeFields: [] };
}

/**
 * Detects a ProfileStore/ProfileService envelope: an object with an object
 * "Data" field plus at least one known library metadata sibling. PLAIN
 * configs never split.
 */
export function detectEnvelope(
  value: unknown,
  libraryType: LibraryType
): EnvelopeInfo {
  if (libraryType === "PLAIN") {
    return emptyEnvelope();
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return emptyEnvelope();
  }
  const record = value as Record<string, unknown>;
  const hasDataObject =
    typeof record.Data === "object" &&
    record.Data !== null &&
    !Array.isArray(record.Data);
  const knownSiblings = ENVELOPE_SIBLING_FIELDS.filter(
    (field) => field in record
  );
  if (!hasDataObject || knownSiblings.length === 0) {
    return emptyEnvelope();
  }
  return {
    detected: true,
    dataField: "Data",
    envelopeFields: Object.keys(record).filter((key) => key !== "Data"),
  };
}
