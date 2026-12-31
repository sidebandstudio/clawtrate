// A phone that joins with a code from the engine's own computer waits for a yes from a device
// already connected, and a phone already connected says yes or no. Against the real engine server in
// this process, its switch on in this test's record alone, reached over sockets as the phone does.
import { randomUUID } from "node:crypto";
import { AttachmentStore, createStore, type BridgeCommand, type JoinWait } from "@clawtrate/core";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import {
  createEngineClient,
  createEngineSession,
  type EngineSocket,
} from "../../../packages/engine-client/src/index.ts";
import { JOIN_WAIT_MS } from "../../../packages/engine/src/index.ts";
import { pairLink } from "../../../packages/engine/src/serve.ts";
import { testRecord } from "../../../packages/engine/test/helpers.ts";
import { manualClock, SECRET, serve } from "../../../packages/engine/test/socket.ts";
import { clockTime } from "../../../packages/ui/src/format.ts";
import { engineClient } from "../src/engine.ts";
import { engineCodes, type EngineJoin, type SetupCodes } from "../src/engine-join.ts";
import { parseEngineLink } from "../src/engine-link.ts";
import { askJoins } from "../src/join-requests.ts";
import { codeProblemWords, JOIN_WORDS } from "../src/presentation/connect-words.ts";
import type { Runtime } from "../src/runtime.ts";

type Button = { text: string; style?: string; onPress: () => void };
const alerts = vi.hoisted(
  () => [] as [title: string, message?: string, buttons?: Button[], options?: object][],
);
vi.mock("react-native", () => ({
  Alert: { alert: (...shown: (typeof alerts)[number]) => void alerts.push(shown) },
}));

const COMMAND = "sudo ~/.local/bin/clawtrate-engine pair --home ~/.clawtrate-engine";
const COMPUTER = "Garden Mac";

const open = (url: string) => new WebSocket(url) as unknown as EngineSocket;

/** Resolves once `pick` holds, checked every few milliseconds. */
async function until(pick: () => boolean, what: string): Promise<void> {
  for (let tries = 0; !pick(); tries += 1) {
    if (tries > 500) throw new Error(`Never came: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** An engine whose devices wait for a yes once one has connected, on a clock the test moves. */
async function engine(command?: string, administrator?: boolean) {
  const clock = manualClock();
  const server = await serve(testRecord(), {
    clock,
    waitForYes: "always",
    ...(command !== undefined && { administratorCommand: command }),
    ...(administrator !== undefined && { markAdministrator: async () => administrator }),
  });
  const at = `127.0.0.1:${server.port}`;
  /** A link for a code from the control socket, as `clawtrate-engine pair` makes one. */
  const doorLink = async () => {
    const made = await server.owner.call("device.code.create", {}, new AbortController().signal);
    if (!("value" in made)) throw new Error(made.refused);
    return pairLink(at, (made.value as { code: string }).code);
  };
  return { server, clock, at, url: `ws://${at}/ws`, doorLink };
}
type Engine = Awaited<ReturnType<typeof engine>>;

/** The phone's own joins, each socket it opens and what it sent there recorded. */
function phoneCodes(overrides: Partial<EngineJoin> = {}) {
  const sent: string[] = [];
  let dials = 0;
  const codes = engineCodes({
    open: (url) => {
      dials += 1;
      const socket = open(url);
      const send = socket.send.bind(socket);
      socket.send = (data) => {
        sent.push(data);
        send(data);
      };
      return socket;
    },
    deviceModel: () => "iPhone18,3",
    loopback: true,
    joined: async () => {},
    learn: () => {},
    ...overrides,
  });
  return { codes, sent, dials: () => dials };
}

/** A join with a code that waits: its outcome to come, and the wait as the phone was told it. */
async function waitingJoin(set: Engine, codes: SetupCodes) {
  const found = codes.inspect(await set.doorLink());
  if (!("review" in found)) throw new Error(found.problem);
  const waits: JoinWait[] = [];
  const outcome = found.review.redeem((join) => void waits.push(join));
  await until(() => waits.length > 0, "the wait");
  return { outcome, waits };
}

/**
 * A phone already let in, on the app's own engine client, its first session from a code given by a
 * plain client that said nothing of where it runs: what the engine knows of that comes from the app.
 */
async function connectedPhone(set: Engine) {
  const { code } = parseEngineLink(await set.doorLink())!;
  let paired: { id: string; token: string } | undefined;
  const first = createEngineClient({
    open,
    pair: { code, name: "Studio" },
    onPaired: (device) => void (paired = device),
  });
  await first.connect({ url: set.url });
  await until(() => first.state.connection.status === "connected", "the first welcome");
  first.stop();
  const phone = engineClient(
    open,
    set.url,
    { device: paired! },
    new AttachmentStore({ newId: randomUUID }),
  );
  onTestFinished(() => phone.engine.stop());
  await phone.client.connect({ url: set.url });
  await until(() => phone.client.state.connection.status === "connected", "the phone's welcome");
  return phone;
}

type Answering = {
  client: ReturnType<typeof engineClient>["client"];
  session: { apply(command: BridgeCommand): Promise<unknown> };
};
/** Asks about each device that waits on `phone`, as the app does, and stops after the test. */
function asking({ client, session }: Answering) {
  const machine = {
    client,
    send: session.apply as never,
    redact: (text: string) => text,
    engineSession: { computer: COMPUTER, named: true, host: "", name: "", forget: async () => {} },
  };
  onTestFinished(askJoins([machine], "dark"));
}

/** The alert shown now, its buttons by their words. */
async function nextAlert(count: number) {
  await until(() => alerts.length >= count, "the alert");
  const [title, message, buttons = []] = alerts[count - 1]!;
  const press = (text: string) => buttons.find((button) => button.text === text)!.onPress();
  return { title, message, buttons: buttons.map(({ text }) => text), press };
}

describe("#4647: a phone that joins waits for a yes", () => {
  it("#4647: the phone's hello with a code says it can wait and isn't on the engine's computer, and its connection after says it again", async () => {
    const set = await engine();
    const phone = await connectedPhone(set);
    const joiner = phoneCodes();
    const { outcome } = await waitingJoin(set, joiner.codes);
    expect(JSON.parse(joiner.sent[0]!)).toMatchObject({ t: "hello", waits: true, here: false });
    // Only a device that said it runs on another computer may say yes: the app's client said it.
    await until(() => phone.client.state.joining?.letIn === true, "the yes it may give");
    await joiner.codes.cancel();
    expect(await outcome).toBe("join-cancelled");
  });

  it("#4647: waiting shows the administrator's command exactly as sent, and none when the engine sends none", async () => {
    const withCommand = await engine(COMMAND);
    await connectedPhone(withCommand);
    const told = phoneCodes();
    const { waits } = await waitingJoin(withCommand, told.codes);
    expect(waits).toEqual([{ expiresAt: JOIN_WAIT_MS, command: COMMAND }]);
    await told.codes.cancel();

    const without = await engine();
    await connectedPhone(without);
    const untold = phoneCodes();
    const plain = await waitingJoin(without, untold.codes);
    expect(plain.waits).toEqual([{ expiresAt: JOIN_WAIT_MS }]);
    await untold.codes.cancel();
  });

  it("#4124: each end of the wait, a no, one that ran out and a socket that closed, says how it ended and that the code is used up", async () => {
    const set = await engine();
    const phone = await connectedPhone(set);
    asking(phone);
    const count = alerts.length;

    const declined = await waitingJoin(set, phoneCodes().codes);
    (await nextAlert(count + 1)).press(JOIN_WORDS.no);
    expect(await declined.outcome).toBe("join-declined");

    const expired = await waitingJoin(set, phoneCodes().codes);
    await until(() => phone.client.state.joining?.requests.length === 1, "the second request");
    set.clock.advance(JOIN_WAIT_MS);
    expect(await expired.outcome).toBe("join-expired");
    // Its alert, already up, is answered still: the engine's own words say it stopped waiting.
    const late = await nextAlert(count + 2);
    late.press(JOIN_WORDS.letIn);
    expect((await nextAlert(count + 3)).title).toBe("That device isn't waiting any more.");

    // On an engine of its own, whose phone isn't asked: its alert would stay up.
    const stopping = await engine();
    await connectedPhone(stopping);
    const closed = await waitingJoin(stopping, phoneCodes().codes);
    await stopping.server.close();
    expect(await closed.outcome).toBe("join-closed");

    const used = "That code is used up. Make a new one on your computer.";
    expect(codeProblemWords("join-declined", set.at)).toBe(
      `The request to connect was turned down.\n${used}`,
    );
    expect(codeProblemWords("join-expired", set.at)).toBe(`No one answered in time.\n${used}`);
    expect(codeProblemWords("join-closed", set.at)).toBe(
      `The connection closed before anyone answered.\n${used}`,
    );
  });

  it("#4124: with nobody there to say yes, the phone reads a code that couldn't be used", async () => {
    const set = await engine(COMMAND, false);
    // The one device it has runs on its own computer, so it may not say yes.
    const { code } = parseEngineLink(await set.doorLink())!;
    const own = createEngineClient({
      open,
      here: true,
      pair: { code, name: "Studio" },
      onPaired: () => {},
    });
    onTestFinished(() => own.stop());
    await own.connect({ url: set.url });
    await until(() => own.state.connection.status === "connected", "the first welcome");

    const found = phoneCodes().codes.inspect(await set.doorLink());
    if (!("review" in found)) throw new Error(found.problem);
    expect(await found.review.redeem()).toBe("code-refused");
  });

  it("#4124: Cancel closes the socket, which ends the wait on the engine, and says only that the code is used up", async () => {
    const set = await engine();
    const phone = await connectedPhone(set);
    const joiner = phoneCodes();
    const { outcome } = await waitingJoin(set, joiner.codes);
    await until(() => phone.client.state.joining?.requests.length === 1, "the request");
    expect(await joiner.codes.cancel()).toBe(true);
    expect(await outcome).toBe("join-cancelled");
    await until(() => phone.client.state.joining?.requests.length === 0, "the end of the wait");
    expect(codeProblemWords("join-cancelled", set.at)).toBe(
      "That code is used up. Make a new one on your computer.",
    );
  });

  it("#4647: a code that went to the wait is never dialled again, and the app's own time limit stops", async () => {
    const set = await engine();
    await connectedPhone(set);
    const joiner = phoneCodes({ waitMs: 50 });
    let ended = false;
    const { outcome } = await waitingJoin(set, joiner.codes);
    void outcome.then(() => (ended = true));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(ended).toBe(false);
    set.clock.advance(JOIN_WAIT_MS);
    expect(await outcome).toBe("join-expired");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(joiner.dials()).toBe(1);
  });
});

describe("#4647: a phone already connected lets a new device in", () => {
  it("#4647: asks whether to let it in, and lets it in at a yes and keeps it out at a no", async () => {
    const set = await engine();
    const phone = await connectedPhone(set);
    asking(phone);
    const count = alerts.length;

    const yes = await waitingJoin(set, phoneCodes().codes);
    const asked = await nextAlert(count + 1);
    expect(asked).toMatchObject({
      title: "Let a new device in?",
      message: `It calls itself “iPhone 17”. It asked on ${COMPUTER} at ${clockTime(0)}. If that wasn't you, say no.`,
      buttons: ["No", "Let it in"],
    });
    expect(alerts[count]![3]).toEqual({ userInterfaceStyle: "dark" });
    asked.press(JOIN_WORDS.letIn);
    expect(await yes.outcome).toBe("paired");

    const no = await waitingJoin(set, phoneCodes().codes);
    (await nextAlert(count + 2)).press(JOIN_WORDS.no);
    expect(await no.outcome).toBe("join-declined");
    await until(() => phone.client.state.joining?.requests.length === 0, "no device waiting");
    expect(alerts).toHaveLength(count + 2);
  });

  it("#4647: a connection that may not say yes is offered only No, and told to answer on another device", async () => {
    const set = await engine();
    await connectedPhone(set);
    // The engine's owner is no device: it may say no, never yes.
    const owner = createEngineClient({ open, credential: SECRET });
    onTestFinished(() => owner.stop());
    await owner.connect({ url: set.url });
    asking({ client: owner as never, session: createEngineSession(owner) });
    const count = alerts.length;

    const join = await waitingJoin(set, phoneCodes().codes);
    const asked = await nextAlert(count + 1);
    expect(asked.buttons).toEqual(["No"]);
    expect(asked.message).toMatch(
      /If that wasn't you, say no\.\n\nTo let it in, answer on another device\.$/,
    );
    expect(owner.state.joining?.letIn).toBe(false);
    asked.press(JOIN_WORDS.no);
    expect(await join.outcome).toBe("join-declined");
  });

  it("#4124: a tap on an alert answered on another device says so and sends nothing", async () => {
    const set = await engine();
    const phone = await connectedPhone(set);
    const answers: BridgeCommand[] = [];
    asking({
      client: phone.client,
      session: {
        apply: (command) => {
          if (command.type === "answerJoin") answers.push(command);
          return phone.session.apply(command);
        },
      },
    });
    const other = createEngineClient({ open, credential: SECRET });
    onTestFinished(() => other.stop());
    await other.connect({ url: set.url });
    const count = alerts.length;

    const join = await waitingJoin(set, phoneCodes().codes);
    const asked = await nextAlert(count + 1);
    const { id } = phone.client.state.joining!.requests[0]!;
    await createEngineSession(other).apply({ type: "answerJoin", requestId: id, yes: false });
    expect(await join.outcome).toBe("join-declined");
    await until(() => phone.client.state.joining?.answered?.id === id, "the answer");
    asked.press(JOIN_WORDS.letIn);
    expect((await nextAlert(count + 2)).title).toBe("Answered on another device.");
    expect(answers).toEqual([]);
  });

  it("#4124: when this phone's own answer went and only its reply was lost, a tap on the alert that asked again says nothing and sends nothing", async () => {
    const set = await engine();
    const phone = await connectedPhone(set);
    const answers: BridgeCommand[] = [];
    asking({
      client: phone.client,
      session: {
        apply: (command) => {
          if (command.type !== "answerJoin") return phone.session.apply(command);
          answers.push(command);
          return Promise.reject(new Error("The connection dropped."));
        },
      },
    });
    const count = alerts.length;

    const join = await waitingJoin(set, phoneCodes().codes);
    // The request comes on the phone's own socket, maybe after the joiner hears it waits.
    (await nextAlert(count + 1)).press(JOIN_WORDS.letIn);
    const { id } = phone.client.state.joining!.requests[0]!;
    (await nextAlert(count + 2)).press("OK");
    const again = await nextAlert(count + 3);
    // The engine takes the answer only now: the phone had asked again, still told it waits.
    await phone.session.apply(answers[0]!);
    expect(await join.outcome).toBe("paired");
    await until(() => phone.client.state.joining?.answered?.id === id, "the answer");
    again.press(JOIN_WORDS.letIn);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(alerts.slice(count).map(([title]) => title)).toEqual([
      "Let a new device in?",
      "Couldn't send your answer. Try again.",
      "Let a new device in?",
    ]);
    expect(answers).toHaveLength(1);
  });

  it("#4124: an empty list of waiting devices asks nothing, before a device waits and after", async () => {
    const set = await engine();
    const phone = await connectedPhone(set);
    await until(() => phone.client.state.joining !== undefined, "the list");
    expect(phone.client.state.joining).toEqual({ letIn: true, requests: [] });
    const count = alerts.length;
    asking(phone);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(alerts).toHaveLength(count);

    const join = await waitingJoin(set, phoneCodes().codes);
    (await nextAlert(count + 1)).press(JOIN_WORDS.no);
    expect(await join.outcome).toBe("join-declined");
    await until(() => phone.client.state.joining?.requests.length === 0, "the empty list again");
    expect(phone.client.state.joining?.answered).toMatchObject({ yes: false });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(alerts).toHaveLength(count + 1);
  });

  it("#4124: an answer that didn't go says to try again, and the device is asked about again", async () => {
    const set = await engine();
    const phone = await connectedPhone(set);
    let lost = true;
    asking({
      client: phone.client,
      session: {
        apply: (command) => {
          if (!lost) return phone.session.apply(command);
          lost = false;
          return Promise.reject(new Error("The connection dropped."));
        },
      },
    });
    const count = alerts.length;

    const join = await waitingJoin(set, phoneCodes().codes);
    (await nextAlert(count + 1)).press(JOIN_WORDS.letIn);
    const failed = await nextAlert(count + 2);
    expect(failed).toMatchObject({
      title: "Couldn't send your answer. Try again.",
      buttons: ["OK"],
    });
    failed.press("OK");
    const again = await nextAlert(count + 3);
    expect(again).toMatchObject({ title: "Let a new device in?", buttons: ["No", "Let it in"] });
    again.press(JOIN_WORDS.letIn);
    expect(await join.outcome).toBe("paired");
  });

  it("#4280: with a Mac's two engines paired, the question says which one a new device asked, and each answer goes to that one", async () => {
    const machines = createStore<readonly Runtime[]>([]);
    const sent: { withApp: boolean; command: BridgeCommand }[] = [];
    const engine = (withApp: boolean) => ({
      machines,
      client: {
        state: {
          connection: { computer: "Studio" },
          joining: { letIn: true, requests: [{ id: randomUUID(), name: "Phone", askedAt: 0 }] },
        },
        store: { subscribe: () => () => {} },
      },
      send: async (command: BridgeCommand) => {
        sent.push({ withApp, command });
        return { kind: "answered" };
      },
      redact: (text: string) => text,
      engineSession: { computer: "Studio", named: true, withApp },
    });
    const both = [false, true].map(engine) as unknown as Runtime[];
    machines.set(both);
    const count = alerts.length;
    onTestFinished(askJoins(both, "dark"));
    const answers = [
      ["Studio", JOIN_WORDS.no],
      ["Studio (while Clawtrate is open)", JOIN_WORDS.letIn],
    ] as const;
    for (const [at, [where, answer]] of answers.entries()) {
      const { message, press } = await nextAlert(count + at + 1);
      expect(message).toBe(JOIN_WORDS.asked("Phone", where, clockTime(0)));
      press(answer);
    }
    const [background, own] = both.map(({ client }) => client.state.joining!.requests[0]!.id);
    expect(sent).toEqual([
      { withApp: false, command: { type: "answerJoin", requestId: background, yes: false } },
      { withApp: true, command: { type: "answerJoin", requestId: own, yes: true } },
    ]);
  });
});
