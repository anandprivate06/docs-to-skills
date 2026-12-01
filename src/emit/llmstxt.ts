import { compileTemplate } from "../template.js";
import { finalize, loadTemplate, type OutputFile } from "./common.js";
import type { EmitContext } from "./context.js";

/** llms.txt per https://llmstxt.org: H1, blockquote summary, optional details, H2 sections with link lists. */
export const DEFAULT_LLMS_TXT_TEMPLATE = `# {{title}}

> {{summary | oneline}}

{{#if fullPath}}
The full text of every page is in [{{fullPath}}]({{fullPath}}).
{{/if}}

{{#each topics}}
## {{title}}

{{#each pages}}
- [{{title | oneline}}]({{url}}){{#if description}}: {{description | oneline | truncate 200}}{{/if}}
{{/each}}

{{/each}}
`;

export const DEFAULT_LLMS_FULL_TEMPLATE = `# {{title}}

> {{summary | oneline}}

{{#each pages}}
---

# {{title | oneline}}

Source: {{url}}

{{markdown}}

{{/each}}
`;

export async function emitLlmsTxt(ctx: EmitContext): Promise<OutputFile[]> {
  const cfg = ctx.config.emit.llmsTxt;
  if (!cfg.enabled) return [];
  const tpl = compileTemplate(await loadTemplate(cfg.template, cfg.templateFile, ctx.baseDir, DEFAULT_LLMS_TXT_TEMPLATE));
  const data = {
    title: ctx.title,
    summary: ctx.summary,
    description: ctx.description,
    source: ctx.source,
    fullPath: cfg.fullPath || "",
    topics: ctx.topics,
    pages: ctx.pages,
  };
  const files: OutputFile[] = [{ path: cfg.path, content: finalize(tpl(data)) }];
  if (cfg.fullPath) {
    const full = compileTemplate(await loadTemplate(cfg.fullTemplate, cfg.fullTemplateFile, ctx.baseDir, DEFAULT_LLMS_FULL_TEMPLATE));
    files.push({ path: cfg.fullPath, content: finalize(full(data)) });
  }
  return files;
}
