import { createHash, randomBytes, randomUUID } from "node:crypto";
import { forbidden, unauthorized, stateConflict } from "../domain/errors.ts";
import { assertAllowedHostHeader } from "./local-request.ts";

interface Grant {
  id: string;
  projectId: string;
  readerSafe: boolean;
  submit: boolean;
  expiresAt: number;
}

const key = Symbol.for("novel-studio.mcp-grants");
const global = globalThis as Record<symbol, Map<string, Grant> | undefined>;
const grants = global[key] ??= new Map();
const hash = (token: string) => createHash("sha256").update(token).digest("hex");

function prune() {
  for (const [digest, grant] of grants) if (grant.expiresAt <= Date.now()) grants.delete(digest);
}

export function issueMcpGrant(projectId: string, readerSafe: boolean, submit: boolean) {
  prune();
  if (grants.size >= 100) throw stateConflict("Revoke an existing MCP grant before creating another.");
  const token = randomBytes(32).toString("base64url");
  const grant = { id: randomUUID(), projectId, readerSafe, submit, expiresAt: Date.now() + 60 * 60_000 };
  grants.set(hash(token), grant);
  return { token, ...grant };
}

export function listMcpGrants(projectId: string) {
  prune();
  return [...grants.values()].filter(grant => grant.projectId === projectId);
}

export function revokeMcpGrant(projectId: string, id: string) {
  for (const [digest, grant] of grants) if (grant.projectId === projectId && grant.id === id) grants.delete(digest);
}

export function requireMcpGrant(headers: Headers): Grant {
  assertAllowedHostHeader(headers);
  if (headers.has("origin")) throw forbidden("MCP requests require a local machine client.");
  const token = /^Bearer ([\w-]{43})$/.exec(headers.get("authorization") ?? "")?.[1];
  if (!token) throw unauthorized("An MCP credential is required.");
  const digest = hash(token);
  const grant = grants.get(digest);
  if (!grant || grant.expiresAt <= Date.now()) {
    grants.delete(digest);
    throw unauthorized("The MCP credential is invalid or expired.");
  }
  return grant;
}
