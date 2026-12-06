import { Extension } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { VARIABLE_PATTERN } from "@/lib/snippets";

/**
 * Marks `{{variables}}` in the editor: known ones show their value on hover,
 * unknown ones are underlined in red. Decorations only, nothing is saved.
 */
const key = new PluginKey<DecorationSet>("snippetHighlights");

function build(doc: PMNode, values: Map<string, string>) {
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (!node.isText || !node.text?.includes("{{")) return;
    for (const match of node.text.matchAll(VARIABLE_PATTERN)) {
      const from = pos + (match.index ?? 0);
      const value = values.get(match[1]);
      decorations.push(
        Decoration.inline(from, from + match[0].length, {
          class: value === undefined ? "snippet-var snippet-var-unknown" : "snippet-var",
          title: value === undefined ? `Variabel “${match[1]}” tidak ada di Snippet; pembaca melihat teks ini apa adanya.` : `Pembaca melihat: ${value}`,
        }),
      );
    }
  });
  return DecorationSet.create(doc, decorations);
}

export const SnippetHighlights = Extension.create<{ values: Map<string, string> }>({
  name: "snippetHighlights",
  addOptions: () => ({ values: new Map() }),
  addProseMirrorPlugins() {
    const values = this.options.values;
    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: (_, state) => build(state.doc, values),
          apply: (tr, old) => (tr.docChanged ? build(tr.doc, values) : old),
        },
        props: { decorations: (state) => key.getState(state) },
      }),
    ];
  },
});
