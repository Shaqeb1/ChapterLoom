"use client";

import { createContext, useContext, useEffect } from "react";
import type { EntityDto, ProjectTreeDto, WorldTimePointDto } from "../../services/manuscript-service.ts";

export interface CodexHostValue {
  tree: ProjectTreeDto | null;
  entities: EntityDto[];
  worldTimePoints: WorldTimePointDto[];
  selectedSceneWorldPointId: string | null;
  csrfToken: string | null;
  selectedCodexEntityId: string | null;
  onSelectCodexEntity: (entityId: string | null) => void;
  onAddAlias: (entityId: string, alias: string) => Promise<boolean>;
  onRemoveAlias: (entityId: string, aliasId: string) => Promise<boolean>;
  onUpsertAttribute: (entityId: string, attrKey: string, attrValue: string) => Promise<boolean>;
  onRemoveAttribute: (entityId: string, attributeId: string) => Promise<boolean>;
  onJumpToScene: (sceneId: string) => void;
  onCanonChanged: (contextEpoch: number) => void;
}

export const CodexHostContext = createContext<CodexHostValue | null>(null);

export function useOptionalCodexHost(): CodexHostValue | null {
  return useContext(CodexHostContext);
}

export function CodexSelectionSync({
  onSelectEntity,
  onClearCreate,
  onShowDetail,
}: {
  onSelectEntity: (entityId: string) => void;
  onClearCreate: () => void;
  onShowDetail: () => void;
}) {
  const host = useOptionalCodexHost();
  const pendingId = host?.selectedCodexEntityId ?? null;
  const clearSelection = host?.onSelectCodexEntity;

  useEffect(() => {
    if (!pendingId) return;
    onSelectEntity(pendingId);
    onClearCreate();
    onShowDetail();
    clearSelection?.(null);
  }, [pendingId, onSelectEntity, onClearCreate, onShowDetail, clearSelection]);

  return null;
}
