import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createAutosaveController,
  type AutosaveSaveRequest,
  type AutosaveSaveResponse,
  type AutosaveStatus,
} from "../src/domain/autosave-controller.ts";
import { createMemoryCrashBufferStore } from "../src/domain/crash-buffer.ts";
import { type TiptapDocument } from "../src/domain/document.ts";
import { AppServiceError } from "../src/domain/errors.ts";

function docWith(text: string): TiptapDocument {
  return {
    type: "doc",
    content: text ? [{ type: "paragraph", content: [{ type: "text", text }] }] : [{ type: "paragraph" }],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("P1.3 autosave controller and crash buffer races", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("serializes saves, handles a second edit during an in-flight save, and uses the acknowledged revision as next base", async () => {
    const crashBuffer = createMemoryCrashBufferStore();
    const statuses: AutosaveStatus[] = [];
    const requests: AutosaveSaveRequest[] = [];
    const pendingDefs: Array<ReturnType<typeof deferred<AutosaveSaveResponse>>> = [];
    let seq = 0;

    const controller = createAutosaveController({
      debounceMs: 1500,
      retryDelaysMs: [1000, 2000],
      crashBuffer,
      createMutationId: () => `mut-${++seq}`,
      transport: async (req) => {
        requests.push(req);
        const d = deferred<AutosaveSaveResponse>();
        pendingDefs.push(d);
        return d.promise;
      },
      onStateChange: (snapshot) => statuses.push(snapshot.status),
    });

    controller.openScene({
      projectId: "p1",
      sceneId: "s1",
      revisionId: "rev-0",
      document: docWith("Initial"),
    });

    // Edit 1 -> Unsaved -> debounce fires -> Saving
    controller.recordEdit("s1", docWith("First edit"));
    expect(controller.getSnapshot().status).toBe("Unsaved");
    expect(crashBuffer.get("s1")?.baseRevisionId).toBe("rev-0");

    await vi.advanceTimersByTimeAsync(1500);
    expect(requests).toHaveLength(1);
    expect(requests[0].baseRevisionId).toBe("rev-0");
    expect(controller.getSnapshot().status).toBe("Saving");

    // Edit 2 arrives WHILE request 1 is still in flight
    controller.recordEdit("s1", docWith("Second edit while saving"));
    expect(requests).toHaveLength(1); // still max 1 in flight per scene

    // Request 1 resolves late -> MUST NOT mark "Saved" or clear crash buffer!
    pendingDefs[0].resolve({
      sceneId: "s1",
      revisionId: "rev-1",
      contentHash: "a".repeat(64),
      wordCount: 2,
      contextEpoch: 1,
      savedAt: "2026-12-08T12:00:00Z",
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(controller.getSnapshot().status).not.toBe("Saved");
    expect(crashBuffer.get("s1")).not.toBeNull();
    expect(crashBuffer.get("s1")?.baseRevisionId).toBe("rev-1");

    // Queued second save dispatches automatically with baseRevisionId === "rev-1"
    expect(requests).toHaveLength(2);
    expect(requests[1].baseRevisionId).toBe("rev-1");
    expect(requests[1].document).toEqual(docWith("Second edit while saving"));

    pendingDefs[1].resolve({
      sceneId: "s1",
      revisionId: "rev-2",
      contentHash: "b".repeat(64),
      wordCount: 4,
      contextEpoch: 2,
      savedAt: "2026-12-08T12:00:02Z",
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(controller.getSnapshot().status).toBe("Saved");
    expect(controller.getSnapshot().acknowledgedRevisionId).toBe("rev-2");
    expect(crashBuffer.get("s1")).toBeNull();
    expect(statuses).toContain("Saving");
  });

  it("ignores late responses after navigating to another scene without corrupting the new scene state", async () => {
    const crashBuffer = createMemoryCrashBufferStore();
    const defs = new Map<string, ReturnType<typeof deferred<AutosaveSaveResponse>>>();
    let seq = 0;

    const controller = createAutosaveController({
      debounceMs: 1500,
      retryDelaysMs: [1000],
      crashBuffer,
      createMutationId: () => `mut-${++seq}`,
      transport: async (req) => {
        const d = deferred<AutosaveSaveResponse>();
        defs.set(req.sceneId, d);
        return d.promise;
      },
    });

    controller.openScene({ projectId: "p1", sceneId: "s1", revisionId: "s1-rev0", document: docWith("S1") });
    controller.recordEdit("s1", docWith("S1 edited"));
    await vi.advanceTimersByTimeAsync(1500);
    expect(defs.has("s1")).toBe(true);

    // Navigate directly to s2 while s1 save is still delayed
    controller.openScene({ projectId: "p1", sceneId: "s2", revisionId: "s2-rev0", document: docWith("S2") });
    controller.recordEdit("s2", docWith("S2 unsaved edit"));
    expect(controller.getSnapshot().sceneId).toBe("s2");
    expect(controller.getSnapshot().status).toBe("Unsaved");

    // Now delayed response for s1 arrives! Must NOT touch s2 status or s2 acknowledgedRevisionId
    defs.get("s1")!.resolve({
      sceneId: "s1",
      revisionId: "s1-rev1",
      contentHash: "c".repeat(64),
      wordCount: 2,
      contextEpoch: 1,
      savedAt: "2026-12-08T12:00:05Z",
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(controller.getSnapshot().sceneId).toBe("s2");
    expect(controller.getSnapshot().status).toBe("Unsaved");
    expect(controller.getSnapshot().acknowledgedRevisionId).toBe("s2-rev0");
    expect(crashBuffer.get("s1")).toBeNull(); // s1 buffer cleaned up cleanly
    expect(crashBuffer.get("s2")).not.toBeNull();
  });

  it("handles 409 conflicts preserving both copies and recovers refresh crash buffers for matching and newer server revisions", async () => {
    const crashBuffer = createMemoryCrashBufferStore();
    let failWithConflict = true;
    let seq = 0;

    const controller = createAutosaveController({
      debounceMs: 1500,
      retryDelaysMs: [1000],
      crashBuffer,
      createMutationId: () => `mut-${++seq}`,
      transport: async (req) => {
        if (failWithConflict) {
          throw new AppServiceError({
            code: "REVISION_CONFLICT",
            status: 409,
            message: "Scene changed on server.",
            details: {
              currentRevisionId: "rev-server-2",
              currentRevision: {
                id: "rev-server-2",
                projectId: "p1",
                sceneId: req.sceneId,
                parentRevisionId: "rev-0",
                document: docWith("Other tab edit"),
                proseText: "Other tab edit",
                contentHash: "d".repeat(64),
                wordCount: 3,
                reason: "autosave",
                createdAt: "2026-12-08T12:01:00Z",
              },
            },
          });
        }
        return {
          sceneId: req.sceneId,
          revisionId: "rev-3",
          contentHash: "e".repeat(64),
          wordCount: 3,
          contextEpoch: 3,
          savedAt: "2026-12-08T12:02:00Z",
        };
      },
    });

    controller.openScene({ projectId: "p1", sceneId: "s1", revisionId: "rev-0", document: docWith("Start") });
    controller.recordEdit("s1", docWith("Tab A local edit"));
    await vi.advanceTimersByTimeAsync(1500);

    const snap = controller.getSnapshot();
    expect(snap.status).toBe("Conflict");
    expect(snap.conflict?.serverRevision.id).toBe("rev-server-2");
    expect(snap.conflict?.localDocument).toEqual(docWith("Tab A local edit"));
    expect(crashBuffer.get("s1")?.document).toEqual(docWith("Tab A local edit"));

    // Resolve by keeping local draft (now uses rev-server-2 as base)
    failWithConflict = false;
    const resolvedDoc = await controller.resolveConflictKeepLocal();
    expect(resolvedDoc).toEqual(docWith("Tab A local edit"));
    expect(controller.getSnapshot().status).toBe("Saved");
    expect(controller.getSnapshot().acknowledgedRevisionId).toBe("rev-3");
    expect(crashBuffer.get("s1")).toBeNull();

    // Simulate crash before save -> refresh with matching server revision
    crashBuffer.set({
      sceneId: "s1",
      projectId: "p1",
      baseRevisionId: "rev-3",
      document: docWith("Crashed unsaved text"),
      proseText: "Crashed unsaved text",
      timestamp: "2026-12-08T12:03:00Z",
    });

    controller.openScene({ projectId: "p1", sceneId: "s1", revisionId: "rev-3", document: docWith("Tab A local edit") });
    expect(controller.getSnapshot().recoveryDraft?.serverAdvanced).toBe(false);
    expect(controller.getSnapshot().recoveryDraft?.entry.proseText).toBe("Crashed unsaved text");

    // Simulate refresh when server HAS advanced past crash buffer's baseRevisionId
    controller.openScene({ projectId: "p1", sceneId: "s1", revisionId: "rev-99", document: docWith("Newer server text") });
    expect(controller.getSnapshot().recoveryDraft?.serverAdvanced).toBe(true);
    expect(controller.getSnapshot().status).toBe("Conflict");
    expect(controller.getSnapshot().conflict?.serverRevision.id).toBe("rev-99");
    expect(controller.getSnapshot().conflict?.localDocument).toEqual(docWith("Crashed unsaved text"));
  });

  it("flushes pending edits before scene switch and retains crash buffer in Offline/retrying when transport fails", async () => {
    const crashBuffer = createMemoryCrashBufferStore();
    let online = false;
    let seq = 0;

    const controller = createAutosaveController({
      debounceMs: 1500,
      retryDelaysMs: [1000, 2000],
      crashBuffer,
      createMutationId: () => `mut-${++seq}`,
      transport: async (req) => {
        if (!online) {
          throw new Error("Network disconnected");
        }
        return {
          sceneId: req.sceneId,
          revisionId: "rev-online-1",
          contentHash: "f".repeat(64),
          wordCount: 2,
          contextEpoch: 1,
          savedAt: "2026-12-08T12:04:00Z",
        };
      },
    });

    controller.openScene({ projectId: "p1", sceneId: "s1", revisionId: "rev-0", document: docWith("Start") });
    controller.recordEdit("s1", docWith("Offline draft"));

    const failedFlush = await controller.flushScene("s1");
    expect(failedFlush.ok).toBe(false);
    expect(controller.getSnapshot().status).toBe("Offline/retrying");
    expect(crashBuffer.get("s1")?.document).toEqual(docWith("Offline draft"));

    // Restore connectivity -> retry succeeds and flush allows clean switch
    online = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(controller.getSnapshot().status).toBe("Saved");
    expect(crashBuffer.get("s1")).toBeNull();
  });

  it("ignores superseded 409 conflicts after applyRestoredRevision and preserves reason='snapshot' after in-flight saves", async () => {
    const crashBuffer = createMemoryCrashBufferStore();
    const requests: AutosaveSaveRequest[] = [];
    const defs: Array<ReturnType<typeof deferred<AutosaveSaveResponse>>> = [];
    let seq = 0;

    const controller = createAutosaveController({
      debounceMs: 1500,
      retryDelaysMs: [1000],
      crashBuffer,
      createMutationId: () => `mut-${++seq}`,
      transport: async (req) => {
        requests.push(req);
        const d = deferred<AutosaveSaveResponse>();
        defs.push(d);
        return d.promise;
      },
    });

    controller.openScene({ projectId: "p1", sceneId: "s1", revisionId: "rev-0", document: docWith("Start") });
    controller.recordEdit("s1", docWith("Stale in-flight edit"));
    await vi.advanceTimersByTimeAsync(1500);
    expect(requests).toHaveLength(1);
    expect(controller.getSnapshot().status).toBe("Saving");

    // Restore revision while request 0 is still in flight
    controller.applyRestoredRevision({
      sceneId: "s1",
      revisionId: "rev-restored",
      document: docWith("Restored copy"),
      savedAt: "2026-12-08T12:05:00Z",
    });
    expect(controller.getSnapshot().status).toBe("Saved");
    expect(controller.getSnapshot().acknowledgedRevisionId).toBe("rev-restored");

    // Superseded request 0 rejects late with 409 REVISION_CONFLICT -> must be ignored!
    defs[0].reject(
      new AppServiceError({
        code: "REVISION_CONFLICT",
        status: 409,
        message: "Superseded save",
        details: { currentRevisionId: "rev-restored" },
      }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(controller.getSnapshot().status).toBe("Saved");
    expect(controller.getSnapshot().conflict).toBeNull();
    expect(crashBuffer.get("s1")).toBeNull();

    // Now start a new autosave edit, and invoke saveSnapshot() while autosave is in flight
    controller.recordEdit("s1", docWith("Before snapshot"));
    await vi.advanceTimersByTimeAsync(1500);
    expect(requests).toHaveLength(2);
    expect(requests[1].reason).toBeUndefined();

    const snapshotPromise = controller.saveSnapshot("s1");
    defs[1].resolve({
      sceneId: "s1",
      revisionId: "rev-auto-2",
      contentHash: "1".repeat(64),
      wordCount: 2,
      contextEpoch: 2,
      savedAt: "2026-12-08T12:06:00Z",
    });
    await vi.advanceTimersByTimeAsync(0);

    // saveSnapshot must dispatch a dedicated save with reason === "snapshot"
    expect(requests).toHaveLength(3);
    expect(requests[2].reason).toBe("snapshot");
    expect(requests[2].baseRevisionId).toBe("rev-auto-2");
    defs[2].resolve({
      sceneId: "s1",
      revisionId: "rev-snap-3",
      contentHash: "2".repeat(64),
      wordCount: 2,
      contextEpoch: 3,
      savedAt: "2026-12-08T12:06:05Z",
    });
    await vi.advanceTimersByTimeAsync(0);

    await expect(snapshotPromise).resolves.toEqual({ ok: true, status: "Saved" });
    expect(controller.getSnapshot().acknowledgedRevisionId).toBe("rev-snap-3");
  });
});
