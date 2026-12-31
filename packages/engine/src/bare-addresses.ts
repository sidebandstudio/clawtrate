// Where a web address a bot wrote bare in its words ends, for both apps. GitHub's rule runs an
// address on to the next space, and Chinese and Japanese put none after their punctuation.
import type { Link, Nodes, PhrasingContent, Root, Text } from "mdast";

/**
 * Where such an address ends: at CJK punctuation, a full-width form or a closing curly quote. Only
 * the start of a run of marks is tried, so a long run stays quick. It also ends a host at `。`, which
 * a browser reads as a dot there: an address followed by a new sentence is far more common.
 */
const END =
  /(?<![?!.,:;*_~'"])[?!.,:;*_~'"]*[\u2018-\u201f\u3000-\u3003\u3008-\u3011\u3014-\u301b\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]/;

const ADDRESS = /(?:https?:\/\/|(?<![\w.])www\.)\S/i;

/** The words of an address written bare, or null for any other link: `<…>` says where it ends. */
function bareWords({ children, position, url }: Link): string | null {
  const [only] = children;
  if (children.length !== 1 || only?.type !== "text" || !/^https?:/i.test(url)) return null;
  if (position && position.end.offset! - position.start.offset! !== only.value.length) return null;
  return only.value.search(ADDRESS) === 0 ? only.value : null;
}

/** `node`, a part of a bare address, as `value`, which begins `from` characters into it. */
function part({ position }: Link, value: string, from: number): Text {
  if (!position) return { type: "text", value };
  const at = (by: number) => ({
    ...position.start,
    column: position.start.column + by,
    offset: position.start.offset! + by,
  });
  return { type: "text", value, position: { start: at(from), end: at(from + value.length) } };
}

function ended(link: Link, words: string): PhrasingContent[] {
  const parts: PhrasingContent[] = [];
  let from = 0;
  while (from < words.length) {
    const rest = words.slice(from);
    // What follows the punctuation can hold the next address.
    const next = rest.search(ADDRESS);
    const address = next === 0;
    const end = address ? rest.search(END) : next;
    const text = part(link, end < 0 ? rest : rest.slice(0, end), from);
    if (address) {
      const url = /^www\./i.test(text.value) ? `http://${text.value}` : text.value;
      parts.push({
        ...link,
        url,
        children: [text],
        ...(text.position && { position: text.position }),
      });
    } else parts.push(text);
    from += text.value.length;
  }
  return parts;
}

/** Ends each bare address in `tree` at the punctuation after it, which stays as words. */
export function endBareAddresses(tree: Root): void {
  const stack: Nodes[] = [tree];
  for (let node = stack.pop(); node; node = stack.pop()) {
    if (!("children" in node)) continue;
    const children: Nodes[] = node.children;
    stack.push(...children);
    if (!children.some((child) => child.type === "link")) continue;
    node.children = children.flatMap((child): Nodes[] => {
      const words = child.type === "link" ? bareWords(child) : null;
      return words !== null && END.test(words) ? ended(child as Link, words) : [child];
    }) as typeof node.children;
  }
}
