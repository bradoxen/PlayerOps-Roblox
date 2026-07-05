type LogLevel = "debug" | "info" | "warn" | "error";

const SENSITIVE_FIELD_PATTERN = /^(api[-_]?key|x[-_]?api[-_]?key|authorization)$/i;

/**
 * Matches Open Cloud style API keys: long unbroken base64/url-safe runs.
 * Intentionally aggressive; over-redaction is acceptable, leaks are not.
 */
const API_KEY_VALUE_PATTERN = /[A-Za-z0-9+/_-]{40,}={0,2}/g;

function redactString(value: string): string {
  return value.replace(API_KEY_VALUE_PATTERN, "[REDACTED]");
}

function sanitize(value: unknown, seen: WeakSet<object>): unknown {
  if (typeof value === "string") {
    return redactString(value);
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (seen.has(value)) {
    return "[CIRCULAR]";
  }
  seen.add(value);
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactString(value.message),
      stack: value.stack ? redactString(value.stack) : undefined,
    };
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitize(item, seen));
  }
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    result[key] = SENSITIVE_FIELD_PATTERN.test(key)
      ? "[REDACTED]"
      : sanitize(entry, seen);
  }
  return result;
}

/**
 * Applies the same redaction the logger uses to an arbitrary value.
 * Used by lib/audit so persisted details can never contain key material.
 */
export function redactForLog(value: unknown): unknown {
  return sanitize(value, new WeakSet());
}

function write(level: LogLevel, message: string, context?: unknown): void {
  const entry: Record<string, unknown> = {
    level,
    time: new Date().toISOString(),
    message: redactString(message),
  };
  if (context !== undefined) {
    entry.context = sanitize(context, new WeakSet());
  }
  const line = JSON.stringify(entry);
  if (level === "error") {
    console.error(line);
  } else if (level === "warn") {
    console.warn(line);
  } else {
    console.log(line);
  }
}

export const logger = {
  debug: (message: string, context?: unknown) => write("debug", message, context),
  info: (message: string, context?: unknown) => write("info", message, context),
  warn: (message: string, context?: unknown) => write("warn", message, context),
  error: (message: string, context?: unknown) => write("error", message, context),
};
