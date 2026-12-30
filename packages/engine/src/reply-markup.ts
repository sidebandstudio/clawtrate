/** CommonMark can split a document on blank lines. The whole reply is one code block. */
export function replyDocument(source: string) {
  const start = /^\s*(?:<!doctype\s+html\s*>\s*)?<(html|svg)\b/i.exec(source)?.[1]?.toLowerCase();
  return start && /<\/(html|svg)>\s*$/i.exec(source)?.[1]?.toLowerCase() === start
    ? start
    : undefined;
}
