// The phone's name editor on the named gateway. The relay delays delivery while a second
// paired admin saves. Every reply to a rename request comes from OpenClaw.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { expect } from "vitest";
import {
  launch,
  lit,
  openBotTasks,
  type operator,
  see,
  shoot,
  steps,
  tap,
  typeInto,
  until,
  waitFor,
  waitGone,
  type RelayFrame,
} from "./harness.ts";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const fileSet = "agents.files.set";
const patch = "config.patch";
const done = { id: "profile-edit-save", text: "Done", enabled: true };
const fileName = "IDENTITY.md";
const authored = (name: string, note: string) =>
  [
    "\uFEFF# Meadow's notes",
    "",
    `- **Name:** _${name}_  `,
    "- Creature: gardener",
    "- Theme: Moss",
    "- Emoji: 🪴",
    "- Avatar: art/meadow.png",
    "",
    "Meadow and Coral keep notes at the café.  ",
    note,
  ].join("\r\n");

type Admin = Awaited<ReturnType<typeof operator>>;
type Config = {
  hash: string;
  config: {
    agents: {
      entries: Record<string, { name: string; identity: { name: string; theme?: string } }>;
    };
  };
};
type FileReply = { workspace: string; file: { name: string; hash: string; content: string } };
type Write = {
  request: RelayFrame;
  configHash: unknown;
  file: FileReply | undefined;
  ok?: boolean;
  error?: unknown;
};

export function renameTraffic(bot: string) {
  const writes: Write[] = [];
  let configHash: unknown;
  let file: FileReply | undefined;
  let competition: { method: string; save: () => Promise<void> } | undefined;
  return {
    writes,
    startPress() {
      configHash = undefined;
      file = undefined;
      return writes.length;
    },
    beforeNext(method: string, save: () => Promise<unknown>) {
      const finished = Promise.withResolvers<void>();
      competition = { method, save: () => save().then(() => finished.resolve(), finished.reject) };
      return finished.promise;
    },
    async fromPhone(frame: RelayFrame) {
      if (
        !frame.method ||
        ![fileSet, patch, "config.set", "config.apply", "agents.update"].includes(frame.method)
      )
        return;
      writes.push({ request: frame, configHash, file });
      if (competition?.method === frame.method) {
        const { save } = competition;
        competition = undefined;
        await save();
      }
    },
    fromGateway(frame: RelayFrame, method: string | undefined) {
      if (method === "config.get" && frame.ok) configHash = frame.payload?.hash;
      if (method === "agents.files.get" && frame.ok && frame.payload?.agentId === bot) {
        const read = frame.payload as FileReply;
        if (read.file.name === fileName) file = read;
      }
      if (method === fileSet || method === patch) {
        const write = writes.findLast(({ request }) => request.id === frame.id);
        if (write && typeof frame.ok === "boolean") {
          write.ok = frame.ok;
          write.error = frame.error;
        }
      }
    },
  };
}

/** The editor is open with the first new name typed. Finish on the final name's profile. */
export async function checkNameSaves(
  admin: Admin,
  bot: string,
  workspace: string,
  address: string,
  traffic: ReturnType<typeof renameTraffic>,
  first: string,
  last: string,
) {
  const target = { agentId: bot, name: fileName };
  const config = () => admin.request<Config>("config.get", {});
  const initial = await config();
  const entries = initial.config.agents.entries;
  const seed = "Water on Friday.";
  const edit = "Another editor watered on Thursday.";
  const theme = "Woodland";
  const beforeName = "Meadow";
  const original = authored(beforeName, seed);
  const competing = authored(beforeName, edit);
  await admin.requestOnce(fileSet, { ...target, content: original });
  const readback = async (phase: string, content: string, name: string, otherTheme?: string) => {
    const saved = await config();
    const entry = entries[bot]!;
    const identity = { ...entry.identity, name, ...(otherTheme ? { theme: otherTheme } : {}) };
    expect(
      isDeepStrictEqual(saved.config.agents.entries, {
        ...entries,
        [bot]: { ...entry, name, identity },
      }),
      `${phase}: config.get entries`,
    ).toBe(true);
    const { file, workspace: readWorkspace } = await admin.request<FileReply>(
      "agents.files.get",
      target,
    );
    expect(readWorkspace === workspace).toBe(true);
    expect(file.hash).toBe(sha(content));
    expect(Buffer.from(file.content)).toEqual(Buffer.from(content));
    expect(readFileSync(join(workspace, fileName))).toEqual(Buffer.from(content));
    await until(
      `${phase}: agents.list shows ${name}`,
      async () => {
        const { agents } = await admin.request<{
          agents: Array<{ id: string; name?: string; identity?: { name?: string } }>;
        }>("agents.list", {});
        const row = agents.find((agent) => agent.id === bot);
        return row?.name === name && row.identity?.name === name;
      },
      120_000,
    );
    console.log(
      `${phase}: settings and list ${name}; IDENTITY.md ${Buffer.byteLength(content)} bytes ${sha(content)}`,
    );
    return saved.hash;
  };
  const methods = (from: number) => traffic.writes.slice(from).map(({ request }) => request.method);
  const fileWrite = (from: number, before: string, after: string) => {
    const write = traffic.writes[from]!;
    const hash = sha(before);
    expect(write.file?.file.hash).toBe(hash);
    expect(write.file?.file.content).toBe(before);
    expect(write.file?.workspace === workspace).toBe(true);
    expect(admin.serverVersion).toBeTruthy();
    // Only the pin predates the workspace precondition among supported gateway versions.
    const precondition =
      admin.serverVersion === "2026.10.6" ? {} : { expectedWorkspace: workspace };
    expect(
      isDeepStrictEqual(write.request.params, {
        ...target,
        content: after,
        expectedHash: hash,
        ...precondition,
      }),
      "file write held to the phone's read",
    ).toBe(true);
    return write;
  };
  const namePatch = (index: number, name: string, base: string) => {
    const write = traffic.writes[index]!;
    expect(write.configHash).toBe(base);
    const params = write.request.params!;
    expect(Object.keys(params).sort()).toEqual(["baseHash", "raw"]);
    expect(params.baseHash).toBe(base);
    expect(
      isDeepStrictEqual(JSON.parse(String(params.raw)), {
        agents: { entries: { [bot]: { name, identity: { name } } } },
      }),
      "patch changes only the two names",
    ).toBe(true);
    return write;
  };
  const error = (words: string) => ({ id: "profile-edit-error", text: `^${lit(words)}$` });
  const confirmed = (name: string) => [
    // config.patch alone took 56 s on CI. The editor closes after reading the new name
    // from the gateway and recording the confirmed rename, on top of the write itself.
    waitGone({ id: "profile-edit-save" }, 180_000),
    waitFor({ id: "profile-name", text: name }),
  ];

  const base = await readback("Before rename", original, beforeName);
  expect(traffic.writes).toHaveLength(0);
  let from = traffic.startPress();
  await Promise.all([
    traffic.beforeNext(fileSet, () =>
      admin.requestOnce(fileSet, { ...target, expectedHash: sha(original), content: competing }),
    ),
    steps("profile-name-file-conflict", [
      tap(done),
      waitFor(error("The bot's identity file changed meanwhile, so nothing was changed.")),
      see(done),
    ]),
  ]);
  expect(methods(from)).toEqual([fileSet]);
  const conflict = fileWrite(from, original, authored(first, seed));
  expect(conflict.ok).toBe(false);
  expect(conflict.error).toMatchObject({
    code: "INVALID_REQUEST",
    details: { type: "agent_file_conflict", name: fileName, currentHash: sha(competing) },
  });
  expect(await readback("Competing file save kept", competing, beforeName)).toBe(base);
  await shoot("profile-name-file-conflict");

  from = traffic.startPress();
  await steps("profile-rename", [tap(done), ...confirmed(first)]);
  expect(methods(from)).toEqual([fileSet, patch]);
  const renamed = authored(first, edit);
  expect(fileWrite(from, competing, renamed).ok).toBe(true);
  expect(namePatch(from + 1, first, base).ok).toBe(true);
  const afterRename = await readback("Phone renamed the bot", renamed, first);

  from = traffic.startPress();
  await Promise.all([
    traffic.beforeNext(patch, () =>
      admin.requestOnce(patch, {
        baseHash: afterRename,
        raw: JSON.stringify({ agents: { entries: { [bot]: { identity: { theme } } } } }),
      }),
    ),
    steps("profile-name-settings-conflict", [
      tap({ id: "profile-edit" }),
      typeInto("profile-name-field", last),
      tap(done),
      waitFor(
        error(
          `Its identity file names ${last}, but the gateway's settings changed meanwhile, so the gateway still lists it as ${first}. Tap Done to finish.`,
        ),
      ),
      see(done),
    ]),
  ]);
  expect(methods(from)).toEqual([fileSet, patch]);
  const final = authored(last, edit);
  expect(fileWrite(from, renamed, final).ok).toBe(true);
  const stale = namePatch(from + 1, last, afterRename);
  expect(stale.ok).toBe(false);
  expect(stale.error).toMatchObject({
    code: "INVALID_REQUEST",
    message: expect.stringMatching(/config changed since last load/i),
  });
  const fresh = await readback(
    "Phone saved the file, gateway refused stale settings",
    final,
    first,
    theme,
  );
  expect(fresh).not.toBe(afterRename);
  await shoot("profile-name-partial");

  launch({ devGateway: address });
  await steps("profile-name-partial-after-restart", [
    waitFor({ id: `bot-${bot}` }, 120_000),
    ...openBotTasks(bot),
    tap({ id: "bot-name", text: first }),
    waitFor({
      id: "profile-rename-warning",
      text: lit(
        `Its identity file names ${last}, but the gateway still lists it as ${first}. Rename it again to finish.`,
      ),
    }),
  ]);
  await shoot("profile-name-partial-after-restart");
  expect(methods(from)).toEqual([fileSet, patch]);
  from = traffic.startPress();
  await steps("profile-name-finish", [
    tap({ id: "profile-edit" }),
    typeInto("profile-name-field", last),
    tap(done),
    ...confirmed(last),
    waitGone({ id: "profile-rename-warning" }),
  ]);
  expect(methods(from)).toEqual([patch]);
  expect(traffic.writes[from]?.file?.file.hash).toBe(sha(final));
  expect(namePatch(from, last, fresh).ok).toBe(true);
  await readback("Explicit settings-only finish", final, last, theme);
  expect(methods(0)).toEqual([fileSet, fileSet, patch, fileSet, patch, patch]);
  return Buffer.from(final);
}
