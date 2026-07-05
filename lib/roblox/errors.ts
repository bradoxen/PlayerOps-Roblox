const STATUS_CODES: Record<number, string> = {
  400: "INVALID_ARGUMENT",
  401: "UNAUTHENTICATED",
  403: "PERMISSION_DENIED",
  404: "NOT_FOUND",
  409: "ABORTED",
  429: "RESOURCE_EXHAUSTED",
  500: "INTERNAL",
  502: "UNAVAILABLE",
  503: "UNAVAILABLE",
  504: "DEADLINE_EXCEEDED",
};

export function codeForStatus(status: number): string {
  return STATUS_CODES[status] ?? "UNKNOWN";
}

export function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

export class RobloxApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;

  constructor(args: {
    status: number;
    code: string;
    message: string;
    retryable: boolean;
  }) {
    super(args.message);
    this.name = "RobloxApiError";
    this.status = args.status;
    this.code = args.code;
    this.retryable = args.retryable;
  }
}
