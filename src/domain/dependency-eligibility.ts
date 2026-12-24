export interface DependencyEdge { versionId: string; dependencyId: string }

export function dependencyEligibleVersions(eligible: ReadonlySet<string>, edges: DependencyEdge[]): Set<string> {
  const dependencies = new Map<string, Set<string>>();
  const dependents = new Map<string, Set<string>>();
  for (const { versionId, dependencyId } of edges) {
    const required = dependencies.get(versionId) ?? new Set<string>();
    required.add(dependencyId);
    dependencies.set(versionId, required);
    const waiting = dependents.get(dependencyId) ?? new Set<string>();
    waiting.add(versionId);
    dependents.set(dependencyId, waiting);
  }

  const pending = [...eligible].filter((id) => !dependencies.get(id)?.size);
  const ready = new Set<string>();
  // A missing or ineligible dependency, including a cycle, never becomes ready.
  while (pending.length) {
    const id = pending.pop()!;
    ready.add(id);
    for (const dependent of dependents.get(id) ?? []) {
      const required = dependencies.get(dependent)!;
      required.delete(id);
      if (required.size === 0 && eligible.has(dependent)) pending.push(dependent);
    }
  }
  return ready;
}
