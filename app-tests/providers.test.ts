import { spawn, type SpawnOptions } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCodexProvider } from "../src/ai/codex-cli.ts";
import { createOllamaProvider } from "../src/ai/ollama.ts";
import { createOpenAiCompatibleProvider } from "../src/ai/openai-compatible-adapter.ts";
import { openDatabaseConnection, type DatabaseConnection } from "../src/db/connection.ts";
import { initializeDatabase } from "../src/db/migrations.ts";
import { createClipboardService } from "../src/services/clipboard-service.ts";
import { createContextCompilerService } from "../src/services/context-compiler-service.ts";
import { createGenerationService } from "../src/services/generation-service.ts";
import { createManuscriptService } from "../src/services/manuscript-service.ts";

const migrations = fileURLToPath(new URL("../migrations/", import.meta.url));
const doc = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

describe("Optional generation", () => {
  let dir: string, db: DatabaseConnection;
  let manuscript: ReturnType<typeof createManuscriptService>;
  let projectId: string, sceneId: string, revisionId: string;
  let server: ReturnType<typeof createServer>, origin: string;
  let chat: (send: (value: unknown) => void) => void;
  let show: (send: (value: unknown) => void) => void;
  let modelMode: "local" | "remote" | "missing";
  let sent: unknown[];

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "novel-providers-"));
    await initializeDatabase(dir, migrations);
    db = openDatabaseConnection(dir);
    manuscript = createManuscriptService(db.sqlite);
    const created = manuscript.createProject({ title: "PRIVATE_TITLE" });
    projectId = created.project.id;
    sceneId = created.scene.id;
    const point = manuscript.createWorldTimePoint({ projectId, ordinal: 1, label: "PRIVATE_WORLD" }).worldTimePoint.id;
    manuscript.updateSceneMetadata({ sceneId, expectedContextEpoch: epoch(), worldEntryId: point, worldExitId: point });
    revisionId = manuscript.saveSceneDocument({ sceneId, projectId, baseRevisionId: created.initialRevision.id, clientMutationId: "seed", document: doc("Original prose") }).revisionId;
    modelMode = "local";
    chat = send => send({ done: true, message: { role: "assistant", content: "New " } });
    show = send => send({ capabilities: ["completion"], model_info: { "general.architecture": "test", "test.context_length": 8192 } });
    sent = [];
    server = createServer(async (request, response) => {
      const send = (value: unknown) => response.end(JSON.stringify(value));
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      if (request.url === "/api/version") send({ version: "0.20.0" });
      else if (request.url === "/api/tags") send({ models: modelMode === "missing" ? [] : [
        { model: "stub:latest", size: 4096, ...(modelMode === "remote" ? { remote_host: "https://example.invalid" } : {}) },
      ] });
      else if (request.url === "/api/show") show(send);
      else if (request.url === "/api/chat") { sent.push(JSON.parse(Buffer.concat(chunks).toString())); chat(send); }
      else { response.statusCode = 404; response.end(); }
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });

  afterEach(async () => {
    if (server?.listening) await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
    db?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function epoch() { return manuscript.getProjectTree(projectId).contextEpoch; }
  function compile() {
    return createContextCompilerService(db.sqlite).compileSceneContext({
      projectId, sceneId, sourceRevisionId: revisionId, expectedContextEpoch: epoch(),
      mode: "reader_safe", boundary: "entry", task: "draft", userInstruction: "Continue",
      providerId: "ollama", modelId: "stub:latest",
    });
  }
  function service(timeout = 3000) {
    return createGenerationService(db.sqlite, id => {
      expect(id).toBe("ollama");
      return createOllamaProvider(origin);
    }, () => timeout);
  }

  it("probes without chat, sends only compiled messages, and applies only by explicit author action", async () => {
    const adapter = createOllamaProvider(origin);
    expect(await adapter.capabilities(AbortSignal.timeout(3000))).toMatchObject({ models: [{ id: "stub:latest" }], processing: "local" });
    expect(sent).toEqual([]);
    const context = compile();
    const generation = service();
    const { requestId } = generation.start(context.contextId);
    await vi.waitFor(() => expect(generation.list(projectId, sceneId)[0].status).toBe("completed"));
    expect(sent).toEqual([{ model: "stub:latest", stream: false, messages: context.messages, options: { num_ctx: 8192, num_predict: 1024 } }]);
    expect(JSON.stringify(sent)).not.toContain("PRIVATE_");
    expect(manuscript.getScene(sceneId).currentRevision.id).toBe(revisionId);
    const suggestions = createClipboardService(db.sqlite);
    expect(() => suggestions.apply(requestId, { action: "insert", from: 1, to: 1 })).toThrow();
    expect(suggestions.apply(requestId, { action: "insert", from: 1, to: 1 }, true).proseText).toBe("New Original prose");
  });

  it.each(["missing", "remote"] as const)("rejects a %s model before chat", async (mode) => {
    modelMode = mode;
    const generation = service();
    generation.start(compile().contextId);
    await vi.waitFor(() => expect(generation.list(projectId, sceneId)[0]).toMatchObject({ status: "failed", errorCode: "MODEL_UNAVAILABLE" }));
    expect(sent).toEqual([]);
  });

  it("returns unavailable after the runtime stops and rejects an external origin", async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await expect(createOllamaProvider(origin).capabilities(AbortSignal.timeout(3000))).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
    expect(() => createOllamaProvider("https://example.invalid")).toThrow();
  });

  it("rejects malformed output and retains a stale completion without allowing apply", async () => {
    chat = send => send({ done: true, message: { role: "assistant", content: '{"invalid":"prose"}' } });
    const generation = service();
    const failed = generation.start(compile().contextId).requestId;
    const row = (id: string) => generation.list(projectId, sceneId).find(run => run.id === id);
    await vi.waitFor(() => expect(row(failed)).toMatchObject({ status: "failed", errorCode: "INVALID_OUTPUT" }));
    let release: ((value: unknown) => void) | undefined;
    chat = send => { release = send; };
    const stale = generation.start(compile().contextId).requestId;
    await vi.waitFor(() => expect(release).toBeDefined());
    const saved = manuscript.saveSceneDocument({ sceneId, projectId, baseRevisionId: revisionId, clientMutationId: "competing-save", document: doc("Author rewrite") });
    release!({ done: true, message: { role: "assistant", content: "Old suggestion" } });
    await vi.waitFor(() => expect(row(stale)).toMatchObject({ status: "stale", responseText: "Old suggestion" }));
    expect(() => createClipboardService(db.sqlite).apply(stale, { action: "insert", from: 1, to: 1 }, true)).toThrow();
    expect(manuscript.getScene(sceneId).currentRevision.id).toBe(saved.revisionId);
  });

  it("rejects stale compiled requests and cancels or times out pending generation", async () => {
    const earlier = compile();
    manuscript.createWorldTimePoint({ projectId, ordinal: 2, label: "later" });
    expect(() => service().start(earlier.contextId)).toThrowError(expect.objectContaining({ code: "CONTEXT_STALE" }));
    chat = () => {};
    const generation = service();
    const cancelled = generation.start(compile().contextId).requestId;
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    generation.cancel(cancelled);
    expect(generation.list(projectId, sceneId).find(run => run.id === cancelled)?.status).toBe("cancelled");
    const timed = service(150).start(compile().contextId).requestId;
    await vi.waitFor(() => expect(generation.list(projectId, sceneId).find(run => run.id === timed)).toMatchObject({ status: "failed", errorCode: "TIMED_OUT" }));
  });

  it("rechecks freshness after asynchronous capability preparation and withholds stale context", async () => {
    let release: ((value: unknown) => void) | undefined;
    show = send => { release = send; };
    const generation = service();
    const { requestId } = generation.start(compile().contextId);
    await vi.waitFor(() => expect(release).toBeDefined());
    manuscript.createWorldTimePoint({ projectId, ordinal: 2, label: "Context change" });
    release!({ capabilities: ["completion"] });
    await vi.waitFor(() => expect(generation.list(projectId, sceneId).find(run => run.id === requestId))
      .toMatchObject({ status: "stale", errorCode: "CONTEXT_STALE", responseText: null }));
    expect(sent).toEqual([]);
  });
});

describe("Codex subprocess adapter", () => {
  const request = { model: "configured-default", messages: [{ role: "user" as const, content: "Synthetic prose" }], capacity: 8192, outputReserve: 1024 };

  it("probes flags separately, uses bounded stdin/stdout, and maps subprocess failures", async () => {
    const dir = mkdtempSync(join(tmpdir(), "novel-fake-codex-"));
    const fake = join(dir, "fake.cjs");
    writeFileSync(fake, `
      const fs = require('node:fs');
      const args = process.argv.slice(2);
      if (args[0] === '--version') { console.log('codex-cli 1.2.3'); return; }
      if (args[1] === '--help') {
        console.log('--skip-git-repo-check --sandbox read-only --ephemeral --output-last-message'); return;
      }
      let input = '';
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', part => input += part);
      process.stdin.on('end', () => {
        const request = JSON.parse(input)[0].content;
        if (request === 'auth') { console.error('Authentication required'); process.exitCode = 1; return; }
        if (request === 'flood') { console.error('x'.repeat(300000)); return; }
        if (request === 'wait') { setInterval(() => {}, 1000); return; }
        if (request === 'empty') return;
        fs.writeFileSync(args[args.indexOf('--output-last-message') + 1], request + ' result');
      });
    `);
    const calls: { cwd: string; args: string[] }[] = [];
    const launch = ((exe: string, args: string[], options: SpawnOptions) => {
      expect(exe.toLowerCase()).toBe(process.execPath.toLowerCase());
      expect(options.shell).toBe(false);
      calls.push({ cwd: String(options.cwd), args });
      return spawn(exe, [fake, ...args], options);
    }) as typeof spawn;
    try {
      const unsupported = createCodexProvider(process.execPath, ((exe: string, args: string[], options: SpawnOptions) =>
        args[0] === "--version" ? launch(exe, args, options) : spawn(exe, ["-e", "console.log('exec')"], options)) as typeof spawn);
      await expect(unsupported.capabilities(AbortSignal.timeout(4000))).rejects.toMatchObject({ code: "CAPABILITY_UNSUPPORTED" });
      calls.length = 0;
      const adapter = createCodexProvider(process.execPath, launch);
      expect(await adapter.capabilities(AbortSignal.timeout(4000))).toMatchObject({ version: "codex-cli 1.2.3" });
      expect(calls.map(call => call.args)).toEqual([["--version"], ["exec", "--help"]]);
      const generate = await adapter.prepare(request.model, AbortSignal.timeout(4000));
      expect(await generate(request, AbortSignal.timeout(4000))).toBe("Synthetic prose result");
      const args = calls.at(-1)!.args;
      expect(args.slice(0, 6)).toEqual(["exec", "--skip-git-repo-check", "--sandbox", "read-only", "--ephemeral", "--output-last-message"]);
      expect(args.at(-1)).toBe("-");
      expect(JSON.stringify(args)).not.toContain("Synthetic prose");
      const execute = (content: string, signal = AbortSignal.timeout(3000)) => generate({ ...request, messages: [{ role: "user", content }] }, signal);
      await expect(execute("auth")).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
      await expect(execute("flood")).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
      await expect(execute("empty")).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
      await expect(execute("wait", AbortSignal.timeout(200))).rejects.toMatchObject({ code: "TIMED_OUT" });
      const controller = new AbortController();
      const cancelled = execute("wait", controller.signal);
      setTimeout(() => controller.abort(), 200);
      await expect(cancelled).rejects.toMatchObject({ code: "CANCELLED" });
      expect(new Set(calls.slice(2).map(call => call.cwd)).size).toBe(calls.length - 2);
      await expect(createCodexProvider(join(dir, "missing.exe")).capabilities(AbortSignal.timeout(3000))).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("OpenAI-compatible generation lifecycle", () => {
  it("supports list, cancel, discard, and apply without swallowing probe auth/network errors", async () => {
    const dir = mkdtempSync(join(tmpdir(), "novel-openai-lifecycle-"));
    let mode: "ok" | "auth_fail" | "hang" = "ok";
    let hangClosed = false;
    let releaseHang: (() => void) | undefined;

    const server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      if (request.url === "/v1/models" && request.method === "GET") {
        if (mode === "auth_fail") {
          response.statusCode = 401;
          response.end(JSON.stringify({ error: "unauthorized" }));
          return;
        }
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({ data: [{ id: "byok-model", context_length: 16384 }] }));
        return;
      }
      if (request.url === "/v1/chat/completions" && request.method === "POST") {
        if (mode === "hang") {
          response.on("close", () => { hangClosed = true; releaseHang?.(); });
          await new Promise<void>(resolve => { releaseHang = resolve; });
          return;
        }
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({ choices: [{ message: { content: "OpenAI replacement " } }] }));
        return;
      }
      response.statusCode = 404;
      response.end();
    });

    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    try {
      await initializeDatabase(dir, migrations);
      const db = openDatabaseConnection(dir);
      try {
        const manuscript = createManuscriptService(db.sqlite);
        const created = manuscript.createProject({ title: "BYOK Lifecycle Novel" });
        const projectId = created.project.id;
        const sceneId = created.scene.id;
        const point = manuscript.createWorldTimePoint({ projectId, ordinal: 1, label: "Dawn" }).worldTimePoint.id;
        manuscript.updateSceneMetadata({ sceneId, expectedContextEpoch: manuscript.getProjectTree(projectId).contextEpoch, worldEntryId: point, worldExitId: point });
        const saved = manuscript.saveSceneDocument({
          sceneId,
          projectId,
          baseRevisionId: created.initialRevision.id,
          clientMutationId: "seed-byok",
          document: doc("Harbor prose"),
        });

        // Probe must surface AUTH_REQUIRED even when defaultModel is configured
        mode = "auth_fail";
        const authAdapter = createOpenAiCompatibleProvider({ baseUrl: origin, apiKey: "bad-key", defaultModel: "fallback-model" });
        await expect(authAdapter.capabilities(AbortSignal.timeout(3000))).rejects.toMatchObject({ code: "AUTH_REQUIRED" });

        mode = "ok";
        const adapter = createOpenAiCompatibleProvider({ baseUrl: origin, apiKey: "good-key", defaultModel: "byok-model" });
        const generation = createGenerationService(db.sqlite, id => {
          expect(id).toBe("openai-compatible");
          return adapter;
        }, () => 4000);
        const compiler = createContextCompilerService(db.sqlite);
        const suggestions = createClipboardService(db.sqlite);

        const compile = () => compiler.compileSceneContext({
          projectId,
          sceneId,
          sourceRevisionId: manuscript.getScene(sceneId, projectId).currentRevision.id,
          expectedContextEpoch: manuscript.getProjectTree(projectId).contextEpoch,
          mode: "reader_safe",
          boundary: "entry",
          task: "draft",
          userInstruction: "Continue",
          providerId: "openai-compatible",
          modelId: "byok-model",
        });

        // 1. Complete + list + discard
        const discardRun = generation.start(compile().contextId).requestId;
        await vi.waitFor(() => expect(generation.list(projectId, sceneId).find(r => r.id === discardRun)?.status).toBe("completed"));
        expect(generation.list(projectId, sceneId).some(r => r.id === discardRun && r.providerId === "openai-compatible")).toBe(true);
        expect(suggestions.discard(discardRun, true)).toEqual({ requestId: discardRun, status: "cancelled" });
        expect(generation.list(projectId, sceneId).find(r => r.id === discardRun)?.status).toBe("cancelled");

        // 2. Start in-flight + cancel
        mode = "hang";
        const cancelRun = generation.start(compile().contextId).requestId;
        await vi.waitFor(() => expect(releaseHang).toBeDefined());
        expect(generation.list(projectId, sceneId).find(r => r.id === cancelRun)?.status).toBe("running");
        expect(generation.cancel(cancelRun)).toEqual({ requestId: cancelRun, status: "cancelled" });
        await vi.waitFor(() => expect(hangClosed).toBe(true));

        // 3. Complete + apply
        mode = "ok";
        const applyRun = generation.start(compile().contextId).requestId;
        await vi.waitFor(() => expect(generation.list(projectId, sceneId).find(r => r.id === applyRun)?.status).toBe("completed"));
        const applied = suggestions.apply(applyRun, { action: "insert", from: 1, to: 1 }, true);
        expect(applied.proseText).toBe("OpenAI replacement Harbor prose");
        expect(applied.revisionId).not.toBe(saved.revisionId);
      } finally {
        db.close();
      }
    } finally {
      releaseHang?.();
      await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
