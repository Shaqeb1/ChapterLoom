import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import Ajv2020 from "ajv/dist/2020.js";
import extractionSchema from "../../schemas/extraction.schema.json";
import { runImmediateTransaction } from "../db/connection.ts";
import { getCanonPredicate } from "../domain/canon-predicates.ts";
import { AppServiceError, badRequest, contextStale, crossProjectReference, idempotencyConflict, notFound, stateConflict } from "../domain/errors.ts";
import { assertValidOpaqueId, safeContextId } from "../domain/ids.ts";
import { createManuscriptRepository } from "../repositories/manuscript-repository.ts";
import { createCanonRepository } from "../repositories/canon-repository.ts";
import { compareBoundaryPositions } from "../domain/hierarchy.ts";
import { createManuscriptService } from "./manuscript-service.ts";
import { createContextCompilerService } from "./context-compiler-service.ts";
import { generationTimeout, resolveProvider } from "../ai/config.ts";
import { providerError, type AutomatedProvider } from "../ai/provider.ts";

interface Chunk { start_utf16: number; end_utf16: number; done: boolean }
interface Manifest { version: 1; chunks: Chunk[]; aliases: Record<string, string> }
interface Evidence { revision_id: string; sha256: string; start_utf16: number; end_utf16: number; quote: string }
interface Item { proposal_id: string; kind: string; evidence: Evidence[]; depends_on: string[]; payload: Record<string, unknown>; effective: Record<string, unknown> | null; [key: string]: unknown }
interface Output { schema_version: 1; source: { scene_id: string; revision_id: string; sha256: string }; coverage: Array<{ start_utf16: number; end_utf16: number }>; items: Item[] }
interface Run { id: string; projectId: string; sourceRevisionId: string; sourceHash: string; contextEpoch: number; providerId: string; modelId: string; status: string; coverageJson: string; sceneId: string }
const validator = new Ajv2020({ strict: true, allErrors: false }).compile(extractionSchema);
export function validateExtractionOutput(input: unknown): boolean { return Boolean(validator(input)); }
const hash = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
  return value;
}
function splitsSurrogate(text: string, position: number): boolean {
  return position > 0 && position < text.length && /[\uD800-\uDBFF]/.test(text[position - 1]) && /[\uDC00-\uDFFF]/.test(text[position]);
}
const runColumns = `r.id, r.project_id AS projectId, r.source_revision_id AS sourceRevisionId, r.source_hash AS sourceHash,
  r.context_epoch AS contextEpoch, r.provider_id AS providerId, r.model_id AS modelId, r.status, r.coverage_json AS coverageJson, sr.scene_id AS sceneId`;

function obj(input: unknown, fields: string[]) {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some((key) => !fields.includes(key))) throw badRequest("Extraction request contains unsupported fields.");
  return input as Record<string, unknown>;
}
function manifest(text: string, size: number): Manifest {
  if (!text.length) throw badRequest("Save nonempty prose before creating an extraction job.");
  const chunks: Chunk[] = [];
  const overlap = Math.min(64, Math.floor(size / 4));
  for (let start = 0; start < text.length;) {
    let end = Math.min(text.length, start + size);
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]) && /[\uDC00-\uDFFF]/.test(text[end])) end--;
    chunks.push({ start_utf16: start, end_utf16: end, done: false });
    if (chunks.length > 200) throw badRequest("The scene requires more than 200 chunks; choose a larger chunk size.");
    if (end === text.length) break;
    start = end - overlap;
    if (start > 0 && /[\uDC00-\uDFFF]/.test(text[start]) && /[\uD800-\uDBFF]/.test(text[start - 1])) start--;
  }
  return { version: 1, chunks, aliases: {} };
}

export function createExtractionService(sqlite: Database.Database) {
  const repo = createManuscriptRepository(sqlite);
  const manuscript = createManuscriptService(sqlite);
  const compiler = createContextCompilerService(sqlite);
  function run(id: unknown): Run {
    const runId = assertValidOpaqueId(id, "runId");
    const row = sqlite.prepare<[string], Run>(`SELECT ${runColumns} FROM extraction_runs r JOIN scene_revisions sr
      ON sr.id = r.source_revision_id AND sr.project_id = r.project_id WHERE r.id = ?`).get(runId);
    if (!row) throw notFound("Extraction run was not found.");
    return row;
  }
  function source(row: Run) {
    const scene = manuscript.getScene(row.sceneId, row.projectId);
    if (scene.contextEpoch !== row.contextEpoch || scene.currentRevision.id !== row.sourceRevisionId || scene.currentRevision.contentHash !== row.sourceHash || hash(scene.currentRevision.proseText) !== row.sourceHash) throw contextStale(row.contextEpoch, scene.contextEpoch);
    return scene.currentRevision.proseText;
  }
  function parseManifest(row: Run): Manifest {
    const value = JSON.parse(row.coverageJson) as Manifest;
    if (!value || value.version !== 1 || !Array.isArray(value.chunks)) throw stateConflict("This extraction run has no supported coverage manifest.");
    return { ...value, aliases: value.aliases ?? {} };
  }
  function inspectManifest(row: Run): Manifest | null {
    try { return parseManifest(row); } catch { return null; }
  }
  function createRun(input: unknown, options: { allowAutomatedProvider?: boolean } = {}) {
      const body = obj(input, ["projectId", "sceneIds", "chapterId", "expectedRevisionIds", "expectedContextEpoch", "idempotencyKey", "chunkSize", "providerId", "modelId"]);
      const projectId = assertValidOpaqueId(body.projectId, "projectId");
      const key = assertValidOpaqueId(body.idempotencyKey, "idempotencyKey");
      const providerId = body.providerId ?? "clipboard";
      const modelId = body.modelId ?? "manual";
      if (!options.allowAutomatedProvider) {
        if (providerId !== "clipboard" || modelId !== "manual") {
          throw badRequest("Only the Clipboard extraction provider is available.");
        }
      } else {
        if (
          (providerId !== "ollama" && providerId !== "codex-cli" && providerId !== "openai-compatible") ||
          typeof modelId !== "string" ||
          !modelId.trim() ||
          modelId.length > 200
        ) {
          throw badRequest("Automated scan requires a valid providerId and modelId.");
        }
      }
      if (!Number.isSafeInteger(body.expectedContextEpoch) || (body.expectedContextEpoch as number) < 0) throw badRequest("expectedContextEpoch is required.");
      const expected = body.expectedContextEpoch as number;
      const size = body.chunkSize ?? 4000;
      if (!Number.isSafeInteger(size) || (size as number) < 128 || (size as number) > 20000) throw badRequest("chunkSize must be between 128 and 20000 UTF-16 units.");
      if ((body.chapterId === undefined) === (body.sceneIds === undefined)) throw badRequest("Provide exactly one chapterId or sceneIds list.");
      if (!body.expectedRevisionIds || typeof body.expectedRevisionIds !== "object" || Array.isArray(body.expectedRevisionIds)) throw badRequest("expectedRevisionIds must map scene IDs to current revisions.");
      const revisions = body.expectedRevisionIds as Record<string, unknown>;
      const requestHash = hash(JSON.stringify(body));
      return runImmediateTransaction(sqlite, () => {
        const previous = repo.getIdempotencyRequest(projectId, "extraction_create", key);
        if (previous) {
          if (previous.requestHash !== requestHash || previous.status !== "completed" || !previous.responseJson) throw idempotencyConflict();
          return JSON.parse(previous.responseJson) as { runs: Array<{ runId: string; sceneId: string; sourceRevisionId: string; sourceHash: string; contextEpoch: number; chunks: Chunk[] }> };
        }
        const project = repo.getActiveProject(projectId);
        if (!project) throw notFound("Project was not found.");
        if (project.contextEpoch !== expected) throw contextStale(expected, project.contextEpoch);
        let sceneIds: string[];
        if (body.chapterId !== undefined) {
          const chapterId = assertValidOpaqueId(body.chapterId, "chapterId");
          const chapter = repo.getActiveChapter(chapterId);
          if (!chapter) throw notFound("Chapter was not found.");
          if (chapter.projectId !== projectId) throw crossProjectReference();
          sceneIds = repo.listProjectScenes(projectId).filter((s) => s.chapterId === chapterId && !s.deletedAt).sort((a, b) => a.orderIndex - b.orderIndex).map((s) => s.id);
        } else {
          if (!Array.isArray(body.sceneIds) || !body.sceneIds.length || body.sceneIds.length > 100) throw badRequest("sceneIds must contain between 1 and 100 scenes.");
          sceneIds = body.sceneIds.map((id) => assertValidOpaqueId(id, "sceneId"));
          if (new Set(sceneIds).size !== sceneIds.length) throw badRequest("sceneIds must be unique.");
        }
        if (!sceneIds.length || sceneIds.length > 100 || Object.keys(revisions).length !== sceneIds.length) throw badRequest("Provide one expected revision for every scene in the batch.");
        const runs = sceneIds.map((sceneId) => {
          const expectedRevision = assertValidOpaqueId(revisions[sceneId], "expectedRevisionId");
          const scene = manuscript.getScene(sceneId, projectId);
          if (scene.currentRevision.id !== expectedRevision || hash(scene.currentRevision.proseText) !== scene.currentRevision.contentHash) throw contextStale(expected, project.contextEpoch);
          const coverage = manifest(scene.currentRevision.proseText, size as number);
          const runId = `ext_${randomUUID()}`;
          sqlite.prepare(`INSERT INTO extraction_runs (id, project_id, source_revision_id, source_hash, context_epoch, provider_id, model_id, schema_version, prompt_version, idempotency_key, status, coverage_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, '1', '1', ?, 'awaiting_import', ?)`)
            .run(runId, projectId, expectedRevision, scene.currentRevision.contentHash, expected, String(providerId), String(modelId).trim(), `extract_${hash(`${key}:${sceneId}`)}`, JSON.stringify(coverage));
          return { runId, sceneId, sourceRevisionId: expectedRevision, sourceHash: scene.currentRevision.contentHash, contextEpoch: expected, chunks: coverage.chunks };
        });
        const result = { runs };
        repo.insertCompletedIdempotencyRequest({ projectId, scope: "extraction_create", key, requestHash, responseCode: 201, responseJson: JSON.stringify(result) });
        return result;
      });
  }
  return {
    create(input: unknown) {
      return createRun(input);
    },
    get(id: unknown) {
      return sqlite.transaction(() => {
        const row = run(id);
        let current = false;
        try { source(row); current = row.status !== "stale"; } catch { current = false; }
        return { ...row, coverage: inspectManifest(row), coverageJson: undefined, current };
      })();
    },
    list(project: unknown, scene: unknown, options: { limit?: unknown; offset?: unknown } = {}) {
      const projectId = assertValidOpaqueId(project, "projectId");
      const limit = options.limit ?? 100, offset = options.offset ?? 0;
      if (!Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > 100 || !Number.isSafeInteger(offset) || (offset as number) < 0) throw badRequest("Invalid extraction job page.");
      if (!repo.getActiveProject(projectId)) throw notFound("Project was not found.");
      const sceneId = scene == null ? null : assertValidOpaqueId(scene, "sceneId");
      if (sceneId) {
        const target = repo.getAnyScene(sceneId);
        if (!target) throw notFound("Scene was not found.");
        if (target.projectId !== projectId) throw crossProjectReference();
      }
      const rows = sqlite.prepare<[string, string | null, string | null, number, number], Run>(`SELECT ${runColumns} FROM extraction_runs r JOIN scene_revisions sr
        ON sr.id = r.source_revision_id AND sr.project_id = r.project_id WHERE r.project_id = ? AND (? IS NULL OR sr.scene_id = ?)
        ORDER BY r.created_at DESC, r.id DESC LIMIT ? OFFSET ?`).all(projectId, sceneId, sceneId, limit as number, offset as number);
      return rows.map((row) => ({ ...row, coverage: inspectManifest(row), coverageJson: undefined }));
    },
    listItems(id: unknown, options: { limit?: unknown; offset?: unknown } = {}) {
      const row = run(id);
      const limit = options.limit ?? 100, offset = options.offset ?? 0;
      if (!Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > 100 || !Number.isSafeInteger(offset) || (offset as number) < 0) throw badRequest("Invalid extraction item page.");
      let current = false;
      try { source(row); current = row.status !== "stale"; } catch { current = false; }
      return sqlite.prepare(`SELECT id, proposal_key AS proposalId, kind, payload_json AS payloadJson, status, review_note AS reviewNote
        FROM extraction_items WHERE project_id = ? AND run_id = ? ORDER BY proposal_key LIMIT ? OFFSET ?`).all(row.projectId, row.id, limit, offset)
        .map((item) => { const value = item as { id: string; proposalId: string; kind: string; payloadJson: string; status: string; reviewNote: string }; return { ...value, status: !current && ["pending", "needs_resolution"].includes(value.status) ? "stale" : value.status, payload: JSON.parse(value.payloadJson), payloadJson: undefined }; });
    },
    prepareChunk(id: unknown, input: unknown) {
      const body = obj(input, ["chunkIndex", "mode", "povEntityId"]);
      if (!Number.isSafeInteger(body.chunkIndex) || (body.chunkIndex as number) < 0) throw badRequest("chunkIndex must be a non-negative integer.");
      if (body.mode !== "strict_pov" && body.mode !== "reader_safe") throw badRequest("Choose strict_pov or reader_safe.");
      const prepared = sqlite.transaction(() => {
        const row = run(id);
        if (row.status !== "awaiting_import") throw stateConflict("The extraction run is not awaiting import.");
        const prose = source(row);
        const chunk = parseManifest(row).chunks[body.chunkIndex as number];
        if (!chunk || chunk.done) throw badRequest("Choose an unfinished chunk.");
        const safeScene = safeContextId(row.projectId, row.sceneId, "scn");
        const safeRevision = safeContextId(row.projectId, row.sourceRevisionId, "rev");
        const instruction = `Extract candidate story updates from the explicitly supplied source data. Return only JSON conforming to extraction-v1. Use source scene ${safeScene}, revision ${safeRevision}, SHA-256 ${row.sourceHash}, and absolute UTF-16 offsets. Coverage for this chunk is [${chunk.start_utf16},${chunk.end_utf16}).`;
        const bundle = compiler.compileSceneContext({ projectId: row.projectId, sceneId: row.sceneId, sourceRevisionId: row.sourceRevisionId,
          expectedContextEpoch: row.contextEpoch, boundary: "entry", mode: body.mode, ...(body.povEntityId ? { povEntityId: body.povEntityId } : {}),
          task: "extract", userInstruction: instruction, selectedProse: prose.slice(chunk.start_utf16, chunk.end_utf16), maxInputTokens: 120000, reserveOutputTokens: 12000, providerId: "clipboard", modelId: "manual" });
        compiler.getCurrentBundle(bundle.contextId);
        return { runId: row.id, chunkIndex: body.chunkIndex, source: { scene_id: safeScene, revision_id: safeRevision, sha256: row.sourceHash }, coverage: { start_utf16: chunk.start_utf16, end_utf16: chunk.end_utf16 }, messages: bundle.messages, responseFormat: { kind: "json-schema", schema: extractionSchema }, schemaVersion: 1 };
      })();
      source(run(id));
      return prepared;
    },
    importResult(id: unknown, input: unknown, submission?: { projectId: string; idempotencyKey: unknown }) {
      const body = obj(input, ["output"]);
      const serialized = JSON.stringify(body.output);
      if (!serialized || Buffer.byteLength(serialized, "utf8") > 512 * 1024) throw badRequest("Extraction output exceeds the size limit.");
      if (!validator(body.output)) throw badRequest("Extraction output does not match extraction schema v1.");
      const output = body.output as unknown as Output;
      const key = submission && assertValidOpaqueId(submission.idempotencyKey, "idempotencyKey");
      const requestHash = key && hash(JSON.stringify(canonical({ id, output })));
      const result = runImmediateTransaction(sqlite, () => {
        const row = run(id);
        if (submission && row.projectId !== submission.projectId) throw crossProjectReference();
        if (key && requestHash) {
          const receipt = repo.getIdempotencyRequest(row.projectId, "mcp_extraction_submit", key);
          if (receipt) {
            if (receipt.requestHash !== requestHash) throw idempotencyConflict();
            return JSON.parse(receipt.responseJson!) as { stale: false; runId: string; complete: boolean; coverage: Manifest; imported: number; deduplicated: Array<{ proposalId: string; sameAs: string }> };
          }
        }
        if (row.status === "stale") return { stale: true as const, epoch: row.contextEpoch, actual: repo.getActiveProject(row.projectId)?.contextEpoch ?? row.contextEpoch };
        if (row.status !== "awaiting_import") throw stateConflict("This extraction run is not awaiting import.");
        let prose: string;
        try { prose = source(row); } catch (error) {
          if (!(error instanceof AppServiceError) || error.code !== "CONTEXT_STALE") throw error;
          sqlite.prepare("UPDATE extraction_runs SET status = 'stale' WHERE id = ?").run(row.id);
          sqlite.prepare("UPDATE extraction_items SET status = 'stale' WHERE run_id = ? AND status IN ('pending','needs_resolution')").run(row.id);
          return { stale: true as const, epoch: row.contextEpoch, actual: repo.getActiveProject(row.projectId)?.contextEpoch ?? row.contextEpoch };
        }
        const safeScene = safeContextId(row.projectId, row.sceneId, "scn"), safeRevision = safeContextId(row.projectId, row.sourceRevisionId, "rev");
        if (output.source.scene_id !== safeScene || output.source.revision_id !== safeRevision || output.source.sha256 !== row.sourceHash) throw badRequest("Extraction source does not match the pinned scene, revision and hash.");
        const coverage = parseManifest(row);
        const selected = new Set<number>();
        for (const span of output.coverage) {
          const index = coverage.chunks.findIndex((c) => c.start_utf16 === span.start_utf16 && c.end_utf16 === span.end_utf16);
          if (index < 0 || coverage.chunks[index].done || selected.has(index)) throw badRequest("Coverage must name distinct unfinished chunks exactly.");
          selected.add(index);
        }
        const oldItems = sqlite.prepare<[string], { proposalId: string; payloadJson: string }>("SELECT proposal_key AS proposalId, payload_json AS payloadJson FROM extraction_items WHERE run_id = ?").all(row.id);
        const incoming = structuredClone(output.items);
        let allItems = [...oldItems.map((i) => JSON.parse(i.payloadJson) as Item), ...incoming];
        const ids = new Set<string>();
        for (const alias of Object.keys(coverage.aliases)) ids.add(alias);
        for (const item of allItems) { if (ids.has(item.proposal_id)) throw badRequest("Duplicate proposal ID in the extraction run."); ids.add(item.proposal_id); }
        for (const item of incoming) for (const e of item.evidence) {
          if (e.revision_id !== safeRevision || e.sha256 !== row.sourceHash || e.end_utf16 <= e.start_utf16 || e.end_utf16 > prose.length || splitsSurrogate(prose, e.start_utf16) || splitsSurrogate(prose, e.end_utf16) || prose.slice(e.start_utf16, e.end_utf16) !== e.quote || !output.coverage.some((c) => e.start_utf16 >= c.start_utf16 && e.end_utf16 <= c.end_utf16)) throw new AppServiceError({ code: "INVALID_EVIDENCE", status: 422, message: "Evidence does not match the pinned source and submitted coverage." });
        }
        const signatures = new Map<string, string>();
        const retained: Item[] = [];
        for (const item of allItems) {
          const spans = item.evidence.map((e) => [e.start_utf16, e.end_utf16]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
          const signature = JSON.stringify(canonical([item.kind, item.payload, item.effective, item.audience, item.certainty, [...item.depends_on].sort(), spans]));
          const previous = signatures.get(signature);
          if (previous) coverage.aliases[item.proposal_id] = previous;
          else { signatures.set(signature, item.proposal_id); retained.push(item); }
        }
        const deduplicated = incoming.filter((item) => coverage.aliases[item.proposal_id]).map((item) => ({ proposalId: item.proposal_id, sameAs: coverage.aliases[item.proposal_id] }));
        allItems = retained;
        const byId = new Map(allItems.map((item) => [item.proposal_id, item]));
        const visiting = new Set<string>(), visited = new Set<string>();
        function dependencies(item: Item): string[] {
          const target = item.kind === "knowledge" && item.payload.target && typeof item.payload.target === "object"
            ? (item.payload.target as { proposal_id?: unknown }).proposal_id : null;
          return [...item.depends_on, ...(typeof target === "string" ? [target] : [])].map((id) => coverage.aliases[id] ?? id);
        }
        function visit(id: string) {
          if (visiting.has(id)) throw badRequest("Extraction proposal dependencies contain a cycle.");
          if (visited.has(id)) return;
          visiting.add(id);
          const item = byId.get(id);
          for (const dep of item ? dependencies(item) : []) if (byId.has(dep)) visit(dep);
          visiting.delete(id); visited.add(id);
        }
        for (const item of allItems) visit(item.proposal_id);
        const reasons = new Map<string, string[]>();
        const entityRefs = new Map(manuscript.listEntities({ projectId: row.projectId }).map((entity) => [safeContextId(row.projectId, entity.id, "entity"), entity.id]));
        const versionRefs = new Map(createCanonRepository(sqlite, row.projectId).listHeadVersions().map((version) => [safeContextId(row.projectId, version.id, "cv"), version.id]));
        function references(value: unknown, notes: Set<string>): void {
          if (Array.isArray(value)) { for (const part of value) references(part, notes); return; }
          if (!value || typeof value !== "object") return;
          const entry = value as Record<string, unknown>;
          if ("entity_id" in entry && "unresolved_name" in entry) {
            if (entry.entity_id === null) notes.add("Unresolved entity");
            else {
              const supplied = entry.entity_id as string;
              const mapped = entityRefs.get(supplied);
              const direct = repo.getAnyEntity(supplied);
              if (mapped && direct && mapped !== direct.id) notes.add("Ambiguous entity reference");
              else if (mapped) entry.entity_id = mapped;
              const entity = repo.getAnyEntity(entry.entity_id as string);
              if (entity && entity.projectId !== row.projectId) throw crossProjectReference("Proposal entity belongs to another project.");
              if (!entity || entity.deletedAt) notes.add("Unresolved entity");
            }
          }
          for (const [key, part] of Object.entries(entry)) {
            if ((key === "version_id" || key === "replaces_version_id") && typeof part === "string") {
              const mapped = versionRefs.get(part);
              const direct = sqlite.prepare("SELECT id FROM canon_versions WHERE id = ?").get(part) as { id: string } | undefined;
              if (mapped && direct && mapped !== direct.id) notes.add("Ambiguous version reference");
              else if (mapped) entry[key] = mapped;
            }
            if (key === "related_version_ids" && Array.isArray(part)) entry[key] = part.map((id) => versionRefs.get(id) ?? id);
            const resolvedPart = entry[key];
            const table = key === "world_from_id" || key === "world_to_id" || key === "world_through_id" ? "world_time_points"
              : key === "reveal_boundary_id" || key === "hide_boundary_id" || key === "covers_through_boundary_id" ? "scene_boundaries"
              : key === "version_id" || key === "replaces_version_id" ? "canon_versions" : null;
            if (table && typeof resolvedPart === "string") {
              const target = sqlite.prepare(`SELECT project_id AS projectId FROM ${table} WHERE id = ?`).get(resolvedPart) as { projectId: string } | undefined;
              if (target && target.projectId !== row.projectId) throw crossProjectReference("Proposal reference belongs to another project.");
              if (!target) notes.add("Unresolved reference");
              if (target && table === "canon_versions" && !sqlite.prepare("SELECT 1 FROM canon_heads WHERE project_id = ? AND version_id = ? AND lifecycle = 'active' AND freshness = 'valid'").get(row.projectId, resolvedPart)) notes.add("Unresolved reference");
              if (target && table === "scene_boundaries") {
                const boundary = createCanonRepository(sqlite, row.projectId).getBoundary(resolvedPart);
                if (!boundary || boundary.seriesOrder === null) notes.add("Unresolved reference");
              }
            }
            if (key === "related_version_ids" && Array.isArray(resolvedPart)) for (const version of resolvedPart) {
              const target = sqlite.prepare("SELECT project_id AS projectId FROM canon_versions WHERE id = ?").get(version) as { projectId: string } | undefined;
              if (target && target.projectId !== row.projectId) throw crossProjectReference("Proposal version belongs to another project.");
              if (!target) notes.add("Unresolved reference");
              if (target && !sqlite.prepare("SELECT 1 FROM canon_heads WHERE project_id = ? AND version_id = ? AND lifecycle = 'active' AND freshness = 'valid'").get(row.projectId, version)) notes.add("Unresolved reference");
            }
            references(resolvedPart, notes);
          }
        }
        for (const item of allItems) {
          const notes = new Set<string>(); references(item, notes);
          if (dependencies(item).some((dep) => !ids.has(dep))) notes.add("Unresolved proposal dependency");
          if (item.kind === "state" && !getCanonPredicate("state", String(item.payload.attribute))) notes.add("Unresolved predicate");
          if (item.kind === "relationship" && !getCanonPredicate("relationship", String(item.payload.predicate))) notes.add("Unresolved predicate");
          if (item.effective === null && item.kind !== "summary" && item.kind !== "contradiction") notes.add("Unresolved effective interval");
          if (item.effective && item.effective.reveal_boundary_id === null) notes.add("Unresolved reveal boundary");
          if (item.effective?.temporal_mode === "atemporal" && ["state", "relationship", "event", "knowledge"].includes(item.kind)) notes.add("World interval required");
          if (item.effective?.temporal_mode === "world" && typeof item.effective.world_from_id !== "string") notes.add("Unresolved world start");
          if (item.effective?.temporal_mode === "atemporal" && (item.effective.world_from_id !== null || item.effective.world_to_id !== null)) notes.add("Invalid atemporal interval");
          if (typeof item.effective?.world_from_id === "string" && typeof item.effective.world_to_id === "string") {
            const ordinal = sqlite.prepare("SELECT ordinal FROM world_time_points WHERE project_id = ? AND id = ?");
            const start = ordinal.get(row.projectId, item.effective.world_from_id) as { ordinal: number } | undefined;
            const end = ordinal.get(row.projectId, item.effective.world_to_id) as { ordinal: number } | undefined;
            if (start && end && start.ordinal >= end.ordinal) notes.add("Invalid world interval");
          }
          if (typeof item.effective?.reveal_boundary_id === "string" && typeof item.effective.hide_boundary_id === "string") {
            const canon = createCanonRepository(sqlite, row.projectId);
            const first = canon.getBoundary(item.effective.reveal_boundary_id), last = canon.getBoundary(item.effective.hide_boundary_id);
            if (first?.seriesOrder !== null && first?.seriesOrder !== undefined && last?.seriesOrder !== null && last?.seriesOrder !== undefined && compareBoundaryPositions([first.seriesOrder, first.edge], [last.seriesOrder, last.edge]) >= 0) notes.add("Invalid reveal interval");
          }
          reasons.set(item.proposal_id, [...notes]);
        }
        for (let changed = true; changed;) {
          changed = false;
          for (const item of allItems) {
            const notes = reasons.get(item.proposal_id)!;
            if (!notes.includes("Dependency requires resolution") && dependencies(item).some((dep) => (reasons.get(dep)?.length ?? 0) > 0)) {
              notes.push("Dependency requires resolution"); changed = true;
            }
          }
        }
        for (const index of selected) coverage.chunks[index].done = true;
        const complete = coverage.chunks.every((chunk) => chunk.done);
        const insert = sqlite.prepare(`INSERT INTO extraction_items (id, project_id, run_id, proposal_key, kind, payload_json, status, review_note)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
        for (const item of incoming.filter((entry) => !coverage.aliases[entry.proposal_id])) {
          for (const evidence of item.evidence) evidence.revision_id = row.sourceRevisionId;
          const notes = reasons.get(item.proposal_id)!;
          const itemId = `item_${randomUUID()}`;
          const status = complete && !notes.length ? "pending" : "needs_resolution";
          const reviewNote = [...(!complete ? ["Coverage incomplete"] : []), ...notes].join("; ");
          insert.run(itemId, row.projectId, row.id, item.proposal_id, item.kind, JSON.stringify(item), status, reviewNote);
          sqlite.prepare("INSERT INTO extraction_item_history (id,project_id,item_id,action,payload_json,status,review_note) VALUES (?,?,?,'submitted',?,?,?)")
            .run(`hist_${randomUUID()}`, row.projectId, itemId, JSON.stringify(item), status, reviewNote);
        }
        for (const item of oldItems) {
          const notes = reasons.get(item.proposalId)!;
          sqlite.prepare("UPDATE extraction_items SET status = ?, review_note = ? WHERE run_id = ? AND proposal_key = ? AND status IN ('pending','needs_resolution')")
            .run(complete && !notes.length ? "pending" : "needs_resolution", [...(!complete ? ["Coverage incomplete"] : []), ...notes].join("; "), row.id, item.proposalId);
        }
        sqlite.prepare("UPDATE extraction_runs SET coverage_json = ?, status = ? WHERE id = ?").run(JSON.stringify(coverage), complete ? "completed" : "awaiting_import", row.id);
        const receipt = { stale: false as const, runId: row.id, complete, coverage, imported: output.items.length - deduplicated.length, deduplicated };
        if (key && requestHash) repo.insertCompletedIdempotencyRequest({
          projectId: row.projectId, scope: "mcp_extraction_submit", key, requestHash, responseCode: 200, responseJson: JSON.stringify(receipt),
        });
        return receipt;
      });
      if (result.stale) throw contextStale(result.epoch, result.actual);
      return result;
    },

    async scanScene(
      input: {
        projectId: unknown;
        sceneId: unknown;
        providerId: unknown;
        modelId?: unknown;
        mode?: unknown;
        povEntityId?: unknown;
      },
      providerFactory = resolveProvider,
      timeoutFn = generationTimeout,
    ) {
      const projectId = assertValidOpaqueId(input.projectId, "projectId");
      const sceneId = assertValidOpaqueId(input.sceneId, "sceneId");
      const providerId = input.providerId;
      if (providerId !== "ollama" && providerId !== "codex-cli" && providerId !== "openai-compatible") {
        throw badRequest("Choose an automated provider (ollama, codex-cli, or openai-compatible).");
      }
      const mode = input.mode === "strict_pov" ? "strict_pov" : "reader_safe";
      const scene = manuscript.getScene(sceneId, projectId);
      const adapter = providerFactory(providerId as AutomatedProvider);
      const signal = AbortSignal.timeout(timeoutFn());
      const caps = await adapter.capabilities(signal);
      const requestedModel = typeof input.modelId === "string" && input.modelId.trim() ? input.modelId.trim() : caps.models[0]?.id;
      if (!requestedModel) throw providerError("MODEL_UNAVAILABLE");
      const runModel = await adapter.prepare(requestedModel, signal);

      const created = createRun(
        {
          projectId,
          sceneIds: [sceneId],
          expectedRevisionIds: { [sceneId]: scene.currentRevision.id },
          expectedContextEpoch: scene.contextEpoch,
          idempotencyKey: `scan_${randomUUID()}`,
          providerId,
          modelId: requestedModel,
        },
        { allowAutomatedProvider: true },
      );
      const runInfo = created.runs[0];
      if (!runInfo) throw stateConflict("Could not initialize extraction run for scene.");

      let latestResult: unknown = null;
      const chunkCount = Math.max(1, runInfo.chunks.length);
      for (let i = 0; i < chunkCount; i++) {
        const prepared = this.prepareChunk(runInfo.runId, {
          chunkIndex: i,
          mode,
          ...(mode === "strict_pov" && input.povEntityId ? { povEntityId: input.povEntityId } : {}),
        });
        const rawText = await runModel(
          { model: requestedModel, messages: prepared.messages, capacity: 120_000, outputReserve: 12_000 },
          signal,
        );
        const cleaned = rawText
          .trim()
          .replace(/^```(?:json)?\s*/i, "")
          .replace(/\s*```$/i, "")
          .trim();
        let parsed: unknown;
        try {
          parsed = JSON.parse(cleaned);
        } catch {
          throw providerError("INVALID_OUTPUT");
        }
        latestResult = this.importResult(runInfo.runId, { output: parsed });
      }
      return { runId: runInfo.runId, result: latestResult };
    },
  };
}
