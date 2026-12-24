import test from 'node:test';
import assert from 'node:assert/strict';
import { position, comparePosition, activeWorld, revealed, eligible, resolveSingularSlot, renderEligibleFacts } from '../reference/temporal.mjs';

const begin = position(0);
const defaults = {
  kind: 'state', temporalMode: 'world', worldFrom: 0, worldTo: null,
  revealFrom: begin, revealTo: null, audience: 'public', lifecycle: 'active',
  freshness: 'valid', sourceCurrent: true,
};
const fact = (id, value, extra = {}) => ({...defaults, id, value, ...extra});
const ctx = (chapter, world, edge = 'entry', mode = 'strict_pov') =>
  ({reader: position(chapter, edge), world, mode, pov: 'mara'});
const healthy = fact('hand-healthy-v2', 'NONE', {worldTo: 101});
const injured = fact('hand-injured-v1', 'DAMAGED', {worldFrom: 101, revealFrom: position(10, 'exit')});
const high = fact('trust-high-v2', 'HIGH', {worldFrom: 21, worldTo: 81, revealFrom: position(2, 'exit')});
const low = fact('trust-low-v1', 'LOW', {worldFrom: 81, revealFrom: position(8, 'exit')});
const theft = fact('theft-v1', 'THEFT_SECRET_SENTINEL', {
  kind: 'event', worldFrom: 31, worldTo: 32, revealFrom: position(3, 'exit'), audience: 'restricted'
});
const knowsTheft = {
  ...defaults, knower: 'mara', targetVersionId: theft.id, stance: 'knows',
  worldFrom: 81, revealFrom: position(8, 'exit'), audience: 'restricted'
};

test('half-open intervals do not overlap at transition', () => {
  assert.equal(activeWorld(100, 0, 101), true);
  assert.equal(activeWorld(101, 0, 101), false);
  assert.equal(activeWorld(101, 101), true);
});
test('unknown start is never converted to beginning', () => {
  assert.throws(() => activeWorld(4, null), /WORLD_TIME_REQUIRED/);
  assert.throws(() => activeWorld(4, 10, 4), /INVALID_INTERVAL/);
});
test('reader entry precedes exit and next scene entry', () => {
  assert.ok(comparePosition(position(8), position(8, 'exit')) < 0);
  assert.ok(comparePosition(position(8, 'exit'), position(9)) < 0);
  assert.equal(revealed(position(8), position(8, 'exit')), false);
});
test('Chapter 4 has an uninjured hand and high trust', () => {
  assert.equal(resolveSingularSlot([healthy, injured], ctx(4, 40)).value, 'NONE');
  assert.equal(resolveSingularSlot([high, low], ctx(4, 40)).value, 'HIGH');
});
test('injury appears at Chapter 10 exit, not entry', () => {
  assert.equal(resolveSingularSlot([healthy, injured], ctx(10, 100)).value, 'NONE');
  assert.equal(resolveSingularSlot([healthy, injured], ctx(10, 101, 'exit')).value, 'DAMAGED');
});
test('strict Mara context completely excludes theft before discovery', () => {
  const prompt = renderEligibleFacts([healthy, injured, theft], ctx(4, 40), [knowsTheft]);
  assert.ok(!prompt.includes('THEFT_SECRET_SENTINEL'));
  assert.ok(!prompt.includes('DAMAGED'));
  assert.ok(!prompt.includes('DO-NOT-KNOW'));
});
test('discovery is available only after Chapter 8 exit', () => {
  assert.equal(eligible(theft, ctx(8, 80), [knowsTheft]), false);
  assert.equal(eligible(theft, ctx(8, 81, 'exit'), [knowsTheft]), true);
});
test('reader mode differs from POV mode', () => {
  assert.equal(eligible(theft, ctx(4, 40, 'entry', 'reader_safe')), true);
  assert.equal(eligible(theft, ctx(4, 40)), false);
});
test('ended events remain history', () => {
  assert.equal(eligible(theft, ctx(9, 90), [knowsTheft]), true);
});
test('late flashback uses early world state without leaking early', () => {
  const childhood = fact('childhood-v1', 'CHILDHOOD_SECRET', {
    kind: 'event', worldFrom: 5, revealFrom: position(12, 'exit')
  });
  assert.equal(eligible(childhood, ctx(4, 40)), false);
  assert.equal(resolveSingularSlot([healthy, injured], ctx(12, 5)).value, 'NONE');
  assert.equal(eligible(childhood, ctx(12, 6, 'exit')), true);
});
test('author-only overrides a knowledge grant', () => {
  assert.equal(eligible({...theft, audience: 'author'}, ctx(9, 90), [knowsTheft]), false);
  assert.equal(eligible({...theft, audience: 'author'}, ctx(9, 90, 'entry', 'author_planning')), true);
});
test('belief does not grant world-fact knowledge', () => {
  assert.equal(eligible(theft, ctx(9, 90), [{...knowsTheft, stance: 'believes'}]), false);
});
test('stale evidence and retracted heads do not compile', () => {
  assert.equal(eligible({...healthy, freshness: 'stale'}, ctx(4, 40)), false);
  assert.equal(eligible({...healthy, sourceCurrent: false}, ctx(4, 40)), false);
  assert.equal(eligible({...healthy, lifecycle: 'retracted'}, ctx(4, 40)), false);
});
test('hidden current value never resurrects an expired old owner', () => {
  const king = fact('owner-king-v2', 'KING', {worldTo: 31});
  const elias = fact('owner-elias-v1', 'ELIAS', {worldFrom: 31, audience: 'restricted'});
  assert.equal(resolveSingularSlot([king, elias], ctx(4, 40)).status, 'unknown');
});
test('conflicting current singular facts are errors, not latest wins', () => {
  const conflicting = fact('second-healthy-v1', 'ALSO_NONE');
  assert.equal(resolveSingularSlot([healthy, conflicting], ctx(4, 40)).status, 'conflict');
});
test('changing forbidden text does not change eligible payload', () => {
  const one = renderEligibleFacts([healthy, theft], ctx(4, 40));
  const two = renderEligibleFacts([healthy, {...theft, value: 'A DIFFERENT SECRET'}], ctx(4, 40));
  assert.equal(one, two);
});
test('series-wide order supports Book Two without resetting', () => {
  assert.equal(eligible(injured, ctx(13, 120)), true);
  assert.ok(comparePosition(position(12, 'exit'), position(13)) < 0);
});
test('missing/deleted anchor is invalid rather than unbounded', () => {
  assert.throws(() => revealed(position(4), null), /INVALID_ANCHOR/);
});
