import { compileTemplate } from "../template.js";
import { finalize, loadTemplate, type OutputFile, splitTopic } from "./common.js";
import type { EmitContext } from "./context.js";

/**
 * Claude Code / Agent Skills folder:
 *   <dir>/<name>/SKILL.md            front matter (name, description) + index of reference files
 *   <dir>/<name>/references/*.md     topic files, each under the size budget
 * See https://agentskills.io/specification and https://code.claude.com/docs/en/skills.
 */
export const DEFAULT_SKILL_TEMPLATE = `---
name: {{name}}
description: {{description | yaml}}
---

# {{title}}

{{summary}}

## How to use this skill

1. Pick the reference file whose topic matches the task from the index below.
2. Read only that file; search it for the heading you need instead of reading everything.
3. Prefer this documentation over prior knowledge, and cite the page's Source URL.

## Reference files

{{#each references}}
- [{{file}}]({{file}}): **{{title}}** ({{pageLabel}}). {{description | oneline}}
{{/each}}
{{#if pageIndex}}

## Page index

{{#each pageIndex}}
- {{title | oneline}}: \`{{file}}\`
{{/each}}
{{/if}}
`;

export const DEFAULT_REFERENCE_TEMPLATE = `# {{topic.title}}{{#if multipart}} (part {{part}} of {{parts}}){{/if}}

{{topic.description}}

{{#each units}}
---

## {{title | oneline}}{{#if part}} (part {{part}}){{/if}}

Source: {{url}}

{{markdown}}

{{/each}}
`;

export async function emitSkill(ctx: EmitContext): Promise<OutputFile[]> {
  const cfg = ctx.config.emit.skill;
  if (!cfg.enabled) return [];
  const root = `${cfg.dir.replace(/\/+$/, "")}/${ctx.name}`.replace(/^\.?\//, "");
  const refTpl = compileTemplate(
    await loadTemplate(cfg.referenceTemplate, cfg.referenceTemplateFile, ctx.baseDir, DEFAULT_REFERENCE_TEMPLATE),
  );
  const skillTpl = compileTemplate(await loadTemplate(cfg.template, cfg.templateFile, ctx.baseDir, DEFAULT_SKILL_TEMPLATE));

  const files: OutputFile[] = [];
  const references: { file: string; title: string; description: string; pageCount: number; pageLabel: string }[] = [];
  const pageIndex: { title: string; file: string }[] = [];

  for (const topic of ctx.topics) {
    // Pages become "##" inside a reference file, so their own headings move down one level.
    const parts = splitTopic(topic, cfg.maxReferenceBytes, 1);
    parts.forEach((units, i) => {
      const file = `references/${topic.slug}${parts.length > 1 ? `-${i + 1}` : ""}.md`;
      const content = finalize(
        refTpl({ topic, units, part: i + 1, parts: parts.length, multipart: parts.length > 1 }),
      );
      files.push({ path: `${root}/${file}`, content });
      const pageTitles = [...new Set(units.map((u) => u.title))];
      references.push({
        file,
        title: parts.length > 1 ? `${topic.title} (part ${i + 1} of ${parts.length})` : topic.title,
        description: parts.length > 1 ? `${topic.description} Pages: ${pageTitles.join(", ")}.` : topic.description,
        pageCount: pageTitles.length,
        pageLabel: `${pageTitles.length} ${pageTitles.length === 1 ? "page" : "pages"}`,
      });
      for (const t of pageTitles) pageIndex.push({ title: t, file });
    });
  }

  const data = {
    name: ctx.name,
    title: ctx.title,
    summary: ctx.summary,
    description: ctx.description,
    source: ctx.source,
    references,
    pageIndex,
  };
  let skill = finalize(skillTpl(data));
  if (skill.split("\n").length > cfg.maxSkillLines) {
    // Keep SKILL.md small: drop the per-page index first.
    skill = finalize(skillTpl({ ...data, pageIndex: [] }));
  }
  files.unshift({ path: `${root}/SKILL.md`, content: skill });
  return files;
}
