import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initializeDatabase } from "../src/db/migrations.ts";
import { openDatabaseConnection, type DatabaseConnection } from "../src/db/connection.ts";
import { createManuscriptService } from "../src/services/manuscript-service.ts";
import { createContextCompilerService } from "../src/services/context-compiler-service.ts";
import { createClipboardService } from "../src/services/clipboard-service.ts";

const migrations = fileURLToPath(new URL("../migrations/", import.meta.url));
describe("P3.3 Clipboard review", () => {
  let dir: string, db: DatabaseConnection, projectId: string, sceneId: string, revision: string;
  let manuscript: ReturnType<typeof createManuscriptService>, clipboard: ReturnType<typeof createClipboardService>;
  const epoch = () => manuscript.getProjectTree(projectId).contextEpoch;
  function prepare(task = "draft") {
    const compiled = createContextCompilerService(db.sqlite).compileSceneContext({ projectId, sceneId, sourceRevisionId: revision,
      boundary: "entry", mode: "reader_safe", task, userInstruction: "Continue", expectedContextEpoch: epoch(), providerId: "clipboard" });
    return clipboard.prepare({ contextId: compiled.contextId });
  }
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "novel-clipboard-"));
    await initializeDatabase(dir, migrations);
    db = openDatabaseConnection(dir); manuscript = createManuscriptService(db.sqlite); clipboard = createClipboardService(db.sqlite);
    const created = manuscript.createProject({ title: "Fixture" }); projectId = created.project.id; sceneId = created.scene.id;
    const point = manuscript.createWorldTimePoint({ projectId, ordinal: 1, label: "Start" }).worldTimePoint.id;
    manuscript.updateSceneMetadata({ sceneId, expectedContextEpoch: epoch(), worldEntryId: point, worldExitId: point });
    manuscript.createEntity({ projectId, kind: "character", authorLabel: "PRIVATE_LABEL", authorNotes: "PRIVATE_SECRET" });
    const saved = manuscript.saveSceneDocument({ sceneId, projectId, baseRevisionId: created.initialRevision.id, clientMutationId: "seed-text", document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Original prose" }] }] } });
    revision = saved.revisionId;
  });
  afterEach(() => { db?.close(); rmSync(dir, { recursive: true, force: true }); });
  it("persists the request, imports without editing, and applies only on explicit replacement", () => {
    const request = prepare();
    expect(JSON.parse(request.requestText).messages).toHaveLength(2);
    expect(request.requestText).not.toContain("PRIVATE_");
    expect(manuscript.getScene(sceneId).currentRevision.proseText).toBe("Original prose");
    db.close(); db = openDatabaseConnection(dir); manuscript = createManuscriptService(db.sqlite); clipboard = createClipboardService(db.sqlite);
    expect(clipboard.list(projectId, sceneId)[0].id).toBe(request.requestId);
    clipboard.importResponse(request.requestId, { responseText: "New" });
    expect(manuscript.getScene(sceneId).currentRevision.proseText).toBe("Original prose");
    const result = clipboard.apply(request.requestId, { action: "replace", from: 1, to: 9 });
    expect(result.proseText).toBe("New prose");
    expect(manuscript.getScene(sceneId).currentRevision.reason).toBe("ai_accepted");
    expect(() => clipboard.apply(request.requestId, { action: "replace", from: 1, to: 4 })).toThrow();
  });
  it("inserts at the cursor without replacing adjacent author text", () => {
    const request = prepare(); clipboard.importResponse(request.requestId, { responseText: "Added " });
    expect(clipboard.apply(request.requestId, { action: "insert", from: 1, to: 1 }).proseText).toBe("Added Original prose");
  });
  it("preserves line breaks and rejects invalid selections without changing the scene", () => {
    const request = prepare(); clipboard.importResponse(request.requestId, { responseText: "First\nSecond" });
    expect(() => clipboard.apply(request.requestId, { action: "replace", from: 1, to: 1 })).toThrow();
    expect(manuscript.getScene(sceneId).currentRevision.proseText).toBe("Original prose");
    expect(clipboard.apply(request.requestId, { action: "insert", from: 1, to: 1 }).proseText).toBe("First\nSecondOriginal prose");
  });
  it("keeps stale responses for comparison and refuses to alter newer prose", () => {
    const request = prepare();
    manuscript.saveSceneDocument({ sceneId, projectId, baseRevisionId: revision, clientMutationId: "new-draft", document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Author draft" }] }] } });
    expect(clipboard.importResponse(request.requestId, { responseText: "Stale suggestion" }).stale).toBe(true);
    expect(() => clipboard.apply(request.requestId, { action: "insert", from: 1, to: 1 })).toThrowError(expect.objectContaining({ code: "CONTEXT_STALE" }));
    expect(manuscript.getScene(sceneId).currentRevision.proseText).toBe("Author draft");
    expect(clipboard.list(projectId, sceneId)[0].responseText).toBe("Stale suggestion");
  });
  it("rejects malformed extraction output without creating proposals or changing canon", () => {
    const request = prepare("extract");
    expect(() => clipboard.importResponse(request.requestId, { responseText: "not json" })).toThrow();
    expect(db.sqlite.prepare("SELECT count(*) AS n FROM extraction_items").get()).toEqual({ n: 0 });
    expect(db.sqlite.prepare("SELECT count(*) AS n FROM canon_heads").get()).toEqual({ n: 0 });
    expect(clipboard.list(projectId, sceneId)[0].status).toBe("awaiting_import");
  });
  it("rejects structured output in a prose request and checks freshness before copying", () => {
    const request = prepare();
    expect(() => clipboard.importResponse(request.requestId, { responseText: '{"schema_version":1}' })).toThrow();
    expect(clipboard.check(request.requestId).current).toBe(true);
    manuscript.createWorldTimePoint({ projectId, ordinal: 2, label: "Changed context" });
    expect(() => clipboard.check(request.requestId)).toThrowError(expect.objectContaining({ code: "CONTEXT_STALE" }));
    clipboard.importResponse(request.requestId, { responseText: "Keep for review" });
    expect(() => clipboard.apply(request.requestId, { action: "insert", from: 1, to: 1 })).toThrowError(expect.objectContaining({ code: "CONTEXT_STALE" }));
    expect(manuscript.getScene(sceneId).currentRevision.proseText).toBe("Original prose");
  });
});


describe("Phase 2 multi-block diff and selective hunk apply", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const { openDatabaseConnection } = await import("../src/db/connection.ts");
  const { initializeDatabase } = await import("../src/db/migrations.ts");
  const { buildProseDiff } = await import("../src/domain/prose-diff.ts");
  const { createClipboardService } = await import("../src/services/clipboard-service.ts");
  const { createContextCompilerService } = await import("../src/services/context-compiler-service.ts");
  const { createManuscriptService } = await import("../src/services/manuscript-service.ts");

  it("supports multi-paragraph replacement, partial hunk accept, and preserves sceneBeat nodes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "novel-clipboard-p2-"));
    const migrationsDir = fileURLToPath(new URL("../migrations/", import.meta.url));
    try {
      await initializeDatabase(dir, migrationsDir);
      const db = openDatabaseConnection(dir);
      try {
        const manuscript = createManuscriptService(db.sqlite);
        const created = manuscript.createProject({ title: "Harbor Watch" });
        const pt = manuscript.createWorldTimePoint({
          projectId: created.project.id,
          ordinal: 1,
          label: "Midnight",
        }).worldTimePoint;
        manuscript.updateSceneMetadata({
          sceneId: created.scene.id,
          expectedContextEpoch: manuscript.getProjectTree(created.project.id).contextEpoch,
          worldEntryId: pt.id,
          worldExitId: pt.id,
        });
        const initialDoc = {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "First bell tolled." }] },
            { type: "paragraph", content: [{ type: "text", text: "Second rope snapped." }] },
            {
              type: "sceneBeat",
              attrs: { beatId: "bt_keep", summary: "Keep beat intact", status: "planned", worldTimePointId: null },
            },
          ],
        };
        const saved = manuscript.saveSceneDocument({
          sceneId: created.scene.id,
          projectId: created.project.id,
          baseRevisionId: created.initialRevision.id,
          clientMutationId: "seed-p2",
          document: initialDoc,
        });

        const selectedBefore = "First bell tolled.\n\nSecond rope snapped.";
        const suggestedAfter = "First horn blared.\n\nSecond chain held.";
        const diff = buildProseDiff(selectedBefore, suggestedAfter);
        expect(diff.hunks.length).toBeGreaterThanOrEqual(2);

        const compiler = createContextCompilerService(db.sqlite);
        const suggestions = createClipboardService(db.sqlite);

        const compiled1 = compiler.compileSceneContext({
          projectId: created.project.id,
          sceneId: created.scene.id,
          sourceRevisionId: saved.revisionId,
          expectedContextEpoch: manuscript.getProjectTree(created.project.id).contextEpoch,
          mode: "reader_safe",
          boundary: "entry",
          task: "revise",
          userInstruction: "Tighten verbs",
          selectedProse: selectedBefore,
          providerId: "clipboard",
        });
        const prep1 = suggestions.prepare({ contextId: compiled1.contextId });
        suggestions.importResponse(prep1.requestId, { responseText: suggestedAfter });

        const p1HunkIds = diff.hunks
          .filter((h) => h.added === "horn" || h.added === "blared")
          .map((h) => h.id);
        expect(p1HunkIds).toHaveLength(2);
        // Paragraphs in PM: doc > p1(1..19), p2(21..41), sceneBeat(42..43) -> to = 41
        const partial = suggestions.apply(prep1.requestId, {
          action: "replace",
          from: 1,
          to: 41,
          acceptedHunkIds: p1HunkIds,
        });
        expect(partial.proseText).toBe("First horn blared.\nSecond rope snapped.");
        expect(partial.document.content.some((n) => n.type === "sceneBeat")).toBe(true);

        // Full multi-block replace across both paragraphs also works and keeps sceneBeat
        const compiled2 = compiler.compileSceneContext({
          projectId: created.project.id,
          sceneId: created.scene.id,
          sourceRevisionId: partial.revisionId,
          expectedContextEpoch: manuscript.getProjectTree(created.project.id).contextEpoch,
          mode: "reader_safe",
          boundary: "entry",
          task: "revise",
          userInstruction: "Apply full rewrite",
          selectedProse: partial.proseText.replace("\n", "\n\n"),
          providerId: "clipboard",
        });
        const prep2 = suggestions.prepare({ contextId: compiled2.contextId });
        suggestions.importResponse(prep2.requestId, { responseText: suggestedAfter });

        // Reject crossing sceneBeat boundary
        expect(() =>
          suggestions.apply(prep2.requestId, { action: "replace", from: 1, to: 42 }),
        ).toThrow();

        const fullApplied = suggestions.apply(prep2.requestId, {
          action: "replace",
          from: 1,
          to: 41,
        });
        expect(fullApplied.proseText).toBe("First horn blared.\nSecond chain held.");
        expect(fullApplied.document.content.filter((n) => n.type === "paragraph")).toHaveLength(2);
        expect(fullApplied.document.content.some((n) => n.type === "sceneBeat")).toBe(true);
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
