// Mac virtual key codes for the keys the bot can press (computer-actions.ts). The driver uses
// these codes regardless of the active layout. 128 and 129 are the console's two mouse buttons.
const letters = [
  0, 11, 8, 2, 14, 3, 5, 4, 34, 38, 40, 37, 46, 45, 31, 35, 12, 15, 1, 17, 32, 9, 13, 7, 16, 6,
];
const functions = [122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111];
const keys = new Map<string, number>([
  ["enter", 36],
  ["tab", 48],
  ["space", 49],
  ["backspace", 51],
  ["delete", 51],
  ["escape", 53],
  ["cmd", 55],
  ["shift", 56],
  ["alt", 58],
  ["ctrl", 59],
  ["home", 115],
  ["pageup", 116],
  ["end", 119],
  ["pagedown", 121],
  ["left", 123],
  ["right", 124],
  ["down", 125],
  ["up", 126],
]);
letters.forEach((code, index) => keys.set(String.fromCharCode(97 + index), code));
functions.forEach((code, index) => keys.set(`f${index + 1}`, code));

/** Only the codes this action can hold. A chord releases its key first, then modifiers in reverse. */
export function releaseCodes(name: string, args: Record<string, unknown>): number[] {
  if (name === "drag") return [128];
  if (name === "click") return [args.button === "right" ? 129 : 128];
  if (name === "type_text" && typeof args.text === "string") {
    // The desktop driver sends Unicode on key 0, except for Return and Tab.
    const codes = [];
    if (/[^\r\n\t]/.test(args.text)) codes.push(0);
    if (/[\r\n]/.test(args.text)) codes.push(36);
    if (args.text.includes("\t")) codes.push(48);
    return codes;
  }
  if (name !== "press_key" || !Array.isArray(args.modifiers)) return [];
  const chord = [...new Set(args.modifiers), args.key];
  const codes: number[] = [];
  for (const key of chord.reverse()) {
    const code = typeof key === "string" ? keys.get(key) : undefined;
    if (code !== undefined && !codes.includes(code)) codes.push(code);
  }
  return codes;
}
