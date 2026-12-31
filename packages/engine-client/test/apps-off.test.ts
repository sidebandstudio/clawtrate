// One engine's record under a version with apps, then one packaged without (`CLAWTRATE_APPS=off`),
// then one with them again: what the client has in each, and that nothing of the apps is lost.
import { join } from "node:path";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { APPS_OFF_TEXT } from "../../engine/src/apps/on.ts";
import type { Peer } from "./engine.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

/** The engine and the client as a build with apps on or off has them, every module read anew. */
async function build(apps: "on" | "off") {
  vi.resetModules();
  vi.stubGlobal("__CLAWTRATE_APPS_OFF__", apps === "off" ? APPS_OFF_TEXT : "");
  const { openRecord } = await import("../../engine/src/record.ts");
  return { ...(await import("./engine.ts")), openRecord };
}

const SETS = {
  ...{ key: "sets", label: "Sets", one: "set" },
  fields: [{ key: "lift", label: "Lift", type: "text", required: true }],
};

it("apps, their entries, pins and versions are all there again after a version packaged with apps off", async () => {
  const on = await build("on");
  const first = await on.engine([[{ type: "say", pieces: ["Hello."] }]]);
  const { home } = first;
  const maker = await on.peer(first.address);
  const botId = await on.bot(maker);
  const { key } = await maker.apply({ type: "createTask", botId, text: "Lifts", label: null });
  maker.client.stop();
  await first.close();
  const appIds = (() => {
    const record = on.openRecord(join(home, "record.sqlite"));
    const make = (name: string) => {
      const payload = {
        ...{ botId, taskId: key, name, icon: "dumbbell", tint: "green" },
        ...{ collections: [SETS], kind: "html", source: `<p>${name}</p>` },
      };
      const { receipt } = record.commit({ id: name, kind: "app.make", at: Date.now(), payload });
      expect(receipt.error).toBeNull();
      return receipt.made[0]!;
    };
    const made = [make("Lifts"), make("Budget"), make("Trips")];
    // A second version of Lifts, which waits for the person.
    for (const [kind, more] of [
      ["app.save", {}],
      ["app.revise", { botId, kind: "html", source: "<p>New</p>", note: "New look", adds: [] }],
    ] as const) {
      const payload = { appId: made[0]!, ...more };
      const { receipt } = record.commit({ id: kind, kind, at: Date.now(), payload });
      expect(receipt.error, kind).toBeNull();
    }
    record.close();
    return made;
  })();
  const [lifts, budget, trips] = appIds as [string, string, string];

  /** All a person has of their apps on an engine with apps. */
  const everything = async (me: Peer, stamp: typeof on.stamp) => {
    const given = (appId: string) => ({ appId, stamp: stamp(me.client) });
    const kept = [];
    for (const appId of [lifts, budget])
      kept.push({
        app: await me.apply({ type: "readApp", ...given(appId) }),
        source: await me.apply({ type: "readAppSource", ...given(appId) }),
        records: await me.apply({ type: "readAppRecords", ...given(appId) }),
        activity: await me.apply({ type: "readAppActivity", ...given(appId) }),
      });
    const removed = await me.apply({ type: "listRemovedApps", stamp: stamp(me.client) });
    return { listed: me.client.state.apps, kept, removed };
  };
  const messageOf = (me: Peer, messageId: string | null | undefined) =>
    me.client.state.transcripts[key]?.items.find((item) => item.messageId === messageId);

  // With apps: kept, pinned, opened, written in, one removed, and a message sent from one.
  const second = await on.engine([[{ type: "say", pieces: ["Yes."] }]], { home });
  const me = await on.peer(second.address);
  await on.until(me.client, ({ apps }) => apps);
  const given = (appId: string) => ({ appId, stamp: on.stamp(me.client) });
  await me.apply({ type: "saveApp", ...given(budget) });
  await me.apply({ type: "pinApp", ...given(lifts), pinned: true });
  await me.apply({ type: "openedApp", ...given(budget) });
  for (const id of ["a", "b"])
    await me.apply({
      ...{ type: "writeApp", ...given(lifts), writeId: id },
      ops: [{ op: "add", id, collection: "sets", values: { lift: `Squat ${id}` } }],
    });
  await me.apply({ type: "removeApp", ...given(trips) });
  await me.apply({ type: "openSession", key });
  const send = {
    ...({ type: "sendMessage", mode: "auto" } as const),
    ...{ key, attachmentIds: [] as string[] },
  };
  const { messageId } = await me.apply({ ...send, text: "Add a chart", app: lifts });
  await on.until(me.client, () => messageOf(me, messageId)?.app === lifts);
  await on.until(me.client, () => me.client.record(key)?.turns.at(-1)?.status === "finished");
  const before = await everything(me, on.stamp);
  expect(before.listed).toHaveLength(2);
  expect(before.kept[0]!.records).toMatchObject({ records: [{ id: "a" }, { id: "b" }] });
  expect(before.removed).toMatchObject([{ id: trips }]);
  me.client.stop();
  await second.close();

  // Without: nothing of them reaches the client, and the rest goes on.
  const off = await build("off");
  const third = await off.engine([[{ type: "say", pieces: ["Still here."] }]], { home });
  const without = await off.peer(third.address);
  await off.until(without.client, ({ tasksByBot }) => tasksByBot[botId]);
  expect(without.client.state.connection.apps).toBe(false);
  expect(without.client.state.apps).toBeUndefined();
  // The question before the bot is deleted still tells of the one nobody saved (#7342).
  expect(await without.apply({ type: "readBotDelete", botId })).toMatchObject({
    ...{ unsavedApps: 1, unsavedAppIds: [trips] },
  });
  await without.apply({ type: "openSession", key });
  await off.until(without.client, () => messageOf(without, messageId));
  await expect(
    without.apply({
      type: "pinApp",
      appId: lifts,
      stamp: off.stamp(without.client),
      pinned: false,
    }),
  ).rejects.toThrow();
  await expect(without.client.command("app.remove", { appId: lifts })).rejects.toThrow(
    APPS_OFF_TEXT,
  );
  await expect(without.client.read("app.get", { appId: lifts })).rejects.toThrow(APPS_OFF_TEXT);
  const later = await without.apply({ ...send, text: "Good morning" });
  await off.until(without.client, () => messageOf(without, later.messageId));
  await off.until(
    without.client,
    () => without.client.record(key)?.turns.at(-1)?.status === "finished",
  );
  await without.apply({ type: "createTask", botId, text: "Another chat", label: null });
  without.client.stop();
  await third.close();

  // With them again: all as it was, beside what was done meanwhile.
  const again = await build("on");
  const fourth = await again.engine([], { home });
  const back = await again.peer(fourth.address);
  onTestFinished(() => back.client.stop());
  await again.until(back.client, ({ apps }) => apps);
  expect(await everything(back, again.stamp)).toEqual(before);
  await back.apply({ type: "openSession", key });
  await again.until(back.client, () => messageOf(back, later.messageId));
  expect(messageOf(back, messageId)?.app).toBe(lifts);
  expect(back.client.state.tasksByBot[botId]!.length).toBeGreaterThan(1);
}, 60_000);
