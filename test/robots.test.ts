import { describe, expect, it } from "vitest";
import { parseRobots } from "../src/sources/robots.js";

describe("parseRobots", () => {
  const txt = `
# comment
User-agent: *
Disallow: /private/
Allow: /private/public
Disallow: /*.pdf$
Crawl-delay: 2

User-agent: docs-to-skills
User-agent: other
Disallow: /only-us/

Sitemap: https://example.com/sitemap.xml
`;

  it("uses the * group for unknown agents with longest-match semantics", () => {
    const r = parseRobots(txt, "SomeBot/1.0");
    expect(r.isAllowed("/")).toBe(true);
    expect(r.isAllowed("/private/x")).toBe(false);
    expect(r.isAllowed("/private/public/page")).toBe(true);
    expect(r.isAllowed("/file.pdf")).toBe(false);
    expect(r.isAllowed("/file.pdf?x=1")).toBe(true);
    expect(r.crawlDelaySec).toBe(2);
    expect(r.sitemaps).toEqual(["https://example.com/sitemap.xml"]);
  });

  it("uses the specific group when the product token matches (groups may list several agents)", () => {
    const r = parseRobots(txt, "docs-to-skills/0.1");
    expect(r.isAllowed("/private/x")).toBe(true);
    expect(r.isAllowed("/only-us/a")).toBe(false);
    expect(r.crawlDelaySec).toBeUndefined();
  });

  it("allow wins ties and empty disallow allows everything", () => {
    const r = parseRobots("User-agent: *\nDisallow: /a\nAllow: /a\n", "x");
    expect(r.isAllowed("/a")).toBe(true);
    expect(parseRobots("User-agent: *\nDisallow:\n", "x").isAllowed("/anything")).toBe(true);
  });

  it("always allows /robots.txt and treats missing rules as allowed", () => {
    const r = parseRobots("User-agent: *\nDisallow: /\n", "x");
    expect(r.isAllowed("/robots.txt")).toBe(true);
    expect(r.isAllowed("/docs")).toBe(false);
    expect(parseRobots("", "x").isAllowed("/x")).toBe(true);
  });
});
