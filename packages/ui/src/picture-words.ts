/** "Looked at 4 pictures", "Looked at 1 picture". */
export function lookedAtWords(count: number): string {
  return `Looked at ${count} ${count === 1 ? "picture" : "pictures"}`;
}
