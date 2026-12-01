import { type AnyNode, type Element, isTag, isText } from "domhandler";

/**
 * A compound selector without combinators: `tag`, `#id`, `.class`, `[attr]`, `[attr=value]`
 * and combinations like `div.content[role=main]`. Comma lists are supported by `parseSelectorList`.
 */
export interface SimpleSelector {
  tag?: string;
  id?: string;
  classes: string[];
  attrs: { name: string; value?: string }[];
}

export function parseSelector(input: string): SimpleSelector {
  const sel: SimpleSelector = { classes: [], attrs: [] };
  const s = input.trim();
  const re = /([a-zA-Z][a-zA-Z0-9-]*)|#([\w-]+)|\.([\w-]+)|\[\s*([\w:-]+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]*)))?\s*\]/gy;
  let m: RegExpExecArray | null;
  let consumed = 0;
  while ((m = re.exec(s)) !== null) {
    consumed = re.lastIndex;
    if (m[1] !== undefined && consumed - m[0].length === 0) sel.tag = m[1].toLowerCase();
    else if (m[1] !== undefined) throw new Error(`unsupported selector "${input}"`);
    else if (m[2] !== undefined) sel.id = m[2];
    else if (m[3] !== undefined) sel.classes.push(m[3]);
    else if (m[4] !== undefined) sel.attrs.push({ name: m[4].toLowerCase(), value: m[5] ?? m[6] ?? m[7] });
  }
  if (consumed !== s.length || s.length === 0) {
    throw new Error(`unsupported selector "${input}" (only tag, #id, .class and [attr=value] are supported)`);
  }
  return sel;
}

export function parseSelectorList(list: string | string[]): SimpleSelector[] {
  const items = Array.isArray(list) ? list : list.split(",");
  return items.map((s) => s.trim()).filter(Boolean).map(parseSelector);
}

export function matches(el: Element, sel: SimpleSelector): boolean {
  if (sel.tag && el.name.toLowerCase() !== sel.tag) return false;
  if (sel.id && el.attribs.id !== sel.id) return false;
  if (sel.classes.length > 0) {
    const cls = (el.attribs.class ?? "").split(/\s+/);
    if (!sel.classes.every((c) => cls.includes(c))) return false;
  }
  for (const a of sel.attrs) {
    const v = el.attribs[a.name];
    if (v === undefined) return false;
    if (a.value !== undefined && v !== a.value) return false;
  }
  return true;
}

export function matchesAnySelector(el: Element, sels: SimpleSelector[]): boolean {
  return sels.some((s) => matches(el, s));
}

/** Depth-first search for the first element matching the selector. */
export function findFirst(nodes: AnyNode[], sel: SimpleSelector): Element | undefined {
  for (const n of nodes) {
    if (!isTag(n)) continue;
    if (matches(n, sel)) return n;
    const found = findFirst(n.children, sel);
    if (found) return found;
  }
  return undefined;
}

export function findAll(nodes: AnyNode[], pred: (el: Element) => boolean, out: Element[] = []): Element[] {
  for (const n of nodes) {
    if (!isTag(n)) continue;
    if (pred(n)) out.push(n);
    findAll(n.children, pred, out);
  }
  return out;
}

/** Remove matching elements in place. */
export function removeMatching(nodes: AnyNode[], sels: SimpleSelector[]): void {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i] as AnyNode;
    if (!isTag(n)) continue;
    if (matchesAnySelector(n, sels)) {
      nodes.splice(i, 1);
      continue;
    }
    removeMatching(n.children, sels);
  }
}

export function textContent(node: AnyNode): string {
  if (isText(node)) return node.data;
  if (isTag(node)) return node.children.map(textContent).join("");
  if ("children" in node && Array.isArray(node.children)) return (node.children as AnyNode[]).map(textContent).join("");
  return "";
}
