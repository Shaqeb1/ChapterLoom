export type AppErrorCode =
  | "BAD_REQUEST"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "CONTEXT_STALE"
  | "CONTEXT_BUDGET_EXCEEDED"
  | "REVISION_CONFLICT"
  | "IDEMPOTENCY_CONFLICT"
  | "REORDER_CONFLICT"
  | "PAYLOAD_TOO_LARGE"
  | "CROSS_PROJECT_REFERENCE"
  | "INVALID_PARENT"
  | "INVALID_MOVE_POSITION"
  | "DUPLICATE_MOVE_TARGET"
  | "INVALID_CHRONOLOGY"
  | "CHRONOLOGY_CONFLICT"
  | "CANON_INTERVAL_CONFLICT"
  | "CANON_HEAD_CONFLICT"
  | "DEPENDENCY_CYCLE"
  | "DEPENDENCY_UNRESOLVED"
  | "SOURCE_REVISION_STALE"
  | "INVALID_EVIDENCE"
  | "WORLD_TIME_REQUIRED"
  | "POV_REQUIRED"
  | "INVALID_ANCHOR"
  | "CORRUPT_ARCHIVE"
  | "INCOMPATIBLE_SCHEMA"
  | "PROVIDER_UNAVAILABLE"
  | "MODEL_UNAVAILABLE"
  | "CAPABILITY_UNSUPPORTED"
  | "AUTH_REQUIRED"
  | "PROVIDER_FAILED"
  | "INVALID_OUTPUT"
  | "TIMED_OUT"
  | "CANCELLED"
  | "SERVICE_UNAVAILABLE"
  | "INTERNAL_ERROR";

export class AppServiceError extends Error {
  readonly code: AppErrorCode;
  readonly status: number;
  readonly details?: Record<string, unknown>;
  readonly retryable: boolean;

  constructor(options: {
    code: AppErrorCode;
    status: number;
    message: string;
    details?: Record<string, unknown>;
    retryable?: boolean;
    cause?: unknown;
  }) {
    super(options.message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "AppServiceError";
    this.code = options.code;
    this.status = options.status;
    this.details = options.details;
    this.retryable = options.retryable ?? false;
  }
}

export function isAppServiceError(error: unknown): error is AppServiceError {
  return error instanceof AppServiceError;
}

export function badRequest(message: string, details?: Record<string, unknown>): AppServiceError {
  return new AppServiceError({ code: "BAD_REQUEST", status: 400, message, details });
}

export function unauthorized(message = "Local session authentication is required."): AppServiceError {
  return new AppServiceError({ code: "UNAUTHORIZED", status: 401, message });
}

export function forbidden(message = "Request rejected by local access policy."): AppServiceError {
  return new AppServiceError({ code: "FORBIDDEN", status: 403, message });
}

export function notFound(message: string, details?: Record<string, unknown>): AppServiceError {
  return new AppServiceError({ code: "NOT_FOUND", status: 404, message, details });
}

export function contextStale(expectedContextEpoch: number, currentContextEpoch: number): AppServiceError {
  return new AppServiceError({
    code: "CONTEXT_STALE",
    status: 409,
    message: "The project hierarchy changed since your last read. Reload and retry.",
    details: { expectedContextEpoch, currentContextEpoch },
    retryable: true,
  });
}

export function reorderConflict(conflicts: Array<Record<string, unknown>>): AppServiceError {
  return new AppServiceError({
    code: "REORDER_CONFLICT",
    status: 409,
    message: "The requested order would invalidate temporal reveal or passage coverage bounds.",
    details: { conflicts },
  });
}

export function payloadTooLarge(maxBytes: number): AppServiceError {
  return new AppServiceError({
    code: "PAYLOAD_TOO_LARGE",
    status: 413,
    message: `Request body exceeds the ${maxBytes}-byte limit.`,
    details: { maxBytes },
  });
}

export function crossProjectReference(message = "Cross-project reference is not allowed."): AppServiceError {
  return new AppServiceError({ code: "CROSS_PROJECT_REFERENCE", status: 422, message });
}

export function revisionConflict(details: {
  currentRevisionId: string;
  currentRevision?: unknown;
}): AppServiceError {
  return new AppServiceError({
    code: "REVISION_CONFLICT",
    status: 409,
    message: "This scene has changed since your last save.",
    details,
  });
}

export function idempotencyConflict(
  message = "This mutation ID was already used with a different request payload.",
): AppServiceError {
  return new AppServiceError({
    code: "IDEMPOTENCY_CONFLICT",
    status: 409,
    message,
  });
}

export function stateConflict(message: string, details?: Record<string, unknown>): AppServiceError {
  return new AppServiceError({
    code: "CONFLICT",
    status: 409,
    message,
    details,
  });
}

export function invalidChronology(message: string, details?: Record<string, unknown>): AppServiceError {
  return new AppServiceError({
    code: "INVALID_CHRONOLOGY",
    status: 422,
    message,
    details,
  });
}

export function chronologyConflict(message: string, details?: Record<string, unknown>): AppServiceError {
  return new AppServiceError({
    code: "CHRONOLOGY_CONFLICT",
    status: 409,
    message,
    details,
  });
}

export function corruptArchive(message: string, details?: Record<string, unknown>): AppServiceError {
  return new AppServiceError({
    code: "CORRUPT_ARCHIVE",
    status: 400,
    message,
    details,
  });
}

export function incompatibleSchema(message: string, details?: Record<string, unknown>): AppServiceError {
  return new AppServiceError({
    code: "INCOMPATIBLE_SCHEMA",
    status: 422,
    message,
    details,
  });
}
