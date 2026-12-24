import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { openDatabaseConnection } from "../src/db/connection.ts";
import { initializeDatabase } from "../src/db/migrations.ts";
import { createExportService } from "../src/services/export-service.ts";
import { createInsightsService } from "../src/services/insights-service.ts";
import { createManuscriptService } from "../src/services/manuscript-service.ts";

const migrationsDir = fileURLToPath(new URL("../migrations/", import.meta.url));

describe("Phase 3 planning, analytics, and snippets", () => {
  it("persists synopsis & word counts, preserves world coordinates on reader reorder, and round-trips export", async () => {
    const dir = mkdtempSync(join(tmpdir(), "novel-p3-plan-"));
    try {
      await initializeDatabase(dir, migrationsDir);
      const db = openDatabaseConnection(dir);
      try {
        const manuscript = createManuscriptService(db.sqlite);
        const created = manuscript.createProject({ title: "Planning Novel" });
        const projectId = created.project.id;
        const pt = manuscript.createWorldTimePoint({ projectId, ordinal: 10, label: "Harbor Dawn" }).worldTimePoint;
        const sc2 = manuscript.createScene({ chapterId: created.chapter.id, title: "Second Scene" }).scene;

        manuscript.updateSceneMetadata({
          sceneId: sc2.id,
          expectedContextEpoch: manuscript.getProjectTree(projectId).contextEpoch,
          synopsis: "Mara checks the seawall latch before dawn.",
          worldEntryId: pt.id,
          worldExitId: pt.id,
        });

        manuscript.saveSceneDocument({
          sceneId: sc2.id,
          baseRevisionId: manuscript.getScene(sc2.id).currentRevision.id,
          clientMutationId: "save-p3-words",
          document: {
            type: "doc",
            content: [{ type: "paragraph", content: [{ type: "text", text: "Five words on the dock." }] }],
          },
        });

        const reordered = manuscript.reorderHierarchy({
          projectId,
          expectedContextEpoch: manuscript.getProjectTree(projectId).contextEpoch,
          moves: [{ id: sc2.id, parentId: created.chapter.id, position: 0 }],
        });

        const moved = reordered.books[0].chapters[0].scenes[0];
        expect(moved.id).toBe(sc2.id);
        expect(moved.synopsis).toBe("Mara checks the seawall latch before dawn.");
        expect(moved.wordCount).toBe(5);
        expect(moved.worldEntryId).toBe(pt.id);
        expect(moved.worldExitId).toBe(pt.id);

        const exporter = createExportService(db.sqlite);
        const exported = exporter.exportProjectPortableJson(projectId);
        const exportedScene = exported.payload.scenes.find((s) => s.id === sc2.id);
        expect(exportedScene?.synopsis).toBe("Mara checks the seawall latch before dawn.");

        const dir2 = mkdtempSync(join(tmpdir(), "novel-p3-imp-"));
        try {
          await initializeDatabase(dir2, migrationsDir);
          const db2 = openDatabaseConnection(dir2);
          try {
            const imp = createExportService(db2.sqlite).importPortableJson(exported.payload);
            const importedTree = createManuscriptService(db2.sqlite).getProjectTree(imp.projectId);
            const importedScene = importedTree.books[0].chapters[0].scenes.find((s) => s.title === "Second Scene");
            expect(importedScene?.synopsis).toBe("Mara checks the seawall latch before dawn.");
            expect(importedScene?.wordCount).toBe(5);
          } finally {
            db2.close();
          }
        } finally {
          rmSync(dir2, { recursive: true, force: true });
        }
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("logs writing sessions, manages snippets, and computes 50-scene Appearance Heatmap under 150ms", async () => {
    const dir = mkdtempSync(join(tmpdir(), "novel-p3-analytics-"));
    try {
      await initializeDatabase(dir, migrationsDir);
      const db = openDatabaseConnection(dir);
      try {
        const manuscript = createManuscriptService(db.sqlite);
        const insights = createInsightsService(db.sqlite);
        const created = manuscript.createProject({ title: "Analytics Scale Novel" });
        const projectId = created.project.id;

        const mara = manuscript.createEntity({ projectId, kind: "character", authorLabel: "Mara" }).entity;
        for (let i = 0; i < 14; i++) {
          manuscript.createEntity({ projectId, kind: "character", authorLabel: `CastMember${i}` });
        }

        const chapters = [created.chapter.id];
        for (let c = 1; c < 10; c++) {
          chapters.push(manuscript.createChapter({ bookId: created.book.id, title: `Chapter ${c + 1}` }).chapter.id);
        }

        for (let s = 0; s < 50; s++) {
          const chId = chapters[s % 10];
          const sc = manuscript.createScene({ chapterId: chId, title: `Scene ${s + 1}` });
          manuscript.saveSceneDocument({
            sceneId: sc.scene.id,
            baseRevisionId: sc.initialRevision.id,
            clientMutationId: `scale-${s}`,
            document: {
              type: "doc",
              content: [{
                type: "paragraph",
                content: [{ type: "text", text: s % 2 === 0 ? "Mara watched CastMember1 at the quay." : "CastMember2 waited." }],
              }],
            },
          });
        }

        const snippet = insights.createSnippet({
          projectId,
          title: "Cut harbor exchange",
          contentMd: "Keep the lantern clue hidden until Act II.",
          tags: ["clue", "harbor"],
        });
        expect(insights.listSnippets(projectId)).toHaveLength(1);
        insights.updateSnippet({ projectId, snippetId: snippet.id, tags: ["clue", "act2"] });
        expect(insights.listSnippets(projectId)[0].tags).toEqual(["clue", "act2"]);
        expect(snippet).toMatchObject({category: "note", source: "", pinned: false});
        const note = insights.updateSnippet({projectId, snippetId: snippet.id, category: "research",
          source: "Harbor register, p. 24", pinned: true});
        expect(() => insights.updateSnippet({projectId, snippetId: snippet.id, contentMd: "overwrite",
          expectedUpdatedAt: snippet.updatedAt})).toThrow(/changed elsewhere/);
        expect(() => insights.deleteSnippet(projectId, snippet.id, snippet.updatedAt)).toThrow(/changed elsewhere/);
        expect(insights.listSnippets(projectId)[0]).toMatchObject({
          ...note, category: "research", source: "Harbor register, p. 24", pinned: true, contentMd: snippet.contentMd,
        });

        insights.logWritingSession({ projectId, wordsAdded: 450, wordsDeleted: 20, durationSeconds: 1200 });
        insights.logWritingSession({ projectId, wordsAdded: 150, wordsDeleted: 5, durationSeconds: 300 });
        const summary = insights.listWritingSessions(projectId);
        expect(summary.todayWords).toBe(600);
        expect(summary.currentStreak).toBeGreaterThanOrEqual(1);

        const startedAt = performance.now();
        const analytics = insights.getProjectAnalytics(projectId);
        const elapsedMs = performance.now() - startedAt;

        expect(analytics.totalScenes).toBe(51);
        expect(analytics.chapters).toHaveLength(10);
        expect(analytics.cells.some((cell) => cell.entityId === mara.id)).toBe(true);
        expect(elapsedMs).toBeLessThan(150);
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
