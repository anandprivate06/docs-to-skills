import { mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { main } from "../src/cli.js";
import { defaultConfig, parseConfig, ConfigError } from "../src/config.js";
import { FetchError, HttpClient } from "../src/sources/http.js";
import { FIXTURE_LOCAL } from "./helpers/server.js";

describe("CLI", () => {
  it("builds from a local folder and prints JSON", async () => {
    const out = mkdtempSync(join(tmpdir(), "d2s-cli-"));
    const writes: string[] = [];
    const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      writes.push(String(chunk));
      return true;
    });
    try {
      const code = await main(["build", "--dir", FIXTURE_LOCAL, "--title", "Widgets", "--out", out, "--json"]);
      expect(code).toBe(0);
    } finally {
      spy.mockRestore();
    }
    const result = JSON.parse(writes.join("")) as { pages: number; changed: boolean };
    expect(result.pages).toBe(3);
    expect(result.changed).toBe(true);
    expect(readFileSync(join(out, "llms.txt"), "utf8")).toMatch(/^# Widgets/);
  });

  it("init writes a config that parses", async () => {
    const dir = mkdtempSync(join(tmpdir(), "d2s-init-"));
    const file = join(dir, "docs-to-skills.config.json");
    expect(await main(["init", "--config", file, "--quiet"])).toBe(0);
    expect(() => parseConfig(JSON.parse(readFileSync(file, "utf8")))).not.toThrow();
    expect(await main(["init", "--config", file, "--quiet"])).toBe(1);
  });
});

describe("config validation", () => {
  it("accepts the example config shipped in examples/", () => {
    const raw = JSON.parse(readFileSync(new URL("../examples/docs-to-skills.config.json", import.meta.url), "utf8"));
    const config = parseConfig(raw);
    expect(config.name).toBe("example-docs");
    expect(config.http.allowPrivateNetwork).toBe(false);
  });

  it("rejects bad input with clear errors", () => {
    expect(() => parseConfig(null)).toThrow(ConfigError);
    expect(() => parseConfig({ title: "x" })).toThrow(/source/);
    expect(() => parseConfig({ title: "x", source: { type: "crawl", startUrl: "ftp://a" } })).toThrow(/http/);
    expect(() => parseConfig({ title: "x", source: { type: "sitemap", url: "nope" } })).toThrow(/valid URL/);
    expect(() => parseConfig({ title: "x", name: "Bad Name", source: { type: "local", dir: "." } })).toThrow(/name/);
    expect(() => parseConfig({ title: "x", source: { type: "local", dir: "." }, summarize: { provider: "magic" } })).toThrow(/provider/);
    expect(() => parseConfig({ title: "x", source: { type: "local", dir: "." }, http: { delayMs: -1 } })).toThrow(/delayMs/);
  });
});

describe("HttpClient", () => {
  async function serve(handler: (n: number, res: import("node:http").ServerResponse) => void) {
    let n = 0;
    const server = createServer((req, res) => {
      if (req.url === "/robots.txt") return void res.writeHead(404).end();
      handler(++n, res);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return { base, close: () => new Promise<void>((r) => server.close(() => r())), count: () => n };
  }
  const cfg = { ...defaultConfig({ title: "t", source: { type: "local", dir: "." } }).http, delayMs: 0, allowPrivateNetwork: true };

  it("retries 5xx responses with backoff", async () => {
    const s = await serve((n, res) => (n < 3 ? res.writeHead(503).end() : res.writeHead(200, { "content-type": "text/html" }).end("<p>ok</p>")));
    try {
      const r = await new HttpClient({ ...cfg, retries: 2 }).get(`${s.base}/page`);
      expect(r.body).toBe("<p>ok</p>");
      expect(s.count()).toBe(3);
    } finally {
      await s.close();
    }
  });

  it("enforces the response size cap", async () => {
    const s = await serve((_n, res) => res.writeHead(200, { "content-type": "text/html" }).end("x".repeat(5000)));
    try {
      await expect(new HttpClient({ ...cfg, maxBytes: 1000, retries: 0 }).get(`${s.base}/big`)).rejects.toThrow(FetchError);
    } finally {
      await s.close();
    }
  });

  it("treats a robots.txt 5xx as disallow-all", async () => {
    const server = createServer((req, res) => (req.url === "/robots.txt" ? res.writeHead(500).end() : res.writeHead(200).end("x")));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      await expect(new HttpClient({ ...cfg, retries: 0 }).get(`${base}/a`)).rejects.toThrow(/robots/);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
