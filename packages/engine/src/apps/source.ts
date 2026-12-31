import { compileSource } from "../tools/page.ts";
import { ToolRefusal } from "../tools/tool.ts";
import type { AppSource } from "../wire/frames.ts";
import type { KeptAppSource } from "./reads.ts";

/** Each compiled document has the page's libraries in it, so only a few are kept. */
const KEPT = 8;

/**
 * Compiles an app's source as it is read, so an app made long ago runs with what this engine has.
 * A version's source never changes: its document is made once while it is among the last read.
 */
export function compiledSources() {
  const documents = new Map<string, string>();
  return async (
    appId: string,
    { kind, source, n, collections }: KeptAppSource,
  ): Promise<{ value: AppSource } | { refused: string }> => {
    const key = `${appId} ${n}`;
    try {
      const document = documents.get(key) ?? (await compileSource(kind, source, true));
      documents.delete(key);
      documents.set(key, document);
      if (documents.size > KEPT) documents.delete(documents.keys().next().value!);
      return { value: { n, source: document, collections } };
    } catch (error) {
      if (error instanceof ToolRefusal) return { refused: error.message };
      throw error;
    }
  };
}
