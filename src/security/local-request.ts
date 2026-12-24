import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import {
  AppServiceError,
  badRequest,
  forbidden,
  isAppServiceError,
  payloadTooLarge,
  unauthorized,
} from "../domain/errors.ts";

export const SESSION_COOKIE_NAME = "ns_session";
const MAX_JSON_BODY_BYTES = 64 * 1024;
const LAUNCH_TOKEN_TTL_MS = 5 * 60 * 1000;
const MAX_PENDING_LAUNCH_TOKENS = 500;

interface SessionRuntimeState {
  secret: Buffer;
  launchTokens: Map<string, number>;
}

const SESSION_STATE_KEY = Symbol.for("novel-studio.security.session-state");

function getSessionState(): SessionRuntimeState {
  const g = globalThis as Record<symbol, SessionRuntimeState | undefined>;
  if (!g[SESSION_STATE_KEY]) {
    g[SESSION_STATE_KEY] = {
      secret: randomBytes(32),
      launchTokens: new Map(),
    };
  }
  return g[SESSION_STATE_KEY]!;
}

export function resolveExpectedPort(): string {
  const explicitPort = process.env.NOVEL_STUDIO_PORT?.trim() || process.env.PORT?.trim();
  if (explicitPort && /^\d+$/.test(explicitPort)) {
    return explicitPort;
  }

  for (let i = 0; i < process.argv.length; i++) {
    const arg = process.argv[i];
    if (arg === "-p" || arg === "--port") {
      const next = process.argv[i + 1];
      if (next && /^\d+$/.test(next)) return next;
    } else if (arg.startsWith("--port=")) {
      const val = arg.slice("--port=".length);
      if (/^\d+$/.test(val)) return val;
    }
  }

  return "3000";
}

export function getAllowedLocalHost(): string {
  return `127.0.0.1:${resolveExpectedPort()}`;
}

export function getAllowedLocalOrigin(): string {
  return `http://${getAllowedLocalHost()}`;
}

export function assertAllowedHostHeader(headers: Pick<Headers, "get">): void {
  const expectedHost = getAllowedLocalHost();
  const expectedPort = resolveExpectedPort();

  if (headers.get("forwarded")) {
    throw forbidden("Forwarded headers are rejected.");
  }
  const forwardedHost = headers.get("x-forwarded-host")?.trim();
  if (forwardedHost && forwardedHost !== expectedHost) {
    throw forbidden("Unexpected forwarded host header rejected.");
  }
  const forwardedPort = headers.get("x-forwarded-port")?.trim();
  if (forwardedPort && forwardedPort !== expectedPort) {
    throw forbidden("Unexpected forwarded port header rejected.");
  }
  const host = headers.get("host")?.trim();
  if (!host || host !== expectedHost) {
    throw forbidden("Host header is not an authorized loopback origin.");
  }
}

function assertAllowedOriginHeader(headers: Pick<Headers, "get">): void {
  const origin = headers.get("origin")?.trim();
  if (!origin || origin !== getAllowedLocalOrigin()) {
    throw forbidden("Origin header is not an authorized loopback origin.");
  }
  const secFetchSite = headers.get("sec-fetch-site")?.trim();
  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    throw forbidden("Cross-site fetch metadata rejected.");
  }
}

function hmacHex(secret: Buffer, value: string): string {
  return createHmac("sha256", secret).update(value, "utf8").digest("hex");
}

function safeEqualStrings(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, "utf8");
  const bBuf = Buffer.from(b, "utf8");
  if (aBuf.length !== bBuf.length) return false;
  return timingSafeEqual(aBuf, bBuf);
}

function signSessionId(secret: Buffer, sessionId: string): string {
  return `${sessionId}.${hmacHex(secret, `sess:${sessionId}`)}`;
}

function verifySignedSessionToken(secret: Buffer, token: string): string | null {
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const sessionId = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(sessionId) || !/^[0-9a-f]{64}$/.test(sig)) {
    return null;
  }
  const expected = hmacHex(secret, `sess:${sessionId}`);
  return safeEqualStrings(sig, expected) ? sessionId : null;
}

export function computeCsrfToken(sessionId: string): string {
  const { secret } = getSessionState();
  return hmacHex(secret, `csrf:${sessionId}`);
}

function parseCookieHeader(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    if (key === name) {
      return part.slice(eq + 1).trim();
    }
  }
  return null;
}

export function issueLaunchToken(): string {
  const state = getSessionState();
  const now = Date.now();
  for (const [token, expiresAt] of state.launchTokens.entries()) {
    if (expiresAt <= now) {
      state.launchTokens.delete(token);
    }
  }
  while (state.launchTokens.size >= MAX_PENDING_LAUNCH_TOKENS) {
    const oldest = state.launchTokens.keys().next().value;
    if (!oldest) break;
    state.launchTokens.delete(oldest);
  }
  const token = randomBytes(32).toString("base64url");
  state.launchTokens.set(token, now + LAUNCH_TOKEN_TTL_MS);
  return token;
}

function consumeLaunchToken(token: string): boolean {
  const state = getSessionState();
  const expiresAt = state.launchTokens.get(token);
  if (expiresAt === undefined) return false;
  state.launchTokens.delete(token);
  return expiresAt > Date.now();
}

export function establishLocalSession(request: NextRequest, launchToken?: string): {
  sessionId: string;
  cookieValue: string;
  csrfToken: string;
} {
  assertAllowedHostHeader(request.headers);
  assertAllowedOriginHeader(request.headers);

  const state = getSessionState();
  const existingRaw =
    request.cookies.get(SESSION_COOKIE_NAME)?.value ??
    parseCookieHeader(request.headers.get("cookie"), SESSION_COOKIE_NAME);
  const existingSessionId = existingRaw ? verifySignedSessionToken(state.secret, existingRaw) : null;

  if (typeof launchToken === "string" && launchToken.length > 0) {
    if (!consumeLaunchToken(launchToken)) {
      if (!existingSessionId) {
        throw unauthorized("Launch token is invalid or expired.");
      }
    }
  } else if (!existingSessionId) {
    throw unauthorized("A valid launch token or active local session is required.");
  }

  const sessionId = existingSessionId ?? randomBytes(24).toString("base64url");
  return {
    sessionId,
    cookieValue: signSessionId(state.secret, sessionId),
    csrfToken: computeCsrfToken(sessionId),
  };
}

function extractVerifiedSession(request: NextRequest): string {
  const state = getSessionState();
  const raw =
    request.cookies.get(SESSION_COOKIE_NAME)?.value ??
    parseCookieHeader(request.headers.get("cookie"), SESSION_COOKIE_NAME);
  if (!raw) {
    throw unauthorized("Local session cookie is required.");
  }
  const sessionId = verifySignedSessionToken(state.secret, raw);
  if (!sessionId) {
    throw unauthorized("Local session cookie is invalid.");
  }
  return sessionId;
}

export function verifyLocalReadRequest(request: NextRequest): { sessionId: string } {
  assertAllowedHostHeader(request.headers);
  const sessionId = extractVerifiedSession(request);
  return { sessionId };
}

function assertLocalCsrf(request: NextRequest, sessionId: string): void {
  const providedCsrf = request.headers.get("x-csrf-token")?.trim();
  if (!providedCsrf) {
    throw forbidden("Missing CSRF token.");
  }
  const expectedCsrf = computeCsrfToken(sessionId);
  if (!safeEqualStrings(providedCsrf, expectedCsrf)) {
    throw forbidden("Invalid CSRF token.");
  }
}

export function verifyLocalAuthorReadRequest(request: NextRequest): void {
  const { sessionId } = verifyLocalReadRequest(request);
  if (request.headers.has("origin")) assertAllowedOriginHeader(request.headers);
  assertLocalCsrf(request, sessionId);
}

export function verifyLocalMutationRequest(request: NextRequest): { sessionId: string } {
  assertAllowedHostHeader(request.headers);
  assertAllowedOriginHeader(request.headers);
  const sessionId = extractVerifiedSession(request);
  assertLocalCsrf(request, sessionId);
  return { sessionId };
}

export async function readBoundedJsonObject(
  request: NextRequest,
  maxBytes = MAX_JSON_BODY_BYTES,
): Promise<Record<string, unknown>> {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const parsedLength = Number(contentLength);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      throw payloadTooLarge(maxBytes);
    }
  }

  const rawText = await request.text();
  if (Buffer.byteLength(rawText, "utf8") > maxBytes) {
    throw payloadTooLarge(maxBytes);
  }
  if (rawText.trim().length === 0) {
    throw badRequest("Request body cannot be empty.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw badRequest("Request body is not valid JSON.");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw badRequest("Request body must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

export async function readBoundedArchiveBuffer(
  request: NextRequest,
  maxBytes = 50 * 1024 * 1024,
): Promise<Buffer> {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const parsedLength = Number(contentLength);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      throw payloadTooLarge(maxBytes);
    }
  }

  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  if (contentType.includes("multipart/form-data")) {
    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      throw badRequest("Malformed multipart upload.");
    }
    const entry = formData.get("archive");
    if (!entry || typeof entry === "string") {
      throw badRequest('Multipart form field "archive" must contain a backup archive file.');
    }
    if (entry.size > maxBytes) {
      throw payloadTooLarge(maxBytes);
    }
    const buf = Buffer.from(await entry.arrayBuffer());
    if (buf.length === 0) {
      throw badRequest("Uploaded backup archive cannot be empty.");
    }
    if (buf.length > maxBytes) {
      throw payloadTooLarge(maxBytes);
    }
    return buf;
  }

  const buf = Buffer.from(await request.arrayBuffer());
  if (buf.length === 0) {
    throw badRequest("Uploaded backup archive cannot be empty.");
  }
  if (buf.length > maxBytes) {
    throw payloadTooLarge(maxBytes);
  }
  return buf;
}

export async function readOptionalBoundedJsonObject(
  request: NextRequest,
  maxBytes = MAX_JSON_BODY_BYTES,
): Promise<Record<string, unknown>> {
  const rawText = await request.text();
  if (Buffer.byteLength(rawText, "utf8") > maxBytes) {
    throw payloadTooLarge(maxBytes);
  }
  if (rawText.trim().length === 0) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw badRequest("Request body is not valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw badRequest("Request body must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

export function jsonSuccess(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
    },
  });
}

export function jsonError(error: unknown): NextResponse {
  const requestId = randomUUID();
  if (isAppServiceError(error)) {
    return NextResponse.json(
      {
        error: {
          code: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
          retryable: error.retryable,
        },
        requestId,
      },
      {
        status: error.status,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }

  const unexpected = new AppServiceError({
    code: "INTERNAL_ERROR",
    status: 500,
    message: "An unexpected local service error occurred.",
    retryable: false,
  });

  console.error(`[novel-studio] requestId=${requestId}`, error instanceof Error ? error.message : error);

  return NextResponse.json(
    {
      error: {
        code: unexpected.code,
        message: unexpected.message,
        retryable: unexpected.retryable,
      },
      requestId,
    },
    {
      status: 500,
      headers: { "Cache-Control": "no-store" },
    },
  );
}
