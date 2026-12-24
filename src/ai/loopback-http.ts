import { request } from "node:http";
import { Readable } from "node:stream";

export function loopbackRequest(url: string, signal: AbortSignal, json?: string, headers?: Record<string, string>) {
  return new Promise<{ status: number; ok: boolean; body: ReadableStream<Uint8Array> }>((resolve, reject) => {
    const target = new URL(url);
    if (target.protocol !== "http:" || target.hostname !== "127.0.0.1" || target.username || target.password) {
      reject(new Error("Expected a literal loopback address."));
      return;
    }
    const req = request(target, {
      signal, method: json === undefined ? "GET" : "POST",
      // An independent agent ignores global proxy settings. HTTP requests never follow redirects.
      agent: false,
      headers: json === undefined ? headers : { ...headers, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(json) },
    }, incoming => {
      const status = incoming.statusCode ?? 0;
      const body = Readable.toWeb(incoming) as ReadableStream<Uint8Array>;
      resolve({ status, ok: status >= 200 && status < 300, body });
    });
    req.on("error", reject);
    req.end(json);
  });
}
