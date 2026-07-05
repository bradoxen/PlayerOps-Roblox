// Wire types describe raw API responses; fields are optional because shapes
// are normalized defensively in the client. TODO(VERIFY) marks shapes not yet
// confirmed against real Open Cloud v2 responses.

export type WireDataStore = {
  path?: string;
  id?: string;
  createTime?: string;
};

export type WireListDataStoresResponse = {
  dataStores?: WireDataStore[];
  nextPageToken?: string;
};

export type WireEntry = {
  path?: string;
  id?: string;
  value?: unknown;
  etag?: string;
  state?: string;
  createTime?: string;
  revisionId?: string;
  revisionCreateTime?: string;
  users?: string[];
  attributes?: Record<string, unknown>;
};

// TODO(VERIFY): list responses assumed to use the "dataStoreEntries" field
// for both ListDataStoreEntries and ListDataStoreEntryRevisions.
export type WireListEntriesResponse = {
  dataStoreEntries?: WireEntry[];
  nextPageToken?: string;
};

export type WireUsernameLookupResponse = {
  data?: Array<{
    id?: number;
    name?: string;
    displayName?: string;
    requestedUsername?: string;
  }>;
};

// Normalized types exposed to lib/services.

export type DataStoreSummary = { name: string };

export type ListDataStoresResult = {
  dataStores: DataStoreSummary[];
  nextPageToken: string | null;
};

export type EntrySummary = { key: string };

export type ListEntriesResult = {
  entries: EntrySummary[];
  nextPageToken: string | null;
};

export type EntryRecord = {
  key: string;
  value: unknown;
  versionId: string | null;
  versionCreateTime: string | null;
  createTime: string | null;
  state: string | null;
  etag: string | null;
  users: string[];
  attributes: Record<string, unknown> | null;
};

export type EntryVersionSummary = {
  versionId: string;
  createTime: string | null;
  state: string | null;
};

export type ListEntryVersionsResult = {
  versions: EntryVersionSummary[];
  nextPageToken: string | null;
};

export type ResolvedUser = {
  userId: string;
  username: string;
  displayName: string;
};
