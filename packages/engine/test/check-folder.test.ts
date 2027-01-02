// What a bot is told when macOS doesn't let it read the Desktop, Documents or Downloads, and who
// has the tool for it. The folders are a test's own. macOS's no can't be made here, so the look at a
// folder gives it.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { TOOLS_RULES } from "../src/index.ts";
import {
  checkFolder,
  FOLDER_RULES,
  FOLDER_WORDS,
  type PersonFolders,
} from "../src/tools/check-folder.ts";
import { settingLink } from "../src/tools/setting-link.ts";
import { createToolEndpoint } from "../src/tools/server.ts";
import type { ToolContext } from "../src/tools/tool.ts";
import { chatEngine, chatService, soon } from "./chat-service-stand-in.ts";
import { testRecord } from "./helpers.ts";

const AT: PersonFolders = { desktop: "/d", documents: "/o", downloads: "/w" };
type Folder = keyof PersonFolders;
type Options = NonNullable<Parameters<typeof checkFolder>[1]>;

const REFUSED = "Operation not permitted";
/** A run whose reads of all three were refused. */
const ALL = Object.values(AT).map((path) => `cat ${path}/packing.txt: ${REFUSED}`);

/** What the tool answers for a turn whose messages came from `from`, one each. */
const asked = (
  tool: ReturnType<typeof checkFolder>,
  folder: Folder,
  from: string[] = ["local"],
  failed: string[] = ALL,
) =>
  tool.run(
    { folder } as never,
    {
      record: { view: (read: (state: object) => unknown) => read({ failedCalls: () => failed }) },
      ...{ turnId: "turn", signal: new AbortController().signal, computerName: () => "Studio" },
      ownWords: () => (from.length === 0 ? undefined : { ids: from }),
      computers: { cameFrom: ([id]: string[]) => id },
    } as unknown as ToolContext,
  );
const blocked: Options = { look: async () => "blocked" };

describe("whether macOS lets a bot read a folder", () => {
  it("#9607: at that Mac the bot names the switch as macOS does, and ends with the page's button", async () => {
    for (const [folder, name] of [
      ["desktop", "Desktop"],
      ["documents", "Documents"],
      ["downloads", "Downloads"],
    ] as const) {
      const answer = await asked(checkFolder(AT, blocked), folder);
      expect(answer).toEqual({
        text:
          `macOS doesn't let me read your ${name}. Turn on ${name} Folder under Clawtrate.\n` +
          FOLDER_WORDS.say,
        setting: { place: "folder-access" },
      });
    }
    expect(FOLDER_WORDS.say).toContain("Don't name another reason");
    expect(settingLink("one", "ada", { place: "folder-access" })).toBe(
      "End your reply with [Open System Settings](clawtrate-setting:place/folder-access/one)",
    );
  });

  it("#9607: from anywhere else, or a routine, it names the computer and has no button", async () => {
    for (const from of [["phone"], ["local", "phone"], []])
      expect(await asked(checkFolder(AT, blocked), "desktop", from)).toBe(
        "macOS doesn't let me read your Desktop. On Studio, open System Settings › Privacy & Security " +
          `› Files & Folders and turn on Desktop Folder under Clawtrate.\n${FOLDER_WORDS.say}`,
      );
  });

  it("#9607: only macOS's own no is one, and nothing of what is in a folder is said", async () => {
    const home = tempDir("folders-");
    const shut = join(home, "shut");
    mkdirSync(join(home, "open"));
    writeFileSync(join(home, "open", "secret plans.txt"), "");
    mkdirSync(shut);
    chmodSync(shut, 0);
    onTestFinished(() => chmodSync(shut, 0o700));
    const at = { desktop: join(home, "open"), documents: join(home, "gone"), downloads: shut };
    const look = (folder: Folder) =>
      asked(checkFolder(at), folder, ["local"], [`cat ${at[folder]}/packing.txt: ${REFUSED}`]);
    expect(await look("desktop")).toBe(
      "macOS lets you read Desktop. What failed there has another reason.",
    );
    const cantTell =
      "I can't tell whether macOS lets you read Documents. Tell the person what failed, and that " +
      "you don't know why.";
    expect(await look("documents")).toBe(cantTell);
    // Windows, and an administrator, read it all the same.
    const reads = process.platform === "win32" || process.getuid?.() === 0;
    expect(await look("downloads")).toBe(FOLDER_WORDS[reads ? "readable" : "unknown"]("downloads"));
  });

  it("#9607: a folder is never looked at before macOS refused a call of the same run there", async () => {
    const looked: string[] = [];
    const look: Options["look"] = async (path) => (looked.push(path), "blocked");
    const at = { ...AT, desktop: "/people/ada/Desktop" };
    const after = (...failed: string[]) =>
      asked(checkFolder(at, { look }), "desktop", ["local"], failed);
    for (const failed of [
      [],
      ["ls ~/Desktop: No such file or directory"],
      [`cat ~/Documents/packing.txt: ${REFUSED}`],
      [`ls ~/Desktop-old: ${REFUSED}`],
      [`ls Desktop: ${REFUSED}`],
      ["ls ~/Desktop: No such file or directory", `rm notes.md: ${REFUSED}`],
    ])
      expect(await after(...failed), failed.join()).toBe(FOLDER_WORDS.unknown("desktop"));
    expect(looked).toEqual([]);
    for (const named of [
      "/people/ada/Desktop",
      "~/Desktop/a.txt",
      '"$HOME/Desktop"',
      "${HOME}/desktop",
    ])
      expect(await after(`ls ${named}\n${REFUSED}`), named).toMatchObject({
        setting: { place: "folder-access" },
      });
    expect(looked).toEqual(Array(4).fill("/people/ada/Desktop"));
  });

  it("#9607: a look that waits for macOS's question ends as not known, and no second one waits beside it", async () => {
    const looked: string[] = [];
    let answer!: (found: "readable") => void;
    const look: Options["look"] = (path) => {
      looked.push(path);
      return new Promise((resolve) => (answer = resolve));
    };
    const tool = checkFolder(AT, { look, waitMs: 20 });
    expect(await asked(tool, "desktop")).toBe(FOLDER_WORDS.unknown("desktop"));
    expect(await asked(tool, "documents")).toBe(FOLDER_WORDS.unknown("documents"));
    expect(looked).toEqual(["/d"]);
    answer("readable");
    const next = asked(checkFolder(AT, { look: async () => "readable" }), "downloads");
    expect(await next).toBe(FOLDER_WORDS.readable("downloads"));
    // The call that had given up isn't looked for after all.
    expect(looked).toEqual(["/d"]);
  });
});

describe("who can look", () => {
  it("#9607: a bot has the tool only in the app on a Mac, never for a request from Slack or Discord or on another computer", () => {
    const has = (folders: PersonFolders | undefined, calls: object) => {
      const endpoint = createToolEndpoint({
        ...{ record: testRecord(), botsRoot: tempDir("bots-"), home: tempDir("home-") },
        personFolders: folders,
      });
      onTestFinished(() => endpoint.close());
      endpoint.listening("http://127.0.0.1:1/mcp");
      return endpoint
        .grant("ada", "task", { asks: true, ...calls })!
        .asks!.includes("check_folder");
    };
    expect(has(AT, {})).toBe(true);
    expect(has(undefined, {})).toBe(false);
    for (const calls of [
      { work: true },
      { elsewhere: true },
      { elsewhere: true, sendsFiles: true },
    ])
      expect(has(AT, calls), JSON.stringify(calls)).toBe(false);
  });

  it("#9607: a bot told of the tool calls it once, with no card, and one without it isn't told", async () => {
    const desktop = tempDir("desktop-");
    const personFolders = { ...AT, desktop };
    for (const [folders, status] of [
      [personFolders, "failed"],
      [personFolders, "completed"],
      [undefined, "failed"],
    ] as const) {
      const e = await chatEngine(await chatService(), {
        ...(folders && { personFolders: folders }),
        answer: () =>
          folders
            ? [
                {
                  ...{ type: "work", id: "read", kind: "command", status },
                  title: `cat ${desktop}/packing.txt`,
                  ...(status === "failed" && { detail: `cat: ${REFUSED}` }),
                },
                {
                  ...{ type: "tool", id: "look", tool: "check_folder", tell: true },
                  input: { folder: "desktop" },
                },
              ]
            : "Done.",
      });
      const made = await e.ask("command", "task.create", { botId: "maple", title: "Plans" });
      const taskId = (made.made as string[])[0]!;
      await e.ask("command", "message.send", { taskId, text: "Read packing.txt on my Desktop" });
      await soon(async () =>
        expect((await e.snapshot(taskId)).turns).toMatchObject([{ status: "finished" }]),
      );
      const { items, messages, requests } = await e.snapshot(taskId);
      expect(requests).toEqual([]);
      expect(e.opened[0]!.instructions!.includes(FOLDER_RULES)).toBe(folders !== undefined);
      if (!folders) continue;
      expect(items).toMatchObject([
        { id: "read" },
        { engineTool: "check_folder", status: "completed" },
      ]);
      expect((messages as { text: string }[]).at(-1)!.text).toBe(
        // The folder can be read, and only a refused call has the engine look.
        FOLDER_WORDS[status === "failed" ? "readable" : "unknown"]("desktop"),
      );
    }
    expect(TOOLS_RULES).not.toContain("check_folder");
  });
});
