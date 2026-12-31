// What a person gave a bot on the fixture's engine (#3857), kept in memory as the engine keeps it:
// the files in each bot's `references/`, and the skills made from a reference. Its memory items
// saved from one are the fixture's memory, listed with where each came from.
import type { BotReferences, BridgeCommand, MemoryItems, ReferenceOrigin } from "@clawtrate/core";

type ReferenceCommand = Extract<
  BridgeCommand,
  {
    type:
      | "listBotReferences"
      | "checkBotReferences"
      | "readBotReference"
      | "addBotReference"
      | "removeBotReference";
  }
>;

export const REFERENCE_COMMANDS: readonly string[] = [
  "listBotReferences",
  "checkBotReferences",
  "readBotReference",
  "addBotReference",
  "removeBotReference",
] satisfies ReferenceCommand["type"][];

const GONE = "That file is no longer in the bot's files.";

export function referenceCommands(
  now: () => number,
  memory: (botId: string) => Promise<MemoryItems>,
) {
  const files = new Map<string, Map<string, { text: string; addedAt: number }>>();
  const steps = new Map<
    string,
    Map<string, { description: string; from: ReferenceOrigin; addedAt: number }>
  >();
  const of = <T>(map: Map<string, Map<string, T>>, botId: string) => {
    let kept = map.get(botId);
    if (!kept) map.set(botId, (kept = new Map()));
    return kept;
  };
  return {
    /** A skill made or removed: one made from a reference is listed with it. */
    noteSkill(command: Extract<BridgeCommand, { type: "addBotSkill" | "removeBotSkill" }>) {
      const kept = of(steps, command.botId);
      if (command.type === "removeBotSkill") kept.delete(command.name);
      else if (command.from !== undefined)
        kept.set(command.name, {
          description: command.description,
          from: command.from,
          addedAt: now(),
        });
    },
    async run(command: ReferenceCommand): Promise<unknown> {
      const kept = of(files, command.botId);
      switch (command.type) {
        case "listBotReferences": {
          const { items } = await memory(command.botId);
          return {
            files: [...kept].map(([name, file]) => ({
              name,
              size: new TextEncoder().encode(file.text).length,
              addedAt: file.addedAt,
            })),
            memory: items.flatMap((item) =>
              item.source.by === "person" && item.source.from !== undefined
                ? [
                    {
                      id: item.id,
                      ...(item.revision === undefined ? {} : { revision: item.revision }),
                      scope: item.scope,
                      ...(item.taskId === undefined ? {} : { taskId: item.taskId }),
                      text: item.text,
                      from: item.source.from,
                      updatedAt: item.updatedAt,
                    },
                  ]
                : [],
            ),
            steps: [...of(steps, command.botId)].map(([name, each]) => ({
              name,
              ...each,
            })),
          } satisfies BotReferences;
        }
        case "checkBotReferences":
          return {
            files: command.names.flatMap((name) => {
              const file = kept.get(name);
              return file ? [{ name, addedAt: file.addedAt, now: "here" as const }] : [];
            }),
          };
        case "readBotReference": {
          const file = kept.get(command.name);
          if (!file) throw new Error(GONE);
          return { name: command.name, text: file.text };
        }
        case "addBotReference":
          if ([...kept.keys()].some((name) => name.toLowerCase() === command.name.toLowerCase()))
            throw new Error(
              `This bot already has a file named ${command.name}. Remove it first, or give yours another name.`,
            );
          kept.set(command.name, { text: command.text, addedAt: now() });
          return;
        case "removeBotReference": {
          const file = kept.get(command.name);
          if (!file) throw new Error(GONE);
          if (command.listed !== undefined && command.listed.addedAt !== file.addedAt)
            throw new Error("That file changed, so it wasn't removed.");
          kept.delete(command.name);
          return;
        }
      }
    },
  };
}
