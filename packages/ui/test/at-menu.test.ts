// The "@" menu's tasks asked in groups the bridge takes, and its rows closest first once something
// is typed (F-070). The host here checks each command as the real one does (`parseBridgeCommand`).
import {
  atMenuRows,
  MAX_SHOWN,
  parseBridgeCommand,
  type ClawtrateBridge,
  type LinkedThread,
  type MenuRow,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  closestFirst,
  LINK_BATCH,
  LINK_GROUPS_AT_ONCE,
  linkableInBatches,
  FOREIGN_ANSWER,
  NO_LONGER_ASKED,
  shownAt,
} from "../src/at-menu.ts";
import { matches } from "../src/menu-rows.ts";

const GATEWAY = "0123abcd-4567-89ab-cdef-0123456789ab";
const keyOf = (n: number) => `agent:otto:task-${n}`;

/** A host that checks each command as the bridge does, and links every key it is asked for. */
function host(options: { failGroup?: number } = {}) {
  const asked: string[][] = [];
  const invoke = (async (raw: unknown) => {
    const command = parseBridgeCommand(raw);
    if (command.type !== "linkTasks") throw new Error(command.type);
    asked.push(command.keys);
    if (asked.length - 1 === options.failGroup) throw new Error("No answer.");
    return command.keys.map((key): LinkedThread => ({
      link: { gateway: GATEWAY, key },
      title: key,
    }));
  }) as ClawtrateBridge["invoke"];
  return { invoke, asked };
}

describe("which of the list's tasks may be linked, for the @ menu", () => {
  it("asks 200 in one group, and 201 in two, keeping the list's order", async () => {
    for (const count of [LINK_BATCH, LINK_BATCH + 1]) {
      const keys = Array.from({ length: count }, (_, n) => keyOf(n));
      const at = host();
      const linked = await linkableInBatches(at.invoke, keys, GATEWAY);
      expect(at.asked.map((group) => group.length)).toEqual(
        count === LINK_BATCH ? [200] : [200, 1],
      );
      expect(linked.map(({ link }) => link.key)).toEqual(keys);
    }
  });

  it("a key in one group of 201 is refused by the bridge whole: the reason for the groups", () => {
    const keys = Array.from({ length: LINK_BATCH + 1 }, (_, n) => keyOf(n));
    expect(() => parseBridgeCommand({ type: "linkTasks", keys })).toThrow();
  });

  it("finds a task that only the second group holds", async () => {
    const keys = Array.from({ length: 250 }, (_, n) => keyOf(n));
    const linked = await linkableInBatches(host().invoke, keys, GATEWAY);
    expect(linked.some(({ link }) => link.key === keyOf(240))).toBe(true);
  });

  it("a group that fails fails the whole read: never taken for no tasks", async () => {
    const keys = Array.from({ length: 450 }, (_, n) => keyOf(n));
    await expect(linkableInBatches(host({ failGroup: 1 }).invoke, keys, GATEWAY)).rejects.toThrow(
      "No answer.",
    );
  });

  it("asks no more than a few groups at a time, and keeps the list's order", async () => {
    const keys = Array.from({ length: 1_050 }, (_, n) => keyOf(n));
    let open = 0;
    let most = 0;
    const invoke = (async (raw: unknown) => {
      const command = parseBridgeCommand(raw);
      if (command.type !== "linkTasks") throw new Error(command.type);
      open++;
      most = Math.max(most, open);
      // Later groups answer first: order still comes from the list.
      await new Promise((resolve) =>
        setTimeout(resolve, 5 - Math.min(4, command.keys.length / 50)),
      );
      open--;
      return command.keys.map((key): LinkedThread => ({
        link: { gateway: GATEWAY, key },
        title: key,
      }));
    }) as ClawtrateBridge["invoke"];
    const linked = await linkableInBatches(invoke, keys, GATEWAY);
    expect(most).toBe(LINK_GROUPS_AT_ONCE);
    expect(linked.map(({ link }) => link.key)).toEqual(keys);
  });

  /** A host whose groups answer only when let go, one by one, in any order. */
  function heldHost(answerFor: (keys: string[], group: number) => LinkedThread[] | Error) {
    const sent: number[] = [];
    const waiting = new Map<number, () => void>();
    const invoke = (async (raw: unknown) => {
      const command = parseBridgeCommand(raw);
      if (command.type !== "linkTasks") throw new Error(command.type);
      const group = sent.push(command.keys.length) - 1;
      await new Promise<void>((resolve) => waiting.set(group, resolve));
      const answer = answerFor(command.keys, group);
      if (answer instanceof Error) throw answer;
      return answer;
    }) as ClawtrateBridge["invoke"];
    const release = async (group: number) => {
      waiting.get(group)?.();
      for (let n = 0; n < 5; n++) await Promise.resolve();
    };
    return { invoke, sent, release };
  }
  const linkedAll = (keys: string[]) =>
    keys.map((key): LinkedThread => ({ link: { gateway: GATEWAY, key }, title: key }));
  const keys5 = Array.from({ length: 5 * LINK_BATCH }, (_, n) => keyOf(n));

  it("sends a third group only once one of the two in flight is answered", async () => {
    const at = heldHost((keys) => linkedAll(keys));
    const read = linkableInBatches(at.invoke, keys5, GATEWAY);
    await at.release(-1);
    expect(at.sent).toHaveLength(2);
    await at.release(1);
    expect(at.sent).toHaveLength(3);
    for (const group of [0, 2, 3, 4]) await at.release(group);
    expect((await read).map(({ link }) => link.key)).toEqual(keys5);
  });

  it("asks no further group once one has failed", async () => {
    const at = heldHost((keys, group) => (group === 0 ? new Error("No answer.") : linkedAll(keys)));
    const read = linkableInBatches(at.invoke, keys5, GATEWAY);
    const failed = expect(read).rejects.toThrow("No answer.");
    await at.release(0);
    await at.release(1);
    await failed;
    expect(at.sent).toHaveLength(2);
  });

  it("asks no further group once the read is no longer the one wanted", async () => {
    let wanted = true;
    const at = heldHost((keys) => linkedAll(keys));
    const read = linkableInBatches(at.invoke, keys5, GATEWAY, () => wanted);
    const stopped = expect(read).rejects.toThrow(NO_LONGER_ASKED);
    wanted = false;
    await at.release(0);
    await at.release(1);
    await stopped;
    expect(at.sent).toHaveLength(2);
  });

  it("an answer naming another engine fails the read, whichever group it is in", async () => {
    const keys = Array.from({ length: LINK_BATCH + 5 }, (_, n) => keyOf(n));
    const at = heldHost((keys, group) =>
      group === 1
        ? keys.map((key): LinkedThread => ({ link: { gateway: "f".repeat(64), key }, title: key }))
        : linkedAll(keys),
    );
    const read = linkableInBatches(at.invoke, keys, GATEWAY);
    const foreign = expect(read).rejects.toThrow(FOREIGN_ANSWER);
    await at.release(0);
    await at.release(1);
    await foreign;
  });

  it("asks nothing for no tasks", async () => {
    const at = host();
    expect(await linkableInBatches(at.invoke, [], GATEWAY)).toEqual([]);
    expect(at.asked).toEqual([]);
  });
});

/** A thread row as `atMenuRows` makes one, titled `title`. */
const tasks = (titles: readonly string[]) =>
  titles.map((title, n) => ({ key: keyOf(n), botId: "otto", title, updatedAt: 1000 - n }));
const botRow = (name: string): MenuRow => ({
  kind: "bot",
  name,
  description: null,
  insert: `@${name}`,
});

describe("the @ menu once something is typed", () => {
  const typed = (rows: MenuRow[], query: string) =>
    shownAt(
      rows.filter((row) => matches(row, query)),
      query,
    );

  it("shows an exact task ahead of 50 that only start with it", () => {
    const titles = [...Array.from({ length: 50 }, (_, n) => `Bed${n + 1}`), "Bed"];
    const rows = atMenuRows([], "otto", tasks(titles), GATEWAY, "agent:otto:main", () => "Otto");
    const { rows: shown, more } = typed(rows, "Bed");
    expect(shown).toHaveLength(MAX_SHOWN);
    expect(shown[0]!.name).toBe("Bed");
    expect(more).toBe(true);
  });

  it("puts exact, then the start, then anywhere, across kinds; each as the menu ordered them", () => {
    const rows: MenuRow[] = [
      botRow("Aftermath"),
      { kind: "routine", name: "Mathilda", description: null, insert: "Mathilda" },
      botRow("Math"),
      { kind: "thread", name: "Late math notes", description: null, insert: "[x](link)" },
      { kind: "thread", name: "Math", description: null, insert: "[y](link)" },
    ];
    expect(closestFirst(rows, "math").map((row) => `${row.kind}:${row.name}`)).toEqual([
      "bot:Math",
      "thread:Math",
      "routine:Mathilda",
      "bot:Aftermath",
      "thread:Late math notes",
    ]);
  });

  it("never offers the task the message is written in", () => {
    const rows = atMenuRows([], "otto", tasks(["Here", "There"]), GATEWAY, keyOf(0), () => "Otto");
    expect(shownAt(rows, "").rows.map((row) => row.name)).toEqual(["There"]);
  });

  it("leaves a bare @ in the menu's own order, and says nothing of more", () => {
    const titles = Array.from({ length: 80 }, (_, n) => `Task ${n}`);
    const rows = atMenuRows([], "otto", tasks(titles), GATEWAY, "agent:otto:main", () => "Otto");
    const { rows: shown, more } = shownAt(rows, "");
    expect(shown).toEqual(rows.slice(0, MAX_SHOWN));
    expect(more).toBe(false);
  });

  it("says there is more only when more matched than it shows", () => {
    const rows = atMenuRows(
      [],
      "otto",
      tasks(Array.from({ length: MAX_SHOWN }, (_, n) => `Bed${n}`)),
      GATEWAY,
      "agent:otto:main",
      () => "Otto",
    );
    expect(typed(rows, "Bed").more).toBe(false);
    expect(typed([...rows, botRow("Bedside")], "Bed").more).toBe(true);
  });
});

it("#8860: a name typed in full comes first also when a Mac wrote its accents apart", () => {
  const file = (name: string): MenuRow => ({ kind: "file", name, description: null, insert: name });
  const rows = [
    ...Array.from({ length: MAX_SHOWN }, (_, n) => file(`my-r\u00e9sum\u00e9.md-${n}`)),
    file("re\u0301sume\u0301.md"),
  ];
  expect(shownAt(rows, "r\u00e9sum\u00e9.md").rows[0]).toBe(rows.at(-1));
});
