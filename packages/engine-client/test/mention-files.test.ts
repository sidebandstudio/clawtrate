// Files in the composer's "@" menu, through the session, against a real engine in this process.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChangedFile, ScriptStep } from "@clawtrate/agents";
import { CHANGED_WHILE_CHOOSING, menuRowsOf } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { NotAvailable, OutcomeUnknownError } from "../src/errors.ts";
import { chosenText, sentText } from "../../ui/src/menu-rows.ts";
import { bot, engine, peer, until, type Peer } from "./engine.ts";

const SAY: ScriptStep = { type: "say", pieces: ["Done."] };

/** A completed work item that changed these files, as an agent reports it. */
const changed = (id: string, changes: ChangedFile[]): ScriptStep => ({
  type: "work",
  id,
  kind: "file_change",
  title: changes[0]!.path,
  status: "completed",
  changes,
});

const atMenu = (me: Peer, key: string, query: string) =>
  me.apply({ type: "readComposerMenu", key, trigger: "@", query });

/**
 * A bot named Rosemary, beside one named Roseanne, whose first turn changes two files in its folder
 * and one outside it, and whose folder holds more files, one in a folder "@" doesn't open and one
 * whose name has a control character; its task once that turn ended.
 */
async function rosemary(turns: ScriptStep[][] = []) {
  const started = await engine([
    [
      changed("w1", [
        { path: "notes/2026/rose-plan.md", kind: "made" },
        { path: "/elsewhere/rose-away.md", kind: "changed" },
      ]),
      changed("w2", [{ path: "rose-garden.txt", kind: "changed" }]),
      SAY,
    ],
    ...turns,
  ]);
  const me = await peer(started.address);
  const botId = await bot(me, "Rosemary");
  const otherId = await bot(me, "Roseanne");
  const folder = join(started.home, "bots", botId);
  for (const path of [
    "notes/2026/rose-plan.md",
    "rose-garden.txt",
    "rose-top.md",
    "notes/rose-ideas.md",
    ".git/rose-hidden.md",
    "rose\u0007bell.md",
    "tulips.md",
  ]) {
    mkdirSync(join(folder, path, ".."), { recursive: true });
    writeFileSync(join(folder, path), "");
  }
  const { key } = await me.apply({ type: "createTask", botId, label: null, text: "Plan." });
  await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
  return { ...started, me, botId, otherId, folder, key };
}

const file = (insert: string) => {
  const at = insert.lastIndexOf("/");
  return {
    kind: "file",
    name: insert.slice(at + 1),
    description: at < 0 ? null : insert.slice(0, at),
    insert,
  };
};

describe('files in the composer\'s "@" menu, on the engine', () => {
  it("lists the other bots, then the task's changed files newest first, then the folder's", async () => {
    const { me, otherId, key } = await rosemary();

    expect(await atMenu(me, key, "rose")).toEqual([
      // Not Rosemary: this is her own task.
      { kind: "bot", name: "Roseanne", description: null, insert: "@Roseanne", botId: otherId },
      // Changed in the task, newest first; the one outside the bot's folder isn't offered.
      file("rose-garden.txt"),
      file("notes/2026/rose-plan.md"),
      // Then the folder's, a folder at a time from the top; a name it can't insert as it reads isn't.
      file("rose-top.md"),
      file("notes/rose-ideas.md"),
    ]);
    // Only by its name: "notes" names a folder, not a file.
    expect(await atMenu(me, key, "notes")).toEqual([]);
  });

  it("#8857: finds a file in a folder with many others before it, and one whose accents a Mac wrote apart", async () => {
    const { me, folder, key } = await rosemary();
    const put = (path: string) => {
      mkdirSync(join(folder, path, ".."), { recursive: true });
      writeFileSync(join(folder, path), "");
    };
    for (let n = 0; n < 30; n += 1) put(`node_modules/kit-${n}/lib/main.js`);
    for (let n = 0; n < 12; n += 1) put(`app/part-${n}/main.ts`);
    put("reports/2026/quarterly.md");
    put(".cache/quarterly.md");
    put("reports/re\u0301sume\u0301.md");
    put("reports/Mom’s list.md");

    expect(await atMenu(me, key, "quarter")).toEqual([file("reports/2026/quarterly.md")]);
    expect(await atMenu(me, key, "r\u00e9sum\u00e9")).toEqual([
      file("reports/re\u0301sume\u0301.md"),
    ]);
    // Either kind of apostrophe (#9396).
    expect(await atMenu(me, key, "mom's")).toEqual([file("reports/Mom’s list.md")]);
  });

  it("#9465: finds a file without the accents in its name", async () => {
    const { me, folder, key } = await rosemary();
    writeFileSync(join(folder, "Zürich résumé.md"), "");
    expect(await atMenu(me, key, "zurich")).toEqual([file("Zürich résumé.md")]);
    expect(await atMenu(me, key, "résumé")).toEqual([file("Zürich résumé.md")]);
  });

  it("#8857: counts no file in a hidden folder, so 100 of them leave the one that is offered", async () => {
    const { me, folder, key } = await rosemary();
    mkdirSync(join(folder, ".cache"));
    mkdirSync(join(folder, "src"));
    for (let n = 0; n < 100; n += 1) writeFileSync(join(folder, `.cache/ledger-${n}.md`), "");
    writeFileSync(join(folder, "src/ledger.md"), "");

    expect(await atMenu(me, key, "ledger")).toEqual([file("src/ledger.md")]);

    // An engine from before `mention` counts them: what it gave holds no more, and says so.
    const read = me.client.read.bind(me.client);
    me.client.read = (kind, { mention: _, ...payload }) => read(kind, payload);
    expect(await atMenu(me, key, "ledger")).toEqual({ rows: [], partial: true });
  });

  it("#8857: says when not all of the folder was read, with something typed and with nothing", async () => {
    const { me, folder, key } = await rosemary();
    expect(await atMenu(me, key, "")).toBeInstanceOf(Array);
    mkdirSync(join(folder, "deep/".repeat(33)), { recursive: true });
    writeFileSync(join(folder, "deep/".repeat(33), "buried.md"), "");
    writeFileSync(join(folder, "deep/buried-too.md"), "");

    expect(await atMenu(me, key, "buried")).toEqual({
      rows: [file("deep/buried-too.md")],
      partial: true,
    });
    expect(await atMenu(me, key, "")).toMatchObject({ partial: true });
  });

  it("#8857: keeps the task's files and lists the first folders when the search is refused", async () => {
    const { me, otherId, key } = await rosemary();
    const read = me.client.read.bind(me.client);
    me.client.read = (kind, payload) =>
      kind === "bot.workspace.search" ? Promise.reject(new NotAvailable()) : read(kind, payload);
    const roseanne = { kind: "bot", name: "Roseanne", description: null, insert: "@Roseanne" };
    const changed = [file("rose-garden.txt"), file("notes/2026/rose-plan.md")];

    expect(await atMenu(me, key, "rose")).toEqual([
      { ...roseanne, botId: otherId },
      ...changed,
      file("rose-top.md"),
      file("notes/rose-ideas.md"),
    ]);

    me.client.read = (kind, payload) =>
      kind.startsWith("bot.workspace") ? Promise.reject(new NotAvailable()) : read(kind, payload);
    expect(await atMenu(me, key, "rose")).toEqual({
      rows: [{ ...roseanne, botId: otherId }, ...changed],
      partial: true,
    });
  });

  it("puts the file's path in the bot's folder into the message, and the turn has it", async () => {
    const { me, key, agent, folder } = await rosemary([[SAY]]);
    const rows = menuRowsOf(await atMenu(me, key, "plan"));
    const row = rows.find((each) => each.kind === "file")!;

    const typed = "Read @plan";
    const at = { trigger: "@" as const, query: "plan", start: typed.indexOf("@") };
    const { text } = chosenText(typed, at, typed.length, row);
    expect(text).toBe("Read notes/2026/rose-plan.md ");
    expect(row.insert).not.toContain(folder);
    // Sent as the composer sends its words.
    await me.apply({
      type: "sendMessage",
      key,
      text: sentText([], text),
      mode: "auto",
      attachmentIds: [],
    });
    await until(me.client, (state) => state.transcripts[key]?.runs[1]?.state === "completed");
    expect(agent.started.at(-1)?.text).toBe("Read notes/2026/rose-plan.md");
  });

  it("refuses a read the connection changed under, and asks the next engine nothing", async () => {
    const { me, key } = await rosemary();
    const second = await engine([]);
    let moved = false;
    const send = me.sockets[0]!.socket.send.bind(me.sockets[0]!.socket);
    me.sockets[0]!.socket.send = ((data: string) => {
      send(data);
      if (moved || !data.includes('"bot.workspace.search"')) return;
      moved = true;
      // The folder's first read is on its way: the client goes to another engine before it answers.
      queueMicrotask(() => void me.client.connect({ url: second.address }));
    }) as typeof send;

    await expect(atMenu(me, key, "rose")).rejects.toThrow();
    await until(
      me.client,
      ({ connection }) =>
        connection.status === "connected" && connection.gatewayUrl === second.address,
    );
    const asked = me.sockets[1]!.sent.filter(
      (frame) => frame.kind === "bot.workspace" || frame.kind === "task.files",
    );
    expect(asked).toEqual([]);
  });

  it("refuses a folder read queued behind another when the connection changes", async () => {
    const { me, key, botId } = await rosemary();
    const second = await engine([]);
    // The Files tab's folder read goes out and is never answered, so the menu's waits behind it.
    const send = me.sockets[0]!.socket.send.bind(me.sockets[0]!.socket);
    me.sockets[0]!.socket.send = ((data: string) => {
      if (!data.includes('"bot.workspace"')) send(data);
    }) as typeof send;
    const tab = me.apply({ type: "listWorkspace", botId, path: "", offset: 0 });
    let changedRead!: () => void;
    const changed = new Promise<void>((resolve) => (changedRead = resolve));
    const read = me.client.read.bind(me.client);
    me.client.read = (kind, payload) => {
      const answer = read(kind, payload);
      if (kind === "task.files") void answer.then(changedRead);
      return answer;
    };

    const menu = atMenu(me, key, "rose");
    // The changed files are read; the menu's first folder read now waits behind the tab's.
    await changed;
    await new Promise((resolve) => setImmediate(resolve));
    void me.client.connect({ url: second.address });

    await expect(menu).rejects.toThrow(CHANGED_WHILE_CHOOSING);
    await expect(tab).rejects.toThrow();
    await until(me.client, ({ connection }) => connection.status === "connected");
    await new Promise((resolve) => setImmediate(resolve));
    expect(
      me.sockets[1]!.sent.filter((frame) => String(frame.kind).startsWith("bot.workspace")),
    ).toEqual([]);
  });

  it.each([new NotAvailable(), new OutcomeUnknownError()])(
    "lists the other bots and no files when a file read fails: %s",
    async (failure) => {
      const { me, otherId, key } = await rosemary();
      const read = me.client.read.bind(me.client);
      me.client.read = (kind, payload) =>
        kind === "task.files" ? Promise.reject(failure) : read(kind, payload);

      expect(await atMenu(me, key, "rose")).toEqual({
        rows: [
          { kind: "bot", name: "Roseanne", description: null, insert: "@Roseanne", botId: otherId },
        ],
        partial: true,
      });
    },
  );
});
