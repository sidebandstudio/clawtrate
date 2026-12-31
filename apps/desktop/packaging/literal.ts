// Imports nothing, so that a check can run in a checkout with nothing installed (windows-beta.ts).

/**
 * Whether `text` holds `value` as one static string literal, delimiters included, in any spelling
 * a bundler emits: double quotes, single quotes, or a template literal with nothing interpolated.
 * Read as text only; nothing in the bundle is run.
 */
export function holdsLiteral(text: string, value: string): boolean {
  const escaped = (quote: string) =>
    value
      .replace(/\\/g, "\\\\")
      .replace(/\n/g, "\\n")
      .replace(/\r/g, "\\r")
      .replaceAll(quote, `\\${quote}`);
  const template = escaped("`").replace(/\$\{/g, "\\${");
  return [JSON.stringify(value), `'${escaped("'")}'`, `\`${template}\``].some((literal) =>
    text.includes(literal),
  );
}
