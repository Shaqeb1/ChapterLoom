import { extractProseTextAndWordCount, type TiptapDocument } from "./tiptap.ts";

export interface CrashBufferEntry {
  sceneId: string;
  projectId: string;
  baseRevisionId: string;
  document: TiptapDocument;
  proseText: string;
  timestamp: string;
}

export interface CrashBufferStore {
  get(sceneId: string): CrashBufferEntry | null;
  set(entry: CrashBufferEntry): void;
  remove(sceneId: string): void;
}

const STORAGE_KEY_PREFIX = "novel-studio:crash-buffer:v1:";

function isValidCrashBufferEntry(raw: unknown): raw is CrashBufferEntry {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;
  return (
    typeof obj.sceneId === "string" &&
    obj.sceneId.length > 0 &&
    typeof obj.projectId === "string" &&
    obj.projectId.length > 0 &&
    typeof obj.baseRevisionId === "string" &&
    obj.baseRevisionId.length > 0 &&
    typeof obj.proseText === "string" &&
    typeof obj.timestamp === "string" &&
    obj.document !== null &&
    typeof obj.document === "object" &&
    (obj.document as Record<string, unknown>).type === "doc" &&
    Array.isArray((obj.document as Record<string, unknown>).content)
  );
}

export function buildCrashBufferEntry(params: {
  sceneId: string;
  projectId: string;
  baseRevisionId: string;
  document: TiptapDocument;
  timestamp?: string;
}): CrashBufferEntry {
  const { proseText } = extractProseTextAndWordCount(params.document);
  return {
    sceneId: params.sceneId,
    projectId: params.projectId,
    baseRevisionId: params.baseRevisionId,
    document: params.document,
    proseText,
    timestamp: params.timestamp ?? new Date().toISOString(),
  };
}

export function createMemoryCrashBufferStore(): CrashBufferStore {
  const entries = new Map<string, CrashBufferEntry>();
  return {
    get(sceneId) {
      return entries.get(sceneId) ?? null;
    },
    set(entry) {
      entries.set(entry.sceneId, entry);
    },
    remove(sceneId) {
      entries.delete(sceneId);
    },
  };
}

export function createLocalStorageCrashBufferStore(): CrashBufferStore {
  return {
    get(sceneId) {
      if (typeof window === "undefined") return null;
      try {
        const raw = window.localStorage.getItem(`${STORAGE_KEY_PREFIX}${sceneId}`);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as unknown;
        if (!isValidCrashBufferEntry(parsed) || parsed.sceneId !== sceneId) {
          window.localStorage.removeItem(`${STORAGE_KEY_PREFIX}${sceneId}`);
          return null;
        }
        return parsed;
      } catch {
        return null;
      }
    },
    set(entry) {
      if (typeof window === "undefined") return;
      try {
        window.localStorage.setItem(`${STORAGE_KEY_PREFIX}${entry.sceneId}`, JSON.stringify(entry));
      } catch {
        // Ignore storage quota / disabled localStorage errors; server error/save status keeps user informed.
      }
    },
    remove(sceneId) {
      if (typeof window === "undefined") return;
      try {
        window.localStorage.removeItem(`${STORAGE_KEY_PREFIX}${sceneId}`);
      } catch {
        // Ignore storage errors on cleanup.
      }
    },
  };
}
