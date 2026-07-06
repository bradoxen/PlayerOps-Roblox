"use client";

/** camelCase / snake_case / kebab -> "Title Case" for human-readable labels. */
export function humanizeKey(key: string): string {
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim();
  if (spaced.length === 0) {
    return key;
  }
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** Compact one-line summary of a value, e.g. "1,000", "(empty)", "3 items". */
export function summarizeValue(value: unknown): string {
  if (value === null || value === undefined) {
    return "none";
  }
  if (typeof value === "boolean") {
    return value ? "Yes" : "No";
  }
  if (typeof value === "number") {
    return value.toLocaleString();
  }
  if (typeof value === "string") {
    if (value.length === 0) {
      return "(empty)";
    }
    return value.length > 40 ? `${value.slice(0, 40)}…` : value;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return "(empty)";
    }
    return `${value.length} item${value.length === 1 ? "" : "s"}`;
  }
  const count = Object.keys(value as Record<string, unknown>).length;
  return `${count} field${count === 1 ? "" : "s"}`;
}

function ObjectRows({ obj }: { obj: Record<string, unknown> }) {
  const entries = Object.entries(obj);
  if (entries.length === 0) {
    return <span className="val-none">(empty)</span>;
  }
  return (
    <div className="obj">
      {entries.map(([key, value]) => (
        <div key={key} className="obj-row">
          <span className="obj-key">{humanizeKey(key)}</span>
          <Value value={value} />
        </div>
      ))}
    </div>
  );
}

/** Renders one JSON value in a friendly, non-technical way. */
export function Value({ value }: { value: unknown }) {
  if (value === null || value === undefined) {
    return <span className="val-none">none</span>;
  }
  if (typeof value === "boolean") {
    return <span className="val-bool">{value ? "Yes" : "No"}</span>;
  }
  if (typeof value === "number") {
    return <span className="val-num">{value.toLocaleString()}</span>;
  }
  if (typeof value === "string") {
    return value.length === 0 ? (
      <span className="val-none">empty text</span>
    ) : (
      <span className="val-str">{value}</span>
    );
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return <span className="val-none">empty</span>;
    }
    const allPrimitive = value.every(
      (item) => item === null || typeof item !== "object"
    );
    if (allPrimitive) {
      return (
        <span className="chips">
          {value.map((item, index) => (
            <span key={index} className="chip">
              {item === null ? "none" : String(item)}
            </span>
          ))}
        </span>
      );
    }
    return (
      <div className="nested">
        {value.map((item, index) => (
          <div key={index} className="nested-item">
            <span className="nested-idx">Item {index + 1}</span>
            <Value value={item} />
          </div>
        ))}
      </div>
    );
  }
  return <ObjectRows obj={value as Record<string, unknown>} />;
}

/**
 * Full friendly view of a player's data object (top-level fields as rows).
 * When `onRestoreField` is given, each field shows a "Restore" button.
 */
export function PlayerDataView({
  data,
  onRestoreField,
  disabled,
}: {
  data: unknown;
  onRestoreField?: (field: string) => void;
  disabled?: boolean;
}) {
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    return (
      <div className="stat-list">
        <div className="stat-row">
          <div className="stat-key">Value</div>
          <div className="stat-val">
            <Value value={data} />
          </div>
        </div>
      </div>
    );
  }
  const entries = Object.entries(data as Record<string, unknown>);
  if (entries.length === 0) {
    return <p className="empty">This save has no data fields.</p>;
  }
  return (
    <div className="stat-list">
      {entries.map(([key, value]) => (
        <div key={key} className="stat-row">
          <div className="stat-key">{humanizeKey(key)}</div>
          <div className="stat-val">
            <Value value={value} />
          </div>
          {onRestoreField && (
            <div className="stat-action">
              <button
                className="btn btn-ghost btn-sm"
                type="button"
                disabled={disabled}
                onClick={() => onRestoreField(key)}
              >
                ⟲ Restore
              </button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function isEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Side-by-side compare of a historical version against current, with a
 * per-field restore button on every field that differs.
 */
export function PlayerDataCompare({
  currentData,
  versionData,
  onRestoreField,
  busyField,
  disabled,
}: {
  currentData: unknown;
  versionData: unknown;
  onRestoreField: (field: string) => void;
  busyField: string | null;
  disabled: boolean;
}) {
  const cur =
    currentData && typeof currentData === "object" && !Array.isArray(currentData)
      ? (currentData as Record<string, unknown>)
      : {};
  const ver =
    versionData && typeof versionData === "object" && !Array.isArray(versionData)
      ? (versionData as Record<string, unknown>)
      : {};
  const keys = [...new Set([...Object.keys(ver), ...Object.keys(cur)])];

  return (
    <div>
      {keys.map((key) => {
        const changed = !isEqual(cur[key], ver[key]);
        return (
          <div key={key} className={`cmp-row${changed ? " changed" : ""}`}>
            <div className="cmp-head">
              <span className="cmp-key">
                {humanizeKey(key)}
                {changed && <span className="badge badge-amber">changed</span>}
              </span>
              {changed && (
                <button
                  className="btn btn-danger btn-sm"
                  type="button"
                  disabled={disabled || busyField !== null}
                  onClick={() => onRestoreField(key)}
                >
                  {busyField === key ? "..." : `Restore ${humanizeKey(key)}`}
                </button>
              )}
            </div>
            <div className="cmp-cols">
              <div className="cmp-col old">
                <span className="cmp-label">This version</span>
                <Value value={ver[key]} />
              </div>
              <div className="cmp-col">
                <span className="cmp-label">Current</span>
                <Value value={cur[key]} />
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
