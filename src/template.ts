/**
 * A tiny logic-less template language (Mustache/Handlebars subset), so every emitter output is configurable:
 *
 *   {{ path.to.value }}               insert a value (no HTML escaping: output is Markdown/YAML)
 *   {{ value | yaml }}                filters: yaml, json, upper, lower, trim, oneline, truncate N, default "x"
 *   {{#each items}}...{{else}}...{{/each}}   iterate; inside: {{this}}, {{@index}}, {{@number}}, {{@first}}, {{@last}}
 *   {{#if value}}...{{else}}...{{/if}}       truthy test (empty arrays and empty strings are falsy)
 *   {{#unless value}}...{{/unless}}
 *
 * Block tags on a line of their own do not leave blank lines behind.
 */

type Node =
  | { type: "text"; value: string }
  | { type: "var"; expr: string }
  | { type: "each" | "if" | "unless"; expr: string; body: Node[]; alt: Node[] };

export class TemplateError extends Error {
  override name = "TemplateError";
}

const TAG = /\{\{\s*([#/]?)\s*([^}]*?)\s*\}\}/g;

function stripStandalone(src: string): string {
  return src.replace(/^[ \t]*(\{\{\s*(?:[#/][^}]*|else)\s*\}\})[ \t]*\r?\n/gm, "$1");
}

function parse(src: string): Node[] {
  const root: Node[] = [];
  const stack: { node: Extract<Node, { body: Node[] }>; inAlt: boolean }[] = [];
  const target = (): Node[] => {
    const top = stack[stack.length - 1];
    if (!top) return root;
    return top.inAlt ? top.node.alt : top.node.body;
  };
  let last = 0;
  for (const m of src.matchAll(TAG)) {
    const idx = m.index ?? 0;
    if (idx > last) target().push({ type: "text", value: src.slice(last, idx) });
    last = idx + m[0].length;
    const sigil = m[1];
    const body = (m[2] ?? "").trim();
    if (sigil === "#") {
      const [kw, ...rest] = body.split(/\s+/);
      if (kw !== "each" && kw !== "if" && kw !== "unless") throw new TemplateError(`unknown block {{#${kw}}}`);
      const node = { type: kw, expr: rest.join(" "), body: [], alt: [] } as Extract<Node, { body: Node[] }>;
      target().push(node);
      stack.push({ node, inAlt: false });
    } else if (sigil === "/") {
      const top = stack.pop();
      if (!top || top.node.type !== body) throw new TemplateError(`unexpected {{/${body}}}`);
    } else if (body === "else") {
      const top = stack[stack.length - 1];
      if (!top) throw new TemplateError("{{else}} outside a block");
      top.inAlt = true;
    } else {
      target().push({ type: "var", expr: body });
    }
  }
  if (last < src.length) target().push({ type: "text", value: src.slice(last) });
  if (stack.length > 0) throw new TemplateError(`unclosed {{#${stack[stack.length - 1]?.node.type}}}`);
  return root;
}

type Scope = Record<string, unknown>[];

function lookup(scopes: Scope, path: string): unknown {
  if (path === "this" || path === ".") return scopes[scopes.length - 1]?.this;
  const parts = path.split(".");
  const first = parts[0] as string;
  for (let i = scopes.length - 1; i >= 0; i--) {
    const s = scopes[i] as Record<string, unknown>;
    let base: unknown;
    if (first === "this") base = s.this;
    else if (first in s) base = s[first];
    else if (s.this && typeof s.this === "object" && first in (s.this as object)) base = (s.this as Record<string, unknown>)[first];
    else continue;
    let cur = base;
    for (const p of parts.slice(1)) {
      if (cur === null || cur === undefined) return undefined;
      cur = (cur as Record<string, unknown>)[p];
    }
    return cur;
  }
  return undefined;
}

function truthy(v: unknown): boolean {
  if (Array.isArray(v)) return v.length > 0;
  return Boolean(v);
}

function toStr(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(v);
}

/** Quote a string as a YAML scalar. JSON strings are valid YAML double-quoted scalars. */
export function yamlString(s: string): string {
  return JSON.stringify(s);
}

function parseArg(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const t = raw.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) return t.slice(1, -1);
  return t;
}

function applyFilter(value: unknown, filter: string): unknown {
  const m = /^(\w+)(?:\s+(.+))?$/.exec(filter.trim());
  if (!m) throw new TemplateError(`bad filter "${filter}"`);
  const name = m[1];
  const arg = parseArg(m[2]);
  switch (name) {
    case "yaml":
      return typeof value === "string" ? yamlString(value) : JSON.stringify(value ?? null);
    case "json":
      return JSON.stringify(value ?? null);
    case "upper":
      return toStr(value).toUpperCase();
    case "lower":
      return toStr(value).toLowerCase();
    case "trim":
      return toStr(value).trim();
    case "oneline":
      return toStr(value).replace(/\s+/g, " ").trim();
    case "truncate": {
      const n = Number(arg ?? "200");
      const s = toStr(value);
      return s.length > n ? `${s.slice(0, Math.max(0, n - 1)).trimEnd()}…` : s;
    }
    case "default":
      return truthy(value) ? value : (arg ?? "");
    default:
      throw new TemplateError(`unknown filter "${name}"`);
  }
}

function evalExpr(scopes: Scope, expr: string): unknown {
  const [head, ...filters] = splitFilters(expr);
  let value = lookup(scopes, (head ?? "").trim());
  for (const f of filters) value = applyFilter(value, f);
  return value;
}

/** Split on `|` that are not inside quotes. */
function splitFilters(expr: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  for (const c of expr) {
    if (quote) {
      if (c === quote) quote = null;
      cur += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      cur += c;
    } else if (c === "|") {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  out.push(cur);
  return out;
}

function renderNodes(nodes: Node[], scopes: Scope): string {
  let out = "";
  for (const n of nodes) {
    switch (n.type) {
      case "text":
        out += n.value;
        break;
      case "var":
        out += toStr(evalExpr(scopes, n.expr));
        break;
      case "if":
      case "unless": {
        const t = truthy(evalExpr(scopes, n.expr));
        out += renderNodes((n.type === "if" ? t : !t) ? n.body : n.alt, scopes);
        break;
      }
      case "each": {
        const list = evalExpr(scopes, n.expr);
        if (!Array.isArray(list) || list.length === 0) {
          out += renderNodes(n.alt, scopes);
          break;
        }
        list.forEach((item, i) => {
          out += renderNodes(n.body, [
            ...scopes,
            { this: item, "@index": i, "@number": i + 1, "@first": i === 0, "@last": i === list.length - 1 },
          ]);
        });
        break;
      }
    }
  }
  return out;
}

export interface CompiledTemplate {
  (data: Record<string, unknown>): string;
}

export function compileTemplate(src: string): CompiledTemplate {
  const ast = parse(stripStandalone(src));
  return (data) => renderNodes(ast, [data]);
}

export function renderTemplate(src: string, data: Record<string, unknown>): string {
  return compileTemplate(src)(data);
}
