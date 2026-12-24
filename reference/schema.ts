/**
 * Generated query-only Drizzle mapping of migrations/*.sql.
 * SQL migrations are authoritative. This file maps columns/types/nullability only;
 * it intentionally omits primary/composite keys, foreign keys, defaults, indexes,
 * CHECK constraints and triggers. Never run drizzle-kit generate/push from it.
 * Use this mapping for typed queries after applying the reviewed SQL migrations.
 * No TypeScript compilation or Drizzle runtime test was performed in this package.
 */
import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core';

export const aiRuns = sqliteTable('ai_runs', {
  id: text('id').notNull(),
  projectId: text('project_id').notNull(),
  sceneId: text('scene_id').notNull(),
  sourceRevisionId: text('source_revision_id').notNull(),
  contextEpoch: integer('context_epoch').notNull(),
  mode: text('mode').notNull(),
  task: text('task').notNull(),
  providerId: text('provider_id').notNull(),
  modelId: text('model_id').notNull(),
  status: text('status').notNull(),
  contextFingerprint: text('context_fingerprint').notNull(),
  responseText: text('response_text'),
  errorCode: text('error_code'),
  createdAt: text('created_at').notNull(),
});

export const appSettings = sqliteTable('app_settings', {
  key: text('key').notNull(),
  valueJson: text('value_json').notNull(),
});

export const books = sqliteTable('books', {
  id: text('id').notNull(),
  projectId: text('project_id').notNull(),
  title: text('title').notNull(),
  orderIndex: integer('order_index').notNull(),
  deletedAt: text('deleted_at'),
});

export const canonCommits = sqliteTable('canon_commits', {
  id: text('id').notNull(),
  projectId: text('project_id').notNull(),
  revision: integer('revision').notNull(),
  action: text('action').notNull(),
  message: text('message').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  createdAt: text('created_at').notNull(),
});

export const canonDependencies = sqliteTable('canon_dependencies', {
  projectId: text('project_id').notNull(),
  versionId: text('version_id').notNull(),
  dependsOnVersionId: text('depends_on_version_id').notNull(),
});

export const canonEvidence = sqliteTable('canon_evidence', {
  id: text('id').notNull(),
  projectId: text('project_id').notNull(),
  canonVersionId: text('canon_version_id').notNull(),
  sourceRevisionId: text('source_revision_id').notNull(),
  startUtf16: integer('start_utf16').notNull(),
  endUtf16: integer('end_utf16').notNull(),
  quote: text('quote').notNull(),
});

export const canonHeads = sqliteTable('canon_heads', {
  projectId: text('project_id').notNull(),
  logicalId: text('logical_id').notNull(),
  versionId: text('version_id').notNull(),
  lifecycle: text('lifecycle').notNull(),
  freshness: text('freshness').notNull(),
  updatedCommitId: text('updated_commit_id').notNull(),
});

export const canonVersions = sqliteTable('canon_versions', {
  id: text('id').notNull(),
  projectId: text('project_id').notNull(),
  logicalId: text('logical_id').notNull(),
  versionNo: integer('version_no').notNull(),
  kind: text('kind').notNull(),
  subjectEntityId: text('subject_entity_id'),
  predicate: text('predicate').notNull(),
  objectEntityId: text('object_entity_id'),
  targetVersionId: text('target_version_id'),
  valueJson: text('value_json').notNull(),
  temporalMode: text('temporal_mode').notNull(),
  worldFromId: text('world_from_id'),
  worldToId: text('world_to_id'),
  revealBoundaryId: text('reveal_boundary_id').notNull(),
  hideBoundaryId: text('hide_boundary_id'),
  audience: text('audience').notNull(),
  sourceRevisionId: text('source_revision_id'),
  commitId: text('commit_id').notNull(),
  createdAt: text('created_at').notNull(),
});

export const chapters = sqliteTable('chapters', {
  id: text('id').notNull(),
  projectId: text('project_id').notNull(),
  bookId: text('book_id').notNull(),
  title: text('title').notNull(),
  orderIndex: integer('order_index').notNull(),
  authorNotes: text('author_notes').notNull(),
  deletedAt: text('deleted_at'),
});

export const contextPassages = sqliteTable('context_passages', {
  id: text('id').notNull(),
  projectId: text('project_id').notNull(),
  sourceRevisionId: text('source_revision_id').notNull(),
  text: text('text').notNull(),
  kind: text('kind').notNull(),
  audience: text('audience').notNull(),
  povEntityId: text('pov_entity_id'),
  revealBoundaryId: text('reveal_boundary_id').notNull(),
  coversThroughBoundaryId: text('covers_through_boundary_id').notNull(),
  worldThroughId: text('world_through_id'),
  approval: text('approval').notNull(),
  freshness: text('freshness').notNull(),
  createdAt: text('created_at').notNull(),
});

export const entities = sqliteTable('entities', {
  id: text('id').notNull(),
  projectId: text('project_id').notNull(),
  kind: text('kind').notNull(),
  authorLabel: text('author_label').notNull(),
  authorNotes: text('author_notes').notNull(),
  deletedAt: text('deleted_at'),
});

export const entityAliases = sqliteTable('entity_aliases', {
  id: text('id').notNull(),
  projectId: text('project_id').notNull(),
  entityId: text('entity_id').notNull(),
  alias: text('alias').notNull(),
  createdAt: text('created_at').notNull(),
});

export const entityAttributes = sqliteTable('entity_attributes', {
  id: text('id').notNull(),
  projectId: text('project_id').notNull(),
  entityId: text('entity_id').notNull(),
  attrKey: text('attr_key').notNull(),
  attrValue: text('attr_value').notNull(),
  sortOrder: integer('sort_order').notNull(),
});

export const eventParticipants = sqliteTable('event_participants', {
  projectId: text('project_id').notNull(),
  eventVersionId: text('event_version_id').notNull(),
  entityId: text('entity_id').notNull(),
  role: text('role').notNull(),
});

export const extractionItems = sqliteTable('extraction_items', {
  id: text('id').notNull(),
  projectId: text('project_id').notNull(),
  runId: text('run_id').notNull(),
  proposalKey: text('proposal_key').notNull(),
  kind: text('kind').notNull(),
  payloadJson: text('payload_json').notNull(),
  status: text('status').notNull(),
  reviewNote: text('review_note').notNull(),
  approvedCommitId: text('approved_commit_id'),
  reviewedAt: text('reviewed_at'),
});

export const extractionItemHistory = sqliteTable('extraction_item_history', {
  id: text('id').notNull(),
  projectId: text('project_id').notNull(),
  itemId: text('item_id').notNull(),
  action: text('action').notNull(),
  payloadJson: text('payload_json').notNull(),
  status: text('status').notNull(),
  reviewNote: text('review_note').notNull(),
  createdAt: text('created_at').notNull(),
});

export const extractionRuns = sqliteTable('extraction_runs', {
  id: text('id').notNull(),
  projectId: text('project_id').notNull(),
  sourceRevisionId: text('source_revision_id').notNull(),
  sourceHash: text('source_hash').notNull(),
  contextEpoch: integer('context_epoch').notNull(),
  providerId: text('provider_id').notNull(),
  modelId: text('model_id').notNull(),
  schemaVersion: text('schema_version').notNull(),
  promptVersion: text('prompt_version').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  status: text('status').notNull(),
  coverageJson: text('coverage_json').notNull(),
  createdAt: text('created_at').notNull(),
});

export const idempotencyRequests = sqliteTable('idempotency_requests', {
  projectId: text('project_id').notNull(),
  scope: text('scope').notNull(),
  key: text('key').notNull(),
  requestHash: text('request_hash').notNull(),
  status: text('status').notNull(),
  responseCode: integer('response_code'),
  responseJson: text('response_json'),
  createdAt: text('created_at').notNull(),
});

export const passageDependencies = sqliteTable('passage_dependencies', {
  projectId: text('project_id').notNull(),
  passageId: text('passage_id').notNull(),
  canonVersionId: text('canon_version_id').notNull(),
});

export const projects = sqliteTable('projects', {
  id: text('id').notNull(),
  title: text('title').notNull(),
  genre: text('genre').notNull(),
  authorStyleNotes: text('author_style_notes').notNull(),
  defaultContextMode: text('default_context_mode').notNull(),
  contextEpoch: integer('context_epoch').notNull(),
  canonRevision: integer('canon_revision').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  deletedAt: text('deleted_at'),
});

export const promptTemplates = sqliteTable('prompt_templates', {
  id: text('id').notNull(),
  projectId: text('project_id').notNull(),
  name: text('name').notNull(),
  defaultMode: text('default_mode').notNull(),
  targetOutput: text('target_output').notNull(),
  systemPrompt: text('system_prompt').notNull(),
  userTemplate: text('user_template').notNull(),
  isBuiltin: integer('is_builtin').notNull(),
  sortOrder: integer('sort_order').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const passageSources = sqliteTable('passage_sources', {
  passageId: text('passage_id').notNull(),
  projectId: text('project_id').notNull(),
  sceneId: text('scene_id').notNull(),
  sceneRevisionId: text('scene_revision_id').notNull(),
});

export const sceneBeats = sqliteTable('scene_beats', {
  id: text('id').notNull(),
  projectId: text('project_id').notNull(),
  sceneId: text('scene_id').notNull(),
  ordinal: integer('ordinal').notNull(),
  summary: text('summary').notNull(),
  status: text('status').notNull(),
  worldTimePointId: text('world_time_point_id'),
  createdAt: text('created_at').notNull(),
});

export const sceneBoundaries = sqliteTable('scene_boundaries', {
  id: text('id').notNull(),
  projectId: text('project_id').notNull(),
  sceneId: text('scene_id'),
  kind: text('kind').notNull(),
});

export const sceneEntities = sqliteTable('scene_entities', {
  projectId: text('project_id').notNull(),
  sceneId: text('scene_id').notNull(),
  entityId: text('entity_id').notNull(),
  attachedBy: text('attached_by').notNull(),
});

export const sceneRevisions = sqliteTable('scene_revisions', {
  id: text('id').notNull(),
  projectId: text('project_id').notNull(),
  sceneId: text('scene_id').notNull(),
  parentRevisionId: text('parent_revision_id'),
  documentJson: text('document_json').notNull(),
  proseText: text('prose_text').notNull(),
  contentHash: text('content_hash').notNull(),
  wordCount: integer('word_count').notNull(),
  reason: text('reason').notNull(),
  createdAt: text('created_at').notNull(),
});

export const scenes = sqliteTable('scenes', {
  id: text('id').notNull(),
  projectId: text('project_id').notNull(),
  chapterId: text('chapter_id').notNull(),
  title: text('title').notNull(),
  orderIndex: integer('order_index').notNull(),
  seriesOrder: integer('series_order'),
  povEntityId: text('pov_entity_id'),
  authorBeats: text('author_beats').notNull(),
  worldEntryId: text('world_entry_id'),
  worldExitId: text('world_exit_id'),
  currentRevisionId: text('current_revision_id'),
  updatedAt: text('updated_at').notNull(),
  deletedAt: text('deleted_at'),
  status: text('status').notNull(),
  colorTag: text('color_tag'),
  synopsis: text('synopsis').notNull(),
});

export const schemaMigrations = sqliteTable('schema_migrations', {
  version: text('version').notNull(),
  checksum: text('checksum').notNull(),
  appliedAt: text('applied_at').notNull(),
});

export const snippets = sqliteTable('snippets', {
  id: text('id').notNull(),
  projectId: text('project_id').notNull(),
  title: text('title').notNull(),
  contentMd: text('content_md').notNull(),
  tagsJson: text('tags_json').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  category: text('category').notNull(),
  source: text('source').notNull(),
  pinned: integer('pinned').notNull(),
});

export const writingSessions = sqliteTable('writing_sessions', {
  id: text('id').notNull(),
  projectId: text('project_id').notNull(),
  sessionDate: text('session_date').notNull(),
  wordsAdded: integer('words_added').notNull(),
  wordsDeleted: integer('words_deleted').notNull(),
  durationSeconds: integer('duration_seconds').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const worldTimePoints = sqliteTable('world_time_points', {
  id: text('id').notNull(),
  projectId: text('project_id').notNull(),
  ordinal: integer('ordinal').notNull(),
  label: text('label').notNull(),
});
