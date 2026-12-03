// Requests from the normal picture editor, observed between its TLS front and the named gateway.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { choiceFromPicture } from "@clawtrate/core";
import { expect } from "vitest";
import {
  env,
  launch,
  layout,
  lit,
  openBotTasks,
  type operator,
  relay,
  see,
  shoot,
  steps,
  tap,
  until,
  waitFor,
  waitGone,
  workspaceFor,
  type RelayFrame,
} from "./harness.ts";
import { renameTraffic } from "./profile-rename.ts";
import { creaturePng } from "../test/fixtures/creature-png.ts";

const METHOD = "clawtrate-bots.picture.set";
const sha = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

export async function pictureRelay(bot: string) {
  const names = renameTraffic(bot);
  const traffic = {
    next: null as "missing" | "config-changed" | "delay-request" | "delay-reply" | null,
    identityReads: 0,
    requests: [] as RelayFrame[],
    replies: [] as RelayFrame[],
    releaseRequest: Promise.withResolvers<void>(),
    releaseReply: Promise.withResolvers<void>(),
    replyReleased: false,
  };
  let heldReply: string | undefined;
  const proxy = await relay(env.gateway, {
    async fromPhone(frame) {
      if (frame.method === "gateway.identity.get") traffic.identityReads++;
      await names.fromPhone(frame);
      if (frame.method !== METHOD || !frame.id) return null;
      traffic.requests.push(frame);
      const next = traffic.next;
      traffic.next = null;
      if (next === "missing" || next === "config-changed") {
        const error =
          next === "missing"
            ? { code: "INVALID_REQUEST", message: `unknown method: ${METHOD}` }
            : { code: "INVALID_REQUEST", message: "Settings changed.", details: { reason: next } };
        return { type: "res", id: frame.id, ok: false, error };
      }
      if (next === "delay-request") await traffic.releaseRequest.promise;
      if (next === "delay-reply") heldReply = frame.id;
      return null;
    },
    async fromGateway(frame, method) {
      names.fromGateway(frame, method);
      if (method !== METHOD) return;
      traffic.replies.push(frame);
      if (heldReply && heldReply === frame.id) {
        await traffic.releaseReply.promise;
        traffic.replyReleased = true;
      }
    },
  });
  return {
    ...proxy,
    names,
    traffic,
    async close() {
      traffic.releaseRequest.resolve();
      traffic.releaseReply.resolve();
      await proxy.close();
    },
  };
}

type Traffic = Awaited<ReturnType<typeof pictureRelay>>["traffic"];
const save = { id: "profile-edit-save", text: "Save" };
const check = { id: "profile-edit-save", text: "Check picture" };
const change = { id: "profile-change-picture" };
const errorText = (words: string) => ({ id: "profile-edit-error", text: lit(words) });
const editorGone = waitGone({ id: "profile-edit-save" });

export async function checkPictureSaves(
  admin: Awaited<ReturnType<typeof operator>>,
  bot: string,
  name: string,
  address: string,
  traffic: Traffic,
  workspace: string,
  identity: Buffer,
  openEditor: () => Promise<void>,
) {
  const file = { agentId: bot, name: "IDENTITY.md" };
  const readback = async (phase: string, expected: string | null) => {
    const { config } = await admin.request<{
      config: {
        agents: { entries: Record<string, { identity?: { avatar?: string } }> };
      };
    }>("config.get", {});
    expect(config.agents.entries[bot]).toBeDefined();
    const configured = config.agents.entries[bot]!.identity?.avatar ?? null;
    expect(configured === expected, `${phase}: config.get`).toBe(true);
    // agents.list can briefly show the previous settings after publication.
    await until(`${phase}: agents.list shows the expected picture`, async () => {
      const { agents } = await admin.request<{
        agents: Array<{ id: string; identity?: { avatarUrl?: string } }>;
      }>("agents.list", {});
      const row = agents.find((each) => each.id === bot);
      return !!row && (row.identity?.avatarUrl ?? null) === expected;
    });
    const read = await admin.request<{ file: { content: string } }>("agents.files.get", file);
    expect(Buffer.from(read.file.content)).toEqual(identity);
    expect(readFileSync(join(workspaceFor(workspace), file.name))).toEqual(identity);
    console.log(
      `${phase}: config.get and agents.list ${expected ? sha(expected) : "none"}; IDENTITY.md ${identity.length} bytes ${sha(identity)}`,
    );
  };
  const submitted = (index: number, original: string | null) => {
    const frame = traffic.requests[index];
    expect(frame?.params).toEqual({
      bot,
      expected: original === null ? null : sha(original.trim()),
      avatar: expect.any(String),
    });
    return frame!.params!.avatar as string;
  };
  const checkedReply = (index: number, avatar: string) => {
    expect(traffic.replies.find((reply) => reply.id === traffic.requests[index]!.id)).toMatchObject(
      { ok: true, payload: { bot, avatar: sha(avatar) } },
    );
  };

  await readback("Before picture edit", null);
  await openEditor();
  // These refusals are injected on the wire. The pinned gateway serializes ordinary
  // admin writes across the snapshot and publication, so neither request is forwarded.
  for (const [failure, words] of [
    [
      "missing",
      "This gateway doesn't have Clawtrate's bots plugin, so a bot's picture can't be changed here.",
    ],
    [
      "config-changed",
      "The gateway's settings changed while the picture was being saved. Try again.",
    ],
  ] as const) {
    traffic.next = failure;
    await steps(`picture-refused-${failure}`, [tap(save), waitFor(errorText(words)), see(save)]);
    await shoot(`profile-picture-${failure}`);
    await readback(`Injected ${failure}`, null);
  }
  await steps("profile-submit-picture", [tap(save)]);
  // The gateway took nearly a minute to answer on 2026.11.10. The phone still needs
  // to read the published bot list before closing the editor.
  await until(
    "the gateway answered the phone's first picture save",
    async () => traffic.replies.find((reply) => reply.id === traffic.requests[2]?.id),
    120_000,
  );
  const original = submitted(2, null);
  expect(submitted(0, null)).toBe(original);
  expect(submitted(1, null)).toBe(original);
  expect(choiceFromPicture(original)).toEqual({
    family: "shellfolk",
    shell: "turret",
    color: "pink",
  });
  checkedReply(2, original);
  await readback("Phone save confirmed", original);
  await steps("profile-confirm", [
    editorGone,
    see({ ...change, text: `Change ${name}'s picture` }),
    see({ id: "profile-name", text: name }),
  ]);
  await shoot("profile-after");

  // Hold the phone's actual frame on its authenticated connection. The independent
  // admin's save finishes before that frame reaches the plugin.
  traffic.next = "delay-request";
  await steps("profile-earlier-save", [tap(change), tap({ id: "creature-lantern" }), tap(save)]);
  await until(
    "the phone's earlier save reached the relay",
    async () => traffic.requests.length === 4,
  );
  const delayed = submitted(3, original);
  const competing = `data:image/png;base64,${creaturePng}`;
  expect(new Set([original, delayed, competing]).size).toBe(3);
  const otherSave = (before: string, avatar: string) =>
    admin.requestOnce(METHOD, { bot, expected: sha(before.trim()), avatar });
  expect(await otherSave(original, competing)).toEqual({ bot, avatar: sha(competing) });
  await readback("Competing admin accepted before earlier request", competing);
  traffic.releaseRequest.resolve();
  await steps("profile-earlier-refused", [
    waitFor(
      errorText("This bot's picture changed since you opened it. Look at it again, then choose."),
    ),
    see(save),
  ]);
  expect(traffic.replies.find((r) => r.id === traffic.requests[3]!.id)).toMatchObject({
    ok: false,
    error: { details: { reason: "picture-changed" } },
  });
  await readback("Earlier request refused by gateway", competing);
  await shoot("profile-picture-changed");

  // Hold a genuine success reply on the old socket. An explicit admin save restores
  // the prior picture before the phone checks its uncertain write.
  traffic.next = "delay-reply";
  await steps("profile-lost-reply", [
    tap({ id: "profile-edit-cancel" }),
    tap(change),
    tap({ id: "creature-lantern" }),
    tap(save),
  ]);
  await until("the relay received the successful reply", async () =>
    traffic.replies.some((r) => r.id === traffic.requests[4]?.id && r.ok),
  );
  const unconfirmed = submitted(4, competing);
  checkedReply(4, unconfirmed);
  await readback("Gateway accepted the phone's unconfirmed picture", unconfirmed);
  expect(await otherSave(unconfirmed, competing)).toEqual({ bot, avatar: sha(competing) });
  await steps("profile-check-only", [
    waitFor(check, 120_000),
    tap(check),
    waitFor(errorText("The gateway still shows the previous picture. You can check again.")),
    see(check),
  ]);
  expect(traffic.requests).toHaveLength(5);
  await readback("Check picture leaves the competing save intact", competing);
  await shoot("profile-picture-check-only");

  launch({ devGateway: address });
  await steps("profile-start-again", [
    waitFor({ id: `bot-${bot}` }, 120_000),
    ...openBotTasks(bot),
    tap({ id: "bot-name", text: name }),
    waitFor(change),
    tap(change),
    tap({ id: "creature-shellfolk" }),
    tap(save),
  ]);
  const reply = await until(
    "the gateway answered the phone's post-restart save",
    async () => traffic.replies.find((r) => r.id === traffic.requests[5]?.id),
    120_000,
  );
  const latest = submitted(5, competing);
  expect(new Set([competing, unconfirmed, latest]).size).toBe(3);
  if (reply.ok) {
    checkedReply(5, latest);
  } else {
    // OpenClaw may write the config and then lose authority in post-write processing.
    expect(reply).toMatchObject({
      ok: false,
      error: {
        code: "UNAVAILABLE",
        message: expect.stringMatching(/ConfigWritePostCommitError: Config was written/),
      },
    });
  }
  await readback("Explicit phone save after restart", latest);
  if (!reply.ok) {
    await steps("profile-check-after-restart", [
      waitFor({ ...check, enabled: true }, 120_000),
      tap(check),
    ]);
  }
  await steps("profile-restart-confirmed", [editorGone, see(change)]);
  expect(traffic.requests).toHaveLength(6);
  traffic.releaseReply.resolve();
  await until("the old socket's held reply was released", async () => traffic.replyReleased);
  await steps("profile-reopen-after-late-reply", [
    tap(change),
    see({ id: "creature-shell-spiral" }),
    tap({ id: "profile-edit-cancel" }),
    see(change),
  ]);
  await readback("After releasing the old reply", latest);
  expect(traffic.requests).toHaveLength(6);
  await shoot("profile-picture-after-restart");
}

/** An isolated phone save. Observe how the editor settles before any further tap. */
export async function checkAcceptedPicture(
  admin: Awaited<ReturnType<typeof operator>>,
  bot: string,
  name: string,
  pictures: Awaited<ReturnType<typeof pictureRelay>>,
) {
  const { traffic } = pictures;
  const counts = () => ({
    pictureWrites: traffic.requests.length,
    fileAndSettingsWrites: pictures.names.writes.length,
  });
  expect(counts()).toEqual({ pictureWrites: 0, fileAndSettingsWrites: 0 });
  await steps("accepted-picture-tap-save", [tap({ ...save, enabled: true })]);
  const request = await until(
    "the phone's picture write",
    async () => traffic.requests[0],
    120_000,
  );
  const avatar = request.params?.avatar;
  if (typeof avatar !== "string") throw new Error("The phone sent no picture.");
  expect(request.params?.bot).toBe(bot);
  expect(request.params?.expected).toBeNull();
  expect(choiceFromPicture(avatar)).toEqual({
    family: "shellfolk",
    shell: "turret",
    color: "pink",
  });
  const digest = sha(avatar);
  console.log(`Phone sent one picture save, sha256 ${digest}.`);
  const reply = await until(
    "the real gateway reply to this picture write",
    async () => traffic.replies.find((frame) => frame.id === request.id),
    120_000,
  );
  expect(reply).toMatchObject({ ok: true, payload: { bot, avatar: digest } });
  console.log(`Gateway accepted the picture, sha256 ${digest}.`);
  const { config } = await admin.request<{
    config: { agents: { entries: Record<string, { identity?: { avatar?: string } }> } };
  }>("config.get", {});
  expect(config.agents.entries[bot]?.identity?.avatar === avatar, "independent config.get").toBe(
    true,
  );
  console.log(`Independent config.get confirms sha256 ${digest}.`);
  await until(
    "the published picture in the independent bot list",
    async () => {
      const { agents } = await admin.request<{
        agents: Array<{ id: string; identity?: { avatarUrl?: string } }>;
      }>("agents.list", {});
      return agents.find((a) => a.id === bot)?.identity?.avatarUrl === avatar;
    },
    120_000,
  );
  console.log(`Independent agents.list confirms sha256 ${digest}.`);

  let observed = "no editor action";
  const outcome = await until(
    () => `the profile or Check picture after the accepted save (last action: ${observed})`,
    async () => {
      const at = await layout();
      const button = at.get("profile-edit-save")?.[0]?.text;
      observed = button ?? "no editor action";
      if (button === "Check picture") return "check";
      if (
        !at.has("profile-edit-save") &&
        at.get("profile-change-picture")?.[0]?.text === `Change ${name}'s picture`
      )
        return "dismissed";
      return null;
    },
    120_000,
  ).catch(async (error: unknown) => {
    console.log(`Editor still unsettled: ${observed}, ${JSON.stringify(counts())}.`);
    await shoot("accepted-picture-unsettled");
    throw error;
  });
  const before = counts();
  console.log(`Before any further tap: ${outcome}, ${JSON.stringify(before)}.`);
  expect(before).toEqual({ pictureWrites: 1, fileAndSettingsWrites: 0 });
  await shoot(`accepted-picture-${outcome}`);
  if (outcome === "check") {
    try {
      await steps("accepted-picture-read-only-check", [
        tap({ ...check, enabled: true }),
        editorGone,
        see({ ...change, text: `Change ${name}'s picture` }),
      ]);
      await shoot("accepted-picture-read-only-result");
    } finally {
      const after = counts();
      console.log(`After Check picture: ${JSON.stringify(after)}.`);
      expect(after).toEqual(before);
    }
  }
  expect(outcome, "editor dismissed on its own after the accepted save").toBe("dismissed");
}
