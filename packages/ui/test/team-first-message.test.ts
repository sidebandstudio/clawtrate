// The command receipt and the two lists can arrive separately. Drive each delivery explicitly.
import {
  emptyActivity,
  initialState,
  type Bot,
  type BotTeam,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type Task,
} from "@clawtrate/core";
import { createElement, type ReactElement } from "react";
import { expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { OpenTaskContext } from "../src/cards/context.tsx";
import { Composer } from "../src/Composer.tsx";
import { attachedAs, keptFilesOf, keepFiles } from "../src/kept-files.ts";
import { draftScopeOf } from "../src/legacy-drafts.ts";
import { BotTeamsSection } from "../src/settings/BotTeams.tsx";
import { ChatCovered } from "../src/settings-close.ts";
import { TeamSwitched, teamReceives } from "../src/team-chat/TeamStart.tsx";
import { ThreadLinksContext } from "../src/ThreadLink.tsx";
import {
  act,
  create,
  setUpRailWorld,
  textOf,
  type Instance,
  type Renderer,
} from "./rail-harness.ts";

setUpRailWorld();

const bots = ["Pip", "June", "Otto"].map(
  (name) => ({ id: name.toLowerCase(), name, permissions: "ask" }) as Bot,
);
const chosen: BotTeam = {
  id: "south",
  name: "Orders",
  revision: 2,
  chatKey: null,
  leadBotId: "pip",
  members: bots.map(({ id }) => ({ botId: id, role: "" })),
  route: "open",
  goal: null,
  example: "Count the boxes.",
};
const other = { ...chosen, id: "north", name: "Returns", chatKey: "north-chat" };
const ready = { ...chosen, chatKey: "shared" };
const old = { ...chosen, route: "lead" as const, chatKey: "private" };
const task = (team: BotTeam) =>
  ({
    key: team.chatKey,
    botId: "pip",
    title: team.name,
    updatedAt: 1,
    teamChat: {
      teamId: team.id,
      route: team.route,
      botIds: team.members.map((member) => member.botId),
      atWork: false,
    },
  }) as Task;

function world() {
  const original = [
    { key: "main", botId: "pip", isMain: true, updatedAt: 3 } as Task,
    task(old),
    task(other),
  ];
  let state: ClawtrateState = {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      connectedAt: 1,
      gatewayId: "engine",
      engine: true,
      botTeams: true,
      botTeamOpen: true,
      botTeamProposals: true,
      handTo: true,
      canManage: true,
      canOperate: true,
    },
    botTeams: [other, chosen],
    bots,
    tasksByBot: { pip: original },
  };
  const listeners = new Set<(next: ClawtrateState) => void>();
  const answer = Promise.withResolvers<{ botId: string; key: string }>();
  const commands: BridgeCommand[] = [];
  const opened: string[][] = [];
  const open = (botId: string, key: string, words?: string) =>
    void opened.push(words === undefined ? [botId, key] : [botId, key, words]);
  const bridge = {
    info: { kind: "desktop", engine: true, version: "1.0.0" },
    getState: () => state,
    subscribe(listener: (next: ClawtrateState) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    invoke: async (command: BridgeCommand) => {
      commands.push(command);
      if (command.type === "newTask") return { key: "proposal" };
      if (command.type === "openBotTeamChat") return answer.promise;
      if (command.type === "readComposerMenu") return [];
      if (command.type === "sendMessage") return { messageId: "sent" };
      throw new Error(command.type);
    },
  } as unknown as ClawtrateBridge;
  let tree: Renderer;
  const show = (children: ReactElement) =>
    act(async () => {
      const element = createElement(BridgeProvider, { bridge, children });
      if (tree) tree.update(element);
      else tree = create(element);
    });
  const find = (props: Record<string, unknown>) => tree.root.findAllByProps(props)[0]!;
  const byId = (id: string) => find({ "data-testid": id });
  const click = (button: Instance) =>
    act(async () => {
      expect(button.props.disabled).not.toBe(true);
      (button.props.onClick as (event: unknown) => void)({ detail: 1 });
    });
  return {
    commands,
    opened,
    show,
    byId,
    click,
    find,
    all: (props: Record<string, unknown>) => tree.root.findAllByProps(props),
    state: () => state,
    settings: () =>
      show(
        createElement(BotTeamsSection, {
          announce() {},
          openedAtRef: { current: chosen.id },
          onOpenTask: open,
          onOpenBot: () => {
            throw new Error("Unexpected navigation to Main");
          },
        }),
      ),
    banner: (covered = false, shown = task(old)) =>
      show(
        createElement(ChatCovered.Provider, {
          value: covered,
          children: createElement(OpenTaskContext.Provider, {
            value: (botId: string, key: string) => open(botId, key),
            children: createElement(TeamSwitched, { chat: shown.teamChat!, lead: bots[0]! }),
          }),
        }),
      ),
    pressBanner: () => click(byId("team-switched").findAll((node) => node.type === "button")[0]!),
    reply: () => act(async () => answer.resolve({ botId: "pip", key: "shared" })),
    publish: (
      team: BotTeam,
      listed?: Task,
      connection = state.connection,
      transcripts = state.transcripts,
      beside: Task[] = [],
    ) =>
      act(async () => {
        state = {
          ...state,
          connection,
          transcripts,
          botTeams: [team, other],
          tasksByBot: { pip: [...original, ...(listed ? [listed] : []), ...beside] },
        };
        for (const listener of listeners) listener(state);
      }),
  };
}

it("#4322: Open Team chat from the old chat waits for the exact team and task on the first press", async () => {
  for (const replyFirst of [true, false]) {
    const view = world();
    await view.banner();
    await view.pressBanner();
    if (replyFirst) await view.reply();
    expect(view.opened).toEqual([]);
    await view.publish(ready);
    expect(view.opened).toEqual([]);
    await view.publish(ready, task(ready));
    if (!replyFirst) {
      expect(view.opened).toEqual([]);
      await view.reply();
    }
    expect(view.opened).toEqual([["pip", "shared"]]);
    expect(view.commands).toMatchObject([{ type: "openBotTeamChat", teamId: "south" }]);
  }
});

it("#4322: leaving the old chat cancels navigation even when the new task appears before the reply", async () => {
  const view = world();
  await view.banner();
  await view.pressBanner();
  await view.show(createElement("div"));
  await view.publish(ready, task(ready));
  await view.reply();
  expect(view.opened).toEqual([]);
});

it("#6517: Settings opened over the old chat cancels its Open Team chat, also once Settings is closed again", async () => {
  for (const closed of [false, true]) {
    const view = world();
    await view.banner();
    await view.pressBanner();
    await view.banner(true);
    if (closed) await view.banner();
    await view.publish(ready, task(ready));
    await view.reply();
    expect(view.opened).toEqual([]);
    // A fresh press opens it.
    if (!closed) await view.banner();
    await view.pressBanner();
    expect(view.opened).toEqual([["pip", "shared"]]);
  }
});

it("#4322: an intervening roster change or rename requires a fresh press for the new Team chat", async () => {
  for (const change of [{ members: chosen.members.slice(0, 2) }, { name: "Revised orders" }]) {
    const view = world();
    await view.banner();
    await view.pressBanner();
    const changed = { ...ready, revision: 3, ...change };
    await view.publish(changed, task(changed));
    await view.reply();
    expect(view.opened).toEqual([]);
    expect(view.find({ role: "alert" }).props.children).toBe("Check the team and try again.");
    await view.pressBanner();
    expect(view.opened).toEqual([["pip", "shared"]]);
    expect(view.commands).toHaveLength(1);
  }
});

it("#4322: an answer for the right team cannot open a task with another audience", async () => {
  const view = world();
  await view.banner();
  await view.pressBanner();
  await view.reply();
  await view.publish(ready, task({ ...ready, members: ready.members.slice(0, 2) }));
  expect(view.opened).toEqual([]);
  await view.publish(ready, task(ready));
  expect(view.opened).toEqual([]);
});

it("#4322: losing write access while opening a first chat cancels the press but still lets the person read a listed chat", async () => {
  const view = world();
  await view.banner();
  await view.pressBanner();
  await view.reply();
  await view.publish(ready, task(ready), { ...view.state().connection, onlyReads: true });
  expect(view.opened).toEqual([]);
  await view.pressBanner();
  expect(view.opened).toEqual([["pip", "shared"]]);
  expect(view.commands).toHaveLength(1);
});

it("#6517: choosing another team while the first chat is unlisted cancels that press even after returning", async () => {
  const view = world();
  await view.settings();
  await view.click(view.byId("try-in-chat"));
  await view.reply();
  for (const id of [other.id, chosen.id]) {
    await act(async () => {
      const picker = view.find({ testId: "choose-team" });
      (picker.props.onChoose as (value: string) => void)(id);
    });
  }
  await view.publish(ready, task(ready));
  expect(view.opened).toEqual([]);
  expect(view.commands).toMatchObject([{ type: "openBotTeamChat", teamId: "south" }]);
});

it("#6514: Ask in a new chat waits for a separate empty task and drafts the change without sending", async () => {
  const view = world();
  await view.settings();
  await view.click(view.byId("ask-team-new-chat"));
  expect(view.opened).toEqual([]);
  await view.publish(chosen, {
    key: "proposal",
    botId: "pip",
    status: "idle",
    noMessages: true,
  } as Task);
  expect(view.opened).toEqual([["pip", "proposal", "Change the bot team Orders so that "]]);
  expect(view.commands).toEqual([{ type: "newTask", botId: "pip", label: null }]);
});

it("#6514: a delayed empty row cannot put a team change into a chat that already has a message", async () => {
  const view = world();
  await view.settings();
  await view.click(view.byId("ask-team-new-chat"));
  const row = { key: "proposal", botId: "pip", status: "idle", noMessages: true } as Task;
  const transcripts: ClawtrateState["transcripts"] = {
    proposal: {
      ...emptyActivity,
      linkedRuns: {},
      interSession: [],
      mcpTools: {},
      sessionKey: row.key,
      status: "ready",
      items: [
        {
          id: "first",
          role: "user",
          timestamp: 1,
          model: null,
          blocks: [{ kind: "text", text: "Already in progress." }],
        },
      ],
      error: null,
      hasMore: false,
      live: null,
      loadedAt: 1,
    },
  };
  await view.publish(chosen, undefined, view.state().connection, transcripts);
  expect(view.opened).toEqual([]);
  await view.publish(chosen, row);
  expect(view.opened).toEqual([]);
  expect(view.find({ role: "alert" }).props.children).toContain("A new chat with Pip was made");
  expect(view.commands).toEqual([{ type: "newTask", botId: "pip", label: null }]);
});

it("#6514: a changed team cancels its pending change even if the empty chat arrives later", async () => {
  const view = world();
  await view.settings();
  await view.click(view.byId("ask-team-new-chat"));
  await view.publish({ ...chosen, revision: chosen.revision + 1 });
  await view.publish(chosen, {
    key: "proposal",
    botId: "pip",
    status: "idle",
    noMessages: true,
  } as Task);
  expect(view.opened).toEqual([]);
  expect(view.commands).toEqual([{ type: "newTask", botId: "pip", label: null }]);
});

it("#7307: a team change that ends after its new chat was asked for says that the chat may be there, and before that that nothing was sent", async () => {
  const look = "A new chat may be there already, so look in Pip's chats before trying again.";
  const said = (view: ReturnType<typeof world>) => view.find({ role: "alert" }).props.children;
  const changed = { ...chosen, revision: chosen.revision + 1 };

  // The team changed while the chat was being made.
  const during = world();
  await during.settings();
  await during.click(during.byId("ask-team-new-chat"));
  await during.publish(changed);
  expect(during.commands).toHaveLength(1);
  expect(said(during)).toBe(`The computer, bot or team changed. ${look}`);

  // The chat the answer named came with a message in it: it was made, and isn't used.
  const filled = world();
  await filled.settings();
  await filled.click(filled.byId("ask-team-new-chat"));
  await filled.publish(chosen, { key: "proposal", botId: "pip", status: "idle" } as Task);
  expect(said(filled)).toBe(
    "A new chat with Pip was made, but this request couldn't be put in it. Look in Pip's chats before trying again.",
  );
  expect(filled.opened).toEqual([]);

  // The team changed before the press was taken: no chat was asked for.
  const before = world();
  await before.settings();
  const press = before.byId("ask-team-new-chat").props.onClick as (event: unknown) => void;
  await before.publish(changed);
  await act(async () => press({ detail: 1 }));
  expect(before.commands).toEqual([]);
  expect(said(before)).toContain("Nothing was sent.");
});

/** The message box of a task of Pip's, by its key, and what is typed in it. */
function messageBox(view: ReturnType<typeof world>) {
  const compose = async (key: string) => {
    const { connection, tasksByBot, botTeams } = view.state();
    const item = tasksByBot.pip!.find((each) => each.key === key)!;
    const chat = item.teamChat;
    const ofTeam = (teamId: string) => botTeams!.find(({ id }) => id === teamId)!;
    const box = createElement(Composer, {
      key,
      bot: bots[0]!,
      gateway: draftScopeOf(connection),
      gatewayId: connection.gatewayId,
      taskKey: key,
      transcript: {
        ...emptyActivity,
        linkedRuns: {},
        interSession: [],
        mcpTools: {},
        sessionKey: key,
        status: "ready",
        items: [],
        error: null,
        hasMore: false,
        live: null,
        loadedAt: 1,
      },
      team: chat
        ? {
            ...{ name: chosen.name, atWork: false },
            members: ofTeam(chat.teamId).members.map((member) => member.botId),
            open: chat.route === "open" ? { botIds: chat.botIds, empty: true } : null,
            receives: teamReceives(ofTeam(chat.teamId), chat, bots),
          }
        : null,
      connected: true,
      notesHost: {} as HTMLElement,
      notices: [],
      needsYou: null,
      onReview() {},
      onNotice() {},
      onDismissNotice() {},
      onClearNotices() {},
      onAnnounce() {},
      focusRef: { current: null },
      limits: null,
      canAnswer: true,
    });
    await view.show(
      createElement(ThreadLinksContext.Provider, {
        value: {
          gatewayId: connection.gatewayId,
          tasks: [],
          open() {},
          bot: () => null,
          engine: true,
        },
        children: box,
      }),
    );
  };
  const field = () => view.byId("composer-input").props;
  const type = (value: string) =>
    act(async () => {
      (field().onChange as (event: unknown) => void)({
        target: { value, selectionStart: value.length },
      });
    });
  return { compose, field, type };
}

it("#6517 #4322 #6490: the first Team chat sends to the chosen helper and keeps Main's draft and file without changing permissions", async () => {
  const view = world();
  const { compose, field, type } = messageBox(view);
  const draft = "Keep these figures in Main.\n12,17";
  const scope = draftScopeOf(view.state().connection);
  const file = { id: "held", fileName: "counts.csv", mimeType: "text/csv", sizeBytes: 6 };
  keepFiles(scope, "main", [{ ...attachedAs(file), onDisk: true }]);
  await compose("main");
  await type(draft);
  await view.settings();
  expect(view.find({ className: "sp-lead-choice" }).props.value).toBe("ask");
  await view.click(view.byId("open-team-chat"));
  await view.reply();
  await view.publish(ready);
  expect(view.opened).toEqual([]);
  await view.publish(ready, task(ready));
  expect(view.opened).toEqual([["pip", "shared"]]);
  await compose(view.opened[0]![1]!);
  expect(field().value).toBe("");
  expect(keptFilesOf(scope, "shared")).toEqual([]);
  await type("Count the boxes. @ot");
  await view.click(view.find({ "data-name": "Otto" }));
  expect(view.byId("send").props["aria-label"]).toBe("Send to Otto");
  await view.click(view.byId("send"));
  expect(view.commands).toMatchObject([
    { type: "openBotTeamChat", teamId: "south" },
    { type: "readComposerMenu", key: "shared", trigger: "@" },
    {
      type: "sendMessage",
      key: "shared",
      handTo: "otto",
      text: "Count the boxes.",
      attachmentIds: [],
    },
  ]);
  await compose("main");
  expect(field().value).toBe(draft);
  expect(keptFilesOf(scope, "main").map((each) => each.info)).toEqual([file]);
  expect(view.find({ "aria-label": "Remove counts.csv" })).toBeDefined();
});

/** What is typed in the earlier chat and in the current one, `team`'s, across the way from one to the other. */
async function keepsBothDrafts(team: BotTeam, before = chosen) {
  const view = world();
  const { compose, field, type } = messageBox(view);
  const earlier = task({ ...before, chatKey: "earlier" });
  const current = { ...team, chatKey: "current" };
  await view.publish(current, task(current), undefined, undefined, [earlier]);
  await compose("current");
  expect(view.all({ "data-testid": "team-receives" })).toEqual([]);
  await type("Already typed here.");
  await compose("earlier");
  await type("How many are left?");
  const prompt =
    before.route === "open"
      ? "Messages here go to Pip, or the bot you name with @. June and Otto may still see them."
      : "Messages here go to Pip, who may still ask June and Otto.";
  expect(textOf(view.byId("team-receives"))).toBe(prompt);
  await view.banner(false, earlier);
  await view.pressBanner();
  // Only the way there, with no words to put in its box.
  expect(view.opened).toEqual([["pip", "current"]]);
  await compose("current");
  expect(field().value).toBe("Already typed here.");
  expect(view.all({ "data-testid": "team-receives" })).toEqual([]);
  await compose("earlier");
  expect(field().value).toBe("How many are left?");
  expect(textOf(view.byId("team-receives"))).toBe(prompt);
  expect(view.commands).toEqual([]);
}

it("#6676: going on from a chat with a bot taken off the team sends nothing and keeps the draft of each chat", async () => {
  await keepsBothDrafts({ ...chosen, members: chosen.members.slice(0, 2) });
});

it("#6677: going on to the chat through the lead sends nothing and keeps the draft of each chat", async () => {
  await keepsBothDrafts({ ...chosen, route: "lead" });
});

it("#6677: switching from Through the lead to Team chat keeps each draft and restores the earlier prompt", async () => {
  await keepsBothDrafts(chosen, old);
});
