/**
 * Small executable temporal reference, not the application compiler.
 * Inputs are already joined to active canon heads with verified provenance.
 * It deliberately has no database, provider, UI, passage or dependency loader.
 */
export function position(seriesOrder, edge = 'entry') {
  if (!Number.isInteger(seriesOrder) || seriesOrder < 0) throw new Error('INVALID_ANCHOR');
  if (!['entry', 'exit'].includes(edge)) throw new Error('INVALID_ANCHOR');
  return [seriesOrder, edge === 'exit' ? 1 : 0];
}

export function comparePosition(a, b) {
  if (!a || !b) throw new Error('INVALID_ANCHOR');
  return a[0] - b[0] || a[1] - b[1];
}

export function activeWorld(target, from, to = null) {
  if (!Number.isFinite(target) || !Number.isFinite(from)) throw new Error('WORLD_TIME_REQUIRED');
  if (to !== null && (!Number.isFinite(to) || to <= from)) throw new Error('INVALID_INTERVAL');
  return from <= target && (to === null || target < to);
}

export function revealed(target, from, to = null) {
  if (!from || !target) throw new Error('INVALID_ANCHOR');
  if (to && comparePosition(from, to) >= 0) throw new Error('INVALID_INTERVAL');
  return comparePosition(from, target) <= 0 && (!to || comparePosition(target, to) < 0);
}

function fresh(f) {
  return f.lifecycle === 'active' && f.freshness === 'valid' && f.sourceCurrent === true;
}

export function worldApplicable(f, world) {
  if (f.temporalMode === 'atemporal') return true;
  if (f.kind === 'event') {
    if (!Number.isFinite(world) || !Number.isFinite(f.worldFrom)) throw new Error('WORLD_TIME_REQUIRED');
    return f.worldFrom <= world; // ended events remain historical facts
  }
  return activeWorld(world, f.worldFrom, f.worldTo);
}

export function eligible(f, ctx, knowledge = []) {
  if (!fresh(f)) return false;
  if (ctx.mode === 'author_planning') return true; // caller renders future/planned labels separately
  if (f.audience === 'author') return false;
  if (!worldApplicable(f, ctx.world) || !revealed(ctx.reader, f.revealFrom, f.revealTo)) return false;
  if (ctx.mode === 'reader_safe') return true;
  if (ctx.mode !== 'strict_pov' || !ctx.pov) throw new Error('POV_REQUIRED');
  if (f.audience === 'public') return true;
  return knowledge.some(k => fresh(k) && k.audience !== 'author' &&
    k.knower === ctx.pov && k.targetVersionId === f.id && k.stance === 'knows' &&
    activeWorld(ctx.world, k.worldFrom, k.worldTo) && revealed(ctx.reader, k.revealFrom, k.revealTo));
}

export function resolveSingularSlot(versions, ctx, knowledge = []) {
  // Caller supplies one slot (subject, predicate, optional object), not mixed attributes.
  // Do not filter by reveal before resolving the actual current value.
  const candidates = versions.filter(f => f.lifecycle === 'active' && worldApplicable(f, ctx.world));
  if (candidates.some(f => !fresh(f))) return { status: 'stale' };
  if (candidates.length > 1) return { status: 'conflict' };
  if (!candidates.length || !eligible(candidates[0], ctx, knowledge)) return { status: 'unknown' };
  return { status: 'resolved', value: candidates[0].value, sourceVersionId: candidates[0].id };
}

export function renderEligibleFacts(facts, ctx, knowledge = []) {
  // This rendering is a reference test harness, not a complete prompt assembler.
  return facts.filter(f => eligible(f, ctx, knowledge))
    .sort((a, b) => a.id.localeCompare(b.id, 'en'))
    .map(f => `${f.id}: ${f.value}`).join('\n');
}
