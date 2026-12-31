// The question before a chat is deleted, where a bot made apps in it: it names those nobody saved,
// which go with the chat, and none that was saved, which stays. The real Rail over a real engine in
// this process.
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { bot, engine, peer, stamp, until } from "../../engine-client/test/engine.ts";
import { openRecord } from "../../engine/src/record.ts";
import { deleteQuestion } from "../src/task-menu.ts";
import {
  act,
  drawRail,
  pressBot,
  setUpRailWorld,
  taskBlock,
  textOf,
  waitUntil,
  type Instance,
} from "./rail-harness.ts";

vi.mock("react-dom", async (original) => ({
  ...(await original<object>()),
  createPortal: (children: unknown) => children,
}));
setUpRailWorld();

const ONE =
  "1 app made here that you haven't saved goes too, with everything kept in it. Saved apps stay in Apps.";
const SEVERAL =
  "2 apps made here that you haven't saved go too, with everything kept in them. Saved apps stay in Apps.";

it("#6634: the question before a delete says one or several unsaved apps go too, and nothing for none", () => {
  const body = (apps?: number) => deleteQuestion("Lifts", "Otto", true, "this Mac", apps).body;
  expect(body(1).slice(1)).toEqual([ONE, "Its run is stopped first."]);
  expect(body(2).slice(1)).toEqual([SEVERAL, "Its run is stopped first."]);
  for (const none of [undefined, 0]) expect(body(none)).toHaveLength(2);
  // In someone else's chat the app was theirs to save.
  expect(deleteQuestion("Lifts", "Otto", false, "this Mac", null, true).body[1]).toBe(
    "Apps made here that haven't been saved may go too. Saved apps stay in Apps.",
  );
  expect(deleteQuestion("Lifts", "Otto", false, "this Mac", 2, true).body[1]).toBe(
    "2 apps made here that haven't been saved go too, with everything kept in them. Saved apps stay in Apps.",
  );
});

/**
 * Otto with four chats: one and two apps nobody saved, one saved, and none. `theirs`: the sidebar has
 * them as another person's, as a Manager's does.
 */
async function chats(theirs = false) {
  const first = await engine(Array.from({ length: 4 }, () => [{ type: "say", pieces: ["Yes."] }]));
  const maker = await peer(first.address);
  const botId = await bot(maker, "Otto");
  const keys: string[] = [];
  for (const text of ["One", "Two", "Saved", "None"]) {
    const { key } = await maker.apply({ type: "createTask", botId, text, label: text });
    keys.push(key);
    await until(maker.client, (state) =>
      state.tasksByBot[botId]?.some((task) => task.key === key && task.status === "done"),
    );
  }
  maker.client.stop();
  await first.close();
  const [one, two, saved, none] = keys as [string, string, string, string];
  // A bot's tools make an app: no client can.
  const record = openRecord(join(first.home, "record.sqlite"));
  const commit = (id: string, kind: string, payload: Record<string, unknown>) => {
    const { receipt } = record.commit({ id, kind, at: Date.now(), payload });
    expect(receipt.error).toBeNull();
    return receipt.made[0]!;
  };
  const make = (taskId: string, name: string) =>
    commit(name, "app.make", {
      ...{ botId, taskId, name, icon: "dumbbell", tint: "green" },
      ...{ collections: [], kind: "html", source: "<p>Lifts</p>" },
    });
  const lone = make(one, "Lone");
  make(two, "Left");
  make(two, "Right");
  const kept = make(saved, "Kept");
  commit("save", "app.save", { appId: kept });
  record.close();
  const { address } = await engine([], { home: first.home });
  const me = await peer(address);
  await until(me.client, ({ apps, tasksByBot }) => apps && tasksByBot[botId]);
  const listed = me.client.state.tasksByBot[botId]!;
  const marked = listed.map((task) => ({ ...task, cantWrite: true as const }));
  // What a freshly opened question puts the focus on, each time it does.
  const focused: string[] = [];
  const createNodeMock = ({ props }: Instance) =>
    props.className === "rail-find"
      ? { focus: () => focused.push("Search") }
      : props.role === "dialog"
        ? {
            querySelector: (selector: string) =>
              selector.includes("cancel") ? { focus: () => focused.push("Cancel") } : null,
          }
        : null;
  const props = theirs ? { tasksByBot: { [botId]: marked } } : {};
  const tree = await drawRail(me, props, { createNodeMock });
  await pressBot(tree, botId);

  const rect = { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 };
  const at = {
    currentTarget: { getBoundingClientRect: () => rect, closest: () => null },
    ...{ clientX: 1, clientY: 1, preventDefault() {}, stopPropagation() {} },
  };
  const press = async (label: string) => {
    const [button] = tree.root.findAll(
      (node) => node.type === "button" && textOf(node).startsWith(label),
    );
    await act(async () => (button!.props.onClick as (event: unknown) => void)(at));
  };
  // Four rows stand under a bot, and its main chat is one of them.
  await press("Show 1 more");
  /** What the question says of the chat, one line each. */
  const ask = async (key: string, item = "Delete…", kind = "task") => {
    const row = () => taskBlock(tree)?.findAllByProps({ "data-testid": kind, "data-key": key })[0];
    await waitUntil(() => row() !== undefined, "the chat's row");
    await act(async () => (row()!.props.onContextMenu as (event: unknown) => void)(at));
    await press(item);
  };
  /** The question that stands, by its title. */
  const title = () => {
    const [heading] = tree.root.findAllByProps({ id: "rail-dialog-title" });
    return heading && textOf(heading);
  };
  const dialog = () => tree.root.findAll(({ props }) => props.role === "dialog");
  const question = async (key: string) => {
    await ask(key);
    await waitUntil(() => title() !== undefined, "the question");
    const dialog = tree.root.findAll(({ props }) => props.role === "dialog")[0]!;
    return dialog.findAll(({ type }) => type === "p").map(textOf);
  };
  const close = () => act(async () => tree.unmount());
  const names = { one: "Delete “One”?", two: "Delete “Two”?" };
  return {
    me,
    one,
    two,
    saved,
    none,
    lone,
    kept,
    ask,
    title,
    dialog,
    names,
    focused,
    question,
    press,
    close,
  };
}

it("#6634: Delete on a chat names the apps nobody saved, which then go with it, and no saved one", async () => {
  const s = await chats();
  expect((await s.question(s.two)).slice(1)).toEqual([SEVERAL]);
  await s.press("Cancel");
  for (const key of [s.saved, s.none]) {
    expect(await s.question(key)).toHaveLength(1);
    await s.press("Cancel");
  }
  expect((await s.question(s.one)).slice(1)).toEqual([ONE]);
  await s.press("Delete");
  const has = (id: string) => s.me.client.state.apps!.some((app) => app.id === id);
  await waitUntil(() => !has(s.lone), "the app to go with its chat");
  // A saved one stays when its chat goes, which is why the question doesn't name it.
  const at = stamp(s.me.client);
  await s.me.apply({ type: "deleteTask", key: s.saved, stamp: at });
  expect(has(s.kept)).toBe(true);
  // Settling takes none.
  await s.me.apply({ type: "archiveTask", key: s.two, stop: false, stamp: at });
  expect(s.me.client.state.apps!.filter((app) => app.taskId === s.two)).toHaveLength(2);
  await s.close();
});

it("#6634: Delete on another person's chat says that its app hasn't been saved, not that you haven't", async () => {
  const s = await chats(true);
  expect((await s.question(s.one)).slice(1)).toEqual([
    "1 app made here that hasn't been saved goes too, with everything kept in it. Saved apps stay in Apps.",
  ]);
  await s.close();
});

it.each([
  ["can't be read", () => Promise.reject(new Error("unknown read"))],
  ["are unknown to an older engine", async () => ({ count: 0, last: null, older: true })],
])("#7342: the question says unsaved apps may go when they %s", async (_, answer) => {
  const s = await chats();
  const apply = s.me.apply.bind(s.me);
  const sent: object[] = [];
  s.me.apply = ((command: Parameters<typeof apply>[0]) => {
    if (command.type === "deleteTask") sent.push(command);
    return command.type === "waitingToSettle" ? answer() : apply(command);
  }) as typeof apply;
  expect((await s.question(s.one)).slice(1)).toEqual([
    "Apps made here that you haven't saved may go too. Saved apps stay in Apps.",
  ]);
  // It told of none, so this engine keeps the chat and its app, and asks no one to update.
  await s.press("Delete");
  await waitUntil(() => textOf(s.dialog()[0]!).includes("Check what goes"), "the refusal");
  expect(textOf(s.dialog()[0]!)).not.toContain("Update Clawtrate");
  expect(sent).toEqual([expect.objectContaining({ reviewedApps: 0 })]);
  expect(s.me.client.state.apps!.some((app) => app.id === s.lone)).toBe(true);
  await s.close();
});

it("#7342: apps that are told too late for the question are in the next one, however late", async () => {
  const s = await chats();
  const apply = s.me.apply.bind(s.me);
  let asked = 0;
  let answer = () => {};
  const late = new Promise<void>((go) => (answer = go));
  s.me.apply = (async (command: Parameters<typeof apply>[0]) => {
    if (command.type === "waitingToSettle") {
      asked += 1;
      await late;
    }
    return apply(command);
  }) as typeof apply;
  const words = () =>
    s
      .dialog()[0]!
      .findAll(({ type }) => type === "p")
      .map(textOf);
  expect((await s.question(s.one)).slice(1)).toEqual([
    "Apps made here that you haven't saved may go too. Saved apps stay in Apps.",
  ]);
  await s.press("Delete");
  // Longer than the question itself waits.
  await act(() => new Promise((done) => setTimeout(done, 2_500)));
  expect(textOf(s.dialog()[0]!)).not.toContain("Update Clawtrate");
  await act(async () => answer());
  await waitUntil(() => textOf(s.dialog()[0]!).includes("Check what goes"), "why it asks again");
  expect(words().slice(1, 2)).toEqual([ONE]);
  expect(words()).not.toContain("The apps made here have changed since you looked.");
  expect(asked).toBe(1);
  const has = () => s.me.client.state.apps!.some((app) => app.id === s.lone);
  expect(has()).toBe(true);
  await s.press("Delete");
  await waitUntil(() => !has(), "the app to go with its chat");
  await s.close();
}, 15_000);

for (const [order, first, second] of [
  ["in the order they were asked", "one", "two"],
  ["the later one first", "two", "one"],
] as const)
  it(`#6634: of two Deletes pressed while the engine is slow, only the later chat is asked about, with answers ${order}`, async () => {
    const s = await chats();
    const apply = s.me.apply.bind(s.me);
    const held = new Map<string, () => void>();
    const deleted: string[] = [];
    s.me.apply = (async (command: Parameters<typeof apply>[0]) => {
      if (command.type === "deleteTask") deleted.push(command.key);
      if (command.type === "waitingToSettle")
        await new Promise<void>((go) => held.set(command.key, go));
      return apply(command);
    }) as typeof apply;
    await s.ask(s.one);
    await s.ask(s.two);
    await waitUntil(() => held.size === 2, "both to be asked");
    // Each answer, and all the sidebar then does with it.
    const answer = (key: string) =>
      act(async () => {
        held.get(key)!();
        await new Promise((done) => setTimeout(done, 50));
      });
    await answer(s[first]);
    expect(s.title()).toBe(first === "two" ? s.names.two : undefined);
    await answer(s[second]);
    expect(s.title()).toBe(s.names.two);
    expect(s.focused).toEqual(["Cancel"]);
    await s.press("Delete");
    await waitUntil(() => deleted.length > 0, "the delete");
    expect(deleted).toEqual([s.two]);
    await s.close();
  });

it("#6634: a question that takes another's place starts with its own focus, on Cancel", async () => {
  const s = await chats();
  await s.question(s.one);
  expect(s.focused).toEqual(["Cancel"]);
  await s.ask(s.two);
  await waitUntil(() => s.title() === s.names.two, "the second question");
  expect(s.focused).toEqual(["Cancel", "Cancel"]);
  await s.close();
});

it("#7559: deleting a settled chat leaves the keyboard on the other computer when it answers late", async () => {
  const s = await chats();
  const { me } = s;
  await act(async () => {
    await me.apply({ type: "archiveTask", key: s.none, stop: false, stamp: stamp(me.client) });
  });
  await waitUntil(() => me.client.state.bots.some((bot) => bot.archivedTasks), "the settled chat");
  await s.press("Settled");
  await s.ask(s.none, "Delete…", "archived-task");
  await waitUntil(() => s.title() !== undefined, "Delete to ask");
  const apply = me.apply.bind(me);
  me.apply = (async (command: Parameters<typeof apply>[0]) => {
    const result = await apply(command);
    // A system notification brings a different computer forward before the reply arrives.
    if (command.type === "deleteTask")
      me.client.store.update((state) => ({ ...state, botHomeId: "studio" }));
    return result;
  }) as typeof apply;
  await s.press("Delete");
  await waitUntil(() => s.title() === undefined, "Delete to finish");
  expect(me.client.state.botHomeId).toBe("studio");
  // With no bot rows mounted in the stand-in, the rail would focus Search.
  expect(s.focused).toEqual(["Cancel"]);
  await s.close();
});

/** What the engine says of the apps as the first question is drawn; after that, as it is. */
function firstTold(me: Awaited<ReturnType<typeof chats>>["me"], told: object) {
  const apply = me.apply.bind(me);
  let first = true;
  me.apply = (async (command: Parameters<typeof apply>[0]) => {
    const said = await apply(command);
    if (command.type !== "waitingToSettle" || !first) return said;
    first = false;
    return { ...(said as object), ...told };
  }) as typeof apply;
}

it.each([
  ["another app than the one it named", { unsavedApps: 1, unsavedAppIds: ["gone"] }, [ONE]],
  ["an app where it named none", { unsavedApps: 0, unsavedAppIds: [] }, []],
])("#7342: Delete that would take %s asks again and says to check", async (_, told, lines) => {
  const s = await chats();
  firstTold(s.me, told);
  const words = () =>
    s.dialog().map((each) => each.findAll(({ type }) => type === "p").map(textOf))[0]!;
  expect((await s.question(s.one)).slice(1)).toEqual(lines);
  await s.press("Delete");
  await waitUntil(() => textOf(s.dialog()[0]!).includes("Check what goes"), "why it asks again");
  expect(words()[0]).toBe("The apps made here have changed since you looked.");
  expect(words()).toContain(ONE);
  expect(textOf(s.dialog()[0]!)).toContain("Check what goes, then delete again.");
  expect(textOf(s.dialog()[0]!)).not.toContain("Update Clawtrate");
  const has = () => s.me.client.state.apps!.some((app) => app.id === s.lone);
  expect(has()).toBe(true);
  await s.press("Delete");
  await waitUntil(() => !has(), "the app to go with its chat");
  await s.close();
});

it("#7342: an app made while the question stands is asked about, and goes only then", async () => {
  const s = await chats();
  // The bot made the second one after the question was drawn: at first the engine told of one.
  firstTold(s.me, { unsavedApps: 1 });
  const words = () =>
    s.dialog().map((each) => each.findAll(({ type }) => type === "p").map(textOf))[0]!;
  expect((await s.question(s.two)).slice(1)).toEqual([ONE]);
  await s.press("Delete");
  await waitUntil(() => words().includes(SEVERAL), "the question with both");
  expect(s.title()).toBe(s.names.two);
  expect(words()[0]).toBe("The apps made here have changed since you looked.");
  expect(s.focused).toEqual(["Cancel", "Cancel"]);
  const left = () => s.me.client.state.apps!.filter((app) => app.taskId === s.two).length;
  expect(left()).toBe(2);
  await s.press("Delete");
  await waitUntil(() => left() === 0, "both apps to go with their chat");
  expect(s.title()).toBeUndefined();
  await s.close();
});
