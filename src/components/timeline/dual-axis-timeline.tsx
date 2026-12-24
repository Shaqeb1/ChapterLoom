"use client";

import { useEffect, useMemo, useState } from "react";
import type { SceneDetailDto } from "../../services/manuscript-service.ts";
import { useEditorSession } from "../workspace/editor-session.tsx";
import { useWorkspaceLayout } from "../workspace/layout-store.tsx";
import { useManuscript } from "../workspace/manuscript-store.tsx";
import { WorldTimePanel } from "../world-time-panel.tsx";

type SwimlaneGroup = "pov" | "track" | "chapter" | "location";

const COLOR_SWATCH: Record<string, string> = {
  amber: "#d4943a",
  sage: "#4c7a62",
  cobalt: "#486a9c",
  plum: "#7c5887",
  rose: "#a85762",
  slate: "#6b7280",
};

const ROW_STEP_PX = 42;
const LANE_PAD_TOP_PX = 10;
const LANE_PAD_BOTTOM_PX = 12;
const PILL_HALF_HEIGHT_PX = 18;

export function DualAxisTimeline() {
  const layout = useWorkspaceLayout();
  const manuscript = useManuscript();
  const { autosaveSnapshot } = useEditorSession();
  const {
    tree,
    entities,
    worldTimePoints,
    selectedScene,
    busy,
    csrfToken,
    latestContextEpochRef,
    handleSelectScene,
    handleCreateWorldPoint,
    handleUpdateWorldPoint,
    handleDeleteWorldPoint,
  } = manuscript;

  const [groupBy, setGroupBy] = useState<SwimlaneGroup>("pov");
  const [showReaderOverlay, setShowReaderOverlay] = useState(true);
  const [managePointsOpen, setManagePointsOpen] = useState(false);
  const [dragSceneId, setDragSceneId] = useState<string | null>(null);
  const [movingWorld, setMovingWorld] = useState(false);
  const [fetchedLocationsByScene, setFetchedLocationsByScene] = useState<Record<string, string | null>>({});
  const [loadingLocations, setLoadingLocations] = useState(false);
  const [pendingMove, setPendingMove] = useState<{
    sceneId: string;
    sceneTitle: string;
    targetEntryId: string;
    targetExitId: string;
    targetEntryLabel: string;
    targetExitLabel: string;
    spanCount: number;
    clamped: boolean;
  } | null>(null);
  const [keyboardSceneId, setKeyboardSceneId] = useState<string>("");
  const [keyboardEntryId, setKeyboardEntryId] = useState<string>("");
  const [keyboardExitId, setKeyboardExitId] = useState<string>("");
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [errorNotice, setErrorNotice] = useState<string | null>(null);

  const hasDirtyDraft =
    autosaveSnapshot.status !== "Saved" || Boolean(autosaveSnapshot.recoveryDraft);
  const mutationsDisabled = busy || movingWorld || !csrfToken || hasDirtyDraft;

  const orderedPoints = useMemo(
    () =>
      [...worldTimePoints].sort(
        (a, b) => a.ordinal - b.ordinal || a.id.localeCompare(b.id, "en"),
      ),
    [worldTimePoints],
  );

  const pointIndexById = useMemo(() => {
    const map = new Map<string, number>();
    orderedPoints.forEach((pt, idx) => map.set(pt.id, idx));
    return map;
  }, [orderedPoints]);

  const entityNameById = useMemo(
    () => new Map(entities.map((e) => [e.id, e.authorLabel])),
    [entities],
  );

  const locationIds = useMemo(
    () => new Set(entities.filter((e) => e.kind === "location").map((e) => e.id)),
    [entities],
  );

  const allReaderScenes = useMemo(() => {
    if (!tree) return [];
    const list: Array<{
      readerOrder: number;
      chapterTitle: string;
      scene: (typeof tree.books)[number]["chapters"][number]["scenes"][number];
    }> = [];
    let idx = 0;
    for (const book of tree.books) {
      for (const ch of book.chapters) {
        for (const sc of ch.scenes) {
          idx += 1;
          list.push({ readerOrder: sc.seriesOrder ?? idx, chapterTitle: ch.title, scene: sc });
        }
      }
    }
    return list;
  }, [tree]);

  useEffect(() => {
    if (groupBy !== "location" || !tree) return;
    let cancelled = false;
    setLoadingLocations(true);
    const sceneIds = allReaderScenes.map((item) => item.scene.id);
    void Promise.all(
      sceneIds.map(async (sceneId) => {
        try {
          const res = await fetch(
            `/api/v1/scenes/${encodeURIComponent(sceneId)}?projectId=${encodeURIComponent(tree.project.id)}`,
            {
              cache: "no-store",
              headers: csrfToken ? { "X-CSRF-Token": csrfToken } : undefined,
            },
          );
          if (!res.ok) return [sceneId, null] as const;
          const detail = (await res.json()) as SceneDetailDto;
          const firstLoc = detail.attachments.find(
            (att) => att.kind === "location" && locationIds.has(att.entityId),
          );
          return [sceneId, firstLoc?.entityId ?? null] as const;
        } catch {
          return [sceneId, null] as const;
        }
      }),
    )
      .then((entries) => {
        if (cancelled) return;
        const next: Record<string, string | null> = {};
        for (const [id, locId] of entries) {
          next[id] = locId;
        }
        setFetchedLocationsByScene(next);
      })
      .finally(() => {
        if (!cancelled) setLoadingLocations(false);
      });

    return () => {
      cancelled = true;
    };
  }, [groupBy, tree, allReaderScenes, locationIds, csrfToken]);

  const effectiveLocationByScene = useMemo(() => {
    const merged: Record<string, string | null> = { ...fetchedLocationsByScene };
    if (selectedScene) {
      const firstLoc = selectedScene.attachments.find((att) => att.kind === "location");
      merged[selectedScene.scene.id] = firstLoc?.entityId ?? null;
    }
    return merged;
  }, [fetchedLocationsByScene, selectedScene]);

  const swimlanes = useMemo(() => {
    const groups = new Map<string, { key: string; label: string; items: typeof allReaderScenes }>();
    for (const item of allReaderScenes) {
      const { scene, chapterTitle } = item;
      let key = "unassigned";
      let label = "Unassigned";
      if (groupBy === "pov") {
        key = scene.povEntityId ?? "pov:none";
        label = scene.povEntityId ? (entityNameById.get(scene.povEntityId) ?? "Unknown POV") : "Unassigned POV";
      } else if (groupBy === "track") {
        key = scene.colorTag ?? "track:main";
        label = scene.colorTag ? `Track: ${scene.colorTag}` : "Main Plot";
      } else if (groupBy === "location") {
        const locId = effectiveLocationByScene[scene.id] ?? null;
        key = locId ?? "loc:none";
        label = locId ? (entityNameById.get(locId) ?? "Unknown Location") : "Unassigned Location";
      } else {
        key = scene.chapterId;
        label = chapterTitle;
      }
      const bucket = groups.get(key) ?? { key, label, items: [] };
      bucket.items.push(item);
      groups.set(key, bucket);
    }
    return [...groups.values()];
  }, [allReaderScenes, groupBy, entityNameById, effectiveLocationByScene]);

  const timelineLayout = useMemo(() => {
    const coords = new Map<
      string,
      { laneIndex: number; startCol: number; endCol: number; subRow: number }
    >();
    const laneHeights: number[] = [];
    const laneTops: number[] = [];
    let currentTop = 0;

    swimlanes.forEach((lane, laneIndex) => {
      laneTops.push(currentTop);
      const assigned = lane.items
        .map((item) => {
          const entryIdx = item.scene.worldEntryId
            ? pointIndexById.get(item.scene.worldEntryId)
            : undefined;
          const exitIdx = item.scene.worldExitId
            ? pointIndexById.get(item.scene.worldExitId)
            : undefined;
          if (entryIdx === undefined) return null;
          return {
            item,
            startCol: entryIdx,
            endCol: exitIdx !== undefined && exitIdx >= entryIdx ? exitIdx : entryIdx,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
        .sort(
          (a, b) =>
            a.startCol - b.startCol ||
            a.endCol - b.endCol ||
            a.item.readerOrder - b.item.readerOrder,
        );

      const rowLastEndCol: number[] = [];
      for (const entry of assigned) {
        let subRow = rowLastEndCol.findIndex((lastEnd) => lastEnd < entry.startCol);
        if (subRow === -1) {
          subRow = rowLastEndCol.length;
          rowLastEndCol.push(entry.endCol);
        } else {
          rowLastEndCol[subRow] = entry.endCol;
        }
        coords.set(entry.item.scene.id, {
          laneIndex,
          startCol: entry.startCol,
          endCol: entry.endCol,
          subRow,
        });
      }

      const rowCount = Math.max(1, rowLastEndCol.length);
      const height = Math.max(64, rowCount * ROW_STEP_PX + LANE_PAD_TOP_PX + LANE_PAD_BOTTOM_PX);
      laneHeights.push(height);
      currentTop += height;
    });

    return {
      coords,
      laneHeights,
      laneTops,
      totalHeight: currentTop,
    };
  }, [swimlanes, pointIndexById]);

  const unassignedScenes = useMemo(
    () =>
      allReaderScenes.filter(
        (item) => !item.scene.worldEntryId || !pointIndexById.has(item.scene.worldEntryId),
      ),
    [allReaderScenes, pointIndexById],
  );

  // Keep keyboard coordinate strip synchronized with available scenes.
  useEffect(() => {
    if (allReaderScenes.length === 0) {
      setKeyboardSceneId("");
      return;
    }
    const targetId =
      keyboardSceneId && allReaderScenes.some((item) => item.scene.id === keyboardSceneId)
        ? keyboardSceneId
        : selectedScene?.scene.id &&
            allReaderScenes.some((item) => item.scene.id === selectedScene.scene.id)
          ? selectedScene.scene.id
          : allReaderScenes[0].scene.id;
    if (targetId !== keyboardSceneId) {
      setKeyboardSceneId(targetId);
    }
  }, [allReaderScenes, keyboardSceneId, selectedScene?.scene.id]);

  const activeKeyboardScene = useMemo(
    () => allReaderScenes.find((item) => item.scene.id === keyboardSceneId)?.scene ?? null,
    [allReaderScenes, keyboardSceneId],
  );

  useEffect(() => {
    if (!activeKeyboardScene) {
      setKeyboardEntryId("");
      setKeyboardExitId("");
      return;
    }
    const fallbackEntry = orderedPoints[0]?.id ?? "";
    const nextEntry =
      activeKeyboardScene.worldEntryId && pointIndexById.has(activeKeyboardScene.worldEntryId)
        ? activeKeyboardScene.worldEntryId
        : fallbackEntry;
    const nextExit =
      activeKeyboardScene.worldExitId && pointIndexById.has(activeKeyboardScene.worldExitId)
        ? activeKeyboardScene.worldExitId
        : nextEntry;
    setKeyboardEntryId(nextEntry);
    setKeyboardExitId(nextExit);
  }, [activeKeyboardScene, orderedPoints, pointIndexById]);

  function resolveMovedSpan(
    scene: (typeof allReaderScenes)[number]["scene"],
    targetPointId: string,
  ): {
    targetEntryId: string;
    targetExitId: string;
    spanCount: number;
    clamped: boolean;
  } {
    const curEntryIdx = scene.worldEntryId ? pointIndexById.get(scene.worldEntryId) : undefined;
    const curExitIdx = scene.worldExitId ? pointIndexById.get(scene.worldExitId) : undefined;
    const colSpan =
      curEntryIdx !== undefined && curExitIdx !== undefined && curExitIdx > curEntryIdx
        ? curExitIdx - curEntryIdx
        : 0;
    const targetIdx = pointIndexById.get(targetPointId);
    if (targetIdx === undefined) {
      return {
        targetEntryId: targetPointId,
        targetExitId: targetPointId,
        spanCount: 1,
        clamped: false,
      };
    }
    const desiredExitIdx = targetIdx + colSpan;
    const clamped = desiredExitIdx >= orderedPoints.length;
    const resolvedExitIdx = Math.min(orderedPoints.length - 1, desiredExitIdx);
    const resolvedExitId = orderedPoints[resolvedExitIdx]?.id ?? targetPointId;
    return {
      targetEntryId: targetPointId,
      targetExitId: resolvedExitId,
      spanCount: resolvedExitIdx - targetIdx + 1,
      clamped,
    };
  }

  async function applyWorldPointMove(
    sceneId: string,
    targetEntryId: string,
    targetExitId: string,
    spanNote?: string,
  ) {
    if (!tree || !csrfToken || mutationsDisabled) return;
    setMovingWorld(true);
    setErrorNotice(null);
    setStatusNotice(null);
    try {
      const response = await fetch(`/api/v1/scenes/${encodeURIComponent(sceneId)}/metadata`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
        body: JSON.stringify({
          projectId: tree.project.id,
          expectedContextEpoch: latestContextEpochRef.current || tree.contextEpoch,
          worldEntryId: targetEntryId,
          worldExitId: targetExitId,
        }),
      });
      const payload = await response.json();
      if (!response.ok) {
        throw new Error(payload.error?.message ?? "Could not update world-time coordinate.");
      }
      await manuscript.refreshTreeAndScene(tree.project.id, selectedScene?.scene.id ?? sceneId);
      setStatusNotice(
        spanNote
          ? `Updated world-time coordinate (${spanNote}; reader order unchanged).`
          : "Updated world-time coordinate (reader order unchanged).",
      );
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : "Failed to update timeline.");
    } finally {
      setMovingWorld(false);
    }
  }

  function requestWorldMove(
    scene: (typeof allReaderScenes)[number]["scene"],
    targetPointId: string,
    explicitExitId?: string,
  ) {
    if (mutationsDisabled) return;
    const span = explicitExitId
      ? {
          targetEntryId: targetPointId,
          targetExitId: explicitExitId,
          spanCount:
            Math.max(
              0,
              (pointIndexById.get(explicitExitId) ?? 0) - (pointIndexById.get(targetPointId) ?? 0),
            ) + 1,
          clamped: false,
        }
      : resolveMovedSpan(scene, targetPointId);

    const entryPt = orderedPoints.find((pt) => pt.id === span.targetEntryId);
    const exitPt = orderedPoints.find((pt) => pt.id === span.targetExitId);
    const targetEntryLabel = entryPt ? `#${entryPt.ordinal} ${entryPt.label}` : span.targetEntryId;
    const targetExitLabel = exitPt ? `#${exitPt.ordinal} ${exitPt.label}` : span.targetExitId;
    const hadExisting = Boolean(scene.worldEntryId);

    if (hadExisting) {
      setPendingMove({
        sceneId: scene.id,
        sceneTitle: scene.title,
        targetEntryId: span.targetEntryId,
        targetExitId: span.targetExitId,
        targetEntryLabel,
        targetExitLabel,
        spanCount: span.spanCount,
        clamped: span.clamped,
      });
    } else {
      const note = span.clamped
        ? `clamped exit to ${targetExitLabel}`
        : span.spanCount > 1
          ? `preserved ${span.spanCount}-point span`
          : undefined;
      void applyWorldPointMove(scene.id, span.targetEntryId, span.targetExitId, note);
    }
  }

  if (!tree) {
    return <p className="studio-empty">Select or create a project to view its Dual-Axis Timeline.</p>;
  }

  const colWidth = 148;
  const labelColWidth = 156;
  const timelineWidth = Math.max(orderedPoints.length * colWidth, 320);

  return (
    <section aria-label="Dual-Axis Timeline" data-testid="dual-axis-timeline" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
        <div>
          <h2 className="text-base font-semibold text-[var(--ink-primary)]">Dual-Axis Timeline</h2>
          <p className="text-xs text-[var(--ink-muted)]">
            X-axis plots World Chronology independently of Reader Order (#1, #2, #3…).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label className="flex items-center gap-1.5 text-[var(--ink-secondary)]">
            <span>Swimlanes</span>
            <select
              aria-label="Timeline swimlane grouping"
              value={groupBy}
              onChange={(e) => setGroupBy(e.target.value as SwimlaneGroup)}
              className="studio-tool-select"
            >
              <option value="pov">POV Character</option>
              <option value="track">Plot / Color Track</option>
              <option value="location">Location</option>
              <option value="chapter">Chapter</option>
            </select>
          </label>

          <button
            type="button"
            aria-pressed={showReaderOverlay}
            onClick={() => setShowReaderOverlay((prev) => !prev)}
            className="studio-secondary min-h-7 px-2.5 py-1 text-xs"
          >
            {showReaderOverlay ? "Hide Reader Order Arcs" : "Show Reader Order Arcs"}
          </button>

          <button
            type="button"
            aria-expanded={managePointsOpen}
            onClick={() => setManagePointsOpen((prev) => !prev)}
            className="studio-secondary min-h-7 px-2.5 py-1 text-xs"
          >
            {managePointsOpen ? "Hide World Points" : "Manage World Points"}
          </button>
        </div>
      </div>

      {hasDirtyDraft && (
        <p role="status" className="studio-banner studio-banner--warn text-xs">
          Finish saving or resolve your draft in Write before shifting world coordinates.
        </p>
      )}
      {loadingLocations && groupBy === "location" && (
        <p role="status" className="text-xs text-[var(--ink-muted)]">
          Loading scene location attachments…
        </p>
      )}
      {errorNotice && <p role="alert" className="studio-alert">{errorNotice}</p>}
      {statusNotice && <p role="status" className="text-xs font-medium text-[var(--status-ok-ink)]">{statusNotice}</p>}

      {pendingMove && (
        <div role="alertdialog" aria-label="Confirm world-time change" className="studio-banner studio-banner--warn flex flex-wrap items-center justify-between gap-2 p-3 text-xs">
          <span>
            Move <strong>{pendingMove.sceneTitle}</strong> to{" "}
            <strong>
              {pendingMove.targetEntryLabel}
              {pendingMove.targetExitId !== pendingMove.targetEntryId
                ? ` → ${pendingMove.targetExitLabel}`
                : ""}
            </strong>
            ?{" "}
            {pendingMove.clamped
              ? "Span clamped to final world point because original range extended past the timeline. "
              : pendingMove.spanCount > 1
                ? `Preserving ${pendingMove.spanCount}-point span. `
                : ""}
            Dependent canon facts may require continuity review.
          </span>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => setPendingMove(null)} className="studio-secondary min-h-7 px-2.5 py-1 text-xs">
              Cancel
            </button>
            <button
              type="button"
              disabled={mutationsDisabled}
              onClick={() => {
                const move = pendingMove;
                setPendingMove(null);
                const note = move.clamped
                  ? `clamped exit to ${move.targetExitLabel}`
                  : move.spanCount > 1
                    ? `preserved ${move.spanCount}-point span`
                    : undefined;
                void applyWorldPointMove(move.sceneId, move.targetEntryId, move.targetExitId, note);
              }}
              className="studio-primary min-h-7 px-2.5 py-1 text-xs"
            >
              Confirm move
            </button>
          </div>
        </div>
      )}

      {orderedPoints.length === 0 ? (
        <div className="rounded-lg border border-dashed border-[var(--border-subtle)] p-6 text-center text-xs text-[var(--ink-muted)]">
          No world time points defined yet. Click &ldquo;Manage World Points&rdquo; to add chronological anchors.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-paper)]">
          <div style={{ minWidth: labelColWidth + timelineWidth }} className="relative">
            {/* X-axis header */}
            <div className="flex border-b border-[var(--border-subtle)] bg-[var(--surface-subtle)]">
              <div style={{ width: labelColWidth }} className="shrink-0 border-r border-[var(--border-subtle)] px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
                Swimlane
              </div>
              <div className="flex">
                {orderedPoints.map((pt) => (
                  <div
                    key={pt.id}
                    style={{ width: colWidth }}
                    className="shrink-0 border-r border-[var(--border-subtle)] px-2.5 py-2 text-xs last:border-r-0"
                  >
                    <div className="font-mono text-[10px] text-[var(--ink-muted)]">#{pt.ordinal}</div>
                    <div className="truncate font-medium text-[var(--ink-primary)]" title={pt.label}>
                      {pt.label}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Reader-Order Overlay SVG Arcs */}
            {showReaderOverlay && timelineLayout.coords.size > 1 && (
              <svg
                aria-hidden="true"
                className="pointer-events-none absolute top-[45px]"
                style={{
                  left: labelColWidth,
                  width: timelineWidth,
                  height: timelineLayout.totalHeight,
                }}
              >
                {allReaderScenes.slice(0, -1).map((curr, idx) => {
                  const next = allReaderScenes[idx + 1];
                  const c1 = timelineLayout.coords.get(curr.scene.id);
                  const c2 = timelineLayout.coords.get(next.scene.id);
                  if (!c1 || !c2) return null;
                  const x1 = ((c1.startCol + c1.endCol) / 2 + 0.5) * colWidth;
                  const y1 =
                    (timelineLayout.laneTops[c1.laneIndex] ?? 0) +
                    LANE_PAD_TOP_PX +
                    c1.subRow * ROW_STEP_PX +
                    PILL_HALF_HEIGHT_PX;
                  const x2 = ((c2.startCol + c2.endCol) / 2 + 0.5) * colWidth;
                  const y2 =
                    (timelineLayout.laneTops[c2.laneIndex] ?? 0) +
                    LANE_PAD_TOP_PX +
                    c2.subRow * ROW_STEP_PX +
                    PILL_HALF_HEIGHT_PX;
                  const midX = (x1 + x2) / 2;
                  const curveY = Math.min(y1, y2) - 18;
                  const isFlashback = c2.startCol < c1.startCol;
                  return (
                    <path
                      key={`${curr.scene.id}-${next.scene.id}`}
                      d={`M ${x1} ${y1} Q ${midX} ${curveY} ${x2} ${y2}`}
                      fill="none"
                      stroke={isFlashback ? "var(--status-warn-dot)" : "var(--accent-primary)"}
                      strokeOpacity="0.45"
                      strokeWidth="1.5"
                      strokeDasharray={isFlashback ? "4 3" : undefined}
                    />
                  );
                })}
              </svg>
            )}

            {/* Swimlane rows */}
            {swimlanes.map((lane, laneIdx) => (
              <div
                key={lane.key}
                style={{ height: timelineLayout.laneHeights[laneIdx] ?? 64 }}
                className="relative flex border-b border-[var(--border-subtle)] last:border-b-0"
              >
                <div
                  style={{ width: labelColWidth }}
                  className="flex shrink-0 items-center border-r border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-3 text-xs font-medium text-[var(--ink-secondary)]"
                >
                  <span className="truncate">{lane.label}</span>
                </div>

                <div className="relative flex flex-1">
                  {orderedPoints.map((pt) => (
                    <div
                      key={pt.id}
                      style={{ width: colWidth }}
                      onDragOver={(e) => {
                        if (dragSceneId && !mutationsDisabled) e.preventDefault();
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        if (!dragSceneId || mutationsDisabled) return;
                        const moving = allReaderScenes.find((item) => item.scene.id === dragSceneId)?.scene;
                        setDragSceneId(null);
                        if (!moving) return;
                        requestWorldMove(moving, pt.id);
                      }}
                      className="h-full shrink-0 border-r border-dashed border-[var(--border-subtle)] last:border-r-0"
                    />
                  ))}

                  {lane.items.map((item) => {
                    const coord = timelineLayout.coords.get(item.scene.id);
                    if (!coord) return null;
                    const leftPx = coord.startCol * colWidth + 6;
                    const widthPx = Math.max((coord.endCol - coord.startCol + 1) * colWidth - 12, 110);
                    const topPx = LANE_PAD_TOP_PX + coord.subRow * ROW_STEP_PX;
                    const stripe = item.scene.colorTag
                      ? item.scene.colorTag.startsWith("#")
                        ? item.scene.colorTag
                        : (COLOR_SWATCH[item.scene.colorTag] ?? "var(--accent-primary)")
                      : "var(--accent-primary)";
                    const isSelected = selectedScene?.scene.id === item.scene.id;
                    return (
                      <button
                        key={item.scene.id}
                        type="button"
                        draggable={!mutationsDisabled}
                        data-testid={`timeline-scene-${item.scene.id}`}
                        onDragStart={(e) => {
                          if (mutationsDisabled) return;
                          setDragSceneId(item.scene.id);
                          e.dataTransfer.effectAllowed = "move";
                          e.dataTransfer.setData("text/plain", item.scene.id);
                        }}
                        onDragEnd={() => setDragSceneId(null)}
                        onKeyDown={(e) => {
                          if (mutationsDisabled) return;
                          if (e.key === "ArrowLeft" && coord.startCol > 0) {
                            e.preventDefault();
                            const prevPt = orderedPoints[coord.startCol - 1];
                            if (prevPt) requestWorldMove(item.scene, prevPt.id);
                          } else if (e.key === "ArrowRight" && coord.startCol + 1 < orderedPoints.length) {
                            e.preventDefault();
                            const nextPt = orderedPoints[coord.startCol + 1];
                            if (nextPt) requestWorldMove(item.scene, nextPt.id);
                          }
                        }}
                        onClick={() => {
                          void handleSelectScene(item.scene.id);
                          layout.selectView("write");
                        }}
                        style={{
                          left: leftPx,
                          width: widthPx,
                          top: topPx,
                          borderLeftColor: stripe,
                        }}
                        className={`studio-timeline-pill ${isSelected ? "studio-timeline-pill--selected" : ""}`}
                        title={`${item.scene.title} · Reader #${item.readerOrder} · ${item.scene.wordCount}w (Use Left/Right arrows to shift world point)`}
                      >
                        {showReaderOverlay && (
                          <span className="shrink-0 rounded bg-[var(--surface-subtle)] px-1 font-mono text-[10px] text-[var(--ink-muted)]">
                            #{item.readerOrder}
                          </span>
                        )}
                        <span className="min-w-0 flex-1 truncate font-medium text-[var(--ink-primary)]">
                          {item.scene.title}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {allReaderScenes.length > 0 && orderedPoints.length > 0 && (
        <div
          data-testid="timeline-keyboard-assign"
          className="flex flex-wrap items-end gap-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-3 text-xs"
        >
          <label className="flex flex-col gap-1 text-[var(--ink-secondary)]">
            <span className="text-[11px] font-semibold">Scene</span>
            <select
              aria-label="Scene to assign world time"
              value={keyboardSceneId}
              disabled={mutationsDisabled}
              onChange={(e) => setKeyboardSceneId(e.target.value)}
              className="studio-tool-select"
            >
              {allReaderScenes.map((item) => (
                <option key={item.scene.id} value={item.scene.id}>
                  #{item.readerOrder} {item.scene.title}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[var(--ink-secondary)]">
            <span className="text-[11px] font-semibold">World entry</span>
            <select
              aria-label="Selected scene world entry point"
              value={keyboardEntryId}
              disabled={mutationsDisabled}
              onChange={(e) => {
                const nextEntry = e.target.value;
                setKeyboardEntryId(nextEntry);
                const eIdx = pointIndexById.get(nextEntry) ?? 0;
                const xIdx = pointIndexById.get(keyboardExitId) ?? 0;
                if (xIdx < eIdx) {
                  setKeyboardExitId(nextEntry);
                }
              }}
              className="studio-tool-select"
            >
              {orderedPoints.map((pt) => (
                <option key={pt.id} value={pt.id}>
                  #{pt.ordinal} {pt.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[var(--ink-secondary)]">
            <span className="text-[11px] font-semibold">World exit</span>
            <select
              aria-label="Selected scene world exit point"
              value={keyboardExitId}
              disabled={mutationsDisabled}
              onChange={(e) => setKeyboardExitId(e.target.value)}
              className="studio-tool-select"
            >
              {orderedPoints
                .filter((pt) => {
                  const eIdx = pointIndexById.get(keyboardEntryId) ?? 0;
                  const pIdx = pointIndexById.get(pt.id) ?? 0;
                  return pIdx >= eIdx;
                })
                .map((pt) => (
                  <option key={pt.id} value={pt.id}>
                    #{pt.ordinal} {pt.label}
                  </option>
                ))}
            </select>
          </label>
          <button
            type="button"
            disabled={mutationsDisabled || !activeKeyboardScene || !keyboardEntryId || !keyboardExitId}
            onClick={() => {
              if (!activeKeyboardScene || !keyboardEntryId || !keyboardExitId) return;
              requestWorldMove(activeKeyboardScene, keyboardEntryId, keyboardExitId);
            }}
            className="studio-secondary min-h-7 px-2.5 py-1 text-xs"
          >
            Assign world span
          </button>
        </div>
      )}

      {unassignedScenes.length > 0 && (
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-3">
          <div className="mb-2 text-xs font-semibold text-[var(--ink-secondary)]">
            Unassigned World Coordinates ({unassignedScenes.length})
          </div>
          <div className="flex flex-wrap gap-2">
            {unassignedScenes.map((item) => (
              <div
                key={item.scene.id}
                draggable={!mutationsDisabled}
                onDragStart={(e) => {
                  if (mutationsDisabled) return;
                  setDragSceneId(item.scene.id);
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/plain", item.scene.id);
                }}
                onDragEnd={() => setDragSceneId(null)}
                className="inline-flex items-center gap-2 rounded border border-[var(--border-strong)] bg-[var(--surface-paper)] px-2.5 py-1 text-xs"
              >
                <span className="font-mono text-[10px] text-[var(--ink-muted)]">#{item.readerOrder}</span>
                <span className="font-medium text-[var(--ink-primary)]">{item.scene.title}</span>
                {orderedPoints.length > 0 && (
                  <select
                    aria-label={`Assign world time for ${item.scene.title}`}
                    defaultValue=""
                    disabled={mutationsDisabled}
                    onChange={(e) => {
                      if (!e.target.value) return;
                      void applyWorldPointMove(item.scene.id, e.target.value, e.target.value);
                    }}
                    className="studio-tool-select text-[11px]"
                  >
                    <option value="">Assign point…</option>
                    {orderedPoints.map((pt) => (
                      <option key={pt.id} value={pt.id}>
                        #{pt.ordinal} {pt.label}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {managePointsOpen && (
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-paper)] p-4">
          <WorldTimePanel
            projectId={tree.project.id}
            worldTimePoints={worldTimePoints}
            disabled={busy || !csrfToken}
            onCreatePoint={async (input) => Boolean(await handleCreateWorldPoint(input))}
            onUpdatePoint={handleUpdateWorldPoint}
            onDeletePoint={handleDeleteWorldPoint}
          />
        </div>
      )}
    </section>
  );
}
