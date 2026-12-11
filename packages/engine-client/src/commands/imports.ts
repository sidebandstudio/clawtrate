// Bringing bots over from another product's home on the engine's computer (`import.*`): the homes
// it found, one home's bots page by page, start and stop, how a run ended, and undo, which removes
// the bots that run made. How far a run has come reaches the screens with each shell.
import { MAX_IMPORT_BOTS, type ImportBotPreview, type ImportProduct } from "@clawtrate/core";
import type { EngineClient } from "../client.ts";
import { EngineRefusal } from "../requests.ts";
import type { Handlers } from "../session.ts";

type Counts = Record<string, number>;

// The engine's reads, as `packages/engine/src/import/work.ts` gives them.
interface Home {
  id: string;
  product: ImportProduct;
  name: string;
  readable: boolean;
  why?: "folder" | "settings";
}
interface PreviewBot extends Omit<ImportBotPreview, "new"> {
  files: number;
  picture: string;
  new?: ImportBotPreview["new"];
}
interface PreviewPage {
  product: ImportProduct;
  name: string;
  bots: PreviewBot[];
  next: number | null;
}
interface Result {
  id: string;
  status: "running" | "done" | "failed" | "stopped";
  startedAt: number;
  /** `made` when that run made the bot, absent when it only filled one already here. */
  bots: {
    source: string;
    botId: string | null;
    made?: true;
    came: Counts;
    left: Counts;
    routinesNotRun?: string[];
  }[];
}
interface Listed {
  botId: string;
  pausedReason: "person" | "imported" | "bot-removed" | null;
}
type Cursor = { at: number; id: string };

/** How many routines of each bot are paused because they came over, by `pausedReason` alone. */
async function pausedByBot(client: EngineClient): Promise<Map<string, number>> {
  const paused = new Map<string, number>();
  let after: Cursor | null = null;
  do {
    const page = (await client.read("checkins.list", {
      limit: 200,
      ...(after === null ? {} : { after }),
    })) as { checkIns: Listed[]; next: Cursor | null };
    for (const each of page.checkIns) {
      if (each.pausedReason === "imported")
        paused.set(each.botId, (paused.get(each.botId) ?? 0) + 1);
    }
    after = page.next;
  } while (after !== null);
  return paused;
}

export const IMPORT_COMMANDS = {
  async importHomes({ path }, { client }) {
    const { homes } = (await client.read("import.homes", path === undefined ? {} : { path })) as {
      homes: Home[];
    };
    return homes.map(({ id, product, name, readable, why }) => ({
      id,
      product,
      name,
      readable,
      ...(readable || (why !== "folder" && why !== "settings") ? {} : { why }),
    }));
  },
  async importPreview({ home, path }, { client }) {
    const bots: ImportBotPreview[] = [];
    let product: ImportProduct = home.startsWith("hermes") ? "hermes" : "openclaw";
    let after: number | null = 0;
    while (after !== null && bots.length < MAX_IMPORT_BOTS) {
      const page = (await client.read("import.preview", {
        home,
        ...(path === undefined ? {} : { path }),
        after,
      })) as PreviewPage;
      product = page.product;
      for (const bot of page.bots) {
        const { source, name, skills, schedules, chats, left, before } = bot;
        bots.push({
          source,
          name,
          ...(typeof bot.model === "string" ? { model: bot.model } : {}),
          skills,
          schedules,
          chats,
          left,
          before,
          ...pick(bot.new),
        });
      }
      after = page.next;
    }
    return { product, bots: bots.slice(0, MAX_IMPORT_BOTS) };
  },
  async importStart({ home, path, bots, agent, pictures }, { client }) {
    const { made } = await client.command("import.start", {
      home,
      ...(path === undefined ? {} : { path }),
      bots,
      agent,
      ...(pictures === undefined ? {} : { pictures }),
    });
    return { importId: made[0] ?? "" };
  },
  async importStop({ importId }, { client }) {
    await client.command("import.stop", { importId });
  },
  async importResult({ importId }, { client }) {
    const result = (await client.read("import.result", { importId })) as Result;
    const paused = await pausedByBot(client);
    return {
      id: result.id,
      status: result.status,
      // A bot the run made but that isn't ready (`left` has its `bot<Status>`) isn't here to open,
      // though the engine gives its id for Undo.
      bots: result.bots.map(({ source, botId: given, came, left, routinesNotRun }) => {
        const botId = Object.keys(left).some((code) => /^bot[A-Z]/.test(code)) ? null : given;
        return {
          source,
          botId,
          came,
          left,
          paused: botId === null ? 0 : (paused.get(botId) ?? 0),
          ...(routinesNotRun === undefined ? {} : { routinesNotRun }),
        };
      }),
    };
  },
  // The bots of `sources` the run made, each removed with its chats and routines. Made by the run
  // is the engine's record (`made`), never a screen's. One an earlier run made, which this run only
  // added to, stays; one already gone is left as it is.
  async importUndo({ importId, sources }, { client }) {
    const result = (await client.read("import.result", { importId })) as Result;
    const chosen = new Set(sources);
    for (const bot of result.bots) {
      if (bot.made !== true || bot.botId === null || !chosen.has(bot.source)) continue;
      try {
        await client.command("bot.remove", { botId: bot.botId });
      } catch (error) {
        if (!(error instanceof EngineRefusal)) throw error;
      }
    }
  },
} satisfies Handlers;

const pick = (since: ImportBotPreview["new"]): Pick<ImportBotPreview, "new"> =>
  since === undefined
    ? {}
    : {
        new: {
          files: since.files,
          skills: since.skills,
          chats: since.chats,
          schedules: since.schedules,
        },
      };
