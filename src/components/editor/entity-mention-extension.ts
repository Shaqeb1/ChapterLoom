import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { EntityDto } from "../../services/manuscript-service.ts";

export interface EntityMentionMatch {
  entityId: string;
  matchedEntityIds: string[];
  kind: EntityDto["kind"];
  term: string;
  rect: { left: number; top: number; bottom: number; right: number };
}

export interface EntityMentionOptions {
  getEntities: () => EntityDto[];
  isEnabled: () => boolean;
}

export const entityMentionPluginKey = new PluginKey<DecorationSet>("novelStudioEntityMentions");

interface CompiledMatcher {
  regex: RegExp | null;
  byLowerTerm: Map<string, EntityDto[]>;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildMatcher(entities: readonly EntityDto[]): CompiledMatcher {
  const byLowerTerm = new Map<string, EntityDto[]>();
  const terms: string[] = [];

  const register = (rawTerm: string, entity: EntityDto) => {
    const trimmed = rawTerm.trim();
    if (trimmed.length < 2) return;
    const key = trimmed.toLocaleLowerCase();
    const list = byLowerTerm.get(key) ?? [];
    if (!list.some((item) => item.id === entity.id)) {
      list.push(entity);
    }
    if (list.length === 1) {
      byLowerTerm.set(key, list);
      terms.push(trimmed);
    } else {
      byLowerTerm.set(key, list);
    }
  };

  for (const entity of entities) {
    if (entity.archived) continue;
    register(entity.authorLabel, entity);
    for (const aliasRow of entity.aliases ?? []) {
      register(aliasRow.alias, entity);
    }
  }

  if (terms.length === 0) {
    return { regex: null, byLowerTerm };
  }

  // Sort longest first so multi-word titles/names match before substrings.
  terms.sort((a, b) => b.length - a.length || a.localeCompare(b));
  const pattern = `(?<![\\p{L}\\p{N}_])(${terms.map(escapeRegExp).join("|")})(?![\\p{L}\\p{N}_])`;
  return {
    regex: new RegExp(pattern, "giu"),
    byLowerTerm,
  };
}

function buildDecorations(doc: ProseMirrorNode, matcher: CompiledMatcher): DecorationSet {
  if (!matcher.regex) return DecorationSet.empty;
  const decorations: Decoration[] = [];

  doc.descendants((node, pos) => {
    if (node.type.name === "sceneBeat" || node.type.name === "codeBlock") {
      return false;
    }
    if (!node.isText || typeof node.text !== "string" || node.text.length === 0) {
      return true;
    }

    const regex = matcher.regex!;
    regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(node.text)) !== null) {
      const matched = match[1];
      if (!matched) {
        if (regex.lastIndex === match.index) regex.lastIndex += 1;
        continue;
      }
      const candidates = matcher.byLowerTerm.get(matched.toLocaleLowerCase());
      if (!candidates || candidates.length === 0) continue;
      const primary = candidates[0];
      decorations.push(
        Decoration.inline(pos + match.index, pos + match.index + matched.length, {
          class: "studio-entity-mention",
          role: "button",
          tabindex: "0",
          "aria-haspopup": "dialog",
          "data-entity-id": primary.id,
          "data-entity-ids": candidates.map((c) => c.id).join(","),
          "data-entity-kind": primary.kind,
          "data-mention-term": matched,
        }),
      );
    }
    return false;
  });

  return DecorationSet.create(doc, decorations);
}

export const EntityMentionExtension = Extension.create<EntityMentionOptions>({
  name: "entityMentionHighlights",

  addOptions() {
    return {
      getEntities: () => [],
      isEnabled: () => true,
    };
  },

  addProseMirrorPlugins() {
    const options = this.options;
    let cachedEntities: EntityDto[] | null = null;
    let cachedEnabled: boolean | null = null;
    let cachedMatcher: CompiledMatcher = { regex: null, byLowerTerm: new Map() };

    const getMatcher = () => {
      const enabled = options.isEnabled();
      const entities = options.getEntities();
      if (!enabled) {
        cachedEnabled = false;
        return { regex: null, byLowerTerm: new Map<string, EntityDto[]>() };
      }
      if (cachedEnabled !== enabled || cachedEntities !== entities) {
        cachedEnabled = enabled;
        cachedEntities = entities;
        cachedMatcher = buildMatcher(entities);
      }
      return cachedMatcher;
    };

    let lastBuiltDoc: unknown = null;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;

    return [
      new Plugin<DecorationSet>({
        key: entityMentionPluginKey,
        state: {
          init(_config, instance) {
            lastBuiltDoc = instance.doc;
            return buildDecorations(instance.doc, getMatcher());
          },
          apply(tr, oldSet) {
            if (tr.getMeta(entityMentionPluginKey)) {
              lastBuiltDoc = tr.doc;
              return buildDecorations(tr.doc, getMatcher());
            }
            if (tr.docChanged) {
              return oldSet.map(tr.mapping, tr.doc);
            }
            return oldSet;
          },
        },
        view() {
          return {
            update(view, prevState) {
              if (view.state.doc === prevState.doc && lastBuiltDoc === view.state.doc) {
                return;
              }
              if (lastBuiltDoc === view.state.doc) {
                if (debounceTimer) {
                  clearTimeout(debounceTimer);
                  debounceTimer = null;
                }
                return;
              }
              if (debounceTimer) clearTimeout(debounceTimer);
              debounceTimer = setTimeout(() => {
                debounceTimer = null;
                if (view.isDestroyed) return;
                view.dispatch(view.state.tr.setMeta(entityMentionPluginKey, true));
              }, 180);
            },
            destroy() {
              if (debounceTimer) {
                clearTimeout(debounceTimer);
                debounceTimer = null;
              }
            },
          };
        },
        props: {
          decorations(state) {
            return this.getState(state) ?? DecorationSet.empty;
          },
        },
      }),
    ];
  },
});
