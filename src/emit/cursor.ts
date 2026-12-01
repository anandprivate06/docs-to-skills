import { compileTemplate } from "../template.js";
import { truncate } from "../util.js";
import { finalize, loadTemplate, type OutputFile, splitTopic } from "./common.js";
import type { EmitContext } from "./context.js";

/**
 * Cursor project rules (`.cursor/rules/*.mdc`): front matter with description / globs / alwaysApply.
 * With an empty `globs` and `alwaysApply: false` the rules are "Apply Intelligently": the agent reads
 * the description and pulls the rule in when relevant.
 */
export const DEFAULT_CURSOR_TEMPLATE = `---
description: {{ruleDescription}}
globs: {{globs}}
alwaysApply: {{alwaysApply}}
---

# {{title}}: {{topic.title}}{{#if multipart}} (part {{part}} of {{parts}}){{/if}}

{{topic.description}}

{{#each units}}
## {{title | oneline}}{{#if part}} (part {{part}}){{/if}}

Source: {{url}}

{{markdown}}

{{/each}}
`;

export const DEFAULT_CURSOR_INDEX_TEMPLATE = `---
description: {{ruleDescription}}
globs: {{globs}}
alwaysApply: {{alwaysApply}}
---

# {{title}}

{{summary}}

Documentation rules for {{title}}:

{{#each rules}}
- @{{file}}: {{description | oneline}}
{{/each}}
`;

/** Front matter values are written unquoted (as Cursor does); keep them on one line and free of YAML-breaking sequences. */
export function mdcValue(text: string, max = 500): string {
  return truncate(text.replace(/:\s/g, " - ").replace(/^[\s>|&*!%@`'"[\]{}#,?-]+/, ""), max);
}

export async function emitCursor(ctx: EmitContext): Promise<OutputFile[]> {
  const cfg = ctx.config.emit.cursor;
  if (!cfg.enabled) return [];
  const dir = cfg.dir.replace(/\/+$/, "");
  const tpl = compileTemplate(await loadTemplate(cfg.template, cfg.templateFile, ctx.baseDir, DEFAULT_CURSOR_TEMPLATE));
  const files: OutputFile[] = [];
  const rules: { file: string; description: string }[] = [];

  for (const topic of ctx.topics) {
    // Rule title is "#", pages are "##", so page headings shift down one level.
    const parts = splitTopic(topic, cfg.maxRuleBytes, 1);
    parts.forEach((units, i) => {
      const file = `${dir}/${ctx.name}-${topic.slug}${parts.length > 1 ? `-${i + 1}` : ""}.mdc`;
      const ruleDescription = mdcValue(
        `${ctx.title} docs - ${topic.title}${parts.length > 1 ? ` (part ${i + 1})` : ""}. ${topic.description}`,
      );
      files.push({
        path: file,
        content: finalize(
          tpl({
            title: ctx.title,
            topic,
            units,
            part: i + 1,
            parts: parts.length,
            multipart: parts.length > 1,
            ruleDescription,
            globs: cfg.globs,
            alwaysApply: cfg.alwaysApply,
          }),
        ),
      });
      rules.push({ file: file.split("/").pop() as string, description: ruleDescription });
    });
  }

  const index = compileTemplate(DEFAULT_CURSOR_INDEX_TEMPLATE)({
    title: ctx.title,
    summary: ctx.summary,
    rules,
    ruleDescription: mdcValue(`Index of the ${ctx.title} documentation rules. ${ctx.description}`),
    globs: cfg.globs,
    alwaysApply: cfg.alwaysApply,
  });
  files.unshift({ path: `${dir}/${ctx.name}-index.mdc`, content: finalize(index) });
  return files;
}
