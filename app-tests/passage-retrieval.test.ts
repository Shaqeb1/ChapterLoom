import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabaseConnection, type DatabaseConnection } from "../src/db/connection.ts";
import { initializeDatabase } from "../src/db/migrations.ts";
import { literalPassageQuery } from "../src/domain/passage-retrieval.ts";
import { createCanonService } from "../src/services/canon-service.ts";
import { createManuscriptService } from "../src/services/manuscript-service.ts";
import { createPassageService } from "../src/services/passage-service.ts";

const migrationsDir = fileURLToPath(new URL("../migrations/", import.meta.url));

describe("P3.1 passage approval and retrieval", () => {
  let dataDir: string;
  let conn: DatabaseConnection;
  let manuscript: ReturnType<typeof createManuscriptService>;
  let passages: ReturnType<typeof createPassageService>;
  let fixture: ReturnType<typeof seed>;
  let key: number;

  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "novel-studio-passages-"));
    await initializeDatabase(dataDir, migrationsDir);
    conn = openDatabaseConnection(dataDir);
    manuscript = createManuscriptService(conn.sqlite);
    passages = createPassageService(conn.sqlite);
    fixture = seed();
    key = 0;
  });

  afterEach(() => {
    conn?.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  function seed() {
    const project = manuscript.createProject({ title: "UNSAFE_TITLE_SENTINEL" });
    const projectId = project.project.id;
    const start = project.project.projectStartBoundaryId;
    const epoch = () => manuscript.getProjectTree(projectId).contextEpoch;
    const points = new Map([10, 11, 20, 21, 30, 31, 40, 41, 90, 91].map((ordinal) => [ordinal,
      manuscript.createWorldTimePoint({ projectId, ordinal, label: `UNSAFE_COORDINATE_SENTINEL ${ordinal}` }).worldTimePoint.id]));

    function timed(scene: typeof project.scene, entry: number, exit: number) {
      manuscript.updateSceneMetadata({ sceneId: scene.id, expectedContextEpoch: epoch(), worldEntryId: points.get(entry), worldExitId: points.get(exit) });
      return scene.id;
    }
    const early = timed(project.scene, 20, 21);
    const wrongWorld = timed(manuscript.createScene({ chapterId: project.chapter.id, title: "Before in reader order" }).scene, 90, 91);
    const observer = timed(manuscript.createScene({ chapterId: project.chapter.id, title: "UNSAFE_SCENE_SENTINEL" }).scene, 30, 31);
    const lateFlashback = timed(manuscript.createScene({ chapterId: project.chapter.id, title: "Late flashback" }).scene, 10, 11);
    const future = timed(manuscript.createScene({ chapterId: project.chapter.id, title: "Later scene" }).scene, 40, 41);
    const mara = manuscript.createEntity({ projectId, kind: "character", authorLabel: "UNSAFE_LABEL_SENTINEL", authorNotes: "UNSAFE_NOTES_SENTINEL" }).entity.id;
    const elias = manuscript.createEntity({ projectId, kind: "character", authorLabel: "Elias" }).entity.id;
    const scope = { temporalMode: "atemporal", revealBoundaryId: start, audience: "public" };
    const name = (predicate: string, text: string) => ({ ...scope, kind: "name", subjectEntityId: mara, predicate, value: { text } });
    const lore = (text: string) => ({ ...scope, kind: "lore", predicate: "rule", value: { text } });
    const receipt = createCanonService(conn.sqlite).commit({ projectId, expectedContextEpoch: epoch(), idempotencyKey: "names-and-lore",
      operations: Object.entries({
        mara: name("display_name", "Mara"),
        skylark: name("alias", "Skylark"),
        hidden: { ...name("alias", "HIDDEN_ALIAS_SENTINEL"), revealBoundaryId: manuscript.getScene(future).scene.exitBoundaryId },
        hiddenLore: { ...lore("HIDDEN_CANON_SENTINEL"), audience: "author" },
        indirect: { ...lore("INDIRECT_CANON_SENTINEL"), dependencies: [{ operationId: "hiddenLore" }] },
        indirectName: { ...name("alias", "INDIRECT_ALIAS_SENTINEL"), dependencies: [{ operationId: "hiddenLore" }] },
        safe: lore("The signal calls the ferryman."),
      }).map(([operationId, fact]) => ({ op: "create", operationId, fact })) });
    const versions = new Map(receipt.heads.map(({ operationId, versionId }) => [operationId, versionId]));
    return { projectId, early, wrongWorld, observer, lateFlashback, future, mara, elias, versions, points, epoch };
  }

  function current(sceneId: string) { return manuscript.getScene(sceneId).currentRevision.id; }

  function save(sceneId: string, prose: string, bold = false) {
    return manuscript.saveSceneDocument({ sceneId, baseRevisionId: current(sceneId), clientMutationId: `save-${++key}`,
      document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: prose,
        ...(bold && { marks: [{ type: "bold" }] }) }] }] } });
  }

  function draftInput(sceneId: string, text: string, overrides: Record<string, unknown> = {}) {
    return { projectId: fixture.projectId, sourceRevisionId: current(sceneId), text, kind: "summary", audience: "public",
      expectedContextEpoch: fixture.epoch(), idempotencyKey: `draft-${++key}`, ...overrides };
  }

  function reviewInput(overrides: Record<string, unknown> = {}) {
    return { projectId: fixture.projectId, expectedContextEpoch: fixture.epoch(), action: "approve", idempotencyKey: `review-${++key}`, ...overrides };
  }

  function approve(sceneId: string, text: string, overrides: Record<string, unknown> = {}) {
    const draft = passages.draft(draftInput(sceneId, text, overrides));
    return passages.review(draft.passageId, reviewInput());
  }

  function retrieve(query = "signal", overrides: Record<string, unknown> = {}) {
    return passages.retrieve({ projectId: fixture.projectId, sceneId: fixture.observer, boundary: "entry", mode: "strict_pov",
      povEntityId: fixture.mara, query, expectedContextEpoch: fixture.epoch(), ...overrides });
  }

  it("ranks only approved passages within both timelines, through the correct audience and dependency gates", () => {
    const { early, wrongWorld, observer, lateFlashback, future, mara, elias, versions } = fixture;
    save(early, "Skylark watched for the signal. signal RAW_EARLY_PROSE_SENTINEL");
    save(future, "signal FUTURE_PROSE_SENTINEL");
    const excerpt = approve(early, "Skylark watched for the signal.", { kind: "excerpt", dependencyIds: [versions.get("safe")] });
    const pov = approve(early, "signal POV_ELIGIBLE", { audience: "pov", povEntityId: mara });
    const reader = approve(early, "signal READER_ONLY_SENTINEL", { audience: "reader" });
    approve(early, "signal WRONG_POV_SENTINEL", { audience: "pov", povEntityId: elias });
    approve(early, "signal AUTHOR_PASSAGE_SENTINEL", { audience: "author" });
    approve(early, "signal DEPENDENCY_SENTINEL", { dependencyIds: [versions.get("hiddenLore")] });
    approve(early, "signal TRANSITIVE_DEPENDENCY_SENTINEL", { dependencyIds: [versions.get("indirect")] });
    approve(early, "HIDDEN_ALIAS_SENTINEL");
    approve(early, "INDIRECT_ALIAS_SENTINEL");
    const sameScene = approve(observer, "signal CURRENT_ENDING_SENTINEL", { revealBoundaryId: manuscript.getScene(observer).scene.entryBoundaryId });
    const later = approve(future, "signal FUTURE_PROSE_SENTINEL", { kind: "excerpt" });
    approve(wrongWorld, "signal FUTURE_WORLD_SENTINEL");
    approve(lateFlashback, "signal FLASHBACK_REVEAL_SENTINEL");
    passages.draft(draftInput(early, "signal PENDING_SENTINEL"));
    const rejected = passages.draft(draftInput(early, "signal REJECTED_SENTINEL"));
    passages.review(rejected.passageId, reviewInput({ action: "reject" }));

    const strict = retrieve();
    expect(strict.passages.map(({ passageId }) => passageId).sort()).toEqual([excerpt.passageId, pov.passageId].sort());
    expect(strict.safeTrace).toContainEqual({ passageId: excerpt.passageId, sourceRevisionId: current(early), sourceVersionIds: [versions.get("safe")], reason: "retrieval" });
    expect(JSON.stringify(strict)).not.toMatch(/SENTINEL|unsafe|hidden/i);
    expect(retrieve("Mara").passages.map(({ passageId }) => passageId)).toEqual([excerpt.passageId]);
    expect(retrieve("Amara").passages).toEqual([]);
    expect(retrieve("signal", { mode: "reader_safe" }).passages.map(({ passageId }) => passageId).sort()).toEqual([reader.passageId, excerpt.passageId].sort());
    expect(retrieve("signal", { boundary: "exit" }).passages.map(({ passageId }) => passageId)).toContain(sameScene.passageId);
    expect(retrieve("signal", { sceneId: lateFlashback }).passages).toEqual([]);
    expect(retrieve("signal", { sceneId: future, boundary: "exit" }).passages.map(({ passageId }) => passageId)).toContain(later.passageId);
    expect(passages.list(fixture.projectId).passages.map(({ text }) => text)).toContain("signal REJECTED_SENTINEL");
  });

  it("keeps the complete result invariant when excluded FTS text changes", () => {
    const { early, future, projectId } = fixture;
    approve(early, "signal harbor signal");
    approve(early, "signal shore lantern");
    approve(early, "harbor ledger");
    const before = retrieve();
    expect(before.passages.map(({ text }) => text)).toEqual(["signal harbor signal", "signal shore lantern"]);
    const withheld = approve(future, "signal signal signal RANKING_HIDDEN_SENTINEL");
    const { contextEpoch, ...after } = retrieve();
    expect(contextEpoch).toBe(before.contextEpoch + 1);
    const { contextEpoch: _originalEpoch, ...original } = before;
    expect(after).toEqual(original);

    const pending = passages.draft(draftInput(early, "harbor RANKING_PENDING_SENTINEL"));
    const baseline = retrieve("signal harbor");
    conn.sqlite.prepare("UPDATE context_passages SET text = ? WHERE project_id = ? AND id = ?")
      .run("signal signal signal harbor HIDDEN_CHANGED_SENTINEL", projectId, pending.passageId);
    const matches = conn.sqlite.prepare("SELECT passage_id FROM context_passages_fts WHERE context_passages_fts MATCH ?").pluck().all("signal");
    expect(matches).toEqual(expect.arrayContaining([pending.passageId, withheld.passageId]));
    expect(retrieve("signal harbor")).toEqual(baseline);
    expect(JSON.stringify(baseline)).not.toMatch(/RANKING_|HIDDEN_CHANGED/);
  });

  it("excludes stale revisions, changed world coverage and unsupported multi-scene coverage even with fresh flags", () => {
    const { early, future, observer, projectId, points } = fixture;
    const original = approve(early, "signal STALE_SUMMARY_SENTINEL");
    const pending = passages.draft(draftInput(early, "signal STALE_DRAFT_SENTINEL"));
    save(early, "An updated source revision.");
    expect(() => passages.review(pending.passageId, reviewInput())).toThrow(expect.objectContaining({ code: "SOURCE_REVISION_STALE" }));
    conn.sqlite.prepare("UPDATE context_passages SET freshness = 'valid' WHERE id = ?").run(original.passageId);
    const source = manuscript.getScene(early).scene;
    const newPassage = approve(early, "signal MOVED_WORLD_SENTINEL");
    const laterExit = manuscript.getScene(future).scene.exitBoundaryId;
    conn.sqlite.prepare(`INSERT INTO context_passages
      (id, project_id, source_revision_id, text, kind, audience, reveal_boundary_id, covers_through_boundary_id, world_through_id, approval)
      VALUES ('legacy-chapter-summary', ?, ?, 'signal MULTI_SCENE_COVERAGE_SENTINEL', 'summary', 'public', ?, ?, ?, 'approved')`)
      .run(projectId, current(early), source.exitBoundaryId, laterExit, points.get(41));
    expect(retrieve().passages.map(({ passageId }) => passageId)).toEqual([newPassage.passageId]);
    expect(JSON.stringify(retrieve("signal", { sceneId: future, boundary: "exit" }))).not.toContain("MULTI_SCENE_COVERAGE_SENTINEL");
    manuscript.updateSceneMetadata({ sceneId: early, expectedContextEpoch: fixture.epoch(), worldExitId: points.get(30) });
    const after = retrieve("signal", { sceneId: observer });
    expect(after.passages).toEqual([]);
    expect(after.safeTrace).toEqual([]);
    expect(JSON.stringify(after)).not.toMatch(/STALE_|MOVED_WORLD_|MULTI_SCENE_/);
  });

  it("requires explicit, idempotent approval, protects history, and rejects invalid or foreign sources", () => {
    const { early, future, projectId, versions, epoch } = fixture;
    const foreign = manuscript.createProject({ title: "Other manuscript" });
    const foreignRevision = current(foreign.scene.id);
    const foreignSceneInput = draftInput(early, "passage", { sourceRevisionId: foreignRevision });
    expect(() => passages.draft(foreignSceneInput)).toThrow(expect.objectContaining({ code: "CROSS_PROJECT_REFERENCE" }));
    expect(() => passages.draft(draftInput(early, "absent text", { kind: "excerpt" }))).toThrow(/saved source revision/);
    expect(() => passages.draft(draftInput(early, "passage", { revealBoundaryId: manuscript.getScene(future).scene.exitBoundaryId }))).toThrow(/at or before/);
    const input = draftInput(early, "signal reviewable text", { dependencyIds: [versions.get("safe")] });
    const draft = passages.draft(input);
    expect(passages.draft(input)).toEqual(draft);
    expect(retrieve().passages).toEqual([]);
    const review = reviewInput();
    const approved = passages.review(draft.passageId, review);
    expect(passages.review(draft.passageId, review)).toEqual(approved);
    expect(approved.contextEpoch).toBe(draft.contextEpoch + 1);
    expect(conn.sqlite.prepare("SELECT action FROM canon_commits WHERE id = ?").pluck().get(approved.commitId)).toBe("approve_passage");
    expect(conn.sqlite.prepare("SELECT COUNT(*) FROM canon_versions WHERE commit_id = ?").pluck().get(approved.commitId)).toBe(0);
    expect(() => conn.sqlite.prepare("UPDATE context_passages SET text = 'changed' WHERE id = ?").run(draft.passageId)).toThrow(/immutable/i);
    expect(() => conn.sqlite.prepare("DELETE FROM passage_dependencies WHERE passage_id = ?").run(draft.passageId)).toThrow(/immutable/i);

    const replacement = passages.draft(draftInput(early, "signal corrected text"));
    passages.review(replacement.passageId, reviewInput({ replacesPassageId: draft.passageId }));
    expect(retrieve().passages.map(({ text }) => text)).toEqual(["signal corrected text"]);
    expect(() => retrieve("signal", { expectedContextEpoch: approved.contextEpoch })).toThrow(expect.objectContaining({ code: "CONTEXT_STALE" }));
    expect(passages.list(projectId).passages).toContainEqual(expect.objectContaining({ id: draft.passageId, text: input.text, freshness: "stale", approval: "approved" }));
    expect(passages.list(foreign.project.id).passages).toEqual([]);
    passages.review(replacement.passageId, reviewInput({ action: "retire" }));
    expect(retrieve().passages).toEqual([]);
    expect(epoch()).toBe(approved.contextEpoch + 2);
  });

  it("rolls back replacement, approval and the commit receipt on an epoch write failure", () => {
    const { early, projectId, epoch } = fixture;
    const original = approve(early, "signal original text");
    const replacement = passages.draft(draftInput(early, "signal replacement text"));
    const input = reviewInput({ replacesPassageId: original.passageId });
    const before = retrieve();
    conn.sqlite.exec(`CREATE TEMP TRIGGER fail_project_epoch BEFORE UPDATE OF context_epoch ON projects
      BEGIN SELECT RAISE(ABORT, 'injected epoch write failure'); END`);
    expect(() => passages.review(replacement.passageId, input)).toThrow(/injected epoch write failure/);
    expect(epoch()).toBe(before.contextEpoch);
    expect(retrieve()).toEqual(before);
    expect(passages.list(projectId).passages).toContainEqual(expect.objectContaining({ id: replacement.passageId, approval: "pending" }));
    expect(conn.sqlite.prepare("SELECT id FROM canon_commits WHERE project_id = ? AND idempotency_key = ?").get(projectId, input.idempotencyKey)).toBeUndefined();
    conn.sqlite.exec("DROP TRIGGER fail_project_epoch");
    expect(passages.review(replacement.passageId, input).contextEpoch).toBe(before.contextEpoch + 1);
    expect(retrieve().passages.map(({ text }) => text)).toEqual(["signal replacement text"]);
  });

  it("uses token-aware Unicode names and refuses ambiguous alias expansions", () => {
    const names = [
      { entityRef: "one", text: "Éloïse" }, { entityRef: "one", text: "The Gull" },
      { entityRef: "two", text: "The Gull" }, { entityRef: "two", text: "La Vigie" },
      { entityRef: "one", text: "La Mouette" },
    ];
    expect(literalPassageQuery('"E\u0301LOI\u0308SE" *', names)).toBe('"éloïse" OR "la mouette"');
    expect(literalPassageQuery("The Gull", names)).toBe('"the" OR "gull"');
    expect(literalPassageQuery("Gulliver", names)).toBe('"gulliver"');
  });

  it("enforces passage_sources immutability after approval, blocks stale contributing approvals, and preserves sources on revalidate", () => {
    const { early, future, projectId } = fixture;
    save(early, "Early harbor text.");
    save(future, "Contributing future text.");

    // Draft with contributing scene that changes before approval -> draft becomes stale and review blocks approval (409)
    const staleDraft = passages.draft(
      draftInput(early, "Pending multi-scene draft", { contributingSceneIds: [early, future] }),
    );
    save(future, "Edited contributing text before approval.");
    expect(passages.list(projectId).passages.find((p) => p.id === staleDraft.passageId)?.freshness).toBe("stale");
    expect(() => passages.review(staleDraft.passageId, reviewInput())).toThrow(
      expect.objectContaining({ code: "CONFLICT", status: 409 }),
    );

    // Fresh draft + approve -> passage_sources rows become immutable via 0007 triggers
    const freshDraft = passages.draft(
      draftInput(early, "signal Approved multi-scene summary", { contributingSceneIds: [early, future] }),
    );
    const approved = passages.review(freshDraft.passageId, reviewInput());
    expect(() =>
      conn.sqlite
        .prepare("INSERT INTO passage_sources (passage_id, project_id, scene_id, scene_revision_id) VALUES (?, ?, ?, ?)")
        .run(approved.passageId, projectId, fixture.observer, current(fixture.observer)),
    ).toThrow(/add passage sources before approval/i);
    expect(() =>
      conn.sqlite
        .prepare("UPDATE passage_sources SET scene_revision_id = ? WHERE passage_id = ? AND scene_id = ?")
        .run(current(fixture.observer), approved.passageId, future),
    ).toThrow(/immutable/i);
    expect(() =>
      conn.sqlite
        .prepare("DELETE FROM passage_sources WHERE passage_id = ?")
        .run(approved.passageId),
    ).toThrow(/immutable/i);

    // Editing a contributing scene marks the passage stale; revalidate preserves contributingSceneIds
    save(future, "Updated contributing text after approval.");
    expect(passages.list(projectId).passages.find((p) => p.id === approved.passageId)?.freshness).toBe("stale");

    const revalidated = passages.revalidate(approved.passageId, {
      projectId,
      sourceRevisionId: current(early),
      text: "signal Revalidated multi-scene summary",
      dependencyIds: [],
      expectedContextEpoch: fixture.epoch(),
      idempotencyKey: "revalidate-multi-src",
    });
    const newSources = conn.sqlite
      .prepare("SELECT scene_id AS sceneId, scene_revision_id AS sceneRevisionId FROM passage_sources WHERE project_id = ? AND passage_id = ? ORDER BY scene_id")
      .all(projectId, revalidated.passageId) as Array<{ sceneId: string; sceneRevisionId: string }>;
    expect(newSources).toEqual(
      [
        { sceneId: early, sceneRevisionId: current(early) },
        { sceneId: future, sceneRevisionId: current(future) },
      ].sort((a, b) => a.sceneId.localeCompare(b.sceneId)),
    );
  });
});
