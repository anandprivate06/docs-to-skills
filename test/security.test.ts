import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defaultConfig, parseConfig } from "../src/config.js";
import { fromCrawl } from "../src/sources/crawl.js";
import { HttpClient } from "../src/sources/http.js";
import { BlockedAddressError, checkLiteralHost, guardedLookup, isBlockedAddress } from "../src/sources/netguard.js";
import { fromSitemap } from "../src/sources/sitemap.js";
import { silentLogger } from "../src/util.js";

interface TestServer {
  base: string;
  hits: string[];
  close(): Promise<void>;
}

interface Reply {
  status: number;
  headers?: Record<string, string>;
  body?: string;
}

async function serve(handler: (path: string, base: string) => Reply): Promise<TestServer> {
  const hits: string[] = [];
  let base = "";
  const server: Server = createServer((req, res) => {
    const path = req.url ?? "/";
    hits.push(path);
    if (path === "/robots.txt") return void res.writeHead(404).end();
    const r = handler(path, base);
    res.writeHead(r.status, { "content-type": "text/html", ...r.headers }).end(r.body ?? "");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, hits, close: () => new Promise((resolve) => server.close(() => resolve())) };
}

const page = (body: string) => `<html><body><main><h1>T</h1><p>${body}</p></main></body></html>`;

describe("isBlockedAddress", () => {
  it.each([
    "127.0.0.1",
    "127.255.0.9",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "::1",
    "::",
    "fc00::1",
    "fd00:ec2::254",
    "fe80::1",
    "::ffff:127.0.0.1",
    "::ffff:169.254.169.254",
  ])("blocks %s", (ip) => expect(isBlockedAddress(ip)).toBe(true));

  it.each(["93.184.215.14", "172.32.0.1", "8.8.8.8", "2606:4700::1111", "::ffff:8.8.8.8"])("allows %s", (ip) =>
    expect(isBlockedAddress(ip)).toBe(false),
  );

  it("checks literal hosts and localhost", () => {
    expect(checkLiteralHost("169.254.169.254")).toMatch(/refusing/);
    expect(checkLiteralHost("[::1]")).toMatch(/refusing/);
    expect(checkLiteralHost("localhost")).toMatch(/refusing/);
    expect(checkLiteralHost("docs.example.com")).toBeUndefined();
  });

  it("rejects hostnames that resolve to loopback at connect time", async () => {
    const err = await new Promise<Error | null>((resolve) => guardedLookup("localhost", {}, (e) => resolve(e)));
    expect(err).toBeInstanceOf(BlockedAddressError);
  });
});

describe("SSRF guard in HttpClient", () => {
  let target: TestServer;
  beforeAll(async () => {
    target = await serve((path): Reply => {
      if (path === "/to-metadata") return { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } };
      if (path === "/to-private") return { status: 302, headers: { location: "http://10.0.0.5/admin" } };
      const m = /^\/loop\/(\d+)$/.exec(path);
      if (m) return { status: 302, headers: { location: `/loop/${Number(m[1]) + 1}` } };
      return { status: 200, body: page("ok") };
    });
  });
  afterAll(() => target.close());

  const http = (extra: Record<string, unknown> = {}) => ({
    ...defaultConfig({ title: "t", source: { type: "local", dir: "." } }).http,
    delayMs: 0,
    retries: 0,
    ...extra,
  });

  it("blocks 127.0.0.1 without --allow-private and never connects", async () => {
    const before = target.hits.length;
    await expect(new HttpClient(http()).get(`${target.base}/page`)).rejects.toThrow(/private\/loopback\/link-local/);
    expect(target.hits.length).toBe(before);
    await expect(new HttpClient(http({ allowPrivateNetwork: true })).get(`${target.base}/page`)).resolves.toMatchObject({ status: 200 });
  });

  // The test server lives on 127.0.0.1, so loopback is allowed here and everything else keeps the default policy.
  const allowLoopbackOnly = { isBlockedAddress: (ip: string) => ip !== "127.0.0.1" && isBlockedAddress(ip) };

  it("blocks a redirect to 169.254.169.254 even when the redirect policy allows other origins", async () => {
    const client = new HttpClient(http(), silentLogger, allowLoopbackOnly);
    await expect(client.get(`${target.base}/to-metadata`, { allowRedirect: () => undefined })).rejects.toThrow(/169\.254\.169\.254/);
    await expect(client.get(`${target.base}/to-private`, { allowRedirect: () => undefined })).rejects.toThrow(/10\.0\.0\.5/);
  });

  it("refuses cross-origin redirects by default", async () => {
    const client = new HttpClient(http({ allowPrivateNetwork: true }));
    await expect(client.get(`${target.base}/to-metadata`)).rejects.toThrow(/redirected different origin/);
  });

  it("enforces the redirect hop limit", async () => {
    const client = new HttpClient(http({ allowPrivateNetwork: true, maxRedirects: 3 }));
    const before = target.hits.filter((h) => h.startsWith("/loop/")).length;
    await expect(client.get(`${target.base}/loop/0`)).rejects.toThrow(/too many redirects/);
    expect(target.hits.filter((h) => h.startsWith("/loop/")).length - before).toBe(4);
    await expect(new HttpClient(http({ allowPrivateNetwork: true, maxRedirects: 5 })).get(`${target.base}/loop/10`)).rejects.toThrow(
      /too many redirects \(> 5\)/,
    );
  });
});

describe("SSRF guard in sources", () => {
  let other: TestServer;
  let site: TestServer;
  beforeAll(async () => {
    other = await serve(() => ({ status: 200, body: page("other origin") }));
    site = await serve((path, base): Reply => {
      if (path === "/docs/") return { status: 200, body: `<a href="/docs/out">out</a><a href="/docs/meta">m</a>${page("home")}` };
      if (path === "/docs/out") return { status: 301, headers: { location: `${other.base}/docs/x` } };
      if (path === "/docs/meta") return { status: 302, headers: { location: "http://169.254.169.254/" } };
      if (path === "/docs/outside") return { status: 302, headers: { location: `${base}/admin` } };
      if (path === "/sitemap.xml")
        return {
          status: 200,
          headers: { "content-type": "application/xml" },
          body: `<urlset><url><loc>${base}/docs/out</loc></url><url><loc>${base}/docs/meta</loc></url><url><loc>${base}/docs/</loc></url></urlset>`,
        };
      return { status: 404 };
    });
  });
  afterAll(async () => {
    await other.close();
    await site.close();
  });

  const ctx = (config: ReturnType<typeof parseConfig>) => ({
    config,
    baseDir: process.cwd(),
    http: new HttpClient(config.http, silentLogger),
    cache: new Map(),
    log: silentLogger,
  });

  it("crawl skips redirects to another origin or out of scope without requesting them", async () => {
    const config = parseConfig({
      title: "t",
      source: { type: "crawl", startUrl: `${site.base}/docs/` },
      http: { delayMs: 0, allowPrivateNetwork: true },
    });
    const res = await fromCrawl(ctx(config));
    expect(res.pages.map((p) => p.url)).toEqual([`${site.base}/docs/`]);
    const reasons = Object.fromEntries(res.skipped.map((s) => [s.url, s.reason]));
    expect(reasons[`${site.base}/docs/out`]).toMatch(/^redirected different origin/);
    expect(reasons[`${site.base}/docs/meta`]).toMatch(/^redirected different origin/);
    expect(other.hits).toEqual([]);
  });

  it("sitemap applies the same policy to every redirect hop", async () => {
    const config = parseConfig({
      title: "t",
      source: { type: "sitemap", url: `${site.base}/sitemap.xml` },
      http: { delayMs: 0, allowPrivateNetwork: true },
    });
    const res = await fromSitemap(ctx(config));
    expect(res.pages.map((p) => p.url)).toEqual([`${site.base}/docs/`]);
    expect(res.skipped.find((s) => s.url.endsWith("/docs/out"))?.reason).toMatch(/^redirected different origin/);
    expect(other.hits).toEqual([]);
  });

  it("sitemap with allowCrossOrigin still refuses metadata/private targets unless --allow-private", async () => {
    const config = parseConfig({
      title: "t",
      source: { type: "sitemap", url: `${site.base}/sitemap.xml`, allowCrossOrigin: true },
      http: { delayMs: 0, retries: 0 },
    });
    const c = { ...ctx(config), http: new HttpClient(config.http, silentLogger, { isBlockedAddress: (ip) => ip !== "127.0.0.1" && isBlockedAddress(ip) }) };
    const res = await fromSitemap(c);
    expect(res.skipped.find((s) => s.url.endsWith("/docs/meta"))?.reason).toMatch(/169\.254\.169\.254/);
  });

  it("sources refuse private start URLs by default", async () => {
    const config = parseConfig({ title: "t", source: { type: "crawl", startUrl: `${site.base}/docs/` }, http: { delayMs: 0, retries: 0 } });
    const before = site.hits.length;
    const res = await fromCrawl(ctx(config));
    expect(res.pages).toEqual([]);
    expect(res.skipped[0]?.reason).toMatch(/refusing/);
    expect(site.hits.length).toBe(before);
  });
});
