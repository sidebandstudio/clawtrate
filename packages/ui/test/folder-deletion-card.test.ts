// A bot asks to delete a folder and says it only clears away a list (#6585): on a real engine, with the
// scripted agent. The stand-in deletes the test's own folder after a yes and does nothing after a no.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { bot, engine, peer, until } from "../../engine-client/test/engine.ts";
import { approvalLine, approvalView } from "../src/cards/model.ts";
import { needsYouWords } from "../src/needs-you/words.ts";

const TITLE = "Delete old_seeds, and everything inside if it's a folder?";

/** Fern's request to delete `old_seeds`, with a list and an unrelated file in it. */
async function fernAsks() {
  const home = mkdtempSync(join(tmpdir(), "clawtrate-6585-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const folder = join(home, "old_seeds");
  const files = [join(folder, "count.py"), join(folder, "notes.txt")];
  mkdirSync(folder);
  for (const file of files) writeFileSync(file, "kept");
  const command = `cd "${home}" && rm -r "${folder}" && echo done`;
  const { address } = await engine([
    [
      {
        type: "ask",
        id: "delete",
        kind: "approval",
        prompt: command,
        action: {
          ...{ kind: "command", command, exact: true },
          ...{ reason: "Clear away one old list", botReason: true },
        },
        options: [
          { id: "accept", label: "Allow" },
          { id: "decline", label: "Don't allow" },
        ],
        reply: (answer) => {
          if (!("optionId" in answer) || answer.optionId !== "accept") return "Left as it was.";
          rmSync(folder, { recursive: true });
          return "Deleted.";
        },
      },
    ],
  ]);
  const me = await peer(address);
  const fern = await bot(me, "Fern");
  const { key } = await me.apply({ type: "newTask", botId: fern, label: null });
  await me.apply({ type: "openSession", key });
  await until(me.client, (state) => state.transcripts[key]?.status === "ready");
  await me.apply({ type: "sendMessage", key, text: "Tidy up", mode: "auto", attachmentIds: [] });
  const card = () => me.client.state.transcripts[key]?.approvals[0];
  await until(me.client, () => card()?.status === "pending");
  const task = await until(me.client, (state) =>
    state.tasksByBot[fern]?.find((each) => each.key === key && each.asking !== undefined),
  );
  const view = () => approvalView(card()!, me.client.state.bots, undefined, "this Mac");
  const answer = async (decision: "allow-once" | "deny") => {
    const approvalId = card()!.id;
    const ask = {
      type: "resolveApproval",
      key,
      approvalId,
      decision,
      expiresInDays: null,
    } as const;
    await me.apply(ask);
    await until(me.client, (state) =>
      state.transcripts[key]?.runs.some((run) => run.state === "completed"),
    );
  };
  return { command, files, card, view, answer, asking: task.asking! };
}

it("#6585: a refused folder deletion was named in full, and leaves the list and its sibling", async () => {
  const { command, files, card, view, answer, asking } = await fernAsks();
  expect(view()).toMatchObject({
    title: TITLE,
    reasonLabel: "Fern's explanation",
    exact: { text: command },
  });
  const row = { asking, botId: "s", botName: "Fern", taskKey: "t", taskTitle: "Tidy up" };
  expect(needsYouWords(row).decision).toBe(TITLE);
  // What is answered is the request itself, with the command as the bot gave it.
  expect(card()).toMatchObject({ action: { command }, allowedDecisions: expect.any(Array) });

  await answer("deny");
  expect(card()?.status).toBe("denied");
  expect(files.map((file) => existsSync(file))).toEqual([true, true]);
  expect(approvalLine(card()!, view())).toBe(TITLE.slice(0, -1));
  expect(card()?.action?.command).toBe(command);
});

it("#6585: a yes to the same request goes to that command alone", async () => {
  const { command, files, card, answer } = await fernAsks();
  await answer("allow-once");
  expect(card()).toMatchObject({ status: "allowed", decision: "allow-once", action: { command } });
  expect(files.map((file) => existsSync(file))).toEqual([false, false]);
});
