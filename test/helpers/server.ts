import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

export const FIXTURE_SITE = fileURLToPath(new URL("../fixtures/site", import.meta.url));
export const FIXTURE_LOCAL = fileURLToPath(new URL("../fixtures/local-docs", import.meta.url));

export interface RequestLog {
  path: string;
  userAgent: string;
  ifNoneMatch?: string;
  status: number;
  at: number;
}

export interface FixtureServer {
  base: string;
  requests: RequestLog[];
  /** Replace or add a path's body (HTML). Set to null to return 404. */
  overrides: Map<string, string | null>;
  close(): Promise<void>;
}

/** Static server over test/fixtures/site with clean URLs, ETags and 304 support. No network access needed. */
export async function startFixtureServer(root = FIXTURE_SITE): Promise<FixtureServer> {
  const requests: RequestLog[] = [];
  const overrides = new Map<string, string | null>();
  let base = "";

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = decodeURIComponent(url.pathname);
    const log: RequestLog = {
      path: url.pathname + url.search,
      userAgent: String(req.headers["user-agent"] ?? ""),
      ifNoneMatch: req.headers["if-none-match"] as string | undefined,
      status: 200,
      at: Date.now(),
    };
    requests.push(log);

    let body: string | undefined;
    let type = "text/html; charset=utf-8";
    if (overrides.has(path)) {
      const o = overrides.get(path);
      body = o === null ? undefined : o;
    } else {
      const candidates = path.endsWith("/") ? [`${path}index.html`] : [path, `${path}.html`];
      for (const c of candidates) {
        const file = normalize(join(root, c));
        if (!file.startsWith(root)) break;
        try {
          body = await readFile(file, "utf8");
          if (c.endsWith(".xml")) type = "application/xml";
          else if (c.endsWith(".txt")) type = "text/plain";
          else if (c.endsWith(".png")) type = "image/png";
          break;
        } catch {
          // try next
        }
      }
    }
    if (path === "/redirect-out") {
      log.status = 302;
      res.writeHead(302, { location: "https://elsewhere.example/" }).end();
      return;
    }
    if (body === undefined) {
      log.status = 404;
      res.writeHead(404, { "content-type": "text/plain" }).end("not found");
      return;
    }
    body = body.replaceAll("BASE", base);
    const etag = `"${createHash("sha1").update(body).digest("hex")}"`;
    if (req.headers["if-none-match"] === etag) {
      log.status = 304;
      res.writeHead(304, { etag }).end();
      return;
    }
    res.writeHead(200, { "content-type": type, etag }).end(body);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    base,
    requests,
    overrides,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
