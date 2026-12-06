import type { JSONContent } from "@tiptap/core";

/**
 * Snippets (settings key `snippets`, managed at /admin/snippets):
 *
 * - Variables: a short value written as `{{key}}` anywhere in a page body
 *   (text, code blocks, block attributes such as card titles or link hrefs).
 * - Blocks: reusable content written in Markdown/MDX, placed in a page as a
 *   `snippet` node (`<Snippet name="key" />` in Markdown).
 *
 * Pages keep the placeholders; readers get the values. `expandSnippets` runs
 * wherever a page body leaves for readers (lib/data/*, the preview, PDF,
 * exports, llms-full.txt, Tanya AI, archived versions), so changing a value
 * once changes it on every page. Page titles and descriptions are not expanded.
 */
export type SnippetVariable = { key: string; value: string; note: string };
export type SnippetBlock = { key: string; title: string; markdown: string; content: JSONContent; updatedAt: string };
export type SnippetSettings = { variables: SnippetVariable[]; blocks: SnippetBlock[] };

export const EMPTY_SNIPPETS: SnippetSettings = { variables: [], blocks: [] };

/** Lower-case letters, digits, "-" and "_", starting with a letter. Shared by variables and blocks. */
export const SNIPPET_KEY = /^[a-z][a-z0-9_-]{0,39}$/;

/** `{{ key }}` (spaces allowed inside the braces). */
export const VARIABLE_PATTERN = /\{\{\s*([a-z][a-z0-9_-]{0,39})\s*\}\}/g;

export const variableToken = (key: string) => `{{${key}}}`;

export type SnippetLibrary = { variables: Map<string, string>; blocks: Map<string, JSONContent[]> };

export function snippetLibrary(settings: SnippetSettings): SnippetLibrary {
  return {
    variables: new Map(settings.variables.map((v) => [v.key, v.value])),
    blocks: new Map(settings.blocks.map((b) => [b.key, b.content.content ?? []])),
  };
}

/** Replaces known `{{key}}`s; unknown ones stay as written so the mistake is visible. */
export function fillVariables(text: string, variables: Map<string, string>): string {
  if (!text.includes("{{")) return text;
  return text.replace(VARIABLE_PATTERN, (whole, key: string) => variables.get(key) ?? whole);
}

function fillAttrs<T extends Record<string, unknown> | undefined>(attrs: T, variables: Map<string, string>): T {
  if (!attrs) return attrs;
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(attrs)) {
    if (typeof value === "string" && value.includes("{{")) {
      next[name] = fillVariables(value, variables);
      changed = true;
    } else if (Array.isArray(value) && value.some((item) => item && typeof item === "object")) {
      // e.g. a hero's buttons: [{ label, href }]
      next[name] = value.map((item) => (item && typeof item === "object" ? fillAttrs(item as Record<string, unknown>, variables) : item));
      changed = true;
    } else next[name] = value;
  }
  return (changed ? next : attrs) as T;
}

function expandNodes(nodes: JSONContent[], library: SnippetLibrary, depth: number): JSONContent[] {
  return nodes.flatMap((node): JSONContent[] => {
    if (node.type === "snippet") {
      const key = typeof node.attrs?.name === "string" ? node.attrs.name : "";
      const block = library.blocks.get(key);
      // A missing block shows nothing; a block may use variables and other blocks (not itself, 3 levels at most).
      if (!block || depth >= 3) return [];
      return expandNodes(block, library, depth + 1);
    }
    const next: JSONContent = { ...node };
    if (typeof node.text === "string") next.text = fillVariables(node.text, library.variables);
    if (node.attrs) next.attrs = fillAttrs(node.attrs, library.variables);
    if (node.marks) next.marks = node.marks.map((mark) => (mark.attrs ? { ...mark, attrs: fillAttrs(mark.attrs, library.variables) } : mark));
    if (node.content) next.content = expandNodes(node.content, library, depth);
    return [next];
  });
}

/** The page body as readers see it: variables filled in, snippet blocks replaced by their content. */
export function expandSnippets(doc: JSONContent, library: SnippetLibrary): JSONContent {
  if (!library.variables.size && !library.blocks.size && !hasSnippets(doc)) return doc;
  return { ...doc, content: expandNodes(doc.content ?? [], library, 0) };
}

/** Whether a body uses a block snippet or any `{{…}}` (unused libraries skip the walk). */
function hasSnippets(doc: JSONContent): boolean {
  return JSON.stringify(doc).includes('"snippet"');
}

/** Keys used in a body: `{{variables}}` and block names (usage counts on /admin/snippets). */
export function snippetKeysIn(doc: JSONContent): { variables: Set<string>; blocks: Set<string> } {
  const variables = new Set<string>();
  const blocks = new Set<string>();
  const json = JSON.stringify(doc);
  for (const match of json.matchAll(VARIABLE_PATTERN)) variables.add(match[1]);
  const walk = (nodes: JSONContent[] | undefined) => {
    for (const node of nodes ?? []) {
      if (node.type === "snippet" && typeof node.attrs?.name === "string") blocks.add(node.attrs.name);
      walk(node.content);
    }
  };
  walk(doc.content);
  return { variables, blocks };
}
