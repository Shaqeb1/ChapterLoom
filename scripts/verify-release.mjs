import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { chromium } from "playwright";
import playwrightPackage from "playwright/package.json" with { type: "json" };
import { openDatabaseConnection } from "../src/db/connection.ts";
import { initializeDatabase } from "../src/db/migrations.ts";
import { extractZipArchive } from "../src/domain/zip.ts";
import { createExportService, extractSemanticExportSignature } from "../src/services/export-service.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const migrationsDir = join(root, "migrations");
const tempRoot = realpathSync(tmpdir());
const fixture = mkdtempSync(join(tempRoot, "novel-studio-release-journey-"));
const sourceDir = join(fixture, "writing");
const targetDir = join(fixture, "restore");
const processes = new Set();
const logs = [];
const observations = { remoteRequests: [], pageErrors: [] };
const withheld = "AUTHOR_PRIVATE_RELEASE_50J";
const chapterTitle = "After the fall";
const originalProse = "🩹 Mara wraps her damaged hand beside the harbor.";
const rewrittenProse = "🩹 Mara wraps her damaged hand as the tide rises.";
const replacementSummary = "At the harbor, Mara wraps her injured hand.";
const deadlineMs = 15_000;

function localListen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject).listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

function closeServer(server) {
  return new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
}

async function waitFor(read, matches, description) {
  const deadline = Date.now() + deadlineMs;
  while (Date.now() < deadline) {
    const value = await read();
    if (matches(value)) return value;
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${description}.`);
}

async function start(dataDir, ollamaOrigin = "") {
  const socket = createServer();
  const port = await localListen(socket);
  await closeServer(socket);
  const origin = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env, NOVEL_STUDIO_DATA_DIR: dataDir, NOVEL_STUDIO_MIGRATIONS_DIR: migrationsDir,
    NOVEL_STUDIO_PORT: String(port), NOVEL_STUDIO_OLLAMA_ORIGIN: ollamaOrigin,
    NOVEL_STUDIO_CODEX_EXECUTABLE: "", NOVEL_STUDIO_GENERATION_TIMEOUT_MS: "25000",
    NEXT_TELEMETRY_DISABLED: "1",
  };
  execFileSync(process.execPath, ["scripts/initialize-db.ts"], { cwd: root, env, windowsHide: true });
  const child = spawn(process.execPath,
    [join(root, "node_modules/next/dist/bin/next"), "start", "--hostname", "127.0.0.1", "--port", String(port)],
    { cwd: root, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, shell: false },
  );
  const log = { text: "" };
  logs.push(log);
  for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { log.text += chunk; });
  const closed = new Promise(resolve => child.once("close", resolve));
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
    processes.delete(stop);
  };
  processes.add(stop);
  try {
    await waitFor(async () => {
      if (child.exitCode !== null) throw new Error(log.text);
      return fetch(origin, { signal: AbortSignal.timeout(1000) }).then(response => response.ok).catch(() => false);
    }, Boolean, "the loopback application");
    return { origin, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

async function openWorkspace(browser, origin, width = 1280) {
  const context = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: width < 600, acceptDownloads: true, serviceWorkers: "block" });
  await context.route("**/*", route => {
    const url = route.request().url();
    if (url.startsWith(origin + "/")) return route.continue();
    observations.remoteRequests.push(url);
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(deadlineMs);
  page.on("pageerror", error => observations.pageErrors.push(error.message));
  const session = { context, origin, page, csrf: "" };
  await loadWorkspace(session);
  return session;
}

async function loadWorkspace(session, stayHome = false) {
  const { page, origin } = session;
  const ready = page.waitForResponse(response => response.url().endsWith("/api/v1/session"));
  assert.equal((await page.goto(origin)).status(), 200);
  const handshake = await ready;
  assert.equal(handshake.status(), 200);
  session.csrf = (await handshake.json()).csrfToken;
  await page.getByRole("tab", { name: "Home", selected: true }).waitFor();
  if (!stayHome) await page.getByRole("tab", { name: "Write", exact: true }).click();
  await page.getByTestId("session-status").getByText("Local service is ready", { exact: true }).waitFor({ state: "attached" });
}

async function request(session, path, method = "GET", body, status = 200) {
  const result = await session.page.evaluate(async ({ path, method, body, csrf }) => {
    const response = await fetch(path, {
      method, headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: await response.json() };
  }, { path, method, body, csrf: session.csrf });
  assert.equal(result.status, status, `${method} ${path}: ${JSON.stringify(result.body)}`);
  return result.body;
}

function tree(session, projectId) { return request(session, `/api/v1/projects/${projectId}/tree`); }
function scene(session, sceneId, projectId) { return request(session, `/api/v1/scenes/${sceneId}?projectId=${projectId}`); }

async function selectScene(page, title) {
  await page.getByTestId(/^scene-node-/).filter({ hasText: title }).getByRole("button").first().click();
  await page.getByTestId("selected-scene-title").and(page.getByText(title, { exact: true })).waitFor();
}

async function writeProse(page, prose) {
  const saved = page.waitForResponse(response => response.url().endsWith("/document") && response.request().method() === "PUT");
  await page.getByTestId("tiptap-editor-content").fill(prose);
  const response = await saved;
  assert.equal(response.status(), 200, await response.text());
  await page.getByTestId("save-status").and(page.getByText("Saved", { exact: true })).waitFor();
  return response.json();
}

async function download(page, locator, name) {
  const path = join(fixture, name);
  const started = page.waitForEvent("download");
  await locator.click();
  await (await started).saveAs(path);
  return path;
}

async function searchForScene(page, query, title) {
  await page.getByRole("button", { name: "Search manuscript" }).click();
  const dialog = page.getByRole("dialog", { name: "Search manuscript" });
  const search = dialog.getByRole("searchbox");
  await search.fill(query);
  await search.press("Enter");
  await dialog.getByRole("button", { name: new RegExp(title) }).click();
  await page.getByTestId("selected-scene-title").and(page.getByText(title, { exact: true })).waitFor();
}

async function setChronology(session, projectId, sceneId, entry, exit) {
  await request(session, `/api/v1/scenes/${sceneId}/metadata`, "PATCH", {
    projectId, worldEntryId: entry, worldExitId: exit,
    expectedContextEpoch: (await tree(session, projectId)).contextEpoch,
  });
}

async function state(session, projectId, sceneId, boundary, characterId) {
  const query = new URLSearchParams({
    projectId, boundary, mode: "reader_safe", slotKind: "state", slotPredicate: "hand_injury", slotSubjectEntityId: characterId,
  });
  return (await request(session, `/api/v1/scenes/${sceneId}/state?${query}`)).slot;
}

async function verifySplit(panel, width) {
  const split = panel.locator(".studio-split").first();
  const { columns, fitsViewport } = await split.evaluate(element => ({
    columns: getComputedStyle(element).gridTemplateColumns.split(" ").length,
    fitsViewport: document.documentElement.scrollWidth <= innerWidth,
  }));
  assert.equal(columns, width === 1280 ? 2 : 1);
  assert.ok(fitsViewport);
}

async function releaseJourney(browser, width) {
  const server = await start(width === 1280 ? sourceDir : join(fixture, "mobile-writing"));
  const session = await openWorkspace(browser, server.origin, width);
  const { page } = session;
  try {
    const projectId = await page.getByRole("combobox", { name: "Active project" }).inputValue();
    assert.deepEqual(await request(session, "/api/v1/generation?providers"), { ollama: false, "codex-cli": false, "openai-compatible": false });
    const { books, project } = await tree(session, projectId);
    const chapter = books[0].chapters[0];
    const earlier = chapter.scenes[0];
    await page.getByRole("tab", { name: "Plan", exact: true }).click();
    await page.getByTestId("plan-mode-binder").click();
    await page.locator("summary").filter({ hasText: "Add scene" }).click();
    await page.getByRole("textbox", { name: "New scene in Chapter 1" }).fill(chapterTitle);
    await page.getByRole("button", { name: "Add Scene", exact: true }).click();
    await page.getByTestId("selected-scene-title").and(page.getByText(chapterTitle, { exact: true })).waitFor();
    const changedScene = (await tree(session, projectId)).books[0].chapters[0].scenes[1];
    const sceneId = changedScene.id;

    const saved = await writeProse(page, originalProse);
    await page.getByRole("tab", { name: "Codex", exact: true }).click();
    const bible = page.getByTestId("story-bible-panel");
    await verifySplit(bible, width);
    await bible.getByRole("button", { name: "New entry" }).click();
    await bible.getByTestId("bible-create-label").fill("Mara draft");
    await bible.getByTestId("bible-create-notes").fill(withheld);
    const added = page.waitForResponse(response => response.url().endsWith("/entities") && response.request().method() === "POST");
    await bible.getByTestId("bible-create-submit").click();
    const addedResponse = await added;
    assert.equal(addedResponse.status(), 201, await addedResponse.text());
    const { entity: actor } = await addedResponse.json();
    await bible.getByTestId(`bible-edit-btn-${actor.id}`).click();
    await bible.getByTestId(`bible-edit-label-${actor.id}`).fill("Mara");
    await page.getByRole("tab", { name: "Passages", exact: true }).click();
    await page.getByRole("tab", { name: "Entries", exact: true }).click();
    assert.equal(await bible.getByTestId(`bible-edit-label-${actor.id}`).inputValue(), "Mara");
    await bible.getByTestId(`bible-edit-save-${actor.id}`).click();
    await bible.getByRole("heading", { name: "Mara", exact: true }).waitFor();
    const search = bible.getByRole("searchbox", { name: "Search Story Bible" });
    await search.fill("unknown entry");
    await bible.getByTestId("bible-empty-state").getByText("No entries match your filters.").waitFor();
    await search.clear();
    await bible.getByRole("button", { name: /^Story world/ }).click();
    await bible.getByTestId("bible-filter-location").click();
    await bible.getByTestId("bible-empty-state").waitFor();
    await bible.getByTestId("bible-filter-character").click();
    for (const action of ["attach", "detach", "attach"]) {
      await bible.getByTestId(`bible-${action}-btn-${actor.id}`).click();
      await bible.getByTestId(`bible-${action === "attach" ? "detach" : "attach"}-btn-${actor.id}`).waitFor();
    }
    assert.ok((await scene(session, sceneId, projectId)).attachments.some(item => item.entityId === actor.id));
    assert.equal(await bible.getByTestId(`bible-entity-notes-${actor.id}`).innerText(), withheld);
    const world = async (ordinal, label) => (await request(session, "/api/v1/world-time-points", "POST", { projectId, ordinal, label }, 201)).worldTimePoint.id;
    const before = await world(10, "Before the fall");
    const after = await world(20, "After the fall");
    await setChronology(session, projectId, earlier.id, before, before);
    await setChronology(session, projectId, sceneId, before, after);
    const healthy = (await request(session, "/api/v1/canon/commits", "POST", {
      projectId, expectedContextEpoch: (await tree(session, projectId)).contextEpoch, idempotencyKey: "release-healthy",
      operations: [{ op: "create", fact: { kind: "state", predicate: "hand_injury", subjectEntityId: actor.id, value: { value: "NONE" },
        audience: "public", temporalMode: "world", worldFromId: before, revealBoundaryId: project.projectStartBoundaryId } }],
    }, 201)).heads[0];

    const { runs: [run] } = await request(session, "/api/v1/extractions", "POST", {
      projectId, sceneIds: [sceneId], expectedRevisionIds: { [sceneId]: saved.revisionId },
      expectedContextEpoch: (await tree(session, projectId)).contextEpoch, idempotencyKey: "release-extraction",
    }, 201);
    const extraction = `/api/v1/extractions/${run.runId}`;
    const prepared = await request(session, extraction + "/prepare", "POST", { chunkIndex: 0, mode: "reader_safe" });
    assert.ok(JSON.stringify(prepared.messages).includes(originalProse));
    assert.ok(!JSON.stringify(prepared).includes(withheld));
    const entity = { entity_id: actor.id, unresolved_name: null };
    const effective = { source_boundary: "exit", temporal_mode: "world", world_from_id: after, world_to_id: null,
      reveal_boundary_id: changedScene.exitBoundaryId, hide_boundary_id: null };
    const candidate = {
      certainty: "explicit", reason: "", depends_on: [],
      evidence: [{ revision_id: prepared.source.revision_id, sha256: prepared.source.sha256, start_utf16: 0, end_utf16: originalProse.length, quote: originalProse }],
    };
    const imported = await request(session, extraction + "/results", "POST", {
      output: { schema_version: 1, source: prepared.source, coverage: [prepared.coverage], items: [
        { ...candidate, proposal_id: "injury", kind: "state", audience: "public", effective,
          payload: { entity, attribute: "hand_injury", value: "DAMAGED", replaces_version_id: healthy.versionId } },
        { ...candidate, proposal_id: "discovery", kind: "knowledge", audience: "restricted", effective,
          payload: { knower: entity, stance: "knows", target: { version_id: null, proposal_id: "injury" }, replaces_version_id: null } },
        { ...candidate, proposal_id: "summary", kind: "summary", audience: "public", effective: null, depends_on: ["injury"],
          payload: { text: "Mara wraps her hand.", pov_entity: null, covers_through_boundary_id: changedScene.exitBoundaryId, world_through_id: after } },
      ] },
    });
    assert.equal(imported.imported, 3);
    assert.equal((await state(session, projectId, sceneId, "exit", actor.id)).fact.value.value, "NONE");

    await loadWorkspace(session);
    await page.getByRole("tab", { name: "Plan", exact: true }).click();
    await selectScene(page, chapterTitle);
    await page.getByRole("tab", { name: "Review", exact: true }).click();
    await page.getByRole("tab", { name: "Updates" }).click();
    await page.getByLabel("Extraction job").selectOption(run.runId);
    await page.getByTestId("proposal-row-injury").getByRole("button", { name: /injury/ }).click();
    const injuryCard = page.getByRole("article", { name: "Proposal injury" });
    await injuryCard.getByText(/preceding interval/).waitFor();
    await verifySplit(page.getByRole("region", { name: "Proposal inbox" }), width);
    await injuryCard.getByLabel("Review note injury").fill("Synthetic review note");
    await page.getByTestId("proposal-row-discovery").getByRole("button", { name: /discovery/ }).click();
    await page.getByRole("article", { name: "Proposal discovery" }).waitFor();
    await page.getByTestId("proposal-row-injury").getByRole("button", { name: /injury/ }).click();
    assert.equal(await injuryCard.getByLabel("Review note injury").inputValue(), "Synthetic review note");
    const history = page.waitForResponse(response => response.url().endsWith("/review") && response.request().method() === "POST");
    await injuryCard.getByRole("button", { name: "Mark reviewed" }).click();
    assert.equal((await history).status(), 200);
    const approve = page.getByRole("button", { name: "Approve selected group", exact: true });
    await page.getByTestId("proposal-row-discovery").getByLabel("Select for group").check();
    assert.ok(await approve.isDisabled());
    await page.getByTestId("proposal-row-injury").getByLabel("Select for group").check();
    await page.getByTestId("proposal-row-summary").getByLabel("Select for group").check();
    await approve.click();
    await page.getByText("Approved 3 proposals.", { exact: true }).waitFor();
    assert.equal((await state(session, projectId, earlier.id, "exit", actor.id)).fact.value.value, "NONE");
    assert.equal((await state(session, projectId, sceneId, "entry", actor.id)).fact.value.value, "NONE");
    assert.equal((await state(session, projectId, sceneId, "exit", actor.id)).fact.value.value, "DAMAGED");

    await page.getByRole("tab", { name: "Write", exact: true }).click();
    const rewritten = await writeProse(page, rewrittenProse);
    assert.deepEqual(await state(session, projectId, sceneId, "exit", actor.id), { status: "unknown" });
    assert.equal((await request(session, extraction)).status, "stale");
    await page.getByRole("tab", { name: "Review", exact: true }).click();
    await page.getByRole("tab", { name: "Continuity" }).click();
    const queue = page.getByRole("region", { name: "Stale canon and passages" });
    await queue.waitFor();
    await verifySplit(page.getByRole("region", { name: "Continuity review" }), width);
    const revalidation = page.getByRole("region", { name: "Revalidation review" });
    const reviewed = page.getByText("Revalidated canon as a new version.", { exact: true });
    for (const heading of [/State.*DAMAGED/, /Knowledge.*knows/]) {
      const item = queue.getByRole("article").filter({ has: page.getByRole("heading", { name: heading }) });
      await item.getByRole("button", { name: "Review canon evidence" }).click();
      const submit = revalidation.getByRole("button", { name: "Revalidate as a new canon version" });
      assert.ok(await submit.isDisabled());
      await revalidation.getByRole("button", { name: "Add evidence" }).click();
      await revalidation.getByRole("button", { name: "Load saved prose" }).click();
      const text = revalidation.getByLabel("Select a quotation in the saved prose");
      assert.equal(await text.inputValue(), rewrittenProse);
      await text.press("Control+a");
      await revalidation.getByRole("button", { name: "Attach quotation" }).click();
      await revalidation.getByLabel("I reviewed the current evidence and exact canon references.").check();
      await submit.click();
      await reviewed.waitFor();
    }
    await queue.getByRole("button", { name: "Review passage", exact: true }).click();
    assert.equal(await revalidation.locator("textarea[readonly]").inputValue(), rewrittenProse);
    await revalidation.getByLabel("Replacement passage").fill(replacementSummary);
    await revalidation.getByLabel("I reviewed this passage against its current saved source and canon references.").check();
    await revalidation.getByRole("button", { name: "Approve replacement passage" }).click();
    await queue.getByText("No canon or passages need revalidation.").waitFor();
    assert.equal((await state(session, projectId, sceneId, "exit", actor.id)).fact.value.value, "DAMAGED");
    assert.equal((await state(session, projectId, earlier.id, "exit", actor.id)).fact.value.value, "NONE");

    await page.getByRole("tab", { name: "Codex", exact: true }).click();
    await page.getByRole("tab", { name: "Canon", exact: true }).click();
    const library = page.getByRole("complementary", { name: "Canon library" });
    await library.getByRole("searchbox", { name: "Filter canon" }).fill("NONE");
    await library.getByRole("button", { name: /^NONE/ }).first().click();
    await library.getByRole("article", { name: "Canon fact details" }).getByText(/Version \d+/).waitFor();
    await library.getByRole("button", { name: "Edit fact" }).click();
    const canonForm = page.getByRole("dialog", { name: "Edit canon fact" });
    assert.equal(await canonForm.getByLabel("Value", { exact: true }).inputValue(), "NONE");
    await canonForm.getByRole("button", { name: "Cancel", exact: true }).click();
    await library.getByRole("searchbox", { name: "Filter canon" }).clear();
    await library.getByRole("button", { name: "New canon fact" }).click();
    const newFact = page.getByRole("dialog", { name: "New canon fact" });
    await newFact.getByLabel("Canon kind").selectOption("style");
    await newFact.getByLabel("Rule category").fill("Dialogue");
    await newFact.getByLabel("Rule text").fill("Use contractions in dialogue.");
    await newFact.getByRole("button", { name: "Create canon fact" }).click();
    await library.getByText("Canon fact created.", { exact: true }).waitFor();
    await library.getByRole("searchbox", { name: "Filter canon" }).fill("Use contractions");
    await library.getByRole("button", { name: /^Use contractions/ }).click();
    await library.getByRole("button", { name: "Edit fact" }).click();
    await canonForm.getByLabel("Rule text").fill("Use natural contractions in dialogue.");
    await canonForm.getByRole("button", { name: "Save new version" }).click();
    await library.getByText("New canon version saved.", { exact: true }).waitFor();
    await library.getByRole("searchbox", { name: "Filter canon" }).fill("Use natural contractions");
    await library.getByRole("article", { name: "Canon fact details" }).getByText(/Version 2/).waitFor();
    await page.getByRole("tab", { name: "Passages", exact: true }).click();
    const passages = page.getByRole("complementary", { name: "Passages" });
    await passages.getByLabel("Source scene").selectOption(earlier.id);
    await passages.getByLabel("Passage text").fill("A private outline summary.");
    await passages.getByRole("button", { name: "Save passage draft" }).click();
    await passages.getByText("Passage draft saved.", { exact: true }).waitFor();
    const passage = passages.getByRole("region", { name: "Author passage library" }).locator("details").filter({ hasText: "A private outline summary." });
    await passage.locator("summary").click();
    await passage.getByRole("button", { name: "Approve passage" }).click();
    await passages.getByText("Passage approved.", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Project actions" }).click();
    await page.getByRole("menuitem", { name: "Recovery" }).click();
    const markdown = await download(page, page.getByTestId("export-markdown-btn"), "manuscript.md");
    assert.ok(readFileSync(markdown, "utf8").includes(rewrittenProse));
    const portable = await download(page, page.getByTestId("export-json-btn"), "manuscript.json");
    const exported = JSON.parse(readFileSync(portable, "utf8"));
    assert.ok(JSON.stringify(exported.revisions).includes(originalProse));
    assert.ok(JSON.stringify(exported.revisions).includes(rewrittenProse));
    assert.ok(exported.sceneEntities.some(item => item.sceneId === sceneId && item.entityId === actor.id));
    assert.ok(exported.canon.evidence.some(row => row.sourceRevisionId === rewritten.revisionId));
    assert.ok(exported.canon.contextPassages.some(row => row.text === replacementSummary && row.freshness === "valid"));
    assert.ok(exported.provenance.extractionItemHistory.some(row => row.action === "approved"));
    const recovery = page.getByTestId("recovery-panel");
    await recovery.getByRole("button", { name: "Backups", exact: true }).click();
    await page.getByTestId("backup-label-input").fill("Release snapshot");
    await page.getByTestId("create-backup-btn").click();
    await page.getByText("Release snapshot", { exact: true }).waitFor();
    const archive = await download(page, page.getByRole("link", { name: "Download .zip" }), `backup-${width}.zip`);
    await recovery.getByTestId(/^stage-local-backup-/).click();
    await recovery.getByTestId("restore-preview-card").waitFor();
    await recovery.getByTestId("cancel-restore-btn").click();
    await recovery.getByTestId("restore-preview-card").waitFor({ state: "hidden" });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    return { projectId, sceneId, actorId: actor.id, earlierId: earlier.id, archive, exported };
  } finally {
    await session.context.close();
    await server.stop();
  }
}

async function verifyPortableImport(exported) {
  const dataDir = join(fixture, "portable-import");
  await initializeDatabase(dataDir, migrationsDir);
  const conn = openDatabaseConnection(dataDir);
  try {
    const service = createExportService(conn.sqlite);
    service.importPortableJson(exported, { migrationsDir });
    assert.deepEqual(extractSemanticExportSignature(service.exportProjectPortableJson(exported.project.id).payload),
      extractSemanticExportSignature(exported));
  } finally { conn.close(); }
}

async function verifyRestore(browser, expected, width) {
  const restoreDir = width === 390 ? targetDir : join(fixture, "desktop-restore");
  const server = await start(restoreDir);
  const session = await openWorkspace(browser, server.origin, width);
  const { page } = session;
  try {
    const targetProject = await page.getByRole("combobox", { name: "Active project" }).inputValue();
    assert.notEqual(targetProject, expected.projectId);
    const placeholder = await writeProse(page, "Pre-restore manuscript in the separate database.");
    const interruptedDraft = "Draft recovered after interrupted local autosave.";
    const documentRoute = "**/api/v1/scenes/*/document";
    await page.route(documentRoute, route => route.abort("internetdisconnected"));
    await page.getByTestId("tiptap-editor-content").fill(interruptedDraft);
    await page.getByTestId("save-status").and(page.getByText("Offline/retrying", { exact: true })).waitFor();
    assert.equal((await scene(session, placeholder.sceneId, targetProject)).currentRevision.id, placeholder.revisionId);
    await loadWorkspace(session);
    const recovery = page.getByTestId("crash-recovery-banner");
    await recovery.getByText(interruptedDraft, { exact: true }).waitFor();
    await page.unroute(documentRoute);
    const recoveredSave = page.waitForResponse(response => response.url().endsWith("/document") && response.request().method() === "PUT");
    await recovery.getByRole("button", { name: "Restore Local Draft" }).click();
    const recoveredResponse = await recoveredSave;
    assert.equal(recoveredResponse.status(), 200, await recoveredResponse.text());
    const recovered = await recoveredResponse.json();
    await page.getByRole("button", { name: "Project actions" }).click();
    await page.getByRole("menuitem", { name: "Recovery" }).click();
    await page.getByTestId("recovery-panel").getByRole("button", { name: "Restore", exact: true }).click();
    const corrupt = join(fixture, "corrupt.zip");
    writeFileSync(corrupt, "invalid archive");
    await page.getByTestId("restore-file-input").setInputFiles(corrupt);
    const validation = page.waitForResponse(response => response.url().endsWith("/restore/validate"));
    await page.getByTestId("validate-restore-btn").click();
    assert.equal((await validation).status(), 400);
    const targetSnapshot = await tree(session, targetProject);
    assert.equal(targetSnapshot.books[0].chapters[0].scenes[0].currentRevisionId, recovered.revisionId);

    await page.getByTestId("restore-file-input").setInputFiles(expected.archive);
    await page.getByTestId("validate-restore-btn").click();
    await page.getByTestId("restore-preview-card").waitFor();
    const pendingProse = "Last edit before restoring the separate database.";
    const lastSave = page.waitForResponse(response => response.url().endsWith("/document") && response.request().method() === "PUT");
    await page.getByTestId("tiptap-editor-content").fill(pendingProse);
    await page.getByTestId("confirm-restore-btn").click();
    const saved = await lastSave;
    assert.equal(saved.status(), 200, await saved.text());
    await page.getByText(/Database restored \(pre-restore backup:/).waitFor();
    await page.getByTestId("recovery-panel").getByRole("button", { name: "Exports", exact: true }).click();
    const actualPath = await download(page, page.getByTestId("export-json-btn"), "restored.json");
    const actual = JSON.parse(readFileSync(actualPath, "utf8"));
    assert.deepEqual(extractSemanticExportSignature(actual), extractSemanticExportSignature(expected.exported));
    await page.getByTestId("close-recovery-panel").click();
    await searchForScene(page, "tide rises", chapterTitle);
    assert.equal(await page.getByTestId("tiptap-editor-content").innerText(), rewrittenProse);
    assert.equal((await scene(session, expected.sceneId, expected.projectId)).attachments[0].entityId, expected.actorId);
    const { backups } = await request(session, "/api/v1/backups");
    const preRestore = backups.find(backup => backup.kind === "pre-restore");
    assert.ok(preRestore?.manifest.projects.some(project => project.id === targetProject));
    const archived = extractZipArchive(readFileSync(join(restoreDir, "backups", preRestore.filename)));
    const inspected = join(fixture, "before-restore.sqlite");
    writeFileSync(inspected, archived.get("novel-studio.sqlite"));
    const previous = new Database(inspected, { readonly: true, fileMustExist: true });
    try {
      assert.equal(previous.prepare("SELECT prose_text FROM scene_revisions WHERE id = ?").pluck().get((await saved.json()).revisionId), pendingProse);
    } finally { previous.close(); }
  } finally {
    await session.context.close();
    await server.stop();
  }
  const sqlite = new Database(join(restoreDir, "novel-studio.sqlite"), { readonly: true, fileMustExist: true });
  try {
    assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
    assert.equal(sqlite.pragma("integrity_check", { simple: true }), "ok");
    return sqlite.prepare("SELECT sqlite_version()").pluck().get();
  } finally { sqlite.close(); }
}

async function verifyCancellationAndRestart(browser, expected) {
  const chats = [];
  const stub = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    function json(value) { response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify(value)); }
    if (request.url === "/api/version") json({ version: "0.20.0" });
    else if (request.url === "/api/tags") json({ models: [{ model: "release-stub:latest", size: 4096 }] });
    else if (request.url === "/api/show") json({ capabilities: ["completion"] });
    else if (request.url === "/api/chat") {
      const chat = { payload: Buffer.concat(chunks).toString(), closed: false };
      chats.push(chat);
      response.on("close", () => { chat.closed = true; });
    } else { response.statusCode = 404; response.end(); }
  });
  const origin = `http://127.0.0.1:${await localListen(stub)}`;
  let server, session;
  const { projectId, sceneId, actorId } = expected;
  const list = `/api/v1/generation?projectId=${projectId}&sceneId=${sceneId}`;
  async function generate() {
    const compiled = await request(session, "/api/v1/context/compile", "POST", {
      projectId, sceneId, boundary: "entry", mode: "strict_pov", task: "draft", povEntityId: actorId,
      expectedContextEpoch: (await tree(session, projectId)).contextEpoch,
      userInstruction: "Continue from the scene entry.", providerId: "ollama", modelId: "release-stub:latest",
    });
    assert.ok(!JSON.stringify(compiled).includes(withheld));
    return request(session, "/api/v1/generation", "POST", { action: "start", contextId: compiled.contextId }, 202);
  }
  try {
    server = await start(sourceDir, origin);
    session = await openWorkspace(browser, server.origin);
    await searchForScene(session.page, "tide rises", chapterTitle);
    assert.equal(await session.page.getByTestId("tiptap-editor-content").innerText(), rewrittenProse);
    const cancelled = await generate();
    await waitFor(() => chats.length, count => count === 1, "the first provider request");
    await request(session, "/api/v1/generation", "POST", { action: "cancel", requestId: cancelled.requestId });
    await waitFor(() => chats[0]?.closed, Boolean, "provider connection cancellation");
    const interrupted = await generate();
    await waitFor(() => chats.length, count => count === 2, "the second provider request");
    await session.context.close();
    await server.stop();
    await waitFor(() => chats[1]?.closed, Boolean, "provider disconnection on app stop");
    server = await start(sourceDir, origin);
    session = await openWorkspace(browser, server.origin);
    const runs = await request(session, list);
    for (const { requestId } of [cancelled, interrupted]) {
      const run = runs.find(row => row.id === requestId);
      assert.equal(run.status, "cancelled");
      assert.equal(run.responseText, null);
    }
    assert.equal(chats.length, 2);
    for (const chat of chats) {
      assert.ok(!chat.payload.includes(withheld));
      assert.ok(!chat.payload.includes(rewrittenProse));
    }
    assert.equal((await scene(session, sceneId, projectId)).currentRevision.proseText, rewrittenProse);
  } finally {
    await session?.context.close();
    await server?.stop();
    await closeServer(stub);
  }
}

async function openSceneTool(page, tab) {
  const trigger = page.getByRole("button", { name: "Inspector", exact: true });
  if (await trigger.getAttribute("aria-expanded") !== "true") await trigger.click();
  const dock = page.getByRole("dialog", { name: "Inspector" });
  await dock.getByRole("tab", { name: tab, exact: true }).click();
  return dock;
}

async function verifySceneTools(browser, width) {
  const chats = [];
  const hiddenFact = "SYNTHETIC_HIDDEN_CANON_ONLY";
  const prose = "The ferry light flickered.";
  const replacement = "The lamp blinked once.";
  const generated = "A synthetic continuation.";
  const stub = createServer(async (incoming, outgoing) => {
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    const json = value => { outgoing.setHeader("Content-Type", "application/json"); outgoing.end(JSON.stringify(value)); };
    if (incoming.url === "/api/version") json({ version: "0.20.0" });
    else if (incoming.url === "/api/tags") json({ models: [{ name: "phase-four-stub:latest", size: 4096 }] });
    else if (incoming.url === "/api/show") json({ capabilities: ["completion"] });
    else if (incoming.url === "/api/chat") {
      const chat = { body: JSON.parse(Buffer.concat(chunks).toString()), closed: false };
      chats.push(chat);
      outgoing.on("close", () => { chat.closed = true; });
      if (chats.length > 1) json({ message: { role: "assistant", content: generated }, done: true });
    } else { outgoing.statusCode = 404; outgoing.end(); }
  });

  let server, session;
  try {
    const providerOrigin = `http://127.0.0.1:${await localListen(stub)}`;
    server = await start(join(fixture, `phase-four-${width}`), providerOrigin);
    session = await openWorkspace(browser, server.origin, width);
    const { page } = session;
    const projectId = await page.getByRole("combobox", { name: "Active project" }).inputValue();
    const firstTree = await tree(session, projectId);
    const chapter = firstTree.books[0].chapters[0];
    const sceneId = chapter.scenes[0].id;
    const alternate = (await request(session, "/api/v1/scenes", "POST", {
      projectId, chapterId: chapter.id, title: "Unrelated scene",
    }, 201)).scene;
    const authorEntity = async name => (await request(session, "/api/v1/entities", "POST", {
      projectId, kind: "character", authorLabel: name, authorNotes: withheld,
    }, 201)).entity;
    const mara = await authorEntity("Mara");
    const ellis = await authorEntity("Ellis");
    const when = (await request(session, "/api/v1/world-time-points", "POST", {
      projectId, ordinal: 10, label: "Before dawn",
    }, 201)).worldTimePoint.id;
    await setChronology(session, projectId, sceneId, when, when);
    await request(session, "/api/v1/canon/commits", "POST", {
      projectId, expectedContextEpoch: (await tree(session, projectId)).contextEpoch, idempotencyKey: "phase-four-hidden",
      operations: [{ op: "create", fact: {
        kind: "style", predicate: "Testing", value: { text: hiddenFact }, audience: "author",
        temporalMode: "atemporal", revealBoundaryId: firstTree.project.projectStartBoundaryId,
      } }],
    }, 201);

    await page.addInitScript(() => {
      let copied = "";
      Object.defineProperty(navigator, "clipboard", { value: {
        async writeText(text) { copied = text; },
        async readText() { return copied; },
      } });
    });
    await loadWorkspace(session);
    const saved = await writeProse(page, prose);
    const tools = await openSceneTool(page, "Context");
    const inspector = tools.getByRole("complementary", { name: "Context inspector" });
    const inspect = inspector.getByRole("button", { name: "Inspect context" });
    const eligible = inspector.getByRole("region", { name: "Eligible context" });
    assert.ok(await inspect.isDisabled());
    await inspector.getByLabel("Point of view").selectOption(mara.id);
    await inspect.click();
    await eligible.getByText("No eligible facts at this boundary.").waitFor();
    assert.ok(!(await eligible.innerText()).includes(hiddenFact));
    await inspector.getByRole("button", { name: "Show withheld facts" }).click();
    await inspector.getByRole("region", { name: "Author-only inspection" }).getByText(new RegExp(hiddenFact)).waitFor();
    await inspector.getByRole("button", { name: "After scene" }).click();
    await eligible.waitFor({ state: "hidden" });
    await inspect.click();
    await eligible.waitFor();
    await inspector.getByLabel("Point of view").selectOption(ellis.id);
    await eligible.waitFor({ state: "hidden" });
    await tools.getByRole("button", { name: "Close Inspector" }).click();

    const editor = page.getByTestId("tiptap-editor-content");
    await editor.evaluate(element => {
      element.focus();
      const range = document.createRange();
      range.selectNodeContents(element.querySelector("p"));
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    });
    assert.equal(await page.evaluate(() => getSelection()?.toString()), prose);
    const revise = page.getByRole("button", { name: "Revise selection" });
    if (width === 390) await revise.tap();
    else await revise.click();
    const writer = tools.getByRole("region", { name: "Co-writer", exact: true });
    const task = writer.getByRole("combobox", { name: "Task", exact: true });
    await waitFor(() => task.inputValue(), value => value === "revise", "revision task handoff");
    assert.ok(await writer.getByLabel("Include selected prose").isChecked());
    await writer.getByLabel("Clipboard viewpoint").selectOption(mara.id);
    await writer.getByLabel("Clipboard instruction").fill("Make the chosen line more direct.");
    const compiled = page.waitForResponse(response => response.url().endsWith("/api/v1/context/compile"));
    await writer.getByRole("button", { name: "Prepare request" }).click();
    const compiledResponse = await compiled;
    assert.ok(compiledResponse.ok(), await compiledResponse.text());
    const prepared = writer.getByRole("textbox", { name: "Prepared request", exact: true });
    await prepared.waitFor();
    const revised = await prepared.inputValue();
    assert.ok(revised.includes(prose));
    assert.ok(revised.includes("Author instruction (revise)"));
    assert.ok(!revised.includes(hiddenFact) && !revised.includes(withheld));
    const savedRequest = await waitFor(() => writer.getByLabel("Saved clipboard request").inputValue(), Boolean, "prepared clipboard run");
    await writer.getByRole("button", { name: "Copy request" }).click();
    await writer.getByText("Request copied.", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), revised);
    const exported = await download(page, writer.getByRole("button", { name: "Download request" }), `clipboard-${width}.json`);
    assert.equal(readFileSync(exported, "utf8"), revised);

    await writer.getByLabel("Clipboard viewpoint").selectOption(ellis.id);
    await writer.getByText(/Request preview is out of date/).waitFor();
    assert.equal(await prepared.isVisible(), false);
    await writer.getByLabel("Clipboard viewpoint").selectOption(mara.id);
    assert.equal(await prepared.isVisible(), false);
    await task.selectOption("brainstorm");
    await writer.getByLabel("Include selected prose").uncheck();
    await writer.getByRole("button", { name: "Prepare request" }).click();
    await prepared.waitFor();
    const brainstorm = await prepared.inputValue();
    assert.ok(brainstorm.includes("Author instruction (brainstorm)"));
    assert.ok(!brainstorm.includes(prose) && !brainstorm.includes(hiddenFact) && !brainstorm.includes(withheld));
    await writer.getByLabel("Paste response").fill(replacement);
    await writer.getByRole("button", { name: "Save response for review" }).click();

    const comparison = page.getByRole("dialog", { name: "Compare suggestion" });
    await comparison.waitFor();
    await verifySplit(comparison, width);
    assert.equal(await comparison.getByRole("region", { name: "Current draft" }).locator("pre").innerText(), prose);
    assert.equal(await comparison.getByRole("region", { name: "Suggested prose" }).locator("pre").innerText(), replacement);
    assert.equal((await scene(session, sceneId, projectId)).currentRevision.id, saved.revisionId);
    await comparison.getByRole("button", { name: "Replace selection" }).click();
    await writer.getByText("Suggestion applied as a new revision.").waitFor();
    const replaced = (await scene(session, sceneId, projectId)).currentRevision;
    assert.equal(replaced.proseText, replacement);
    assert.notEqual(replaced.id, saved.revisionId);

    await writer.getByLabel("Saved clipboard request").selectOption(savedRequest);
    await writer.getByLabel("Paste response").fill("An old suggestion to keep for comparison.");
    await writer.getByRole("button", { name: "Save response for review" }).click();
    await comparison.getByText(/The scene or context changed/).waitFor();
    assert.ok(await comparison.getByRole("button", { name: "Insert at cursor" }).isDisabled());
    assert.ok(await comparison.getByRole("button", { name: "Replace selection" }).isDisabled());
    await comparison.getByRole("button", { name: "Discard" }).click();
    await writer.getByText("Request discarded.").waitFor();
    assert.equal((await scene(session, sceneId, projectId)).currentRevision.id, replaced.id);

    await writer.getByRole("combobox", { name: "Provider", exact: true }).selectOption("ollama");
    await writer.getByRole("button", { name: "Check provider" }).click();
    await writer.getByRole("combobox", { name: "Model", exact: true }).selectOption("phase-four-stub:latest");
    await task.selectOption("draft");
    await writer.getByLabel("Instruction", { exact: true }).fill("Continue with one sentence.");
    const preview = writer.getByRole("button", { name: "Preview generation request" });
    const generate = writer.getByRole("button", { name: "Generate with Ollama" });
    await preview.click();
    await generate.waitFor();
    await writer.getByLabel("Boundary", { exact: true }).selectOption("exit");
    await writer.getByText(/Request preview is out of date/).waitFor();
    assert.equal(await generate.isVisible(), false);
    await preview.click();
    await generate.click();
    await waitFor(() => chats.length, count => count === 1, "first Phase 4 generation");
    await writer.getByRole("button", { name: "Cancel generation" }).click();
    await writer.getByText("Generation cancelled.", { exact: true }).waitFor();
    await waitFor(() => chats[0]?.closed, Boolean, "cancelled Phase 4 provider connection");
    assert.equal((await scene(session, sceneId, projectId)).currentRevision.id, replaced.id);

    await preview.click();
    await generate.click();
    await writer.getByRole("button", { name: "Compare suggestion" }).click();
    await comparison.getByText(generated, { exact: true }).waitFor();
    assert.equal((await scene(session, sceneId, projectId)).currentRevision.id, replaced.id);
    await comparison.getByRole("button", { name: "Insert at cursor" }).click();
    await writer.getByText("Suggestion applied as a new revision.").waitFor();
    assert.ok((await scene(session, sceneId, projectId)).currentRevision.proseText.includes(generated));
    assert.equal(chats.length, 2);
    for (const { body } of chats) {
      const payload = JSON.stringify(body);
      assert.ok(!payload.includes(hiddenFact) && !payload.includes(withheld) && !payload.includes(prose));
      assert.ok(payload.includes("Author instruction (draft)"));
    }

    await preview.click();
    await generate.waitFor();
    await tools.getByRole("button", { name: "Close Inspector" }).click();
    await writeProse(page, "A newly saved revision invalidates the pending preview.");
    await openSceneTool(page, "Co-writer");
    await writer.getByText(/Request preview is out of date/).waitFor();
    assert.equal(await generate.isVisible(), false);
    await tools.getByRole("button", { name: "Close Inspector" }).click();
    await page.getByRole("tab", { name: "Plan", exact: true }).click();
    await page.getByTestId(`scene-node-${alternate.id}`).getByRole("button").first().click();
    await page.getByTestId("selected-scene-title").and(page.getByText("Unrelated scene", { exact: true })).waitFor();
    await openSceneTool(page, "Co-writer");
    assert.equal(await writer.getByLabel("Clipboard instruction").inputValue(), "");
    assert.equal(await prepared.isVisible(), false);
    await writer.getByText("Open Scene details in Write to set the time for this boundary.").waitFor();
    assert.ok(await writer.getByRole("button", { name: "Prepare request" }).isDisabled());

    await writer.getByRole("button", { name: "Manage integrations" }).click();
    const integrations = page.getByRole("dialog", { name: "Project integrations" });
    await integrations.getByText("MCP access", { exact: true }).click();
    await integrations.getByRole("button", { name: "Issue MCP credential" }).click();
    const credential = integrations.getByLabel("Set NOVEL_STUDIO_MCP_TOKEN for your MCP client");
    await credential.waitFor();
    assert.ok((await credential.inputValue()).length > 20);
    await integrations.getByRole("button", { name: "Revoke" }).click();
    await credential.waitFor({ state: "hidden" });
    await integrations.getByRole("button", { name: "Revoke" }).waitFor({ state: "hidden" });
    await integrations.getByRole("button", { name: "Close", exact: true }).press("Escape");
    await integrations.waitFor({ state: "hidden" });
    await tools.getByRole("button", { name: "Close Inspector" }).click();
    await page.getByRole("button", { name: "Project actions" }).click();
    await page.getByRole("menuitem", { name: "Integrations" }).click();
    await integrations.waitFor();
  } finally {
    await session?.context.close();
    await server?.stop();
    await closeServer(stub);
  }
}

async function verifyNovelHome(browser) {
  const server = await start(join(fixture, "novel-home"));
  const session = await openWorkspace(browser, server.origin);
  const { page } = session;
  const button = name => page.getByRole("button", { name, exact: true });
  const home = () => page.getByRole("tab", { name: "Home", exact: true }).click();
  try {
    await home();
    const projectId = await page.getByLabel("Active project").inputValue();
    await button("Name this novel").click();
    await page.getByLabel("Novel title").fill("The Lantern");
    await page.getByLabel("Genre (optional)").fill("Mystery");
    await button("Save details").click();
    await page.getByRole("heading", { name: "The Lantern" }).waitFor();
    await request(session, "/api/v1/projects/" + projectId, "PATCH",
      { title: "Stale title", genre: "", expectedContextEpoch: 0 }, 409);
    assert.equal((await tree(session, projectId)).project.title, "The Lantern");
    await button("Start writing").click();
    await page.locator("summary").filter({ hasText: "Add scene" }).click();
    await page.getByLabel("New scene in Chapter 1").fill("Dusk");
    await button("Add Scene").click();
    await page.getByRole("heading", { name: "Dusk" }).waitFor();
    const draft = "A light across the water.";
    await writeProse(page, draft);
    await home();
    await button("Set word goal").click();
    await page.getByLabel("Target words across all books").fill("1000");
    await button("Save goal").click();
    assert.equal(await page.getByRole("progressbar").getAttribute("value"), "5");
    await button("New novel").click();
    await page.getByLabel("Novel title").fill("Other shores");
    await page.getByLabel("Genre (optional)").fill("Fantasy");
    await button("Create novel").click();
    await page.getByRole("tab", { name: "Write", selected: true }).waitFor();
    await home();
    const otherId = await page.getByLabel("Active project").inputValue();
    assert.notEqual(otherId, projectId);
    assert.equal(await page.getByRole("progressbar").count(), 0);
    await page.getByLabel("Search novels").fill("Mystery");
    await page.getByRole("button", { name: /The Lantern/ }).click();
    await page.getByRole("heading", { name: "The Lantern" }).waitFor();
    await loadWorkspace(session, true);
    await page.setViewportSize({width:390,height:844});
    await page.getByRole("heading", { name: "The Lantern" }).waitFor();
    assert.equal(await page.getByRole("progressbar").getAttribute("max"), "1000");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await button("Continue writing").click();
    await page.getByRole("heading", { name: "Dusk" }).waitFor();
    assert.equal(await page.getByTestId("tiptap-editor-content").innerText(), draft);
    // Even a stale or mismatched browser bookmark cannot open another project's scene.
    const foreign = (await tree(session, otherId)).books[0].chapters[0].scenes[0].id;
    await page.evaluate(value => { document.cookie = "studio-resume=" + value + "; Path=/"; }, projectId + "." + foreign);
    await loadWorkspace(session);
    await page.getByRole("heading", { name: "Scene 1" }).waitFor();
    assert.equal(await page.getByLabel("Active project").inputValue(), projectId);
  } finally {
    await session.context.close();
    await server.stop();
  }
}

async function verifyWorkspaceLayout(browser) {
  const server = await start(join(fixture, "workspace-layout"));
  try {
    for (const width of [1280, 390]) {
      const session = await openWorkspace(browser, server.origin, width);
      const { page } = session;
      let allowSave;
      const saveGate = new Promise(resolve => { allowSave = resolve; });
      try {
        const editor = page.getByTestId("tiptap-editor-content");
        const original = await editor.elementHandle();
        const identity = () => original.evaluate(element => element === document.querySelector('[data-testid="tiptap-editor-content"]'));
        const initialBounds = await editor.boundingBox();
        assert.ok(initialBounds && initialBounds.y < 620);
        const tools = page.getByRole("button", { name: "Inspector", exact: true });
        const manuscript = page.getByRole("button", { name: "Manuscript", exact: true });
        let writes = 0;
        await page.route("**/document", async route => {
          if (route.request().method() === "PUT") {
            writes += 1;
            await saveGate;
          }
          await route.continue();
        });
        await tools.click();
        const sheet = page.getByRole("dialog", { name: "Inspector" });
        await sheet.getByRole("button", { name: "Pin Inspector" }).click();
        if (width === 1280) {
          await sheet.waitFor({ state: "hidden" });
          assert.equal(await tools.getAttribute("aria-expanded"), "true");
          await tools.click();
          assert.equal(await tools.getAttribute("aria-expanded"), "false");
          await tools.click();
          assert.equal(await tools.getAttribute("aria-expanded"), "true");
        } else {
          const openBounds = await editor.boundingBox();
          assert.deepEqual(openBounds, initialBounds);
          assert.equal(await page.getByRole("dialog").count(), 1);
          await sheet.getByRole("button", { name: "Close Inspector" }).press("Escape");
          assert.equal(await tools.evaluate(button => button === document.activeElement), true);
          await manuscript.click();
          const treeSheet = page.getByRole("dialog", { name: "Manuscript" });
          await treeSheet.getByRole("button", { name: "Close Manuscript" }).click();
          assert.equal(await manuscript.evaluate(button => button === document.activeElement), true);
        }
        const write = page.getByRole("tab", { name: "Write", exact: true });
        await write.press("ArrowRight");
        assert.equal(await page.getByRole("tab", { name: "Plan", exact: true }).getAttribute("aria-selected"), "true");
        await page.getByRole("tab", { name: "Codex", exact: true }).click();
        await page.getByRole("tab", { name: "Canon", exact: true }).waitFor();
        await write.click();
        assert.equal(writes, 0);

        await page.getByRole("button", { name: "Set scene goal" }).click();
        await page.getByLabel("Target words").fill("5");
        await page.getByRole("button", { name: "Save goal" }).click();
        await page.getByRole("button", { name: /\d+ \/ 5 words/ }).waitFor();
        assert.equal(writes, 0);
        const prose = `Synthetic workspace draft at ${width} pixels.`;
        const saved = page.waitForResponse(response => response.url().endsWith("/document") && response.request().method() === "PUT", { timeout: 40000 });
        void saved.catch(() => {});
        await editor.fill(prose);
        await page.getByTestId("save-status").and(page.getByText("Saving", { exact: true })).waitFor();
        await page.getByRole("tab", { name: "Review", exact: true }).click();
        await page.getByRole("tab", { name: "Continuity", exact: true }).click();
        assert.equal(await editor.isVisible(), false);
        assert.equal(await identity(), true);
        await write.click();
        assert.equal(await identity(), true);
        assert.equal(await editor.innerText(), prose);
        allowSave();
        assert.equal((await saved).status(), 200);
        await page.getByTestId("save-status").and(page.getByText("Saved", { exact: true })).waitFor();
        assert.equal(writes, 1);
        await loadWorkspace(session);
        await editor.getByText(prose, { exact: true }).waitFor();
        await page.getByRole("button", { name: /Goal met/ }).click();
        await page.getByRole("button", { name: "Remove goal" }).click();
        await page.getByRole("button", { name: "Set scene goal" }).waitFor();
        assert.equal(writes, 1);
        if (width === 1280) assert.equal(await tools.getAttribute("aria-expanded"), "true");
        else assert.equal(await tools.getAttribute("aria-expanded"), "false");
      } finally {
        allowSave();
        await session.context.close();
      }
    }
  } finally {
    await server.stop();
  }
}

async function verifyContextualActions(browser) {
  for (const width of [1280, 390]) {
    const server = await start(join(fixture, `contextual-actions-${width}`));
    const session = await openWorkspace(browser, server.origin, width);
    const { page } = session;
    try {
      const projectId = await page.getByRole("combobox", { name: "Active project" }).inputValue();
      const firstChapter = (await tree(session, projectId)).books[0].chapters[0];
      const firstScene = firstChapter.scenes[0];
      const { scene } = await request(session, "/api/v1/scenes", "POST", {
        projectId, chapterId: firstChapter.id, title: "Harbor lookout",
      }, 201);
      const { chapter } = await request(session, "/api/v1/chapters", "POST", {
        projectId, bookId: firstScene.bookId, title: "Crossing",
      }, 201);
      const point = (await request(session, "/api/v1/world-time-points", "POST", {
        projectId, ordinal: 5, label: "Before dawn",
      }, 201)).worldTimePoint;
      await setChronology(session, projectId, scene.id, point.id, point.id);
      await loadWorkspace(session);
      await page.getByRole("tab", { name: "Plan", exact: true }).click();
      const row = page.getByTestId(`scene-node-${scene.id}`);
      await row.getByRole("button", { name: "Scene actions for Harbor lookout" }).press("ArrowDown");
      await page.getByRole("menuitem", { name: "Open in Write" }).press("Enter");
      await page.getByTestId("selected-scene-title").and(page.getByText("Harbor lookout", { exact: true })).waitFor();

      const prose = "The harbor lamp went dark.";
      const editor = page.getByTestId("tiptap-editor-content");
      const initial = await writeProse(page, prose);
      await editor.press("Home");
      await editor.press("Shift+End");
      const bold = page.getByRole("group", { name: "Format selection" }).getByRole("button", { name: "Bold", exact: true });
      const waitForSave = () => page.waitForResponse(response => response.request().method() === "PUT" && response.url().endsWith("/document"));
      let saved = waitForSave();
      if (width === 390) await bold.tap();
      else await bold.click();
      let response = await saved;
      assert.equal(response.status(), 200, await response.text());
      assert.notEqual((await response.json()).revisionId, initial.revisionId);
      assert.equal(await editor.locator("strong").innerText(), prose);

      saved = waitForSave();
      await page.getByRole("button", { name: "Format prose" }).click();
      await page.getByRole("menuitemcheckbox", { name: "Heading 2" }).click();
      response = await saved;
      assert.equal(response.status(), 200, await response.text());
      assert.equal(await editor.locator("h2").innerText(), prose);

      const stale = await openWorkspace(browser, server.origin, width);
      try {
        const writeActions = page.getByRole("button", { name: "Scene actions", exact: true });
        await writeActions.click();
        await page.getByRole("menuitem", { name: "Move up", exact: true }).click();
        await page.getByTestId("session-status").getByText('Moved "Harbor lookout" up', { exact: true }).waitFor();
        assert.equal(await editor.locator("h2 strong").innerText(), prose);
        assert.deepEqual((await tree(session, projectId)).books[0].chapters[0].scenes.map(item => item.id), [scene.id, firstScene.id]);

        const stalePage = stale.page;
        await stalePage.getByRole("tab", { name: "Plan", exact: true }).click();
        const outlineActions = stalePage.getByRole("button", { name: "Scene actions for Harbor lookout" });
        await outlineActions.click();
        await stalePage.getByRole("menuitem", { name: "Move up", exact: true }).click();
        await stalePage.getByRole("alert").getByText(/The manuscript changed/).waitFor();
        assert.deepEqual((await tree(stale, projectId)).books[0].chapters[0].scenes.map(item => item.id), [scene.id, firstScene.id]);
        await outlineActions.click();
        await stalePage.getByRole("menuitem", { name: "Move to chapter…" }).click();
        const move = stalePage.getByRole("dialog", { name: "Move scene" });
        await move.getByRole("combobox", { name: "Destination chapter" }).selectOption(chapter.id);
        await move.getByRole("button", { name: "Move to chapter start" }).click();
        await stalePage.getByTestId("session-status").getByText(/to destination chapter/).waitFor();
        const moved = (await tree(stale, projectId)).books[0].chapters[1].scenes[0];
        assert.equal(moved.id, scene.id);
        assert.equal(moved.worldEntryId, point.id);
        assert.equal(moved.worldExitId, point.id);
        await outlineActions.click();
        await stalePage.getByRole("menuitem", { name: "Archive scene…" }).click();
        await stalePage.getByRole("dialog", { name: "Archive scene" }).getByRole("button", { name: "Cancel" }).click();
        assert.equal((await tree(stale, projectId)).books[0].chapters[1].scenes[0].id, scene.id);
        await stalePage.getByTestId(`scene-node-${scene.id}`).getByRole("button").first().click();
        assert.equal(await stalePage.getByTestId("tiptap-editor-content").locator("h2 strong").innerText(), prose);
        const finalActions = stalePage.getByRole("button", { name: "Scene actions", exact: true });
        await finalActions.click();
        const snapshot = stalePage.waitForResponse(result => result.request().method() === "PUT" && result.url().endsWith("/document"));
        await stalePage.getByRole("menuitem", { name: "Create snapshot" }).click();
        const receipt = await snapshot;
        assert.equal(receipt.status(), 200, await receipt.text());
        assert.equal((await receipt.json()).reason, "snapshot");
        await finalActions.click();
        await stalePage.getByRole("menuitem", { name: "Revision history" }).click();
        const revisions = stalePage.getByRole("region", { name: "Scene revision history" });
        await revisions.waitFor();
        const older = revisions.getByTestId(/^revision-item-/).filter({ hasText: /autosave/i }).first();
        await older.click();
        assert.equal(await revisions.getByTestId("compare-selected-prose").innerText(), prose);
        const restored = stalePage.waitForResponse(response => response.url().endsWith("/restore-revision"));
        await revisions.getByTestId("restore-revision-btn").click();
        const restoreResponse = await restored;
        assert.equal(restoreResponse.status(), 201, await restoreResponse.text());
        await stalePage.getByRole("tab", { name: "Write", exact: true }).click();
        assert.equal(await stalePage.getByTestId("tiptap-editor-content").locator("h2 strong").innerText(), prose);
        await finalActions.click();
        await stalePage.getByRole("menuitem", { name: "Archive scene…" }).click();
        await stalePage.getByRole("dialog", { name: "Archive scene" }).getByRole("button", { name: "Archive scene", exact: true }).click();
        await stalePage.getByTestId("session-status").getByText(/Scene archived/).waitFor();
        const archived = await request(stale, `/api/v1/scenes/${scene.id}?projectId=${projectId}&includeArchived=1`);
        assert.equal(archived.currentRevision.proseText, prose);
      } finally {
        await stale.context.close();
      }
    } finally {
      await session.context.close();
      await server.stop();
    }
  }
}

async function verifyPhase1Workbench(browser) {
  const server = await start(join(fixture, "phase1-workbench"));
  const session = await openWorkspace(browser, server.origin, 1440);
  const { page } = session;
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    const projectId = await page.getByRole("combobox", { name: "Active project" }).inputValue();
    const { entity: actor } = await request(session, "/api/v1/entities", "POST", {
      projectId, kind: "character", authorLabel: "Captain Mara",
    }, 201);
    const { worldTimePoint: entryPt } = await request(session, "/api/v1/world-time-points", "POST", {
      projectId, ordinal: 10, label: "Midnight Dock",
    }, 201);
    const { worldTimePoint: exitPt } = await request(session, "/api/v1/world-time-points", "POST", {
      projectId, ordinal: 20, label: "Dawn Break",
    }, 201);
    await loadWorkspace(session);

    const editor = page.getByTestId("tiptap-editor-content");
    const original = await editor.elementHandle();
    const identity = () => original.evaluate(el => el === document.querySelector('[data-testid="tiptap-editor-content"]'));

    // 1. Themes & typography + persistence across reload while keeping Tiptap mounted
    await page.getByTestId("nav-rail-settings").click();
    const settings = page.getByRole("dialog", { name: "Studio Appearance & Typography" });
    await settings.waitFor();
    await settings.getByTestId("theme-option-sepia").click();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "sepia");
    await settings.getByTestId("font-option-mono").click();
    await settings.getByRole("button", { name: "Close", exact: true }).click();
    await page.getByTestId("nav-rail-theme").click(); // sepia -> paper
    await page.getByTestId("nav-rail-theme").click(); // paper -> charcoal
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "charcoal");
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector(".studio-shell")).backgroundColor), "rgb(22, 23, 25)");
    assert.equal(await identity(), true);

    // 2. Right dock Split Inspector preserves Tiptap identity
    const inspectorBtn = page.getByRole("button", { name: "Inspector", exact: true });
    await inspectorBtn.click();
    const inspectorSheet = page.getByRole("dialog", { name: "Inspector" });
    await inspectorSheet.getByRole("button", { name: "Pin Inspector" }).click();
    await inspectorSheet.waitFor({ state: "hidden" });
    await page.getByTestId("toggle-split-inspector").click();
    await page.locator('[data-inspector-slot="A"]').waitFor();
    await page.locator('[data-inspector-slot="B"]').waitFor();
    assert.equal(await identity(), true);

    // 3. Command Palette (Control+K) jumps cleanly and preserves Tiptap identity
    await page.keyboard.press("Control+k");
    const palette = page.getByTestId("command-palette-dialog");
    await palette.waitFor();
    const paletteInput = palette.getByRole("combobox", { name: /Jump to scene/i });
    await paletteInput.fill("Chapter 1");
    await paletteInput.press("Enter");
    assert.equal(await page.getByRole("tab", { name: "Plan", exact: true }).getAttribute("aria-selected"), "true");
    await page.getByRole("tab", { name: "Write", exact: true }).click();
    assert.equal(await identity(), true);

    // 4. Scene Context Bar metadata (POV, World Time, Status=locked + Unlock) persists across reload
    await page.getByRole("button", { name: /Scene details/ }).click();
    await page.getByTestId("context-pill-pov").click();
    await page.getByRole("dialog", { name: "POV character selector" }).getByRole("button", { name: "Captain Mara", exact: true }).click();
    await page.getByTestId("context-pill-pov").getByText("Captain Mara").waitFor();

    await page.getByTestId("context-pill-world").click();
    const worldDialog = page.getByRole("dialog", { name: "Scene world time selector" });
    await worldDialog.getByTestId("scene-world-entry-select").selectOption(entryPt.id);
    await worldDialog.getByTestId("scene-world-exit-select").selectOption(exitPt.id);
    await worldDialog.getByTestId("scene-world-save-btn").click();
    await page.getByTestId("scene-world-time").and(page.getByText("Midnight Dock (#10) → Dawn Break (#20)", {exact:true})).waitFor();

    await page.getByTestId("context-pill-status").click();
    await page.getByTestId("scene-status-option-locked").click();
    await page.getByTestId("scene-locked-banner").waitFor();
    assert.equal(await editor.getAttribute("contenteditable"), "false");

    await loadWorkspace(session);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "charcoal");
    await page.getByRole("button", { name: /Scene details/ }).click();
    await page.getByTestId("context-pill-pov").getByText("Captain Mara").waitFor();
    await page.getByTestId("scene-world-time").and(page.getByText("Midnight Dock (#10) → Dawn Break (#20)", {exact:true})).waitFor();
    await page.getByTestId("scene-locked-banner").waitFor();
    assert.equal(await editor.getAttribute("contenteditable"), "false");

    await page.getByRole("button", { name: "Unlock to Drafting", exact: true }).click();
    await page.getByTestId("scene-locked-banner").waitFor({ state: "hidden" });
    assert.equal(await editor.getAttribute("contenteditable"), "true");

    // 5. Focus mode hides & restores chrome while keeping Tiptap mounted
    const focusOriginal = await editor.elementHandle();
    await page.keyboard.press("Control+Shift+F");
    await page.locator('.studio-shell[data-focus="true"]').waitFor();
    assert.equal(await page.getByTestId("studio-nav-rail").isVisible(), false);
    assert.equal(await focusOriginal.evaluate(el => el === document.querySelector('[data-testid="tiptap-editor-content"]')), true);
    await page.keyboard.press("Control+Shift+F");
    await page.locator('.studio-shell[data-focus="false"]').waitFor();
    assert.equal(await page.getByTestId("studio-nav-rail").isVisible(), true);

    // 6. Responsive viewports: 1440x900, 1024x768, 390x844 have zero horizontal overflow
    for (const vp of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(vp);
      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      assert.ok(overflow.scrollWidth <= overflow.clientWidth + 1, `Horizontal overflow at ${vp.width}x${vp.height}: ${JSON.stringify(overflow)}`);
    }
  } finally {
    await session.context.close();
    await server.stop();
  }
}

async function verifyPhase2Workbench(browser) {
  const server = await start(join(fixture, "phase2-workbench"));
  const session = await openWorkspace(browser, server.origin, 1440);
  const { page } = session;
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    const projectId = await page.getByRole("combobox", { name: "Active project" }).inputValue();
    const initialTree = await tree(session, projectId);
    const sceneId = initialTree.books[0].chapters[0].scenes[0].id;
    const { worldTimePoint: pt1 } = await request(session, "/api/v1/world-time-points", "POST", {
      projectId, ordinal: 10, label: "Midnight Watch",
    }, 201);
    await setChronology(session, projectId, sceneId, pt1.id, pt1.id);
    await loadWorkspace(session);

    // 1. Unified Codex: Aliases, Attributes, QuickFactDrawer (Public vs Hidden), Timeline Track
    await page.getByRole("tab", { name: "Codex", exact: true }).click();
    const biblePanel = page.getByTestId("story-bible-panel");
    await biblePanel.waitFor();
    await biblePanel.getByRole("button", { name: "New entry" }).click();
    await biblePanel.getByTestId("bible-create-label").fill("Mara Chen");
    await biblePanel.getByTestId("bible-create-notes").fill("SECRET_MARA_NOTES_P2");
    await biblePanel.getByTestId("bible-create-submit").click();
    await biblePanel.getByTestId("codex-notes-locked-badge").getByText(/Never sent to AI/).waitFor();

    await biblePanel.getByText("Aliases and custom details", {exact:true}).click();
    await biblePanel.getByTestId("codex-alias-input").fill("The Wren");
    await biblePanel.getByTestId("codex-alias-add-btn").click();
    await biblePanel.getByTestId(/^codex-alias-chip-/).getByText("The Wren").waitFor();

    await biblePanel.getByTestId("codex-attr-key-input").fill("Vessel");
    await biblePanel.getByTestId("codex-attr-value-input").fill("Northern Star");
    await biblePanel.getByTestId("codex-attr-save-btn").click();
    await biblePanel.getByTestId(/^codex-attr-row-/).getByText("Northern Star").waitFor();

    await biblePanel.getByText("Canon and timeline", {exact:true}).click();
    // Quick-add public canon fact
    await biblePanel.getByTestId("codex-quick-add-fact-btn").click();
    const quickDrawer = page.getByTestId("quick-fact-drawer");
    await quickDrawer.waitFor();
    await quickDrawer.getByTestId("quick-fact-claim-input").fill("Mara holds the brass beacon key.");
    await quickDrawer.getByTestId("quick-fact-submit").click();
    await quickDrawer.waitFor({ state: "hidden" });

    // Quick-add hidden author-only canon fact
    await biblePanel.getByTestId("codex-quick-add-fact-btn").click();
    await quickDrawer.waitFor();
    await quickDrawer.getByLabel("Reader Visibility").selectOption("author");
    await quickDrawer.getByTestId("quick-fact-claim-input").fill("SECRET_MUTINY_FACT");
    await quickDrawer.getByTestId("quick-fact-submit").click();
    await quickDrawer.waitFor({ state: "hidden" });


    const track = biblePanel.getByTestId("codex-progression-track");
    await track.getByText("Mara holds the brass beacon key.").waitFor();
    await track.getByText("Reader Knows").waitFor();
    await track.getByText("Hidden").waitFor();

    // 2. Write View: Set POV, write multi-paragraph prose, test Mention Highlights + Spoiler-Safe Hover Card
    await page.getByRole("tab", { name: "Write", exact: true }).click();
    await page.getByRole("button", { name: /Scene details/ }).click();
    await page.getByTestId("context-pill-pov").click();
    await page.getByRole("dialog", { name: "POV character selector" }).getByRole("button", { name: "Mara Chen", exact: true }).click();
    await page.getByTestId("context-pill-pov").getByText("Mara Chen").waitFor();

    const editor = page.getByTestId("tiptap-editor-content");
    const firstSave = page.waitForResponse(r => r.url().endsWith("/document") && r.request().method() === "PUT");
    await editor.click();
    await page.keyboard.type("The Wren checked the harbor lock.");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Dawn crept across the ash stones.");
    assert.equal((await firstSave).status(), 200);
    await page.getByTestId("save-status").and(page.getByText("Saved", { exact: true })).waitFor();

    const aliasMention = editor.locator('.studio-entity-mention[data-mention-term="The Wren"]');
    await aliasMention.waitFor();
    await page.getByTestId("toggle-mention-highlights").click();
    await aliasMention.waitFor({ state: "hidden" });
    await page.getByTestId("toggle-mention-highlights").click();
    await aliasMention.waitFor();

    await aliasMention.click();
    const mentionCard = page.getByTestId("entity-mention-card");
    await mentionCard.waitFor();
    await mentionCard.getByText(/Mara holds the brass beacon key/).waitFor();
    const initialCardText = await mentionCard.innerText();
    assert.ok(!initialCardText.includes("SECRET_MARA_NOTES_P2"));
    assert.ok(!initialCardText.includes("SECRET_MUTINY_FACT"));

    await mentionCard.getByTestId("mention-toggle-author-notes").click();
    await mentionCard.getByTestId("mention-author-notes-box").getByText(/SECRET_MARA_NOTES_P2/).waitFor();
    await mentionCard.getByTestId("mention-open-codex").click();
    await page.getByTestId("story-bible-panel").getByTestId(/^bible-entity-label-/).getByText("Mara Chen").waitFor();
    await page.getByRole("tab", { name: "Write", exact: true }).click();

    // 3. Inline Scene Beat + AuthorMarker + MarkerMinimap + Clean Markdown Exclusion vs Opt-In
    await editor.locator("p").filter({ hasText: "Dawn crept" }).click();
    await page.keyboard.press("End");
    const beatSave = page.waitForResponse(r => r.url().endsWith("/document") && r.request().method() === "PUT");
    await page.getByRole("button", { name: "Format prose", exact: true }).click();
    await page.getByRole("menuitem", { name: "Insert scene beat", exact: true }).click();
    const beatInput = editor.getByTestId("scene-beat-summary-input").first();
    await beatInput.waitFor();
    await beatInput.fill("BEAT_PRIVATE_SIGNAL_P2");
    assert.equal((await beatSave).status(), 200);
    await page.getByTestId("save-status").and(page.getByText("Saved", { exact: true })).waitFor();

    // Select word "stones" to mark as Research marker
    await page.evaluate(() => {
      const root = document.querySelector('[data-testid="tiptap-editor-content"]');
      if (!root) return;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        const idx = node.textContent ? node.textContent.indexOf("stones") : -1;
        if (idx >= 0) {
          const range = document.createRange();
          range.setStart(node, idx);
          range.setEnd(node, idx + "stones".length);
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
          document.dispatchEvent(new Event("selectionchange"));
          break;
        }
      }
    });
    const markerSave = page.waitForResponse(r => r.url().endsWith("/document") && r.request().method() === "PUT");
    await page.getByTestId("bubble-marker-toggle").click();
    await page.getByTestId("apply-marker-research").click();
    assert.equal((await markerSave).status(), 200);
    await page.getByTestId("save-status").and(page.getByText("Saved", { exact: true })).waitFor();
    await page.getByTestId("marker-tick-research").first().waitFor();

    // Scene beats never inflate wordCount
    assert.equal(await page.getByTestId("editor-word-count").innerText(), "12 words");

    // Clean Markdown excludes beats & notes; opt-in Recovery toggle includes them
    await page.getByRole("button", { name: "Project actions" }).click();
    await page.getByRole("menuitem", { name: "Recovery" }).click();
    const cleanMdPath = await download(page, page.getByTestId("export-markdown-btn"), "p2-clean.md");
    const cleanMdRes = readFileSync(cleanMdPath, "utf8");
    assert.ok(cleanMdRes.includes("harbor lock"));
    assert.ok(!cleanMdRes.includes("BEAT_PRIVATE_SIGNAL_P2"));
    assert.ok(!cleanMdRes.includes("SECRET_MARA_NOTES_P2"));

    await page.getByTestId("export-include-notes-checkbox").check();
    const mdHref = await page.getByTestId("export-markdown-btn").getAttribute("href");
    assert.ok(mdHref?.includes("includeNotes=1"));
    const withNotesPath = await download(page, page.getByTestId("export-markdown-btn"), "p2-notes.md");
    const withNotesMdRes = readFileSync(withNotesPath, "utf8");
    assert.ok(withNotesMdRes.includes("BEAT_PRIVATE_SIGNAL_P2"));
    await page.getByTestId("close-recovery-panel").click();

    // 4. Draft Beat handoff -> Co-writer -> Spoiler Shield -> Multi-block selective hunk apply -> Ctrl+Z
    await editor.getByTestId("beat-draft-btn").first().click();
    const pinInspectorBtn = page.getByRole("button", { name: "Pin Inspector" });
    if (await pinInspectorBtn.isVisible()) {
      await pinInspectorBtn.click();
    }
    const writer = page.getByTestId("smart-cowriter-panel");
    await writer.waitFor();
    await writer.getByTestId("cowriter-beat-handoff-banner").getByText(/BEAT_PRIVATE_SIGNAL_P2/).waitFor();

    await writer.getByTestId("cowriter-spoiler-shield-toggle").click();
    await writer.getByTestId("cowriter-spoiler-shield-body").getByText(/SECRET_MUTINY_FACT/).waitFor();

    // Highlight both paragraphs cleanly without crossing the sceneBeat card
    const firstParagraph = editor.locator("p").filter({ hasText: "harbor lock" }).first();
    await firstParagraph.click({ position: { x: 4, y: 12 } });
    await page.evaluate(() => {
      const root = document.querySelector('[data-testid="tiptap-editor-content"]');
      if (!root) return;
      const ps = Array.from(root.querySelectorAll("p"));
      const firstP = ps.find(p => p.textContent?.includes("harbor lock"));
      const secondP = ps.find(p => p.textContent?.includes("Dawn crept"));
      if (!firstP || !secondP) return;
      const firstWalker = document.createTreeWalker(firstP, NodeFilter.SHOW_TEXT);
      const firstText = firstWalker.nextNode();
      const secondWalker = document.createTreeWalker(secondP, NodeFilter.SHOW_TEXT);
      let lastText = null;
      while (secondWalker.nextNode()) {
        lastText = secondWalker.currentNode;
      }
      if (!firstText || !lastText) return;
      const range = document.createRange();
      range.setStart(firstText, 0);
      range.setEnd(lastText, lastText.textContent?.length ?? 0);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    });

    await writer.getByLabel("Task", { exact: true }).selectOption("revise");
    await writer.getByLabel("Include selected prose").check();
    await writer.getByRole("button", { name: "Prepare request" }).click();
    await writer.getByLabel("Prepared request").waitFor();
    await writer.getByTestId("cowriter-token-meter").getByText(/Compiled Context Budget/).waitFor();

    await writer.getByLabel("Paste response").fill("The Wren forced the harbor lock.\n\nMist crept across the ash stones.");
    await writer.getByRole("button", { name: "Save response for review" }).click();

    const comparison = page.getByTestId("diff-review-dialog");
    await comparison.waitFor();
    await comparison.getByTestId("diff-inline-view").waitFor();
    assert.equal(
      await comparison.getByRole("region", { name: "Current draft" }).locator("pre").innerText(),
      "The Wren checked the harbor lock.\n\nDawn crept across the ash stones.",
    );

    // Toggle off the hunk modifying Dawn -> Mist so only paragraph 1's change applies
    const mistHunk = comparison.locator('[data-testid^="diff-hunk-"]:not([data-testid^="diff-hunk-toggle-"])').filter({ hasText: "Mist" }).first();
    await mistHunk.getByRole("button").click();

    await comparison.getByRole("button", { name: "Replace selection" }).click();
    await writer.getByText("Suggestion applied as a new revision.").waitFor();
    await editor.getByText(/forced the harbor lock/).waitFor();
    await editor.getByText(/Dawn crept across the ash stones/).waitFor();
    assert.equal(await editor.getByTestId("scene-beat-card").count(), 1);

    // Full ProseMirror Ctrl+Z undo reverts the applied AI diff cleanly
    await editor.focus();
    const undoSave = page.waitForResponse(r => r.url().endsWith("/document") && r.request().method() === "PUT");
    await page.keyboard.press("Control+z");
    await editor.getByText(/checked the harbor lock/).waitFor();
    assert.equal((await undoSave).status(), 200);
  } finally {
    await session.context.close();
    await server.stop();
  }
}

let browser;
try {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  await verifyNovelHome(browser);
  await verifyWorkspaceLayout(browser);
  await verifyPhase1Workbench(browser);
  await verifyPhase2Workbench(browser);
  await verifyContextualActions(browser);
  await verifySceneTools(browser, 1280);
  await verifySceneTools(browser, 390);
  const result = await releaseJourney(browser, 1280);
  const mobile = await releaseJourney(browser, 390);
  await verifyPortableImport(result.exported);
  const sqlite = await verifyRestore(browser, result, 1280);
  assert.equal(await verifyRestore(browser, mobile, 390), sqlite);
  await verifyCancellationAndRestart(browser, result);
  assert.deepEqual(observations.remoteRequests, []);
  assert.deepEqual(observations.pageErrors, []);
  assert.ok(logs.every(log => !log.text.includes(withheld)));
  console.log(JSON.stringify({
    passed: true, chrome: browser.version(), playwright: playwrightPackage.version, sqlite,
    journey: "write, save, extract, review, approve, rewrite, invalidate, revalidate, export, back up and restore",
    portableJsonRoundTrip: true, separateRestore: true, offlineDraftRecovery: true, cancellationAndRestart: true,
    novelHome: true, workspaceLayout: { desktop: true, mobile: true, inFlightSaveAcrossModes: true },
    contextualActions: { desktop: true, mobile: true, formattingAutosave: true, staleReorderRejected: true },
    phase3: { desktop: true, mobile: true, storyBible: true, review: true, stagedRecovery: true },
    phase4: { desktop: true, mobile: true, clipboard: true, providerCancellation: true, stalePreview: true, integrations: true },
    phase1Workbench: { themes: true, typography: true, commandPalette: true, splitInspector: true, contextBar: true, focusMode: true, viewports: [1440, 1024, 390] },
    phase2Workbench: { codexAliasesAttributesTimeline: true, mentionHoverCardSpoilerIsolation: true, sceneBeatsAndMarkers: true, cowriterTokenMeterAndPartialDiff: true, proseMirrorUndo: true },
    externalRequests: 0, browserErrors: 0, foreignKeyViolations: 0, integrity: "ok",
  }));
} finally {
  await browser?.close();
  await Promise.all([...processes].map(stop => stop()));
  if (dirname(fixture) === tempRoot && basename(fixture).startsWith("novel-studio-release-journey-")) {
    rmSync(fixture, { recursive: true, force: true, maxRetries: 3 });
  }
}
