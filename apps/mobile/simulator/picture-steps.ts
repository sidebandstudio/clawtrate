import { shoot, steps, type Step } from "./harness.ts";

// Only a requested picture needs Maestro to stop here. Otherwise carry these commands
// into the next flow so the driver starts once for the whole interaction.
export async function beforePicture(
  name: string,
  commands: Step[],
  drawn?: "light" | "dark",
): Promise<Step[]> {
  if (!(await shoot())) return commands;
  await steps(name, commands);
  await shoot(name, drawn);
  return [];
}

export function capture(name: string, drawn?: "light" | "dark") {
  return (pending: Step[]) => beforePicture(name, pending, drawn);
}

/** Keep the picture beside the commands that put its screen in view. */
export async function picturedSteps(name: string, commands: (Step | ReturnType<typeof capture>)[]) {
  let pending: Step[] = [];
  for (const command of commands) {
    if (typeof command === "function") pending = await command(pending);
    else pending.push(command);
  }
  if (pending.length) await steps(name, pending);
}
