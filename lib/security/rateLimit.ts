import { HttpError } from "@/lib/security/errors";

/**
 * Fixed-window in-memory rate limiter. Deliberately per-process: the MVP
 * deploys as a single small instance (see DEPLOY.md). Scaling out requires
 * moving these buckets to shared storage.
 */

type Bucket = { count: number; resetAt: number };

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 10_000;

export class RateLimitError extends HttpError {
  constructor(public readonly retryAfterSeconds: number) {
    super(
      429,
      `Too many attempts. Try again in ${retryAfterSeconds} seconds.`,
      "RATE_LIMITED"
    );
    this.name = "RateLimitError";
  }
}

function sweep(now: number): void {
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) {
      buckets.delete(key);
    }
  }
}

export function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number,
  now: number = Date.now()
): { allowed: boolean; retryAfterSeconds: number } {
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    if (buckets.size >= MAX_BUCKETS) {
      sweep(now);
    }
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSeconds: 0 };
  }
  if (bucket.count < limit) {
    bucket.count += 1;
    return { allowed: true, retryAfterSeconds: 0 };
  }
  return {
    allowed: false,
    retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
  };
}

export function enforceRateLimit(
  key: string,
  limit: number,
  windowMs: number
): void {
  const result = checkRateLimit(key, limit, windowMs);
  if (!result.allowed) {
    throw new RateLimitError(result.retryAfterSeconds);
  }
}

/** First hop of x-forwarded-for (set by the platform's proxy). */
export function clientIpOf(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0].trim();
  }
  return "unknown";
}

/** Test helper: clears all buckets. */
export function resetRateLimits(): void {
  buckets.clear();
}
