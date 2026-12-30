// The phone follows every task that runs or waits, to show its state (`useWaitingTasks`), against a
// real engine in this process. Those follows only watch: a reply there is left unread unless the
// task's chat is open, as `Chat.tsx` opens it (#4268).

import { createElement, useSyncExternalStore } from "react";
import { act } from "react-test-renderer";
import { describe, expect, it } from "vitest";
import {
  bot,
  engine,
  peer,
  until,
  type Peer,
} from "../../../packages/engine-client/test/engine.ts";
import { answerApproval, NOT_ANSWERED } from "../src/approval-answers.ts";
import { countedHolds } from "../src/holds.ts";
import { useWaitingTasks } from "../src/waiting-tasks.ts";
import { mount } from "./fixtures/render.ts";

/**
 * Ada's main chat opened, a request sent there, and the phone's Home following the task while the
 * bot works on it. Its reply comes once `reply` is called.
 */
async function working() {
  const held = Promise.withResolvers<void>();
  const { address } = await engine(
    [
      [
        { type: "pause", ms: 1 },
        { type: "say", pieces: ["Your week is planned."] },
      ],
    ],
    { agent: { clock: { sleep: () => held.promise } } },
  );
  const me = await peer(address);
  const botId = await bot(me);
  const { key } = await until(me.client, (state) =>
    state.tasksByBot[botId]?.find((task) => task.isMain),
  );
  function Home() {
    const state = useSyncExternalStore(me.client.store.subscribe, me.client.store.get);
    useWaitingTasks(state, me.client);
    return null;
  }
  await mount(createElement(Home));
  await me.apply({ type: "openSession", key });
  await me.apply({
    type: "sendMessage",
    key,
    text: "Plan my week.",
    mode: "auto",
    attachmentIds: [],
  });
  const row = () => me.client.state.tasksByBot[botId]?.find((task) => task.key === key);
  await act(async () => {
    await until(me.client, () => row()?.status === "running");
  });
  const reply = async () => {
    // Answered after every frame sent before it: the engine has what this phone told it.
    await me.client.read("devices.list", {});
    held.resolve();
    await act(async () => {
      await until(me.client, () => row()?.status === "done");
    });
    return row()!;
  };
  return { me, key, reply };
}

const leave = (me: Peer, key: string) =>
  act(async () => {
    await me.apply({ type: "closeSession", key });
  });

describe("#4268: a reply in a task the phone only follows to show it runs", () => {
  it("#4268: is marked unread once its chat is left while the bot works", async () => {
    const { me, key, reply } = await working();
    await leave(me, key);
    expect((await reply()).unread).toBe(true);
  });

  it("#4268: is read when its chat is open again before the reply comes", async () => {
    const { me, key, reply } = await working();
    await leave(me, key);
    await act(async () => {
      await me.apply({ type: "openSession", key });
    });
    expect((await reply()).unread).toBe(false);
  });
});

describe("#8255: a reply in a chat whose preview is held too", () => {
  const over = async () => {
    const chat = await working();
    await leave(chat.me, chat.key);
    const { apply } = countedHolds((command) => chat.me.apply(command));
    await act(async () => {
      await apply({ type: "openSession", key: chat.key, preview: true });
    });
    return { ...chat, apply };
  };

  it("#8255: is left unread while only the preview is open", async () => {
    const { reply } = await over();
    expect((await reply()).unread).toBe(true);
  });

  it("#8255: is read while the chat is open, also once its preview is gone", async () => {
    const { apply, key, reply } = await over();
    await act(async () => {
      await apply({ type: "openSession", key });
      await apply({ type: "closeSession", key, preview: true });
    });
    expect((await reply()).unread).toBe(false);
  });

  it("#8255: is left unread once the chat is left and only the preview is open", async () => {
    const { apply, key, reply } = await over();
    await act(async () => {
      await apply({ type: "openSession", key });
      await apply({ type: "closeSession", key });
    });
    expect((await reply()).unread).toBe(true);
  });
});

it("#8282: a reply is left unread while an old approval's notification is answered there", async () => {
  const { me, key, reply } = await working();
  await leave(me, key);
  const { apply } = countedHolds((command) => me.apply(command));
  const opened = Promise.withResolvers<void>();
  const looked = Promise.withResolvers<void>();
  const said = answerApproval(
    {
      client: me.client,
      // The task's record is still on its way until the reply is in.
      work: { record: () => undefined },
      send: async (command) => {
        await apply(command);
        if (command.type === "openSession") opened.resolve();
        else looked.resolve();
      },
    },
    {
      engineId: me.client.state.connection.gatewayId!,
      botId: "",
      taskId: key,
      turnId: "old",
      requestId: "old",
      decision: "deny",
    },
    50,
  );
  await opened.promise;
  const row = await reply();
  await looked.promise;
  expect(await said).toBe(NOT_ANSWERED.unreachable);
  expect(row.unread).toBe(true);
});
