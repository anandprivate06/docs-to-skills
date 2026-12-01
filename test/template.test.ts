import { describe, expect, it } from "vitest";
import { renderTemplate, TemplateError } from "../src/template.js";

describe("template engine", () => {
  it("renders variables, nested paths and filters", () => {
    expect(renderTemplate("{{ a.b }}|{{x | upper}}|{{d | yaml}}", { a: { b: 1 }, x: "hi", d: 'say "x": y' })).toBe(
      '1|HI|"say \\"x\\": y"',
    );
    expect(renderTemplate("{{t | truncate 5}}", { t: "abcdefgh" })).toBe("abcd…");
    expect(renderTemplate('{{missing | default "n/a"}}', {})).toBe("n/a");
    expect(renderTemplate("{{s | oneline}}", { s: " a\n\n b " })).toBe("a b");
  });

  it("supports each/if/unless/else with loop metadata and parent scope lookup", () => {
    const tpl = "{{#each items}}{{@number}}.{{name}}@{{root}}{{#unless @last}},{{/unless}}{{/each}}";
    expect(renderTemplate(tpl, { root: "R", items: [{ name: "a" }, { name: "b" }] })).toBe("1.a@R,2.b@R");
    expect(renderTemplate("{{#each xs}}x{{else}}empty{{/each}}", { xs: [] })).toBe("empty");
    expect(renderTemplate("{{#if a}}yes{{else}}no{{/if}}", { a: "" })).toBe("no");
    expect(renderTemplate("{{#each xs}}[{{this}}]{{/each}}", { xs: [1, 2] })).toBe("[1][2]");
  });

  it("drops lines that only hold block tags", () => {
    const tpl = "start\n{{#each xs}}\n- {{this}}\n{{/each}}\nend\n";
    expect(renderTemplate(tpl, { xs: ["a", "b"] })).toBe("start\n- a\n- b\nend\n");
  });

  it("reports malformed templates", () => {
    expect(() => renderTemplate("{{#each x}}", {})).toThrow(TemplateError);
    expect(() => renderTemplate("{{/if}}", {})).toThrow(TemplateError);
    expect(() => renderTemplate("{{#loop x}}{{/loop}}", {})).toThrow(TemplateError);
    expect(() => renderTemplate("{{x | nope}}", { x: 1 })).toThrow(TemplateError);
  });
});
