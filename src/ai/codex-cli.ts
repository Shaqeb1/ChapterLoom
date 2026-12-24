import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdtemp, open, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { cancellationError, providerError, type ProseProvider } from "./provider.ts";

const windows = process.platform === "win32";
const probes = new Map<string, { stamp: string; version: string }>();
const pipeLimit = 256 * 1024;
const outputLimit = 400_000;

function run(executable: string, args: string[], cwd: string, input: string, signal: AbortSignal, launch: typeof spawn) {
  return new Promise<string>((resolve, reject) => {
    if (signal.aborted) { reject(cancellationError(signal)); return; }
    const child = launch(executable, args, {
      cwd, shell: false, windowsHide: true, detached: !windows, stdio: "pipe",
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let received = 0;
    let overflow = false;
    let launchFailed = false;
    let cleanup: Promise<void> | undefined;

    function stop() {
      if (cleanup || !child.pid) return;
      const pid = child.pid;
      if (windows) {
        if (child.exitCode !== null || child.signalCode !== null) {
          child.stdout?.destroy();
          child.stderr?.destroy();
          return;
        }
        cleanup = new Promise<void>((done) => {
          const killer = spawn(join(process.env.SystemRoot ?? "C:/Windows", "System32", "taskkill.exe"),
            ["/pid", String(pid), "/t", "/f"], { shell: false, windowsHide: true, stdio: "ignore" });
          killer.on("error", () => { child.kill(); done(); });
          killer.on("close", code => { if (code !== 0 && child.exitCode === null) child.kill(); done(); });
        });
      } else {
        try { process.kill(-pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
      }
    }

    function collect(target: Buffer[], chunk: Buffer) {
      received += chunk.length;
      if (received <= pipeLimit) target.push(chunk);
      else if (!overflow) { overflow = true; stop(); }
    }

    child.stdout?.on("data", (chunk: Buffer) => collect(stdout, chunk));
    child.stderr?.on("data", (chunk: Buffer) => collect(stderr, chunk));
    child.stdin?.on("error", () => { /* Exit status and output determine the result. */ });
    child.on("error", () => { launchFailed = true; });
    child.on("close", async (code) => {
      signal.removeEventListener("abort", stop);
      await cleanup;
      if (signal.aborted) reject(cancellationError(signal));
      else if (overflow) reject(providerError("INVALID_OUTPUT"));
      else if (launchFailed) reject(providerError("PROVIDER_UNAVAILABLE"));
      else if (code !== 0) {
        const diagnostic = Buffer.concat(stderr).toString("utf8");
        const auth = diagnostic.split(/\r?\n/).some(line =>
          /^(?:ERROR:\s*)?(?:not logged in\b|authentication required\b|unauthorized\b|error: 401\b)/i.test(line));
        reject(providerError(auth ? "AUTH_REQUIRED" : "PROVIDER_FAILED"));
      } else resolve(Buffer.concat(stdout).toString("utf8"));
    });
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    child.stdin?.end(input, "utf8");
  });
}

async function inPrivateDirectory<T>(work: (directory: string) => Promise<T>): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "novel-studio-codex-"));
  try { return await work(directory); }
  finally { await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
}

export function createCodexProvider(path: string, launch: typeof spawn = spawn): ProseProvider {
  async function probe(signal: AbortSignal) {
    if (!isAbsolute(path) || (windows && !/\.exe$/i.test(path))) throw providerError("CAPABILITY_UNSUPPORTED");
    let executable: string;
    let stamp: string;
    try {
      executable = await realpath(path);
      const file = await stat(executable);
      if (!file.isFile() || (windows && !/\.exe$/i.test(executable))) throw new Error();
      await access(executable, constants.X_OK);
      stamp = `${file.mtimeMs}:${file.size}:${file.ino}`;
    } catch { throw providerError("PROVIDER_UNAVAILABLE"); }

    const cached = probes.get(executable);
    if (cached?.stamp === stamp) return { executable, version: cached.version };
    return inPrivateDirectory(async cwd => {
      const version = (await run(executable, ["--version"], cwd, "", signal, launch)).trim();
      if (!/^codex(?:-cli)? \d+\.\d+\.\d+[\w.+-]{0,64}$/.test(version)) throw providerError("CAPABILITY_UNSUPPORTED");
      const help = await run(executable, ["exec", "--help"], cwd, "", signal, launch);
      if (!["--skip-git-repo-check", "--sandbox", "read-only", "--ephemeral", "--output-last-message"].every(flag => help.includes(flag))) {
        throw providerError("CAPABILITY_UNSUPPORTED");
      }
      probes.set(executable, { stamp, version });
      return { executable, version };
    });
  }

  return {
    async capabilities(signal) {
      const { version } = await probe(signal);
      return { providerId: "codex-cli", version, processing: "remote", models: [{ id: "configured-default", maxContextTokens: null }] };
    },
    async prepare(model, signal) {
      if (model !== "configured-default") throw providerError("MODEL_UNAVAILABLE");
      const { executable } = await probe(signal);
      return (input, generationSignal) => inPrivateDirectory(async cwd => {
        const outputPath = join(cwd, "last-message.txt");
        const args = ["exec", "--skip-git-repo-check", "--sandbox", "read-only", "--ephemeral", "--output-last-message", outputPath, "-"];
        await run(executable, args, cwd, JSON.stringify(input.messages), generationSignal, launch);
        try {
          const file = await open(outputPath, "r");
          try {
            const buffer = Buffer.alloc(outputLimit + 1);
            const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
            if (bytesRead > outputLimit) throw providerError("INVALID_OUTPUT");
            return buffer.toString("utf8", 0, bytesRead);
          } finally { await file.close(); }
        } catch { throw providerError("INVALID_OUTPUT"); }
      });
    },
  };
}
