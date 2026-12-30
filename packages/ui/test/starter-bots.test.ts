// First setup's starter bots (#1879, F-676): the Create label counts the bots, ticking keeps the
// listed order, the group is offered only where the first bot can be made as it is, the starters
// are made only after the first bot is made whole, one that fails leaves the next to be made, and
// none is sent a first message.
import {
  STARTER_BOTS,
  type BotCreationState,
  type BridgeCommand,
  type ClawtrateBridge,
  type StarterBot,
  type StarterBotId,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  createFirstAndStarters,
  createLabel,
  finishStarter,
  makeStarter,
  NOT_CONFIRMED,
  settleCutShort,
  StarterGroup,
  startersOffered,
  tryStarterAgain,
  withHeldPartial,
  STARTERS_HEADING,
  withStarter,
  type StarterRow,
  type StarterUse,
} from "../src/bots/starters.tsx";

const use: StarterUse = {
  account: "acme:work",
  provider: "acme",
  model: "dev-1",
  effort: "medium",
  stamp: { gatewayId: "gateway-a", target: 1 },
};

/**
 * A bridge that records what is sent, and makes or refuses each bot by name, leaving those in
 * `half` without their job until a Finish.
 */
function bridgeFor(refuse: readonly string[] = [], half: readonly string[] = []) {
  const sent: BridgeCommand[] = [];
  const bridge = {
    invoke: async (command: BridgeCommand) => {
      sent.push(command);
      if (command.type === "finishBot") {
        if (refuse.includes(command.botId)) throw new Error("The gateway didn't answer in time.");
        return { botId: command.botId, missing: [] };
      }
      if (command.type !== "createBot") return undefined;
      if (refuse.includes(command.name)) throw new Error("The gateway didn't answer in time.");
      const botId = command.name.toLowerCase();
      return { botId, missing: half.includes(command.name) ? ["job"] : [] };
    },
    send: async (command: BridgeCommand) => {
      sent.push(command);
    },
  } as unknown as Pick<ClawtrateBridge, "invoke" | "send">;
  return { bridge, sent };
}

const ready = { admin: true, here: true, ready: true, account: true, recovering: false };

describe("F-676: starter bots at first setup", () => {
  it("F-676: Create's label counts the first bot and each ticked starter", () => {
    expect(createLabel(0)).toBe("Create bot");
    expect(createLabel(1)).toBe("Create 2 bots");
    expect(createLabel(2)).toBe("Create 3 bots");
  });

  it("F-676: ticking and unticking keeps the starters in their listed order", () => {
    let ticked: StarterBotId[] = [];
    ticked = withStarter(ticked, "keeper", true);
    ticked = withStarter(ticked, "sol", true);
    expect(ticked).toEqual(["sol", "keeper"]);
    ticked = withStarter(ticked, "sol", true);
    expect(ticked).toEqual(["sol", "keeper"]);
    ticked = withStarter(ticked, "sol", false);
    expect(ticked).toEqual(["keeper"]);
  });

  it("F-676: every starter is offered unticked, as a named group of checkboxes", () => {
    const html = renderToStaticMarkup(
      createElement(StarterGroup, {
        ticked: [],
        rows: null,
        disabled: false,
        onTick: () => {},
        onRetry: () => {},
      }),
    );
    expect(html).toContain('role="group"');
    expect(html).toContain(`id="b-starters-title">${STARTERS_HEADING}</h3>`);
    expect(html.match(/type="checkbox"/g)).toHaveLength(STARTER_BOTS.length);
    expect(html).not.toContain("checked");
    for (const starter of STARTER_BOTS) {
      expect(html).toContain(starter.name);
      expect(html).toContain(starter.line);
    }
  });

  it("F-676: starters are hidden without admin, off the sheet's gateway, and while the first bot is recovered", () => {
    expect(startersOffered(ready)).toBe(true);
    expect(startersOffered({ ...ready, admin: false })).toBe(false);
    expect(startersOffered({ ...ready, here: false })).toBe(false);
    expect(startersOffered({ ...ready, ready: false })).toBe(false);
    expect(startersOffered({ ...ready, account: false })).toBe(false);
    expect(startersOffered({ ...ready, recovering: true })).toBe(false);
  });

  it("F-676: starters are created only after the first bot is made whole, in order", async () => {
    const order: string[] = [];
    const make = async (starter: StarterBot): Promise<StarterRow> => {
      order.push(starter.id);
      return { at: "added" };
    };
    const notMade = await createFirstAndStarters({
      first: async () => {
        order.push("first");
        return null;
      },
      starters: ["sol", "keeper"],
      make,
      report: () => {},
      goOn: () => true,
    });
    expect(notMade).toBeNull();
    expect(order).toEqual(["first"]);

    order.length = 0;
    const made = await createFirstAndStarters({
      first: async () => {
        await Promise.resolve();
        order.push("first");
        return "juniper";
      },
      starters: ["sol", "keeper"],
      make,
      report: () => {},
      goOn: () => true,
    });
    expect(made).toEqual({ botId: "juniper", allAdded: true });
    expect(order).toEqual(["first", "sol", "keeper"]);
  });

  it("F-676: a failed starter shows Try again and doesn't stop the next one", async () => {
    const { bridge, sent } = bridgeFor(["Sol"]);
    const rows: Partial<Record<StarterBotId, StarterRow>> = {};
    const made = await createFirstAndStarters({
      first: async () => "juniper",
      starters: ["sol", "keeper"],
      make: (starter) => makeStarter(bridge, starter, use, "data:image/png;base64,AA=="),
      report: (id, row) => {
        rows[id] = row;
      },
      goOn: () => true,
    });
    expect(made).toEqual({ botId: "juniper", allAdded: false });
    expect(rows).toEqual({
      sol: { at: "failed", reason: "The gateway didn't answer in time." },
      keeper: { at: "added" },
    });
    expect(sent.flatMap((command) => (command.type === "createBot" ? [command.name] : []))).toEqual(
      ["Sol", "Keeper"],
    );
    // A failed create lets go only a plain failure, never a bot the gateway left to finish.
    expect(sent[1]).toEqual({ type: "dismissBotCreation", failedOnly: true });

    const html = renderToStaticMarkup(
      createElement(StarterGroup, {
        ticked: ["sol", "keeper"],
        rows,
        disabled: true,
        onTick: () => {},
        onRetry: () => {},
      }),
    );
    expect(html).not.toContain('type="checkbox"');
    expect(html).toContain("Couldn’t add Sol. The gateway didn&#x27;t answer in time.");
    expect(html).toContain('aria-label="Try again to add Sol"');
    expect(html).not.toContain("Try again to add Keeper");
    expect(html).toContain("Added");
    expect(html).not.toContain("Scout");
  });

  it("F-676: a starter is made with its job on the first bot's account, and no setup message", async () => {
    const { bridge, sent } = bridgeFor();
    const scout = STARTER_BOTS.find((starter) => starter.id === "scout")!;
    expect(await makeStarter(bridge, scout, use, "data:image/png;base64,AA==")).toEqual({
      at: "added",
    });
    expect(sent).toEqual([
      {
        type: "createBot",
        name: "Scout",
        avatar: "data:image/png;base64,AA==",
        account: "acme:work",
        provider: "acme",
        model: "dev-1",
        effort: "medium",
        job: scout.job,
        stamp: use.stamp,
      },
      { type: "dismissBotCreation" },
    ]);
  });

  it("#6564: a starter is sent the first bot's choice in words, to ask first or not", async () => {
    const scout = STARTER_BOTS.find((starter) => starter.id === "scout")!;
    for (const permissions of ["full", "ask"] as const) {
      const { bridge, sent } = bridgeFor();
      await makeStarter(bridge, scout, { ...use, permissions }, "data:image/png;base64,AA==");
      expect(sent[0]).toMatchObject({ type: "createBot", name: "Scout", permissions });
    }
    // One that gives none sends none, and the engine's own answer stands: it asks.
    const { bridge, sent } = bridgeFor();
    await makeStarter(bridge, scout, use, "data:image/png;base64,AA==");
    expect(sent[0]).not.toHaveProperty("permissions");
  });

  it("F-676: an unfinished starter keeps its creation, and no other is tried until it is finished", async () => {
    const { bridge, sent } = bridgeFor([], ["Sol"]);
    const rows: Partial<Record<StarterBotId, StarterRow>> = {};
    const made = await createFirstAndStarters({
      first: async () => "juniper",
      starters: ["sol", "keeper"],
      make: (starter) => makeStarter(bridge, starter, use, "data:image/png;base64,AA=="),
      report: (id, row) => {
        rows[id] = row;
      },
      goOn: () => true,
    });
    expect(made).toEqual({ botId: "juniper", allAdded: false });
    expect(rows).toEqual({
      sol: { at: "unfinished", botId: "sol" },
      keeper: { at: "waiting" },
    });
    expect(settleCutShort(["sol", "keeper"], rows)).toEqual(rows);
    // Sol's creation is the gateway's record for Finish: it isn't let go, and Keeper isn't sent.
    expect(sent.map((command) => command.type)).toEqual(["createBot"]);

    const html = renderToStaticMarkup(
      createElement(StarterGroup, {
        ticked: ["sol", "keeper"],
        rows,
        disabled: true,
        onTick: () => {},
        onRetry: () => {},
      }),
    );
    expect(html).toContain("Sol was added but not finished.");
    expect(html).toContain('aria-label="Finish adding Sol"');
    expect(html).not.toContain("Try again to add Keeper");
    // Keeper isn't at fault: it waits, in no warning colour, with nothing to do.
    expect(html).toContain(">Waiting<");
    expect(html).not.toContain("Couldn’t add Keeper");
  });

  it("F-676: Finish finishes an unfinished starter by its id, and lets its creation go once whole", async () => {
    const { bridge, sent } = bridgeFor();
    expect(await finishStarter(bridge, "sol", use.stamp)).toEqual({ at: "added" });
    expect(sent).toEqual([
      { type: "finishBot", botId: "sol", stamp: use.stamp },
      { type: "dismissBotCreation" },
    ]);

    const refused = bridgeFor(["sol"]);
    expect(await finishStarter(refused.bridge, "sol", use.stamp)).toEqual({
      at: "unfinished",
      botId: "sol",
      reason: "The gateway didn't answer in time.",
    });
    expect(refused.sent.map((command) => command.type)).toEqual(["finishBot"]);
  });

  it("F-676: starters a dropped connection left unsettled can be tried again", () => {
    expect(
      settleCutShort(["scout", "sol", "keeper"], {
        scout: { at: "added" },
        sol: { at: "creating" },
      }),
    ).toEqual({
      scout: { at: "added" },
      sol: { at: "failed", reason: NOT_CONFIRMED },
      keeper: { at: "failed", reason: NOT_CONFIRMED },
    });
  });

  it("F-676: a starter left unfinished as the connection drops keeps its id for Finish", async () => {
    const { bridge } = bridgeFor([], ["Sol"]);
    let connected = true;
    const rows: Partial<Record<StarterBotId, StarterRow>> = {};
    const made = await createFirstAndStarters({
      first: async () => "juniper",
      starters: ["sol", "keeper"],
      make: async (starter) => {
        const row = await makeStarter(bridge, starter, use, "data:image/png;base64,AA==");
        connected = false;
        return row;
      },
      report: (id, row) => {
        rows[id] = row;
      },
      goOn: () => connected,
    });
    expect(made).toEqual({ botId: "juniper", allAdded: false });
    expect(settleCutShort(["sol", "keeper"], rows)).toEqual({
      sol: { at: "unfinished", botId: "sol" },
      keeper: { at: "waiting" },
    });
    // Once nothing is unfinished, one still waiting can only be tried again.
    expect(
      settleCutShort(["sol", "keeper"], { sol: { at: "added" }, keeper: { at: "waiting" } }),
    ).toEqual({
      sol: { at: "added" },
      keeper: { at: "failed", reason: NOT_CONFIRMED },
    });
  });

  it("F-676: Try again keeps an unfinished answer that comes back after the connection changed", async () => {
    const { bridge } = bridgeFor([], ["Sol"]);
    const rows: Partial<Record<StarterBotId, StarterRow>> = {};
    const report = (id: StarterBotId, row: StarterRow) => {
      rows[id] = row;
    };
    const sol = { at: "failed", reason: NOT_CONFIRMED } as const;
    await tryStarterAgain("sol", sol, {
      make: (starter) => makeStarter(bridge, starter, use, "data:image/png;base64,AA=="),
      finish: (botId) => finishStarter(bridge, botId, use.stamp),
      report,
    });
    expect(rows.sol).toEqual({ at: "unfinished", botId: "sol" });
    // Its next try finishes it by that id rather than making it again.
    await tryStarterAgain("sol", rows.sol, {
      make: async () => ({ at: "failed", reason: "made again" }),
      finish: (botId) => finishStarter(bridge, botId, use.stamp),
      report,
    });
    expect(rows.sol).toEqual({ at: "added" });
  });

  it("F-676: a failed starter the core holds as made but unfinished is given its Finish", () => {
    const sol = STARTER_BOTS.find((each) => each.id === "sol")!;
    const held: BotCreationState = {
      name: "Sol",
      job: sol.job,
      status: "partial",
      slow: false,
      botId: "sol",
      error: null,
      missing: ["identity"],
      uncertain: false,
    };
    const rows: Partial<Record<StarterBotId, StarterRow>> = {
      sol: { at: "failed", reason: "The connection to the gateway was lost." },
      keeper: {
        at: "failed",
        reason: "Sol exists already: finish it rather than create it again.",
      },
    };
    expect(withHeldPartial(rows, held)).toEqual({
      ...rows,
      sol: { at: "unfinished", botId: "sol" },
    });
    expect(withHeldPartial(rows, { ...held, status: "failed" })).toBe(rows);
    expect(withHeldPartial(rows, { ...held, job: "Something else entirely." })).toBe(rows);
    // Another bot of the starter's name, such as the person's first bot, is not the starter (#2385).
    const { job: _, ...named } = held;
    expect(withHeldPartial(rows, named)).toBe(rows);
    expect(withHeldPartial(rows, { ...named, job: "Keeps the person's notes." })).toBe(rows);
    expect(withHeldPartial({ sol: { at: "added" } }, held)).toEqual({ sol: { at: "added" } });
  });
});
