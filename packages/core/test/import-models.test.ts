// Import's model check reads the gateway's models first (docs/design/bots.md section 26,
// F-265): never a `models.list` of its own beside the account read, which the gateway refuses,
// and "left out" only from a read that worked.
import { describe, expect, it } from "vitest";
import { writeBotFile } from "../src/bot-file.ts";
import { AccountsGateway, accountsClient } from "./accounts-fake.ts";
import { deferred, GatewayError, until } from "./fake-gateway.ts";

/** The gateway refuses a `models.list` asked while another is out, as OpenClaw does. */
function refuseOverlap(fake: AccountsGateway) {
  const handlers = fake.gateway.handlers as Record<string, (params: unknown) => unknown>;
  const list = handlers["models.list"]!;
  let out = 0;
  handlers["models.list"] = async (params) => {
    if (out > 0)
      throw new GatewayError({
        code: "UNAVAILABLE",
        message: "Chat metadata access changed while preparing its metadata",
      });
    out += 1;
    try {
      return await list(params);
    } finally {
      out -= 1;
    }
  };
}

const JOB = "Plans the garden and keeps its notes.";
const FILE = {
  writtenBy: null,
  name: "Wren",
  label: null,
  picture: null,
  model: "acme/dev-1",
  effort: "high",
  job: null,
  instructions: {},
};

describe("F-265: the import reads the gateway's models first", () => {
  it("F-265: a fresh client with its accounts unread checks the file's model after the read, and imports it", async () => {
    const { client, fake, accounts } = await accountsClient({ read: false });
    expect(accounts().modelsStatus).not.toBe("ready");
    const check = await client.checkBotImport("acme/dev-1", "high");
    expect(check).toMatchObject({ model: "listed", effort: "offered" });
    // The check took the account read's list, read for it: no `models.list` of its own.
    expect(accounts().modelsStatus).toBe("ready");
    expect(fake.gateway.calls("models.list").length).toBe(1);
    const stamp = {
      gatewayId: "gateway-a",
      target: client.state.connection.target,
      connectedAt: client.state.connection.connectedAt,
    };
    const outcome = await client.importBot(writeBotFile(FILE), { stamp, name: "Wren", job: JOB });
    if (outcome.kind !== "made") throw new Error(JSON.stringify(outcome));
    expect(outcome.plan.rows.find((row) => row.key === "model")?.status).toBe("written");
  });

  it("F-265: a read of the models that fails is said as unread, and Add Bot writes no model", async () => {
    const fake = new AccountsGateway();
    fake.pickerCatalog = () => {
      throw new GatewayError({ code: "UNAVAILABLE", message: "models unavailable" });
    };
    const { client } = await accountsClient({ gateway: fake, read: false });
    expect(await client.checkBotImport("acme/dev-1", "high")).toMatchObject({
      model: "unknown",
      effort: "unknown",
    });
    const stamp = {
      gatewayId: "gateway-a",
      target: client.state.connection.target,
      connectedAt: client.state.connection.connectedAt,
    };
    expect(await client.importBot(writeBotFile(FILE), { stamp, name: "Wren", job: JOB })).toEqual({
      kind: "not-sent",
      message:
        "Clawtrate couldn't read this gateway's models, so it can't check the file's model. Nothing was made.",
    });
    expect(fake.gateway.calls("agents.create").length).toBe(0);
    // Going on without the model, chosen by the person: made, with no model written.
    const outcome = await client.importBot(writeBotFile(FILE), {
      stamp,
      name: "Wren",
      job: JOB,
      withoutModel: true,
    });
    if (outcome.kind !== "made") throw new Error(JSON.stringify(outcome));
    expect(outcome.plan.rows.map((row) => row.key)).not.toContain("model");
    const created = fake.gateway.calls("agents.create")[0] as { model?: string } | undefined;
    expect(created?.model).toBeUndefined();
  });

  it("F-265: while the models are being read, the check waits for that read and doesn't answer first", async () => {
    const fake = new AccountsGateway();
    const held = deferred<void>();
    fake.holdPicker = held.promise;
    const { client } = await accountsClient({ gateway: fake, read: false });
    refuseOverlap(fake);
    // The account read a screen asked for is out, its model list held.
    const reading = client.refreshAccounts();
    await until(() => fake.gateway.calls("models.list").length === 1);
    let answered = false;
    const check = client.checkBotImport("acme/dev-1", "high").then((value) => {
      answered = true;
      return value;
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    expect(answered).toBe(false);
    held.resolve();
    await reading;
    // Never beside that read: the gateway refuses an overlap here, and the check found the model.
    expect(await check).toMatchObject({ model: "listed", effort: "offered" });
  });
});
