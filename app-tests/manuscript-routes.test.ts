import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as createBookRoute } from "../src/app/api/v1/books/route.ts";
import { POST as canonCommitRoute } from "../src/app/api/v1/canon/commits/route.ts";
import { GET as canonCatalogRoute } from "../src/app/api/v1/canon/route.ts";
import { POST as createChapterRoute } from "../src/app/api/v1/chapters/route.ts";
import { GET as exportProjectRoute } from "../src/app/api/v1/projects/[projectId]/export/route.ts";
import { POST as reorderProjectRoute } from "../src/app/api/v1/projects/[projectId]/reorder/route.ts";
import { POST as searchManuscriptRoute } from "../src/app/api/v1/projects/[projectId]/search/route.ts";
import { GET as getProjectTreeRoute } from "../src/app/api/v1/projects/[projectId]/tree/route.ts";
import { GET as listProjectsRoute, POST as createProjectRoute } from "../src/app/api/v1/projects/route.ts";
import { GET as listBackupsRoute, POST as createBackupRoute } from "../src/app/api/v1/backups/route.ts";
import { GET as downloadBackupRoute } from "../src/app/api/v1/backups/[backupId]/download/route.ts";
import { POST as commitRestoreRoute } from "../src/app/api/v1/restore/commit/route.ts";
import { POST as validateRestoreRoute } from "../src/app/api/v1/restore/validate/route.ts";
import { GET as listEntitiesRoute, POST as createEntityRoute } from "../src/app/api/v1/entities/route.ts";
import { DELETE as deleteEntityRoute, PATCH as updateEntityRoute } from "../src/app/api/v1/entities/[entityId]/route.ts";
import { GET as getSceneRoute } from "../src/app/api/v1/scenes/[sceneId]/route.ts";
import { GET as getSceneStateRoute } from "../src/app/api/v1/scenes/[sceneId]/state/route.ts";
import { GET as getAuthorInspectionRoute } from "../src/app/api/v1/scenes/[sceneId]/author-inspection/route.ts";
import { POST as archiveSceneRoute } from "../src/app/api/v1/scenes/[sceneId]/archive/route.ts";
import { PUT as saveSceneDocumentRoute } from "../src/app/api/v1/scenes/[sceneId]/document/route.ts";
import { POST as attachSceneEntityRoute } from "../src/app/api/v1/scenes/[sceneId]/entities/route.ts";
import { DELETE as detachSceneEntityRoute } from "../src/app/api/v1/scenes/[sceneId]/entities/[entityId]/route.ts";
import { POST as restoreSceneRevisionRoute } from "../src/app/api/v1/scenes/[sceneId]/restore-revision/route.ts";
import { GET as listSceneRevisionsRoute } from "../src/app/api/v1/scenes/[sceneId]/revisions/route.ts";
import { POST as unarchiveSceneRoute } from "../src/app/api/v1/scenes/[sceneId]/unarchive/route.ts";
import { PATCH as updateSceneMetadataRoute } from "../src/app/api/v1/scenes/[sceneId]/metadata/route.ts";
import { POST as createSceneRoute } from "../src/app/api/v1/scenes/route.ts";
import { GET as listWorldTimePointsRoute, POST as createWorldTimePointRoute } from "../src/app/api/v1/world-time-points/route.ts";
import { DELETE as deleteWorldTimePointRoute, PATCH as updateWorldTimePointRoute } from "../src/app/api/v1/world-time-points/[pointId]/route.ts";
import { POST as sessionHandshakeRoute } from "../src/app/api/v1/session/route.ts";
import { initializeDatabase } from "../src/db/migrations.ts";
import { closeRuntimeDatabase, getRuntimeDatabase } from "../src/db/runtime.ts";
import { MANUSCRIPT_SEARCH_RESULT_LIMIT } from "../src/domain/manuscript-search.ts";
import { issueLaunchToken } from "../src/security/local-request.ts";
import { createContextCompilerService } from "../src/services/context-compiler-service.ts";
import { createGenerationService } from "../src/services/generation-service.ts";
import { createManuscriptService } from "../src/services/manuscript-service.ts";

const migrationsDir = fileURLToPath(new URL("../migrations/", import.meta.url));
const BASE_URL = "http://127.0.0.1:3000";

function makeRequest(
  path: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {},
) {
  return new NextRequest(`${BASE_URL}${path}`, {
    method: options.method ?? "GET",
    headers: {
      host: "127.0.0.1:3000",
      ...options.headers,
    },
    body: options.body,
  });
}

describe("manuscript HTTP routes and local security validation", () => {
  let dataDir: string;
  let originalDataDir: string | undefined;
  let originalPort: string | undefined;
  let sessionCookie: string;
  let csrfToken: string;

  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "novel-studio-p12-routes-"));
    originalDataDir = process.env.NOVEL_STUDIO_DATA_DIR;
    originalPort = process.env.PORT;
    process.env.NOVEL_STUDIO_DATA_DIR = dataDir;
    process.env.PORT = "3000";
    await initializeDatabase(dataDir, migrationsDir);

    const launchToken = issueLaunchToken();
    const res = await sessionHandshakeRoute(
      makeRequest("/api/v1/session", {
        method: "POST",
        headers: {
          origin: BASE_URL,
          "content-type": "application/json",
        },
        body: JSON.stringify({ launchToken }),
      }),
    );
    expect(res.status).toBe(200);
    const setCookie = res.headers.get("set-cookie");
    expect(setCookie).toBeTruthy();
    sessionCookie = setCookie!.split(";")[0];
    const data = (await res.json()) as { csrfToken: string };
    csrfToken = data.csrfToken;
    expect(csrfToken).toBeTruthy();
  });

  afterEach(() => {
    closeRuntimeDatabase();
    if (originalDataDir === undefined) delete process.env.NOVEL_STUDIO_DATA_DIR;
    else process.env.NOVEL_STUDIO_DATA_DIR = originalDataDir;
    if (originalPort === undefined) delete process.env.PORT;
    else process.env.PORT = originalPort;
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("rejects untrusted Host, Origin, X-Forwarded-Host, and missing session or CSRF tokens", async () => {
    // Missing session on read
    const noSessionRead = await listProjectsRoute(makeRequest("/api/v1/projects"));
    expect(noSessionRead.status).toBe(401);

    // Wrong Host on read
    const badHost = await listProjectsRoute(
      makeRequest("/api/v1/projects", {
        headers: { host: "evil.example:3000", cookie: sessionCookie },
      }),
    );
    expect(badHost.status).toBe(403);

    // Unexpected X-Forwarded-Host / Forwarded rejected
    const badForwardedHost = await listProjectsRoute(
      makeRequest("/api/v1/projects", {
        headers: { "x-forwarded-host": "evil.example:3000", cookie: sessionCookie },
      }),
    );
    expect(badForwardedHost.status).toBe(403);

    const forwardedHeader = await listProjectsRoute(
      makeRequest("/api/v1/projects", {
        headers: { forwarded: "host=127.0.0.1:3000", cookie: sessionCookie },
      }),
    );
    expect(forwardedHeader.status).toBe(403);

    // Cross-origin mutation rejected
    const badOrigin = await createProjectRoute(
      makeRequest("/api/v1/projects", {
        method: "POST",
        headers: {
          origin: "https://evil.example",
          cookie: sessionCookie,
          "x-csrf-token": csrfToken,
          "content-type": "application/json",
        },
        body: JSON.stringify({ title: "Blocked" }),
      }),
    );
    expect(badOrigin.status).toBe(403);

    // Missing CSRF token rejected
    const noCsrf = await createProjectRoute(
      makeRequest("/api/v1/projects", {
        method: "POST",
        headers: {
          origin: BASE_URL,
          cookie: sessionCookie,
          "content-type": "application/json",
        },
        body: JSON.stringify({ title: "Blocked" }),
      }),
    );
    expect(noCsrf.status).toBe(403);
  });

  it("supports scoped hierarchy creation, cross-project rejection, and multi-book reorder over HTTP", async () => {
    const authHeaders = {
      origin: BASE_URL,
      cookie: sessionCookie,
      "x-csrf-token": csrfToken,
      "content-type": "application/json",
    };

    const p1Res = await createProjectRoute(
      makeRequest("/api/v1/projects", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ title: "Novel One" }),
      }),
    );
    expect(p1Res.status).toBe(201);
    const p1 = (await p1Res.json()) as {
      project: { id: string; contextEpoch: number };
      book: { id: string };
      chapter: { id: string };
      scene: { id: string };
    };

    const p2Res = await createProjectRoute(
      makeRequest("/api/v1/projects", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ title: "Novel Two" }),
      }),
    );
    expect(p2Res.status).toBe(201);
    const p2 = (await p2Res.json()) as { project: { id: string }; chapter: { id: string } };

    // Book 2 in Novel One
    const b2Res = await createBookRoute(
      makeRequest("/api/v1/books", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ projectId: p1.project.id, title: "Book Two" }),
      }),
    );
    expect(b2Res.status).toBe(201);
    const b2 = (await b2Res.json()) as { book: { id: string }; contextEpoch: number };

    // Chapter derived from Book 2
    const ch2Res = await createChapterRoute(
      makeRequest("/api/v1/chapters", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ bookId: b2.book.id, title: "Book Two Ch 1" }),
      }),
    );
    expect(ch2Res.status).toBe(201);
    const ch2 = (await ch2Res.json()) as { chapter: { id: string; projectId: string } };
    expect(ch2.chapter.projectId).toBe(p1.project.id);

    // Scene derived from ch2
    const s2Res = await createSceneRoute(
      makeRequest("/api/v1/scenes", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ chapterId: ch2.chapter.id, title: "Book Two Sc 1" }),
      }),
    );
    expect(s2Res.status).toBe(201);
    const s2 = (await s2Res.json()) as { scene: { id: string; seriesOrder: number; projectId: string; bookId: string } };
    expect(s2.scene.projectId).toBe(p1.project.id);
    expect(s2.scene.bookId).toBe(b2.book.id);
    expect(s2.scene.seriesOrder).toBe(2);

    // Cross-project scene creation rejected with 422
    const crossSceneRes = await createSceneRoute(
      makeRequest("/api/v1/scenes", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ projectId: p2.project.id, chapterId: ch2.chapter.id, title: "Sneaky" }),
      }),
    );
    expect(crossSceneRes.status).toBe(422);

    // Read tree and verify camelCase, no prose
    const treeRes = await getProjectTreeRoute(
      makeRequest(`/api/v1/projects/${p1.project.id}/tree`, { headers: { cookie: sessionCookie } }),
      { params: Promise.resolve({ projectId: p1.project.id }) },
    );
    expect(treeRes.status).toBe(200);
    const tree = (await treeRes.json()) as {
      contextEpoch: number;
      books: Array<{ id: string; chapters: Array<{ id: string; scenes: Array<{ id: string; seriesOrder: number }> }> }>;
    };
    expect(tree.books[0].chapters[0].scenes[0].seriesOrder).toBe(1);
    expect(tree.books[1].chapters[0].scenes[0].seriesOrder).toBe(2);

    // Reorder Book Two before Book One
    const reorderRes = await reorderProjectRoute(
      makeRequest(`/api/v1/projects/${p1.project.id}/reorder`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          expectedContextEpoch: tree.contextEpoch,
          moves: [{ id: b2.book.id, parentId: p1.project.id, position: 0 }],
        }),
      }),
      { params: Promise.resolve({ projectId: p1.project.id }) },
    );
    expect(reorderRes.status).toBe(200);
    const reordered = (await reorderRes.json()) as typeof tree;
    expect(reordered.books.map((b) => b.id)).toEqual([b2.book.id, p1.book.id]);
    expect(reordered.books[0].chapters[0].scenes[0]).toMatchObject({ id: s2.scene.id, seriesOrder: 1 });
    expect(reordered.books[1].chapters[0].scenes[0]).toMatchObject({ id: p1.scene.id, seriesOrder: 2 });

    // Read scene detail
    const sceneRes = await getSceneRoute(
      makeRequest(`/api/v1/scenes/${s2.scene.id}`, { headers: { cookie: sessionCookie } }),
      { params: Promise.resolve({ sceneId: s2.scene.id }) },
    );
    expect(sceneRes.status).toBe(200);
    const scenePayload = (await sceneRes.json()) as {
      scene: { id: string; seriesOrder: number; worldEntryId: string | null; worldExitId: string | null };
      currentRevision: { reason: string; proseText: string };
    };
    expect(scenePayload.scene.seriesOrder).toBe(1);
    expect(scenePayload.scene.worldEntryId).toBeNull();
    expect(scenePayload.scene.worldExitId).toBeNull();
    expect(scenePayload.currentRevision.reason).toBe("initial");
  });

  it("returns 400 for malformed JSON and 413 for oversized payloads", async () => {
    const authHeaders = {
      origin: BASE_URL,
      cookie: sessionCookie,
      "x-csrf-token": csrfToken,
      "content-type": "application/json",
    };

    const badJson = await createProjectRoute(
      makeRequest("/api/v1/projects", {
        method: "POST",
        headers: authHeaders,
        body: "{not-valid-json",
      }),
    );
    expect(badJson.status).toBe(400);

    const tooLarge = await createProjectRoute(
      makeRequest("/api/v1/projects", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ title: "x".repeat(70_000) }),
      }),
    );
    expect(tooLarge.status).toBe(413);

    const extraKey = await createProjectRoute(
      makeRequest("/api/v1/projects", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ title: "Good", unexpected: true }),
      }),
    );
    expect(extraKey.status).toBe(400);
  });

  it("rejects wrong local port, launch token replay, and cross-project scene or reorder calls", async () => {
    const authHeaders = {
      origin: BASE_URL,
      cookie: sessionCookie,
      "x-csrf-token": csrfToken,
      "content-type": "application/json",
    };

    // Wrong port in Host / Origin rejected
    const wrongPortHost = await listProjectsRoute(
      makeRequest("/api/v1/projects", {
        headers: { host: "127.0.0.1:3999", cookie: sessionCookie },
      }),
    );
    expect(wrongPortHost.status).toBe(403);

    const wrongPortOrigin = await createProjectRoute(
      makeRequest("/api/v1/projects", {
        method: "POST",
        headers: {
          origin: "http://127.0.0.1:3999",
          cookie: sessionCookie,
          "x-csrf-token": csrfToken,
          "content-type": "application/json",
        },
        body: JSON.stringify({ title: "Wrong Port" }),
      }),
    );
    expect(wrongPortOrigin.status).toBe(403);

    // Launch token replay without cookie rejected
    const oneTimeToken = issueLaunchToken();
    const firstExchange = await sessionHandshakeRoute(
      makeRequest("/api/v1/session", {
        method: "POST",
        headers: { origin: BASE_URL, "content-type": "application/json" },
        body: JSON.stringify({ launchToken: oneTimeToken }),
      }),
    );
    expect(firstExchange.status).toBe(200);

    const replayExchange = await sessionHandshakeRoute(
      makeRequest("/api/v1/session", {
        method: "POST",
        headers: { origin: BASE_URL, "content-type": "application/json" },
        body: JSON.stringify({ launchToken: oneTimeToken }),
      }),
    );
    expect(replayExchange.status).toBe(401);

    // Cross-project scene read and reorder rejected
    const p1 = (await (
      await createProjectRoute(
        makeRequest("/api/v1/projects", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ title: "Project A" }),
        }),
      )
    ).json()) as { project: { id: string; contextEpoch: number }; chapter: { id: string }; scene: { id: string } };

    const p2 = (await (
      await createProjectRoute(
        makeRequest("/api/v1/projects", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ title: "Project B" }),
        }),
      )
    ).json()) as { project: { id: string }; scene: { id: string } };

    const crossRead = await getSceneRoute(
      makeRequest(`/api/v1/scenes/${p1.scene.id}?projectId=${p2.project.id}`, {
        headers: { cookie: sessionCookie },
      }),
      { params: Promise.resolve({ sceneId: p1.scene.id }) },
    );
    expect(crossRead.status).toBe(422);

    const crossReorder = await reorderProjectRoute(
      makeRequest(`/api/v1/projects/${p1.project.id}/reorder`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          expectedContextEpoch: p1.project.contextEpoch,
          moves: [{ id: p2.scene.id, parentId: p1.chapter.id, position: 0 }],
        }),
      }),
      { params: Promise.resolve({ projectId: p1.project.id }) },
    );
    expect(crossReorder.status).toBe(422);
  });

  it("handles PUT /scenes/:sceneId/document with CAS 409, idempotency, and document validation", async () => {
    const authHeaders = {
      origin: BASE_URL,
      cookie: sessionCookie,
      "x-csrf-token": csrfToken,
      "content-type": "application/json",
    };

    const createdRes = await createProjectRoute(
      makeRequest("/api/v1/projects", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ title: "Editor Route Test" }),
      }),
    );
    const created = (await createdRes.json()) as {
      project: { id: string };
      scene: { id: string };
      initialRevision: { id: string };
    };

    const p2Res = await createProjectRoute(
      makeRequest("/api/v1/projects", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ title: "Other Project" }),
      }),
    );
    const p2 = (await p2Res.json()) as { project: { id: string } };

    // Missing CSRF rejected
    const missingCsrf = await saveSceneDocumentRoute(
      makeRequest(`/api/v1/scenes/${created.scene.id}/document`, {
        method: "PUT",
        headers: {
          origin: BASE_URL,
          cookie: sessionCookie,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          baseRevisionId: created.initialRevision.id,
          clientMutationId: "route-mut-0",
          document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hi" }] }] },
        }),
      }),
      { params: Promise.resolve({ sceneId: created.scene.id }) },
    );
    expect(missingCsrf.status).toBe(403);

    // Disallowed node type rejected with 400
    const badDoc = await saveSceneDocumentRoute(
      makeRequest(`/api/v1/scenes/${created.scene.id}/document`, {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({
          baseRevisionId: created.initialRevision.id,
          clientMutationId: "route-mut-bad",
          document: { type: "doc", content: [{ type: "htmlEmbed", content: [] }] },
        }),
      }),
      { params: Promise.resolve({ sceneId: created.scene.id }) },
    );
    expect(badDoc.status).toBe(400);

    // Cross-project check rejected with 422
    const crossSave = await saveSceneDocumentRoute(
      makeRequest(`/api/v1/scenes/${created.scene.id}/document`, {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({
          projectId: p2.project.id,
          baseRevisionId: created.initialRevision.id,
          clientMutationId: "route-mut-cross",
          document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hi" }] }] },
        }),
      }),
      { params: Promise.resolve({ sceneId: created.scene.id }) },
    );
    expect(crossSave.status).toBe(422);

    // Valid save
    const doc1 = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Rain on cobblestones." }] }],
    };
    const save1Res = await saveSceneDocumentRoute(
      makeRequest(`/api/v1/scenes/${created.scene.id}/document`, {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({
          baseRevisionId: created.initialRevision.id,
          clientMutationId: "route-mut-1",
          document: doc1,
        }),
      }),
      { params: Promise.resolve({ sceneId: created.scene.id }) },
    );
    expect(save1Res.status).toBe(200);
    const save1 = (await save1Res.json()) as {
      sceneId: string;
      revisionId: string;
      contentHash: string;
      wordCount: number;
      contextEpoch: number;
      savedAt: string;
    };
    expect(save1.wordCount).toBe(3);

    // Formatting-only edit advances revision with identical contentHash
    const save2Res = await saveSceneDocumentRoute(
      makeRequest(`/api/v1/scenes/${created.scene.id}/document`, {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({
          baseRevisionId: save1.revisionId,
          clientMutationId: "route-mut-2",
          document: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "Rain on cobblestones.", marks: [{ type: "italic" }] }],
              },
            ],
          },
        }),
      }),
      { params: Promise.resolve({ sceneId: created.scene.id }) },
    );
    expect(save2Res.status).toBe(200);
    const save2 = (await save2Res.json()) as typeof save1;
    expect(save2.revisionId).not.toBe(save1.revisionId);
    expect(save2.contentHash).toBe(save1.contentHash);

    // Stale base yields 409 REVISION_CONFLICT
    const staleRes = await saveSceneDocumentRoute(
      makeRequest(`/api/v1/scenes/${created.scene.id}/document`, {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({
          baseRevisionId: save1.revisionId,
          clientMutationId: "route-mut-stale",
          document: doc1,
        }),
      }),
      { params: Promise.resolve({ sceneId: created.scene.id }) },
    );
    expect(staleRes.status).toBe(409);
    const staleJson = (await staleRes.json()) as {
      error: { code: string; details: { currentRevisionId: string; currentRevision: { id: string } } };
    };
    expect(staleJson.error.code).toBe("REVISION_CONFLICT");
    expect(staleJson.error.details.currentRevisionId).toBe(save2.revisionId);
    expect(staleJson.error.details.currentRevision.id).toBe(save2.revisionId);
  });

  it("handles revisions, restore-revision, archive, and unarchive routes with ownership and stale-base checks", async () => {
    const authHeaders = {
      origin: BASE_URL,
      cookie: sessionCookie,
      "x-csrf-token": csrfToken,
      "content-type": "application/json",
    };

    const p1Res = await createProjectRoute(
      makeRequest("/api/v1/projects", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ title: "Archive & Restore Routes" }),
      }),
    );
    const p1 = (await p1Res.json()) as {
      project: { id: string };
      chapter: { id: string };
      scene: { id: string };
      initialRevision: { id: string };
    };

    const save1Res = await saveSceneDocumentRoute(
      makeRequest(`/api/v1/scenes/${p1.scene.id}/document`, {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({
          baseRevisionId: p1.initialRevision.id,
          clientMutationId: "r-save-1",
          reason: "snapshot",
          document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Version one." }] }] },
        }),
      }),
      { params: Promise.resolve({ sceneId: p1.scene.id }) },
    );
    expect(save1Res.status).toBe(200);
    const save1 = (await save1Res.json()) as { revisionId: string };

    const save2Res = await saveSceneDocumentRoute(
      makeRequest(`/api/v1/scenes/${p1.scene.id}/document`, {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({
          baseRevisionId: save1.revisionId,
          clientMutationId: "r-save-2",
          document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Version two." }] }] },
        }),
      }),
      { params: Promise.resolve({ sceneId: p1.scene.id }) },
    );
    expect(save2Res.status).toBe(200);
    const save2 = (await save2Res.json()) as { revisionId: string };

    // GET revisions
    const revsRes = await listSceneRevisionsRoute(
      makeRequest(`/api/v1/scenes/${p1.scene.id}/revisions?limit=10&offset=0`, {
        headers: { cookie: sessionCookie },
      }),
      { params: Promise.resolve({ sceneId: p1.scene.id }) },
    );
    expect(revsRes.status).toBe(200);
    const revsBody = (await revsRes.json()) as { total: number; revisions: Array<{ id: string; reason: string }> };
    expect(revsBody.total).toBe(3);
    expect(revsBody.revisions[1]).toMatchObject({ id: save1.revisionId, reason: "snapshot" });

    // Stale restore rejected with 409
    const staleRestore = await restoreSceneRevisionRoute(
      makeRequest(`/api/v1/scenes/${p1.scene.id}/restore-revision`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ revisionId: save1.revisionId, baseRevisionId: save1.revisionId }),
      }),
      { params: Promise.resolve({ sceneId: p1.scene.id }) },
    );
    expect(staleRestore.status).toBe(409);

    // Valid restore returns 201 and creates a new revision
    const okRestore = await restoreSceneRevisionRoute(
      makeRequest(`/api/v1/scenes/${p1.scene.id}/restore-revision`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ revisionId: save1.revisionId, baseRevisionId: save2.revisionId }),
      }),
      { params: Promise.resolve({ sceneId: p1.scene.id }) },
    );
    expect(okRestore.status).toBe(201);
    const restored = (await okRestore.json()) as { revisionId: string; proseText: string };
    expect(restored.proseText).toBe("Version one.");
    expect(restored.revisionId).not.toBe(save1.revisionId);

    // Archive and unarchive round-trip
    const archiveRes = await archiveSceneRoute(
      makeRequest(`/api/v1/scenes/${p1.scene.id}/archive`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ sceneId: p1.scene.id }) },
    );
    expect(archiveRes.status).toBe(200);
    const archivedBody = (await archiveRes.json()) as { tree: { archived: { scenes: Array<{ id: string }> } } };
    expect(archivedBody.tree.archived.scenes.map((s) => s.id)).toEqual([p1.scene.id]);

    // Archived scene revisions remain readable
    const archivedRevsRes = await listSceneRevisionsRoute(
      makeRequest(`/api/v1/scenes/${p1.scene.id}/revisions`, {
        headers: { cookie: sessionCookie },
      }),
      { params: Promise.resolve({ sceneId: p1.scene.id }) },
    );
    expect(archivedRevsRes.status).toBe(200);

    // Unarchive back to original chapter
    const unarchiveRes = await unarchiveSceneRoute(
      makeRequest(`/api/v1/scenes/${p1.scene.id}/unarchive`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ chapterId: p1.chapter.id, position: 0 }),
      }),
      { params: Promise.resolve({ sceneId: p1.scene.id }) },
    );
    expect(unarchiveRes.status).toBe(200);
    const unarchivedBody = (await unarchiveRes.json()) as {
      tree: { archived: { scenes: unknown[] }; books: Array<{ chapters: Array<{ scenes: Array<{ id: string }> }> }> };
    };
    expect(unarchivedBody.tree.archived.scenes).toHaveLength(0);
    expect(unarchivedBody.tree.books[0].chapters[0].scenes.map((s) => s.id)).toEqual([p1.scene.id]);
  });

  it("handles Story Bible entity CRUD and idempotent cross-project-safe scene attachments over HTTP", async () => {
    const authHeaders = {
      origin: BASE_URL,
      cookie: sessionCookie,
      "x-csrf-token": csrfToken,
      "content-type": "application/json",
    };

    const p1 = (await (
      await createProjectRoute(
        makeRequest("/api/v1/projects", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ title: "Bible Routes P1" }),
        }),
      )
    ).json()) as { project: { id: string }; scene: { id: string } };

    const p2 = (await (
      await createProjectRoute(
        makeRequest("/api/v1/projects", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ title: "Bible Routes P2" }),
        }),
      )
    ).json()) as { project: { id: string }; scene: { id: string } };

    const entRes = await createEntityRoute(
      makeRequest("/api/v1/entities", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          projectId: p1.project.id,
          kind: "character",
          authorLabel: "Elias",
          authorNotes: "Private author note",
        }),
      }),
    );
    expect(entRes.status).toBe(201);
    const createdEnt = (await entRes.json()) as { entity: { id: string; authorLabel: string } };

    const outsiderRes = await createEntityRoute(
      makeRequest("/api/v1/entities", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          projectId: p2.project.id,
          kind: "location",
          authorLabel: "Foreign Vault",
        }),
      }),
    );
    const outsider = (await outsiderRes.json()) as { entity: { id: string } };

    const listRes = await listEntitiesRoute(
      makeRequest(`/api/v1/entities?projectId=${p1.project.id}`, {
        headers: { cookie: sessionCookie },
      }),
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { entities: Array<{ id: string }> };
    expect(listBody.entities.map((e) => e.id)).toEqual([createdEnt.entity.id]);

    // Update label & notes
    const patchRes = await updateEntityRoute(
      makeRequest(`/api/v1/entities/${createdEnt.entity.id}`, {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ authorLabel: "Captain Elias", authorNotes: "Updated note" }),
      }),
      { params: Promise.resolve({ entityId: createdEnt.entity.id }) },
    );
    expect(patchRes.status).toBe(200);

    // Cross-project attach rejected with 422
    const crossAttach = await attachSceneEntityRoute(
      makeRequest(`/api/v1/scenes/${p1.scene.id}/entities`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ entityId: outsider.entity.id }),
      }),
      { params: Promise.resolve({ sceneId: p1.scene.id }) },
    );
    expect(crossAttach.status).toBe(422);

    // Attach + repeated attach idempotent
    const attach1 = await attachSceneEntityRoute(
      makeRequest(`/api/v1/scenes/${p1.scene.id}/entities`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ entityId: createdEnt.entity.id }),
      }),
      { params: Promise.resolve({ sceneId: p1.scene.id }) },
    );
    expect(attach1.status).toBe(200);
    const attach2 = await attachSceneEntityRoute(
      makeRequest(`/api/v1/scenes/${p1.scene.id}/entities`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ entityId: createdEnt.entity.id }),
      }),
      { params: Promise.resolve({ sceneId: p1.scene.id }) },
    );
    expect(attach2.status).toBe(200);

    // Detach + repeated detach idempotent
    const detach1 = await detachSceneEntityRoute(
      makeRequest(`/api/v1/scenes/${p1.scene.id}/entities/${createdEnt.entity.id}`, {
        method: "DELETE",
        headers: { origin: BASE_URL, cookie: sessionCookie, "x-csrf-token": csrfToken },
      }),
      { params: Promise.resolve({ sceneId: p1.scene.id, entityId: createdEnt.entity.id }) },
    );
    expect(detach1.status).toBe(200);
    const detach2 = await detachSceneEntityRoute(
      makeRequest(`/api/v1/scenes/${p1.scene.id}/entities/${createdEnt.entity.id}`, {
        method: "DELETE",
        headers: { origin: BASE_URL, cookie: sessionCookie, "x-csrf-token": csrfToken },
      }),
      { params: Promise.resolve({ sceneId: p1.scene.id, entityId: createdEnt.entity.id }) },
    );
    expect(detach2.status).toBe(200);

    // Soft remove entity
    const removeRes = await deleteEntityRoute(
      makeRequest(`/api/v1/entities/${createdEnt.entity.id}`, {
        method: "DELETE",
        headers: { origin: BASE_URL, cookie: sessionCookie, "x-csrf-token": csrfToken },
      }),
      { params: Promise.resolve({ entityId: createdEnt.entity.id }) },
    );
    expect(removeRes.status).toBe(200);

    const listAfterRemove = await listEntitiesRoute(
      makeRequest(`/api/v1/entities?projectId=${p1.project.id}`, {
        headers: { cookie: sessionCookie },
      }),
    );
    expect(((await listAfterRemove.json()) as { entities: unknown[] }).entities).toHaveLength(0);
  });

  it("handles project exports, SQLite backups, archive validation rejection, and staged restore over HTTP", async () => {
    const authHeaders = {
      origin: BASE_URL,
      cookie: sessionCookie,
      "x-csrf-token": csrfToken,
      "content-type": "application/json",
    };

    const p1 = (await (
      await createProjectRoute(
        makeRequest("/api/v1/projects", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ title: "Backup Route Novel" }),
        }),
      )
    ).json()) as {
      project: { id: string };
      scene: { id: string };
      initialRevision: { id: string };
    };

    const saveRes = await saveSceneDocumentRoute(
      makeRequest(`/api/v1/scenes/${p1.scene.id}/document`, {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({
          baseRevisionId: p1.initialRevision.id,
          clientMutationId: "bkp-route-1",
          document: {
            type: "doc",
            content: [{ type: "paragraph", content: [{ type: "text", text: "Baseline saved prose." }] }],
          },
        }),
      }),
      { params: Promise.resolve({ sceneId: p1.scene.id }) },
    );
    expect(saveRes.status).toBe(200);
    const savedV1 = (await saveRes.json()) as { revisionId: string };

    // Markdown & JSON export HTTP responses
    const mdRes = await exportProjectRoute(
      makeRequest(`/api/v1/projects/${p1.project.id}/export?format=markdown`, {
        headers: { cookie: sessionCookie },
      }),
      { params: Promise.resolve({ projectId: p1.project.id }) },
    );
    expect(mdRes.status).toBe(200);
    expect(mdRes.headers.get("content-disposition")).toContain(".md");
    expect(await mdRes.text()).toContain("Baseline saved prose.");

    const jsonRes = await exportProjectRoute(
      makeRequest(`/api/v1/projects/${p1.project.id}/export?format=json`, {
        headers: { cookie: sessionCookie },
      }),
      { params: Promise.resolve({ projectId: p1.project.id }) },
    );
    expect(jsonRes.status).toBe(200);
    const exportedJson = (await jsonRes.json()) as { formatVersion: string; scenes: unknown[] };
    expect(exportedJson.formatVersion).toBe("novel-studio.export.v1");
    expect(exportedJson.scenes).toHaveLength(1);

    // Invalid export format rejected with 400
    const badExport = await exportProjectRoute(
      makeRequest(`/api/v1/projects/${p1.project.id}/export?format=exe`, {
        headers: { cookie: sessionCookie },
      }),
      { params: Promise.resolve({ projectId: p1.project.id }) },
    );
    expect(badExport.status).toBe(400);

    // Unauthorized/CSRF checks on backup & restore endpoints
    const unauthBackups = await listBackupsRoute(makeRequest("/api/v1/backups"));
    expect(unauthBackups.status).toBe(401);

    const noCsrfBackup = await createBackupRoute(
      makeRequest("/api/v1/backups", {
        method: "POST",
        headers: { origin: BASE_URL, cookie: sessionCookie, "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(noCsrfBackup.status).toBe(403);

    // Create backup & download ZIP
    const bkpCreateRes = await createBackupRoute(
      makeRequest("/api/v1/backups", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ label: "Route Snapshot V1" }),
      }),
    );
    expect(bkpCreateRes.status).toBe(201);
    const createdBackup = (await bkpCreateRes.json()) as {
      backup: { backupId: string; archiveSha256: string };
    };

    const dlRes = await downloadBackupRoute(
      makeRequest(`/api/v1/backups/${createdBackup.backup.backupId}/download`, {
        headers: { cookie: sessionCookie },
      }),
      { params: Promise.resolve({ backupId: createdBackup.backup.backupId }) },
    );
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get("content-type")).toBe("application/zip");
    const zipBytes = new Uint8Array(await dlRes.arrayBuffer());

    // Edit prose to V2 after backup
    const saveV2Res = await saveSceneDocumentRoute(
      makeRequest(`/api/v1/scenes/${p1.scene.id}/document`, {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({
          baseRevisionId: savedV1.revisionId,
          clientMutationId: "bkp-route-2",
          document: {
            type: "doc",
            content: [{ type: "paragraph", content: [{ type: "text", text: "Post-backup edited prose." }] }],
          },
        }),
      }),
      { params: Promise.resolve({ sceneId: p1.scene.id }) },
    );
    expect(saveV2Res.status).toBe(200);

    // Reject corrupt upload
    const corruptValidate = await validateRestoreRoute(
      new NextRequest(`${BASE_URL}/api/v1/restore/validate`, {
        method: "POST",
        headers: {
          host: "127.0.0.1:3000",
          origin: BASE_URL,
          cookie: sessionCookie,
          "x-csrf-token": csrfToken,
          "content-type": "application/zip",
        },
        body: new Uint8Array([1, 2, 3, 4, 5]),
      }),
    );
    expect(corruptValidate.status).toBe(400);

    // Stage valid ZIP backup for restore
    const validValidate = await validateRestoreRoute(
      new NextRequest(`${BASE_URL}/api/v1/restore/validate`, {
        method: "POST",
        headers: {
          host: "127.0.0.1:3000",
          origin: BASE_URL,
          cookie: sessionCookie,
          "x-csrf-token": csrfToken,
          "content-type": "application/zip",
        },
        body: zipBytes,
      }),
    );
    expect(validValidate.status).toBe(200);
    const staged = (await validValidate.json()) as {
      validationId: string;
      archiveSha256: string;
      preview: { counts: { scenes: number } };
    };
    expect(staged.preview.counts.scenes).toBe(1);

    // Commit restore requires confirm: true
    const unconfirmed = await commitRestoreRoute(
      makeRequest("/api/v1/restore/commit", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          validationId: staged.validationId,
          archiveSha256: staged.archiveSha256,
          confirm: false,
        }),
      }),
    );
    expect(unconfirmed.status).toBe(400);

    const { sqlite } = await getRuntimeDatabase();
    const manuscript = createManuscriptService(sqlite);
    const point = manuscript.createWorldTimePoint({ projectId: p1.project.id, ordinal: 0, label: "Origin" }).worldTimePoint;
    manuscript.updateSceneMetadata({
      sceneId: p1.scene.id, worldEntryId: point.id, worldExitId: point.id,
      expectedContextEpoch: manuscript.getProjectTree(p1.project.id).contextEpoch,
    });
    const liveRevision = manuscript.getScene(p1.scene.id).currentRevision;
    const context = createContextCompilerService(sqlite).compileSceneContext({
      projectId: p1.project.id, sceneId: p1.scene.id, sourceRevisionId: liveRevision.id,
      expectedContextEpoch: manuscript.getProjectTree(p1.project.id).contextEpoch,
      mode: "reader_safe", boundary: "entry", task: "draft", userInstruction: "Continue",
      providerId: "ollama", modelId: "restore-test",
    });
    const started = Promise.withResolvers<AbortSignal>();
    const generation = createGenerationService(sqlite, () => ({
      capabilities: async () => ({ providerId: "ollama", version: "stub", processing: "local", models: [] }),
      prepare: async () => async (_request, signal) => {
        started.resolve(signal);
        return new Promise(resolve => signal.addEventListener("abort", () => resolve("Late result"), { once: true }));
      },
    }));
    const { requestId } = generation.start(context.contextId);
    const generationSignal = await started.promise;

    // Hold the restore between finishing the online copy and replacing the database.
    const snapshotCompleted = Promise.withResolvers<void>();
    const allowReplacement = Promise.withResolvers<void>();
    const originalBackup = sqlite.backup.bind(sqlite);
    const backupSpy = vi.spyOn(sqlite, "backup").mockImplementationOnce(async (...args) => {
      const snapshot = await originalBackup(...args);
      snapshotCompleted.resolve();
      await allowReplacement.promise;
      return snapshot;
    });
    const committing = commitRestoreRoute(
      makeRequest("/api/v1/restore/commit", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          validationId: staged.validationId,
          archiveSha256: staged.archiveSha256,
          confirm: true,
        }),
      }),
    );
    try {
      await Promise.race([
        snapshotCompleted.promise,
        committing.then(response => { throw new Error(`Restore exited with HTTP ${response.status} before taking the snapshot.`); }),
      ]);
      const blockedSave = await saveSceneDocumentRoute(
        makeRequest(`/api/v1/scenes/${p1.scene.id}/document`, {
          method: "PUT",
          headers: authHeaders,
          body: JSON.stringify({
            baseRevisionId: liveRevision.id,
            clientMutationId: "restore-overlap",
            document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Save during restore." }] }] },
          }),
        }),
        { params: Promise.resolve({ sceneId: p1.scene.id }) },
      );
      expect(blockedSave.status).toBe(503);
      expect(await blockedSave.json()).toMatchObject({ error: { code: "SERVICE_UNAVAILABLE", retryable: true } });
      expect(generationSignal.aborted).toBe(true);
      expect(sqlite.prepare("SELECT status, error_code FROM ai_runs WHERE id = ?").get(requestId))
        .toEqual({ status: "cancelled", error_code: "CANCELLED" });
    } finally {
      allowReplacement.resolve();
      await committing;
      backupSpy.mockRestore();
    }
    const commitRes = await committing;
    expect(commitRes.status).toBe(200);
    const committed = (await commitRes.json()) as {
      restored: boolean;
      preRestoreBackup: { kind: string };
    };
    expect(committed.restored).toBe(true);
    expect(committed.preRestoreBackup.kind).toBe("pre-restore");

    // Verify scene prose reverted back to V1
    const afterRestoreScene = await getSceneRoute(
      makeRequest(`/api/v1/scenes/${p1.scene.id}`, { headers: { cookie: sessionCookie } }),
      { params: Promise.resolve({ sceneId: p1.scene.id }) },
    );
    expect(afterRestoreScene.status).toBe(200);
    const sceneJson = (await afterRestoreScene.json()) as { currentRevision: { proseText: string } };
    expect(sceneJson.currentRevision.proseText).toBe("Baseline saved prose.");
  });

  it("serves only safe scene-state projections through the authenticated local route", async () => {
    const { sqlite } = await getRuntimeDatabase();
    const manuscript = createManuscriptService(sqlite);
    const fixture = manuscript.createProject({ title: "State API" });
    const projectId = fixture.project.id;
    const sceneId = fixture.scene.id;
    const actor = manuscript.createEntity({ projectId, kind: "character", authorLabel: "PRIVATE_ROUTE_LABEL" }).entity;
    const point = manuscript.createWorldTimePoint({ projectId, ordinal: 0, label: "Origin" }).worldTimePoint;
    const send = (query: string, authenticated = true) => getSceneStateRoute(makeRequest(`/api/v1/scenes/${sceneId}/state?${query}`, {
      headers: authenticated ? { cookie: sessionCookie } : {},
    }), { params: Promise.resolve({ sceneId }) });
    expect((await send("mode=reader_safe", false)).status).toBe(401);
    expect(await (await send("mode=reader_safe")).json()).toMatchObject({ error: { code: "WORLD_TIME_REQUIRED" } });
    const metadata = manuscript.updateSceneMetadata({ sceneId, projectId,
      expectedContextEpoch: manuscript.getProjectTree(projectId).contextEpoch, worldEntryId: point.id, worldExitId: point.id });
    const fact = { kind: "state", predicate: "hand_injury", subjectEntityId: actor.id, temporalMode: "world",
      worldFromId: point.id, revealBoundaryId: fixture.boundaries.entry.id, audience: "restricted", value: { value: "HIDDEN_ROUTE_VALUE" } };
    const committed = await canonCommitRoute(makeRequest("/api/v1/canon/commits", {
      method: "POST", headers: { origin: BASE_URL, cookie: sessionCookie, "x-csrf-token": csrfToken },
      body: JSON.stringify({ projectId, expectedContextEpoch: metadata.contextEpoch, idempotencyKey: "state-route",
        operations: [{ op: "create", operationId: "injury", fact }, { op: "create", fact: {
          kind: "knowledge", predicate: "knows", subjectEntityId: actor.id, temporalMode: "world", worldFromId: point.id,
          revealBoundaryId: fixture.boundaries.entry.id, audience: "author", targetVersion: { operationId: "injury" },
          value: { note: "PRIVATE_NOTE_ROUTE_SENTINEL" },
        } }] }),
    }));
    expect(committed.status).toBe(201);
    expect(await (await send("")).json()).toMatchObject({ error: { code: "POV_REQUIRED" } });
    const strict = await send(`povEntityId=${actor.id}&slotKind=state&slotPredicate=hand_injury&slotSubjectEntityId=${actor.id}`);
    expect(strict.status).toBe(200);
    expect(strict.headers.get("Cache-Control")).toBe("no-store");
    const safePayload = await strict.text();
    expect(safePayload).not.toMatch(/HIDDEN_ROUTE_VALUE|PRIVATE_NOTE_ROUTE_SENTINEL|PRIVATE_ROUTE_LABEL|withheld/);
    expect(JSON.parse(safePayload)).toEqual({ sceneId, boundary: "entry", mode: "strict_pov", contextEpoch: metadata.contextEpoch + 1,
      sourceRevisionId: fixture.scene.currentRevisionId, facts: [], knowledge: [], slot: { status: "unknown" } });

    const privateUrl = `/api/v1/scenes/${sceneId}/author-inspection?povEntityId=${actor.id}&slotKind=state&slotPredicate=hand_injury&slotSubjectEntityId=${actor.id}`;
    const context = { params: Promise.resolve({ sceneId }) };
    const authorHeaders = { cookie: sessionCookie, "x-csrf-token": csrfToken };
    expect((await getAuthorInspectionRoute(makeRequest(privateUrl, { headers: { cookie: sessionCookie } }), context)).status).toBe(403);
    expect((await getAuthorInspectionRoute(makeRequest(privateUrl, { headers: { ...authorHeaders, origin: "http://localhost:3000" } }), context)).status).toBe(403);
    const inspection = await getAuthorInspectionRoute(makeRequest(privateUrl, { headers: authorHeaders }), context);
    expect(inspection.status).toBe(200);
    expect(await inspection.json()).toMatchObject({ slot: { status: "withheld" }, withheld: expect.arrayContaining([
      expect.objectContaining({ reason: "pov_access", value: { value: "HIDDEN_ROUTE_VALUE" } }),
      expect.objectContaining({ reason: "author_only", value: { note: "PRIVATE_NOTE_ROUTE_SENTINEL" } }),
    ]) });
    const catalog = await canonCatalogRoute(makeRequest(`/api/v1/canon?projectId=${projectId}`, { headers: authorHeaders }));
    expect(await catalog.json()).toMatchObject({ contextEpoch: metadata.contextEpoch + 1, items: expect.arrayContaining([
      expect.objectContaining({ versionNo: 1, freshness: "valid", fact: expect.objectContaining({ value: { value: "HIDDEN_ROUTE_VALUE" } }) }),
    ]) });
    const reader = await send("boundary=exit&mode=reader_safe");
    expect(reader.status).toBe(200);
    expect(await reader.json()).toMatchObject({ boundary: "exit", facts: [{ predicate: "hand_injury", value: { value: "HIDDEN_ROUTE_VALUE" } }] });
    expect((await send("mode=author_planning")).status).toBe(400);
  });

  it("requires local author authorization for canon commits and rejects proposed or raw storage fields", async () => {
    const { sqlite } = await getRuntimeDatabase();
    const fixture = createManuscriptService(sqlite).createProject({ title: "Canon API" });
    const command = {
      projectId: fixture.project.id,
      expectedContextEpoch: fixture.project.contextEpoch,
      idempotencyKey: "route-test",
      operations: [{ op: "create", fact: {
        kind: "lore", predicate: "world_rule", temporalMode: "atemporal", audience: "author",
        revealBoundaryId: fixture.project.projectStartBoundaryId, value: { text: "The bell tolls twice." },
      } }],
    };
    const headers = { origin: BASE_URL, cookie: sessionCookie, "x-csrf-token": csrfToken };
    const send = (body: unknown, requestHeaders = headers) => canonCommitRoute(makeRequest("/api/v1/canon/commits", {
      method: "POST", headers: requestHeaders, body: JSON.stringify(body),
    }));

    expect((await send(command, { ...headers, cookie: "" })).status).toBe(401);
    expect((await send(command, { ...headers, "x-csrf-token": "" })).status).toBe(403);
    expect((await send(command, { ...headers, origin: "http://localhost:3000" })).status).toBe(403);
    expect((await send({ ...command, operations: [{ op: "approve_proposal", proposalId: "suggestion" }] })).status).toBe(400);
    expect((await send({ ...command, operations: [{ ...command.operations[0], versionId: "client-generated" }] })).status).toBe(400);
    expect((await send({ ...command, message: "x".repeat(525_000) })).status).toBe(413);
    expect(sqlite.prepare("SELECT COUNT(*) FROM canon_commits").pluck().get()).toBe(0);

    const created = await send(command);
    expect(created.status).toBe(201);
    const receipt = await created.json();
    expect(receipt).toMatchObject({ canonRevision: 1, contextEpoch: command.expectedContextEpoch + 1,
      heads: [{ lifecycle: "active", freshness: "valid", versionNo: 1 }] });
    const duplicate = await send(command);
    expect(duplicate.status).toBe(201);
    expect(await duplicate.json()).toEqual(receipt);
    expect(sqlite.prepare("SELECT COUNT(*) FROM canon_commits").pluck().get()).toBe(1);
  });

  it("searches active saved scenes across books with literal Unicode matching and local request protection", async () => {
    const { sqlite } = await getRuntimeDatabase();
    const service = createManuscriptService(sqlite);
    const project = service.createProject({ title: "Lantern Project" });
    const foreign = service.createProject({ title: "Foreign Project" });
    const projectId = project.project.id;
    const secondBook = service.createBook({ projectId, title: "Second Book" });
    const chapter = service.createChapter({ bookId: secondBook.book.id, title: "Second Chapter" });
    const titleMatch = service.createScene({ chapterId: chapter.chapter.id, title: "Signals Æ[2]" });
    const archived = service.createScene({ chapterId: chapter.chapter.id, title: "Archived Signal Æ[2]" });

    function save(sceneId: string, prose: string) {
      const { currentRevision } = service.getScene(sceneId);
      service.saveSceneDocument({
        sceneId,
        baseRevisionId: currentRevision.id,
        clientMutationId: `save-${currentRevision.id}`,
        document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: prose }] }] },
      });
    }

    save(project.scene.id, "OldRevisionOnly Æ[2]");
    save(project.scene.id, `${"Long lead-in. ".repeat(20)}The lamp flashed Æ[2]. The watch waited.`);
    save(foreign.scene.id, "Foreign-only Æ[2].");
    service.archiveScene({ projectId, sceneId: archived.scene.id });
    service.createEntity({ projectId, kind: "character", authorLabel: "Private card", authorNotes: "BibleOnly Æ[2]" });

    const expectedHeaders = {
      origin: BASE_URL,
      cookie: sessionCookie,
      "x-csrf-token": csrfToken,
      "content-type": "application/json",
    };
    const search = (query: unknown, headers: Record<string, string> = expectedHeaders, scope = projectId) =>
      searchManuscriptRoute(makeRequest(`/api/v1/projects/${scope}/search`, {
        method: "POST", headers, body: JSON.stringify({ query }),
      }), { params: Promise.resolve({ projectId: scope }) });

    const result = await search("  æ[2]  ");
    expect(result.status).toBe(200);
    expect(result.headers.get("Cache-Control")).toBe("no-store");
    expect(await result.json()).toEqual({
      hits: [
        {
          sceneId: project.scene.id, sceneTitle: "Scene 1", bookTitle: "Book 1", chapterTitle: "Chapter 1",
          excerpt: expect.stringMatching(/^….+The lamp flashed Æ\[2\]\. The watch waited\.$/),
        },
        {
          sceneId: titleMatch.scene.id, sceneTitle: "Signals Æ[2]", bookTitle: "Second Book", chapterTitle: "Second Chapter",
          excerpt: null,
        },
      ],
      hasMore: false,
    });

    for (const query of ["OldRevisionOnly", "Foreign-only", "BibleOnly", "Æ2", ".*"]) {
      expect(await (await search(query)).json()).toEqual({ hits: [], hasMore: false });
    }
    expect((await search(" ")).status).toBe(400);
    expect((await search("a".repeat(121))).status).toBe(400);
    expect((await search("a".repeat(5000))).status).toBe(413);
    expect((await search("Æ[2]", { origin: BASE_URL })).status).toBe(401);
    expect((await search("Æ[2]", { ...expectedHeaders, "x-csrf-token": "" })).status).toBe(403);
    expect((await search("Æ[2]", { ...expectedHeaders, origin: "http://localhost:3000" })).status).toBe(403);
    expect((await search("Æ[2]", expectedHeaders, "missing-project")).status).toBe(404);
  });

  it("returns a bounded first page of manuscript matches in reading order", async () => {
    const { sqlite } = await getRuntimeDatabase();
    const service = createManuscriptService(sqlite);
    const project = service.createProject({ title: "Search Limits" });
    const projectId = project.project.id;
    const scenes = Array.from({ length: MANUSCRIPT_SEARCH_RESULT_LIMIT + 1 }, (_, index) =>
      service.createScene({ chapterId: project.chapter.id, title: `Lantern ${index + 1}` }).scene,
    );
    const lastScene = scenes[scenes.length - 1];
    service.reorderHierarchy({
      projectId,
      expectedContextEpoch: service.getProjectTree(projectId).contextEpoch,
      moves: [{ id: lastScene.id, parentId: project.chapter.id, position: 0 }],
    });

    const response = await searchManuscriptRoute(makeRequest(`/api/v1/projects/${projectId}/search`, {
      method: "POST",
      headers: { origin: BASE_URL, cookie: sessionCookie, "x-csrf-token": csrfToken },
      body: JSON.stringify({ query: "lantern" }),
    }), { params: Promise.resolve({ projectId }) });
    expect(response.status).toBe(200);
    const { hits, hasMore } = await response.json();
    expect(hasMore).toBe(true);
    expect(hits.map((hit: { sceneId: string }) => hit.sceneId)).toEqual([
      lastScene.id,
      ...scenes.slice(0, MANUSCRIPT_SEARCH_RESULT_LIMIT - 1).map((scene) => scene.id),
    ]);
  });

  it("handles world-time point CRUD, scene metadata coordinates, cross-project rejection, and cross-book preservation over HTTP", async () => {
    const authHeaders = {
      origin: BASE_URL,
      cookie: sessionCookie,
      "x-csrf-token": csrfToken,
      "content-type": "application/json",
    };

    const p1 = (await (
      await createProjectRoute(
        makeRequest("/api/v1/projects", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ title: "World Time Routes P1" }),
        }),
      )
    ).json()) as {
      project: { id: string; contextEpoch: number };
      book: { id: string };
      chapter: { id: string };
      scene: { id: string };
    };

    const p2 = (await (
      await createProjectRoute(
        makeRequest("/api/v1/projects", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ title: "World Time Routes P2" }),
        }),
      )
    ).json()) as { project: { id: string }; scene: { id: string } };

    // Create points (-5 backfill, 10, 20)
    const ptNegRes = await createWorldTimePointRoute(
      makeRequest("/api/v1/world-time-points", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ projectId: p1.project.id, ordinal: -5, label: "Z-Backstory" }),
      }),
    );
    expect(ptNegRes.status).toBe(201);
    const ptNeg = (await ptNegRes.json()) as { worldTimePoint: { id: string; ordinal: number }; contextEpoch: number };

    const pt10Res = await createWorldTimePointRoute(
      makeRequest("/api/v1/world-time-points", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ projectId: p1.project.id, ordinal: 10, label: "Day Ten" }),
      }),
    );
    expect(pt10Res.status).toBe(201);
    const pt10 = (await pt10Res.json()) as { worldTimePoint: { id: string }; contextEpoch: number };

    const pt20Res = await createWorldTimePointRoute(
      makeRequest("/api/v1/world-time-points", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ projectId: p1.project.id, ordinal: 20, label: "A-Dawn" }),
      }),
    );
    expect(pt20Res.status).toBe(201);
    const pt20 = (await pt20Res.json()) as { worldTimePoint: { id: string }; contextEpoch: number };

    const foreignPtRes = await createWorldTimePointRoute(
      makeRequest("/api/v1/world-time-points", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ projectId: p2.project.id, ordinal: 10, label: "Other Project" }),
      }),
    );
    expect(foreignPtRes.status).toBe(201);
    const foreignPt = (await foreignPtRes.json()) as { worldTimePoint: { id: string } };

    // Duplicate ordinal in p1 returns 409
    const dupRes = await createWorldTimePointRoute(
      makeRequest("/api/v1/world-time-points", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ projectId: p1.project.id, ordinal: 10, label: "Duplicate Ten" }),
      }),
    );
    expect(dupRes.status).toBe(409);

    // List ordered numerically by ordinal (-5, 10, 20), not by label
    const listRes = await listWorldTimePointsRoute(
      makeRequest(`/api/v1/world-time-points?projectId=${p1.project.id}`, {
        headers: { cookie: sessionCookie },
      }),
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { worldTimePoints: Array<{ ordinal: number; label: string }> };
    expect(listBody.worldTimePoints.map((p) => p.ordinal)).toEqual([-5, 10, 20]);

    // Invalid entry > exit (20 -> 10) rejected with 422
    const invalidMetaRes = await updateSceneMetadataRoute(
      makeRequest(`/api/v1/scenes/${p1.scene.id}/metadata`, {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({
          projectId: p1.project.id,
          expectedContextEpoch: pt20.contextEpoch,
          worldEntryId: pt20.worldTimePoint.id,
          worldExitId: pt10.worldTimePoint.id,
        }),
      }),
      { params: Promise.resolve({ sceneId: p1.scene.id }) },
    );
    expect(invalidMetaRes.status).toBe(422);

    // Cross-project world point rejected with 422
    const crossMetaRes = await updateSceneMetadataRoute(
      makeRequest(`/api/v1/scenes/${p1.scene.id}/metadata`, {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({
          projectId: p1.project.id,
          expectedContextEpoch: pt20.contextEpoch,
          worldEntryId: foreignPt.worldTimePoint.id,
          worldExitId: foreignPt.worldTimePoint.id,
        }),
      }),
      { params: Promise.resolve({ sceneId: p1.scene.id }) },
    );
    expect(crossMetaRes.status).toBe(422);

    // Assign valid world coordinates (10 -> 20)
    const okMetaRes = await updateSceneMetadataRoute(
      makeRequest(`/api/v1/scenes/${p1.scene.id}/metadata`, {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({
          projectId: p1.project.id,
          expectedContextEpoch: pt20.contextEpoch,
          worldEntryId: pt10.worldTimePoint.id,
          worldExitId: pt20.worldTimePoint.id,
        }),
      }),
      { params: Promise.resolve({ sceneId: p1.scene.id }) },
    );
    expect(okMetaRes.status).toBe(200);
    const okMeta = (await okMetaRes.json()) as {
      contextEpoch: number;
      sceneDetail: { scene: { worldEntryOrdinal: number; worldExitOrdinal: number } };
    };
    expect(okMeta.sceneDetail.scene.worldEntryOrdinal).toBe(10);
    expect(okMeta.sceneDetail.scene.worldExitOrdinal).toBe(20);

    // Deleting referenced world point blocked with 409; unused negative point can be deleted after update
    const blockedDelete = await deleteWorldTimePointRoute(
      makeRequest(`/api/v1/world-time-points/${pt10.worldTimePoint.id}?projectId=${p1.project.id}`, {
        method: "DELETE",
        headers: { origin: BASE_URL, cookie: sessionCookie, "x-csrf-token": csrfToken },
      }),
      { params: Promise.resolve({ pointId: pt10.worldTimePoint.id }) },
    );
    expect(blockedDelete.status).toBe(409);

    const renameRes = await updateWorldTimePointRoute(
      makeRequest(`/api/v1/world-time-points/${ptNeg.worldTimePoint.id}`, {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ projectId: p1.project.id, label: "Childhood Intro" }),
      }),
      { params: Promise.resolve({ pointId: ptNeg.worldTimePoint.id }) },
    );
    expect(renameRes.status).toBe(200);

    const okDelete = await deleteWorldTimePointRoute(
      makeRequest(`/api/v1/world-time-points/${ptNeg.worldTimePoint.id}?projectId=${p1.project.id}`, {
        method: "DELETE",
        headers: { origin: BASE_URL, cookie: sessionCookie, "x-csrf-token": csrfToken },
      }),
      { params: Promise.resolve({ pointId: ptNeg.worldTimePoint.id }) },
    );
    expect(okDelete.status).toBe(200);
  });

  it("updates and validates scene status, colorTag, and povEntityId clearance over PATCH /metadata", async () => {
    const authHeaders = {
      origin: BASE_URL,
      cookie: sessionCookie,
      "x-csrf-token": csrfToken,
      "content-type": "application/json",
    };

    const created = (await (
      await createProjectRoute(
        makeRequest("/api/v1/projects", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ title: "Phase 1 Metadata Route Project" }),
        }),
      )
    ).json()) as {
      project: { id: string; contextEpoch: number };
      scene: { id: string };
    };

    // Valid status + colorTag update
    const patchRes = await updateSceneMetadataRoute(
      makeRequest(`/api/v1/scenes/${created.scene.id}/metadata`, {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({
          projectId: created.project.id,
          expectedContextEpoch: created.project.contextEpoch,
          status: "revision",
          colorTag: "#35674d",
          povEntityId: null,
        }),
      }),
      { params: Promise.resolve({ sceneId: created.scene.id }) },
    );
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as {
      contextEpoch: number;
      sceneDetail: { scene: { status: string; colorTag: string | null; povEntityId: string | null } };
      tree: { books: Array<{ chapters: Array<{ scenes: Array<{ status: string; colorTag: string | null }> }> }> };
    };
    expect(patched.sceneDetail.scene.status).toBe("revision");
    expect(patched.sceneDetail.scene.colorTag).toBe("#35674d");
    expect(patched.sceneDetail.scene.povEntityId).toBeNull();
    expect(patched.tree.books[0].chapters[0].scenes[0].status).toBe("revision");
    expect(patched.tree.books[0].chapters[0].scenes[0].colorTag).toBe("#35674d");

    // Stale contextEpoch rejected with 409
    const staleRes = await updateSceneMetadataRoute(
      makeRequest(`/api/v1/scenes/${created.scene.id}/metadata`, {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({
          projectId: created.project.id,
          expectedContextEpoch: created.project.contextEpoch,
          status: "locked",
        }),
      }),
      { params: Promise.resolve({ sceneId: created.scene.id }) },
    );
    expect(staleRes.status).toBe(409);

    // Invalid status rejected with 422 / 400
    const badStatusRes = await updateSceneMetadataRoute(
      makeRequest(`/api/v1/scenes/${created.scene.id}/metadata`, {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({
          projectId: created.project.id,
          expectedContextEpoch: patched.contextEpoch,
          status: "published",
        }),
      }),
      { params: Promise.resolve({ sceneId: created.scene.id }) },
    );
    expect([400, 422]).toContain(badStatusRes.status);

    // Missing/unknown povEntityId rejected
    const missingPovRes = await updateSceneMetadataRoute(
      makeRequest(`/api/v1/scenes/${created.scene.id}/metadata`, {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({
          projectId: created.project.id,
          expectedContextEpoch: patched.contextEpoch,
          povEntityId: "ent_nonexistent_pov",
        }),
      }),
      { params: Promise.resolve({ sceneId: created.scene.id }) },
    );
    expect([404, 422]).toContain(missingPovRes.status);
  });
});
