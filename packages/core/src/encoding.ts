// Text sizes as they travel: UTF-8 bytes, counted without TextEncoder so core
// needs no platform global for it.

export function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.codePointAt(i)!;
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code > 0xffff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}
