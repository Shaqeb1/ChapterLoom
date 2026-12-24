"use client";

import { useId, type ReactNode } from "react";
import type { CanonKind } from "../domain/canon-command.ts";
import type { ProjectTreeDto } from "../services/manuscript-service.ts";

export const canonKinds = ["state", "relationship", "event", "proposition", "knowledge", "name", "lore", "style"] as const;
export const canonKindLabel: Record<CanonKind, string> = {
  state: "State", relationship: "Relationship", event: "Event", proposition: "Proposition",
  knowledge: "Knowledge", name: "Name", lore: "Lore", style: "Style",
};

export interface CanonOption { id: string; label: string }
export const fieldClass = "min-w-0 w-full rounded border border-[var(--border-strong)] bg-[var(--surface-paper)] px-2.5 py-1.5 text-sm text-[var(--ink-primary)] disabled:bg-[var(--surface-subtle)] disabled:text-[var(--ink-muted)]";
export const secondaryButton = "rounded border border-[var(--border-strong)] bg-[var(--surface-paper)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] disabled:opacity-50";
export const primaryButton = "rounded bg-[var(--accent-primary)] px-3 py-1.5 text-sm font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-primary-hover)] disabled:opacity-50";

export function CanonField({ label, children }: { label: string; children: ReactNode }) {
  return <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-[var(--ink-secondary)]">{label}{children}</label>;
}

export function CanonSelect({ label, value, options, onChange, empty, disabled = false, required = false }: {
  label: string; value: string; options: readonly CanonOption[]; onChange: (value: string) => void;
  empty?: string; disabled?: boolean; required?: boolean;
}) {
  const controlId = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1 text-xs font-medium text-[var(--ink-secondary)]">
      <label htmlFor={controlId}>{label}</label>
      <select id={controlId} className={fieldClass} value={value} disabled={disabled} required={required} onChange={(event) => onChange(event.target.value)}>
        {empty !== undefined && <option value="">{empty}</option>}
        {value && !options.some(({ id }) => id === value) && <option value={value}>Unavailable ({value})</option>}
        {options.map(({ id, label: text }) => <option key={id} value={id}>{text}</option>)}
      </select>
    </div>
  );
}

export function sceneOptions(tree: ProjectTreeDto) {
  return tree.books.flatMap((book) => book.chapters.flatMap((chapter) => chapter.scenes.map((scene) => ({
    ...scene, label: `${book.title} / ${chapter.title} / ${scene.title}`,
  }))));
}

export async function canonJson<T>(response: Response): Promise<T> {
  const body = await response.json();
  if (!response.ok) {
    const { error } = body as { error?: { message?: string; details?: { conflicts?: Array<{ message?: string }> } } };
    const conflicting = error?.details?.conflicts?.flatMap(({ message }) => message ?? []).join(" ");
    throw new Error([error?.message ?? `Request failed (${response.status}).`, conflicting].filter(Boolean).join(" "));
  }
  return body as T;
}
