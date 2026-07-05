/**
 * Structural JSON diff. Pure functions only; no service calls.
 *
 * Known MVP limitations (documented, tested):
 * - Arrays diff index-by-index, so an insertion or removal in the middle
 *   reports changes for every later index instead of one insertion.
 * - Keys containing "." or "[" are not escaped in paths.
 */

export type DiffKind = "added" | "removed" | "changed";

export type DiffEntry = {
  path: string;
  kind: DiffKind;
  before?: unknown;
  after?: unknown;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function joinPath(parent: string, key: string): string {
  return parent === "" ? key : `${parent}.${key}`;
}

function indexPath(parent: string, index: number): string {
  return `${parent}[${index}]`;
}

function walk(
  before: unknown,
  after: unknown,
  path: string,
  entries: DiffEntry[]
): void {
  if (Object.is(before, after)) {
    return;
  }

  if (isPlainObject(before) && isPlainObject(after)) {
    for (const key of Object.keys(before)) {
      const childPath = joinPath(path, key);
      if (!(key in after)) {
        entries.push({ path: childPath, kind: "removed", before: before[key] });
      } else {
        walk(before[key], after[key], childPath, entries);
      }
    }
    for (const key of Object.keys(after)) {
      if (!(key in before)) {
        entries.push({
          path: joinPath(path, key),
          kind: "added",
          after: after[key],
        });
      }
    }
    return;
  }

  if (Array.isArray(before) && Array.isArray(after)) {
    const shared = Math.min(before.length, after.length);
    for (let index = 0; index < shared; index++) {
      walk(before[index], after[index], indexPath(path, index), entries);
    }
    for (let index = shared; index < before.length; index++) {
      entries.push({
        path: indexPath(path, index),
        kind: "removed",
        before: before[index],
      });
    }
    for (let index = shared; index < after.length; index++) {
      entries.push({
        path: indexPath(path, index),
        kind: "added",
        after: after[index],
      });
    }
    return;
  }

  // Primitive change, or a type change (object vs array vs primitive vs
  // null): reported as one changed leaf carrying both whole values.
  entries.push({ path, kind: "changed", before, after });
}

/**
 * Diffs two JSON values. Equal subtrees produce no entries. A `null` value
 * is distinct from an absent key: null -> absent is "removed" (before:
 * null), absent -> null is "added" (after: null), null -> x is "changed".
 */
export function diffJson(before: unknown, after: unknown): DiffEntry[] {
  const entries: DiffEntry[] = [];
  walk(before, after, "", entries);
  return entries;
}

/**
 * Splits entries into those under `field` (the path itself, dot children,
 * or index children) and everything else. "Data" does not match "DataStore".
 */
export function partitionDiffByField(
  entries: DiffEntry[],
  field: string
): { inField: DiffEntry[]; outside: DiffEntry[] } {
  const inField: DiffEntry[] = [];
  const outside: DiffEntry[] = [];
  for (const entry of entries) {
    const inside =
      entry.path === field ||
      entry.path.startsWith(`${field}.`) ||
      entry.path.startsWith(`${field}[`);
    (inside ? inField : outside).push(entry);
  }
  return { inField, outside };
}
