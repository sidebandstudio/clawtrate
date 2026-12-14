// Which tasks' `autoLabel` is their name: the keys the gateway gives a task Clawtrate creates.

/** Whether a task's `autoLabel` is its name (`generatedName`): only then does Clawtrate write it. */
export function namedInAutoLabel(key: string): boolean {
  return /^agent:[^:]+:dashboard:/u.test(key);
}
