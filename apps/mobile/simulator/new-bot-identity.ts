import { choiceFromPicture, contentText, jobOf, setupMessage } from "@clawtrate/core";
import { expect, onTestFinished } from "vitest";
import { NO_REPLY_WRITTEN } from "../../../tools/dev-gateway/src/scripts.ts";
import {
  devGateway,
  devices,
  env,
  lit,
  operator,
  protectedFront,
  scrollTo,
  see,
  shoot,
  steps,
  still,
  tap,
  typeInto,
  until,
  waitFor,
  waitGone,
  type Device,
} from "./harness.ts";

type Reader = Awaited<ReturnType<typeof operator>>;
type File = { missing: boolean; content?: string };
type Messages = { messages: Array<{ role: string; content: unknown }> };

const name = "Cedar Shell";
const id = "cedar-shell";
const key = `agent:${id}:main`;
const job = "Keeps the reading list in order.";
const starting = ["AGENTS.md", "SOUL.md", "USER.md", "IDENTITY.md"] as const;

async function file(reader: Reader, agentId: string, name: string) {
  return (await reader.request<{ file: File }>("agents.files.get", { agentId, name })).file;
}

async function identity(reader: Reader) {
  const { config } = await reader.request<{
    config: { agents: { entries: Record<string, { identity: { name: string; avatar: string } }> } };
  }>("config.get", {});
  return config.agents.entries[id]!.identity;
}

/** Read the complete /context json reply from the transcript. chat.history cuts long replies. */
async function firstReport(reader: Reader, key: string, bootstrap: boolean) {
  const history = await reader.request<Messages>("chat.history", { sessionKey: key, limit: 20 });
  expect(
    history.messages.filter((m) => m.role === "user").map((m) => contentText(m.content)),
  ).toEqual([setupMessage(job)]);
  const sent = await reader.send(key, "/context json");
  expect((await reader.terminal(String(sent.runId))).state).toBe("final");
  const transcript = await reader.request<Messages>("sessions.get", { key, limit: 20 });
  const last = transcript.messages.at(-1);
  expect(last?.role).toBe("assistant");
  const { report } = JSON.parse(contentText(last?.content)) as {
    report: {
      source: string;
      sessionKey: string;
      injectedWorkspaceFiles: { name: string; missing: boolean; injectedChars: number }[];
    };
  };
  expect(report.source).toBe("run");
  expect(report.sessionKey).toBe(key);
  for (const name of starting) {
    const injected = report.injectedWorkspaceFiles.find((f) => f.name === name);
    expect(injected?.missing, name).toBe(false);
    expect(injected?.injectedChars, name).toBeGreaterThan(0);
  }
  const firstRun = report.injectedWorkspaceFiles.find((f) => f.name === "BOOTSTRAP.md");
  if (bootstrap) {
    expect(firstRun?.missing).toBe(false);
    expect(firstRun?.injectedChars).toBeGreaterThan(0);
  } else {
    if (firstRun) expect(firstRun).toMatchObject({ missing: true, injectedChars: 0 });
  }
  return Object.fromEntries(report.injectedWorkspaceFiles.map((f) => [f.name, f.injectedChars]));
}

export async function checkNewBotIdentity(
  pair: (url: string) => Promise<Device>,
  annotate: (message: string) => Promise<unknown>,
) {
  let creates = 0;
  let writes = 0;
  let model: unknown;
  const sends: unknown[] = [];
  const front = await protectedFront(Number(new URL(env.gateway).port), undefined, undefined, {
    fromPhone({ method, params, id: requestId }) {
      if (method === "agents.create") {
        creates++;
        model = params?.model;
      }
      if (method === "chat.send" && params?.sessionKey === key) sends.push(params.idempotencyKey);
      if (
        requestId &&
        method === "agents.files.set" &&
        params?.agentId === id &&
        params.name === "IDENTITY.md"
      ) {
        if (++writes === 1)
          return {
            type: "res",
            id: requestId,
            ok: false,
            error: { code: "INVALID_REQUEST", message: "Identity write refused" },
          };
      }
      return null;
    },
  });
  onTestFinished(() => front.close());
  const reader = await operator("Clawtrate first run check", [
    "operator.read",
    "operator.write",
    "operator.admin",
  ]);
  onTestFinished(() => reader.close());
  const phone = await pair(front.url);
  await steps("identity-choose", [
    waitFor({ id: "new-bot-open" }, 120_000),
    tap({ id: "new-bot-open" }),
    still,
    typeInto("new-bot-name", name),
    { pressKey: "Enter" },
    typeInto("new-bot-job", job),
    { pressKey: "Enter" },
    scrollTo({ id: "creature-shellfolk" }, "DOWN"),
    tap({ id: "creature-shellfolk" }),
    scrollTo({ id: "creature-shell-turret" }, "DOWN"),
    tap({ id: "creature-shell-turret" }),
    scrollTo({ id: "creature-sky" }, "DOWN"),
    tap({ id: "creature-sky" }),
    scrollTo({ id: "new-bot-name" }, "UP"),
    see({ id: "new-bot-name", text: name }),
  ]);
  await shoot("identity-chosen");
  await steps("identity-request-access", [
    tap({ id: "new-bot-next" }),
    tap({ id: "new-bot-access-ask" }),
  ]);
  await until("this phone's admin request", async () =>
    (await devices()).pending.find(
      (r) => r.deviceId === phone.deviceId && r.scopes?.includes("operator.admin"),
    ),
  );
  devGateway("approve");
  const finish = { id: "new-bot-finish", text: lit(`Finish ${name}`) };
  const uncertain = lit(
    "The gateway didn't confirm whether it made your bot. Create and set up checks before trying again.",
  );
  await steps("identity-create", [
    waitFor({ id: "new-bot-create" }, 120_000),
    scrollTo({ id: "new-bot-gateway-choice" }, "DOWN"),
    tap({ id: "new-bot-gateway-choice" }),
    tap({ id: "new-bot-create" }),
    waitFor({ text: `(?:${finish.text}|${uncertain})` }, 180_000),
  ]);
  // A hosted Create took 108 seconds. When the phone offers to check, wait for the
  // original bot to be listed first. The request count below covers either path.
  await until(
    "the gateway to list Cedar Shell",
    async () => {
      const { agents } = await reader.request<{ agents: { id: string }[] }>("agents.list");
      return agents.some((agent) => agent.id === id);
    },
    180_000,
  );
  const checkAgain = "Check the bot the gateway already lists";
  const result = await steps("identity-check-created", [
    {
      runFlow: {
        when: { visible: uncertain },
        commands: [tap({ id: "new-bot-create", label: checkAgain })],
      },
    },
    waitFor(finish, 180_000),
  ]);
  await annotate(
    result.includes(`${checkAgain}... COMPLETED`)
      ? "The phone checked its uncertain Create after the gateway listed the bot."
      : "The phone reached Finish after its first Create.",
  );
  await shoot("identity-needs-finish");
  expect(creates).toBe(1);
  expect(writes).toBe(1);
  expect(typeof model).toBe("string");
  const plain = await reader.request<{ agentId: string }>(
    "agents.create",
    { name: "Plain Shell", model },
    180_000,
  );
  const original = await identity(reader);
  expect(original.name).toBe(name);
  expect(choiceFromPicture(original.avatar)).toEqual({
    family: "shellfolk",
    shell: "turret",
    color: "sky",
  });

  // The gateway still holds its untouched identity template and its first-run file.
  const template = (await file(reader, plain.agentId, "IDENTITY.md")).content;
  expect(template).toBeTruthy();
  expect((await file(reader, id, "IDENTITY.md")).content).toBe(template);
  expect((await file(reader, id, "BOOTSTRAP.md")).missing).toBe(false);
  const ask = { id: "ask-to-set-up", text: lit(`Ask ${name} to set up`) };
  await steps("identity-finish", [
    tap(finish),
    waitGone({ id: "new-bot" }, 120_000),
    waitFor({ id: "title-pill", text: name }),
    scrollTo(ask, "DOWN", 90_000),
  ]);
  expect(sends).toEqual([]);
  const saved = (await file(reader, id, "IDENTITY.md")).content;
  expect(saved).toContain(`- **Name:** ${name}\n`);
  expect(saved).toMatch(/^- \*\*Picture:\*\* chosen in Clawtrate/m);

  await reader.request("sessions.messages.subscribe", { key });
  await steps("identity-first-reply", [
    tap(ask),
    waitFor({ text: `${lit(NO_REPLY_WRITTEN)}.*` }, 600_000),
    waitGone(ask),
  ]);
  await shoot("identity-first-reply");
  expect(sends).toEqual([expect.any(String)]);
  expect((await reader.terminal(String(sends[0]))).state).toBe("final");
  // Read the workspace before the operator sends any command into this conversation.
  expect((await file(reader, id, "BOOTSTRAP.md")).missing).toBe(true);
  expect((await file(reader, id, "IDENTITY.md")).content).toBe(saved);
  expect(await identity(reader)).toEqual(original);
  for (const name of ["AGENTS.md", "SOUL.md", "USER.md"]) {
    const original = (await file(reader, plain.agentId, name)).content;
    expect(original, name).toBeTruthy();
    const kept = (await file(reader, id, name)).content;
    if (name === "AGENTS.md") {
      expect(kept).toContain(original);
      expect(jobOf(kept ?? "")).toBe(job);
    } else expect(kept).toBe(original);
  }
  const given = await firstReport(reader, key, false);
  expect(creates).toBe(1);
  expect(writes).toBe(2);
  const plainKey = `agent:${plain.agentId}:main`;
  const sent = await reader.send(plainKey, setupMessage(job));
  expect((await reader.terminal(String(sent.runId), 600_000)).state).toBe("final");
  const control = await firstReport(reader, plainKey, true);
  await annotate(
    `First-run injected characters: New bot ${JSON.stringify(given)}, agents.create ${JSON.stringify(control)}. ` +
      `One phone Create. The relay refused the first identity write; Finish wrote it once. ` +
      `The gateway kept the chosen name, picture and starting files. BOOTSTRAP.md was missing after the phone's first run.`,
  );
  await reader.request("agents.delete", { agentId: plain.agentId, deleteFiles: true });
  await reader.request("agents.delete", { agentId: id, deleteFiles: true });
}
