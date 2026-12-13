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
import { closestFirst, LINK_BATCH, linkableInBatches, shownAt } from "../src/at-menu.ts";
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
      const linked = await linkableInBatches(at.invoke, keys);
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
    const linked = await linkableInBatches(host().invoke, keys);
    expect(linked.some(({ link }) => link.key === keyOf(240))).toBe(true);
  });

  it("a group that fails fails the whole read: never taken for no tasks", async () => {
    const keys = Array.from({ length: 450 }, (_, n) => keyOf(n));
    await expect(linkableInBatches(host({ failGroup: 1 }).invoke, keys)).rejects.toThrow(
      "No answer.",
    );
  });

  it("asks nothing for no tasks", async () => {
    const at = host();
    expect(await linkableInBatches(at.invoke, [])).toEqual([]);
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
