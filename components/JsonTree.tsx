type JsonTreeProps = {
  value: unknown;
  label?: string;
  depth?: number;
  defaultOpenDepth?: number;
};

function summaryText(value: object, label?: string): string {
  const prefix = label !== undefined ? `${label}: ` : "";
  if (Array.isArray(value)) {
    return `${prefix}[${value.length}]`;
  }
  return `${prefix}{${Object.keys(value).length}}`;
}

/** Read-only collapsible JSON tree. */
export function JsonTree({
  value,
  label,
  depth = 0,
  defaultOpenDepth = 2,
}: JsonTreeProps) {
  if (value === null || typeof value !== "object") {
    return (
      <div className="jsontree">
        {label !== undefined && <span className="jt-key">{label}: </span>}
        <span className="jt-val">{JSON.stringify(value)}</span>
      </div>
    );
  }

  const entries = Array.isArray(value)
    ? value.map((item, index) => [String(index), item] as const)
    : Object.entries(value);

  return (
    <div className="jsontree">
      <details open={depth < defaultOpenDepth}>
        <summary>{summaryText(value, label)}</summary>
        <div>
          {entries.length === 0 && <div className="jt-empty">(empty)</div>}
          {entries.map(([key, child]) => (
            <JsonTree
              key={key}
              value={child}
              label={key}
              depth={depth + 1}
              defaultOpenDepth={defaultOpenDepth}
            />
          ))}
        </div>
      </details>
    </div>
  );
}
