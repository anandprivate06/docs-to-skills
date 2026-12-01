import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Config, parseConfig } from "../src/config.js";
import { fromCrawl } from "../src/sources/crawl.js";
import { HttpClient } from "../src/sources/http.js";
import { fromLocal } from "../src/sources/local.js";
import { fromSitemap, parseSitemap } from "../src/sources/sitemap.js";
import type { SourceContext } from "../src/sources/types.js";
import { urlKey } from "../src/sources/types.js";
import { silentLogger } from "../src/util.js";
import { FIXTURE_LOCAL, type FixtureServer, startFixtureServer } from "./helpers/server.js";

let server: FixtureServer;
beforeAll(async () => {
  server = await startFixtureServer();
});
afterAll(async () => {
  await server.close();
});

function ctxFor(config: Config, baseDir = process.cwd()): SourceContext {
  return { config, baseDir, http: new HttpClient(config.http, silentLogger), cache: new Map(), log: silentLogger };
}

describe("crawl source", () => {
  it("crawls same-origin pages under the start path, respects robots.txt and noindex", async () => {
    const config = parseConfig({ title: "Acme", source: { type: "crawl", startUrl: `${server.base}/docs/` }, http: { delayMs: 0, allowPrivateNetwork: true } });
    server.requests.length = 0;
    const res = await fromCrawl(ctxFor(config));
    const paths = res.pages.map((p) => new URL(p.url).pathname).sort();
    expect(paths).toEqual([
      "/docs/",
      "/docs/api/client",
      "/docs/api/errors",
      "/docs/guides/configuration",
      "/docs/guides/install",
      "/docs/guides/install-copy",
    ]);
    // robots.txt fetched first, private page never requested
    expect(server.requests[0]?.path).toBe("/robots.txt");
    expect(server.requests.some((r) => r.path.startsWith("/docs/private"))).toBe(false);
    expect(res.skipped).toContainEqual({ url: `${server.base}/docs/private/secret`, reason: "disallowed by robots.txt" });
    expect(res.skipped).toContainEqual({ url: `${server.base}/docs/hidden`, reason: "noindex" });
    // off-origin and outside-prefix links are never requested
    expect(server.requests.some((r) => r.path.startsWith("/blog"))).toBe(false);
    expect(server.requests.every((r) => r.userAgent.startsWith("docs-to-skills/"))).toBe(true);
  });

  it("stops at maxPages and honours exclude globs", async () => {
    const config = parseConfig({
      title: "Acme",
      source: { type: "crawl", startUrl: `${server.base}/docs/`, maxPages: 3 },
      exclude: ["/docs/api/**"],
      http: { delayMs: 0, allowPrivateNetwork: true },
    });
    const res = await fromCrawl(ctxFor(config));
    expect(res.pages).toHaveLength(3);
    expect(res.pages.some((p) => p.url.includes("/api/"))).toBe(false);
  });

  it("rate-limits requests to the same host", async () => {
    const config = parseConfig({
      title: "Acme",
      source: { type: "crawl", startUrl: `${server.base}/docs/`, maxPages: 3 },
      http: { delayMs: 60, allowPrivateNetwork: true },
    });
    server.requests.length = 0;
    await fromCrawl(ctxFor(config));
    const times = server.requests.map((r) => r.at);
    for (let i = 1; i < times.length; i++) {
      expect((times[i] as number) - (times[i - 1] as number)).toBeGreaterThanOrEqual(50);
    }
  });

  it("can ignore robots.txt when configured", async () => {
    const config = parseConfig({
      title: "Acme",
      source: { type: "crawl", startUrl: `${server.base}/docs/private/secret` },
      http: { delayMs: 0, respectRobots: false, allowPrivateNetwork: true },
    });
    const res = await fromCrawl(ctxFor(config));
    expect(res.pages.map((p) => p.title)).toEqual(["Secret"]);
  });
});

describe("sitemap source", () => {
  it("parses urlsets and indexes with entities", () => {
    const parsed = parseSitemap("<urlset><url><loc>https://a.test/x?a=1&amp;b=2</loc><lastmod>2026-01-01</lastmod></url></urlset>");
    expect(parsed).toEqual({ kind: "urlset", entries: [{ loc: "https://a.test/x?a=1&b=2", lastmod: "2026-01-01" }] });
    expect(parseSitemap("<sitemapindex><sitemap><loc>/s.xml</loc></sitemap></sitemapindex>").kind).toBe("index");
  });

  it("follows the index, filters off-origin/non-HTML/disallowed URLs", async () => {
    const config = parseConfig({ title: "Acme", source: { type: "sitemap", url: `${server.base}/sitemap.xml` }, http: { delayMs: 0, allowPrivateNetwork: true } });
    const res = await fromSitemap(ctxFor(config));
    const paths = res.pages.map((p) => new URL(p.url).pathname + new URL(p.url).search);
    expect(paths).toContain("/docs/");
    expect(paths).toContain("/docs/guides/install");
    expect(paths).not.toContain("/docs/private/secret");
    const reasons = Object.fromEntries(res.skipped.map((s) => [s.url, s.reason]));
    expect(reasons["https://elsewhere.example/docs/x"]).toBe("different origin");
    expect(reasons[`${server.base}/docs/logo.png`]).toBe("not an HTML page");
    expect(reasons[`${server.base}/docs/private/secret`]).toBe("disallowed by robots.txt");
    expect(res.pages.find((p) => p.url.endsWith("/docs/guides/install"))?.sitemapLastmod).toBe("2026-11-02");
  });
});

describe("local source", () => {
  it("reads Markdown and MDX, skips drafts, derives paths and titles", async () => {
    const config = parseConfig({ title: "Widgets", source: { type: "local", dir: FIXTURE_LOCAL, baseUrl: "https://widgets.test/docs" } });
    const res = await fromLocal(ctxFor(config));
    const byPath = Object.fromEntries(res.pages.map((p) => [p.path, p]));
    expect(Object.keys(byPath).sort()).toEqual(["/", "/guides/install", "/reference/cli"]);
    expect(byPath["/guides/install"]?.title).toBe("Install widgets");
    expect(byPath["/guides/install"]?.url).toBe("https://widgets.test/docs/guides/install");
    expect(byPath["/reference/cli"]?.title).toBe("CLI reference");
    expect(byPath["/"]?.description).toBe("Widgets render charts from JSON.");
    expect(res.skipped.map((s) => s.reason)).toContain("draft");
  });
});

describe("urlKey", () => {
  it("normalises fragments, tracking params, trailing slashes and index.html", () => {
    expect(urlKey("https://a.test/docs/?utm_source=x#top")).toBe("https://a.test/docs");
    expect(urlKey("https://a.test/docs/index.html")).toBe("https://a.test/docs");
    expect(urlKey("https://a.test/?b=1&a=2")).toBe("https://a.test/?a=2&b=1");
  });
});
