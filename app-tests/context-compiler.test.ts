import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initializeDatabase } from "../src/db/migrations.ts";
import { openDatabaseConnection, type DatabaseConnection } from "../src/db/connection.ts";
import { createManuscriptService } from "../src/services/manuscript-service.ts";
import { createCanonService } from "../src/services/canon-service.ts";
import { createContextCompilerService } from "../src/services/context-compiler-service.ts";
import { createPassageService } from "../src/services/passage-service.ts";

const migrations = fileURLToPath(new URL("../migrations/", import.meta.url));
describe("P3.2 compiler snapshots and payloads", () => {
  let dir: string, db: DatabaseConnection;
  let manuscript: ReturnType<typeof createManuscriptService>;
  let compiler: ReturnType<typeof createContextCompilerService>;
  let projectId: string, sceneId: string, pov: string, revision: string;
  const epoch = () => manuscript.getProjectTree(projectId).contextEpoch;
  const input = () => ({ projectId, sceneId, sourceRevisionId: revision, boundary: "entry", mode: "strict_pov", povEntityId: pov, task: "draft", userInstruction: "Continue the journey", expectedContextEpoch: epoch(), maxInputTokens: 8000, reserveOutputTokens: 1000 });
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "novel-compiler-"));
    await initializeDatabase(dir, migrations);
    db = openDatabaseConnection(dir);
    manuscript = createManuscriptService(db.sqlite);
    compiler = createContextCompilerService(db.sqlite);
    const created = manuscript.createProject({ title: "SECRET_TITLE" });
    projectId = created.project.id; sceneId = created.scene.id; revision = created.initialRevision.id;
    const point = manuscript.createWorldTimePoint({ projectId, ordinal: 10, label: "SECRET_WORLD_LABEL" }).worldTimePoint.id;
    manuscript.updateSceneMetadata({ sceneId, expectedContextEpoch: epoch(), worldEntryId: point, worldExitId: point });
    pov = manuscript.createEntity({ projectId, kind: "character", authorLabel: "SECRET_LABEL", authorNotes: "SECRET_NOTE" }).entity.id;
    createCanonService(db.sqlite).commit({ projectId, expectedContextEpoch: epoch(), idempotencyKey: "facts", operations: [
      { op: "create", fact: { kind: "name", subjectEntityId: pov, predicate: "display_name", value: { text: "Mara" }, temporalMode: "atemporal", revealBoundaryId: created.project.projectStartBoundaryId, audience: "public" } },
      { op: "create", operationId: "hidden", fact: { kind: "lore", predicate: "rule", value: { text: "SECRET_CANON" }, temporalMode: "atemporal", revealBoundaryId: created.project.projectStartBoundaryId, audience: "author" } },
      { op: "create", fact: { kind: "lore", predicate: "rule", value: { text: "SECRET_DERIVED" }, temporalMode: "atemporal", revealBoundaryId: created.project.projectStartBoundaryId, audience: "public", dependencies: [{ operationId: "hidden" }] } },
    ] });
  });
  afterEach(() => { db?.close(); rmSync(dir, { recursive: true, force: true }); });

  it("returns deterministic isolated bundles without author labels or withheld text", () => {
    const first = compiler.compileSceneContext(input());
    expect(compiler.compileSceneContext(input())).toEqual(first);
    expect(JSON.stringify(first)).not.toContain("SECRET_");
    expect(JSON.stringify(first.messages)).toContain("Mara");
    expect(first.totalEstimatedTokens).toBeLessThanOrEqual(first.budget.availableInput);
    const reader = compiler.compileSceneContext({ ...input(), mode: "reader_safe" });
    const plan = compiler.compileSceneContext({ ...input(), mode: "author_planning", planningMaterial: "A possible future" });
    const after = compiler.compileSceneContext({ ...input(), boundary: "exit" });
    expect(new Set([first.fingerprint, reader.fingerprint, plan.fingerprint, after.fingerprint]).size).toBe(4);
    expect(JSON.stringify(plan.messages)).toContain("Author-selected plan; not established fact");
    expect(() => compiler.compileSceneContext({ ...input(), planningMaterial: "future" })).toThrow();
    expect(compiler.getCurrentBundle(first.contextId)).toEqual(first);
    first.messages[0].content = "tampered";
    expect(compiler.getCurrentBundle(first.contextId).messages[0].content).not.toBe("tampered");
  });
  it("rejects oversized mandatory material and stale pinned snapshots", () => {
    expect(() => compiler.compileSceneContext({ ...input(), selectedProse: "X".repeat(1000), maxInputTokens: 500, reserveOutputTokens: 50 })).toThrowError(expect.objectContaining({ code: "CONTEXT_BUDGET_EXCEEDED" }));
    const bundle = compiler.compileSceneContext(input());
    manuscript.saveSceneDocument({ sceneId, baseRevisionId: revision, clientMutationId: "save", document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Changed prose" }] }] } });
    expect(() => compiler.getCurrentBundle(bundle.contextId)).toThrowError(expect.objectContaining({ code: "CONTEXT_STALE" }));
    expect(() => compiler.compileSceneContext({ ...input(), expectedContextEpoch: epoch() })).toThrowError(expect.objectContaining({ code: "CONTEXT_STALE" }));
  });
  it("rejects a change committed by another connection during the read snapshot", () => {
    const other = openDatabaseConnection(dir);
    const original = db.sqlite.prepare.bind(db.sqlite);
    let changed = false;
    const spy = vi.spyOn(db.sqlite, "prepare").mockImplementation((sql: string) => {
      if (!changed && sql.includes("FROM context_passages AS p")) {
        changed = true;
        createManuscriptService(other.sqlite).createWorldTimePoint({ projectId, ordinal: 99, label: "Concurrent change" });
      }
      return original(sql);
    });
    try {
      expect(() => compiler.compileSceneContext(input())).toThrowError(expect.objectContaining({ code: "CONTEXT_STALE" }));
      expect(changed).toBe(true);
    } finally { spy.mockRestore(); other.close(); }
  });
  it("includes only reviewed eligible passages and pins their provenance", () => {
    const source = manuscript.createScene({ chapterId: manuscript.getProjectTree(projectId).books[0].chapters[0].id, title: "source" });
    const point = manuscript.createWorldTimePoint({ projectId, ordinal: 5, label: "earlier" }).worldTimePoint.id;
    manuscript.updateSceneMetadata({ sceneId: source.scene.id, expectedContextEpoch: epoch(), worldEntryId: point, worldExitId: point });
    // Move the earlier source before the target in reader order.
    manuscript.reorderHierarchy({ projectId, expectedContextEpoch: epoch(), moves: [{ id: source.scene.id, parentId: source.scene.chapterId, position: 0 }] });
    const passages = createPassageService(db.sqlite);
    const approved = passages.draft({ projectId, sourceRevisionId: source.initialRevision.id, kind: "summary", text: "A journey begins.", audience: "public", expectedContextEpoch: epoch(), idempotencyKey: "draft-safe" });
    passages.review(approved.passageId, { projectId, expectedContextEpoch: epoch(), idempotencyKey: "review-safe", action: "approve" });
    const secret = passages.draft({ projectId, sourceRevisionId: source.initialRevision.id, kind: "summary", text: "journey SECRET_PASSAGE", audience: "author", expectedContextEpoch: epoch(), idempotencyKey: "draft-secret" });
    passages.review(secret.passageId, { projectId, expectedContextEpoch: epoch(), idempotencyKey: "review-secret", action: "approve" });
    const bundle = compiler.compileSceneContext(input());
    expect(JSON.stringify(bundle)).toContain("A journey begins.");
    expect(JSON.stringify(bundle)).not.toContain("SECRET_PASSAGE");
    expect(bundle.safeTrace).toContainEqual(expect.objectContaining({ passageId: approved.passageId, sourceRevisionId: source.initialRevision.id }));
    db.sqlite.prepare("UPDATE context_passages_fts SET text = ? WHERE passage_id = ?").run("journey SECRET_DIFFERENT_INDEX", secret.passageId);
    expect(compiler.compileSceneContext(input())).toEqual(bundle);
    const mandatoryOnly = compiler.compileSceneContext({ ...input(), maxInputTokens: bundle.totalEstimatedTokens + 627, reserveOutputTokens: 500 });
    expect(mandatoryOnly.omittedCounts.budget).toBe(1);
    expect(JSON.stringify(mandatoryOnly)).not.toContain("A journey begins.");
    const explicitlySelected = compiler.compileSceneContext({ ...input(), selectedProse: "DELIBERATE_SECRET" });
    expect(JSON.stringify(explicitlySelected)).toContain("DELIBERATE_SECRET");
    expect(explicitlySelected.safeTrace).toContainEqual(expect.objectContaining({ section: "Author-selected current prose", reason: "explicit" }));
  });
});


describe("Phase 2 subtractive context exclusions", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const { openDatabaseConnection } = await import("../src/db/connection.ts");
  const { initializeDatabase } = await import("../src/db/migrations.ts");
  const { createCanonService } = await import("../src/services/canon-service.ts");
  const { createContextCompilerService } = await import("../src/services/context-compiler-service.ts");
  const { createManuscriptService } = await import("../src/services/manuscript-service.ts");
  const { createPassageService } = await import("../src/services/passage-service.ts");

  it("excludes author-selected fact versions and passages strictly after eligibility checks", async () => {
    const dir = mkdtempSync(join(tmpdir(), "novel-ctx-excl-"));
    const migrationsDir = fileURLToPath(new URL("../migrations/", import.meta.url));
    try {
      await initializeDatabase(dir, migrationsDir);
      const db = openDatabaseConnection(dir);
      try {
        const manuscript = createManuscriptService(db.sqlite);
        const created = manuscript.createProject({ title: "Context Exclusion Novel" });
        const projectId = created.project.id;
        const tree = manuscript.getProjectTree(projectId);
        const boundary = db.sqlite
          .prepare("SELECT id FROM scene_boundaries WHERE project_id = ? AND kind = 'project_start'")
          .pluck()
          .get(projectId) as string;
        const pt = manuscript.createWorldTimePoint({ projectId, ordinal: 1, label: "Day 1" }).worldTimePoint;
        const pt2 = manuscript.createWorldTimePoint({ projectId, ordinal: 2, label: "Day 2" }).worldTimePoint;
        const priorScene = created;
        manuscript.updateSceneMetadata({
          sceneId: priorScene.scene.id,
          expectedContextEpoch: manuscript.getProjectTree(projectId).contextEpoch,
          worldEntryId: pt.id,
          worldExitId: pt.id,
        });
        const targetScene = manuscript.createScene({
          chapterId: created.chapter.id,
          title: "Next day scene",
        });
        manuscript.updateSceneMetadata({
          sceneId: targetScene.scene.id,
          expectedContextEpoch: manuscript.getProjectTree(projectId).contextEpoch,
          worldEntryId: pt2.id,
          worldExitId: pt2.id,
        });

        const passages = createPassageService(db.sqlite);
        const draftPassage = passages.draft({
          projectId,
          sourceRevisionId: priorScene.initialRevision.id,
          text: "PASSAGE_DROP_FOG drifts over the harbor seawall.",
          kind: "summary",
          audience: "public",
          expectedContextEpoch: manuscript.getProjectTree(projectId).contextEpoch,
          idempotencyKey: "ctx-excl-passage-draft",
        });
        passages.review(draftPassage.passageId, {
          projectId,
          expectedContextEpoch: manuscript.getProjectTree(projectId).contextEpoch,
          action: "approve",
          idempotencyKey: "ctx-excl-passage-approve",
        });

        const canon = createCanonService(db.sqlite);
        const committed = canon.commit({
          projectId,
          expectedContextEpoch: manuscript.getProjectTree(projectId).contextEpoch,
          idempotencyKey: "ctx-excl-facts",
          message: "Seed two public facts",
          operations: [
            {
              op: "create",
              fact: {
                kind: "proposition",
                predicate: "",
                subjectEntityId: null,
                objectEntityId: null,
                targetVersion: null,
                value: { claim: "FACT_KEEP_BEACON", truth: "true" },
                temporalMode: "world",
                worldFromId: pt.id,
                worldToId: null,
                revealBoundaryId: boundary,
                hideBoundaryId: null,
                audience: "public",
                sourceRevisionId: null,
                evidence: [],
                dependencies: [],
                participants: [],
              },
            },
            {
              op: "create",
              fact: {
                kind: "proposition",
                predicate: "",
                subjectEntityId: null,
                objectEntityId: null,
                targetVersion: null,
                value: { claim: "FACT_DROP_LANTERN", truth: "true" },
                temporalMode: "world",
                worldFromId: pt.id,
                worldToId: null,
                revealBoundaryId: boundary,
                hideBoundaryId: null,
                audience: "public",
                sourceRevisionId: null,
                evidence: [],
                dependencies: [],
                participants: [],
              },
            },
          ],
        });
        const dropVersionId = committed.heads[1].versionId;

        const compiler = createContextCompilerService(db.sqlite);
        const common = {
          projectId,
          sceneId: targetScene.scene.id,
          sourceRevisionId: targetScene.initialRevision.id,
          expectedContextEpoch: manuscript.getProjectTree(projectId).contextEpoch,
          mode: "reader_safe" as const,
          boundary: "entry" as const,
          task: "draft" as const,
          userInstruction: "Describe the harbor seawall.",
          providerId: "clipboard" as const,
        };

        const baseline = compiler.compileSceneContext(common);
        expect(JSON.stringify(baseline.messages)).toContain("FACT_KEEP_BEACON");
        expect(JSON.stringify(baseline.messages)).toContain("FACT_DROP_LANTERN");
        expect(JSON.stringify(baseline.messages)).toContain("PASSAGE_DROP_FOG");

        const filtered = compiler.compileSceneContext({
          ...common,
          excludedVersionIds: [dropVersionId],
          excludedPassageIds: [draftPassage.passageId],
        });
        expect(JSON.stringify(filtered.messages)).toContain("FACT_KEEP_BEACON");
        expect(JSON.stringify(filtered.messages)).not.toContain("FACT_DROP_LANTERN");
        expect(JSON.stringify(filtered.messages)).not.toContain("PASSAGE_DROP_FOG");
        expect(filtered.fingerprint).not.toBe(baseline.fingerprint);
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
