// Files picked once the box that opened the picker is gone (#6789): they go to the chat it was opened
// from, or what is said tells why they weren't added.
import { describe, expect, it } from "vitest";
import { attachedAs, keepFiles, keptFilesOf } from "../src/kept-files.ts";
import { addLateFiles, lateChat } from "../src/late-files.ts";
import { taskDeleted } from "../src/unsent-here.ts";

const TASK = "9b0c4f8e-2d61-4a57-9a31-5c0f3e7d2b10";
let engines = 0;
const engine = () => `late-${++engines}`;
const file = (name: string) => new File(["x"], name, { type: "text/plain" });
const TO = { bot: "Tansy", limit: 2, beside: false, chat: { title: null } };
const names = (id: string) => keptFilesOf(`engine:${id}`, TASK).map((each) => each.name);

describe("#6789: files picked once their box is gone", () => {
  it("are added to the chat the picker was opened from, after what it holds, and it says where they are", () => {
    const id = engine();
    const held = attachedAs({ id: "h", fileName: "a.txt", mimeType: "text/plain", sizeBytes: 1 });
    keepFiles(`engine:${id}`, TASK, [held]);
    expect(addLateFiles(`engine:${id}|${TASK}`, [file("beds.txt")], TO)).toEqual({
      ...{ text: "beds.txt is in your message to Tansy.", tone: "info" },
    });
    expect(names(id)).toEqual(["a.txt", "beds.txt"]);
    // One of several chats with the bot is named.
    const both = [file("c.txt"), file("d.txt")];
    const beds = { ...TO, limit: 9, chat: { title: "Beds" } };
    expect(addLateFiles(`engine:${id}|${TASK}`, both, beds).text).toBe(
      "2 files are in your message to Tansy in “Beds”.",
    );
  });

  it("are not added past what one message carries, and it says so", () => {
    const id = engine();
    const three = [file("a"), file("b"), file("c")];
    expect(addLateFiles(`engine:${id}|${TASK}`, three, TO)).toEqual({
      text: "3 files weren't added. One message to Tansy takes up to 2 files.",
      tone: "danger",
    });
    expect(names(id)).toEqual([]);
  });

  it("are not added once that chat is deleted here or isn't listed", () => {
    const [id, other] = [engine(), engine()];
    taskDeleted(id, TASK);
    const gone = {
      text: "beds.txt wasn't added. The chat you chose it for isn't listed any more.",
      tone: "danger",
    };
    expect(addLateFiles(`engine:${id}|${TASK}`, [file("beds.txt")], TO)).toEqual(gone);
    const later = { ...TO, chat: null };
    expect(addLateFiles(`engine:${other}|${TASK}`, [file("beds.txt")], later)).toEqual(gone);
    expect([names(id), names(other)]).toEqual([[], []]);
  });

  it("find their chat by its own key and its own bot: never one deleted elsewhere, nor a later bot of the same id", () => {
    const state = (createdAt: number, keys: string[]) =>
      ({
        connection: { gatewayId: "e" },
        bots: [{ id: "tansy", createdAt }],
        tasksByBot: { tansy: keys.map((key) => ({ key, title: "Beds", isMain: key === "main" })) },
      }) as unknown as Parameters<typeof lateChat>[0];
    const find = (now: ReturnType<typeof state>, task: string, engine = "e") =>
      lateChat(now, engine, { id: "tansy", createdAt: 1 }, task);
    expect(find(state(1, ["main", TASK]), TASK)).toEqual({ title: "Beds" });
    expect(find(state(1, ["main", TASK]), "main")).toEqual({ title: null });
    expect(find(state(1, ["main"]), TASK)).toBeNull();
    expect(find(state(2, ["main", TASK]), TASK)).toBeNull();
    // The bot's own key, before the engine lists its main chat.
    expect(find(state(1, []), "agent:tansy:main")).toEqual({ title: null });
    expect(find(state(2, []), "agent:tansy:main")).toBeNull();
    // Another computer's chats aren't in this list.
    expect(find(state(2, []), TASK, "other")).toEqual({ title: null });
  });
});
