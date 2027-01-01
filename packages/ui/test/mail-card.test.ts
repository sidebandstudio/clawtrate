// An email a bot asks to send (#4108), in the desktop app: what a press whose answer was lost
// leaves on the card. The card's words and looks are in visual/mail-card-engine.visual.spec.ts.
// Every address is at example.com.
import { initialState, type ApprovalCard, type ApprovalMail, type ChatFile } from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { expect, it } from "vitest";
import { ApprovalCardView } from "../src/cards/ApprovalCard.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { mailShown, mailWords } from "../src/cards/mail-words.ts";
import { MailCardView } from "../src/cards/MailCard.tsx";
import { interactivePage } from "../src/work/InteractivePage.tsx";
import { OutcomeUnknownError } from "../../engine-client/src/errors.ts";
import { approvalCard } from "../../engine-client/src/fold/cards.ts";
import { fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";

type Instance = {
  type: unknown;
  props: Record<string, unknown>;
  children: (Instance | string)[];
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};

/** What the card around it passes: whether focus is in it, and what takes focus after a press. */
const AROUND = { track: { onFocus: () => {}, onBlur: () => {} }, resultRef: { current: null } };

/** As the engine sends it and the card shows it: with no files. */
const MAIL: Omit<ApprovalMail, "files"> = {
  from: "desk@example.com",
  to: ["ferry@example.com"],
  cc: [],
  bcc: [],
  subject: "Ferry times",
  body: "The ferry leaves at six.",
  digest: "5f".repeat(32),
  state: "waiting",
};

it("#9081: waiting for Send names the person who can send without pointing to a missing app", () => {
  const card = { you: { answer: false, decline: true } };
  const words = mailWords("waiting", MAIL, "Ada", false, "Studio", card, true);
  expect(words.line).toBe(
    "Only the person who connected desk@example.com can send this email. No device can be marked as yours on Studio yet.",
  );
});

/** The card on the owner's own app, where every press fails with `error`. */
const pressing = (error: Error) => {
  const env = {
    taskKey: "t1",
    bot: undefined,
    connection: {
      ...initialState.connection,
      status: "connected",
      scopes: ["read", "operate", "manage", "owner"],
      canApprove: true,
    },
    connected: true,
    invoke: async () => {
      throw error;
    },
  } as unknown as CardEnv;
  return (status: ApprovalCard["status"], state: ApprovalMail["state"]) =>
    createElement(
      CardEnvContext.Provider,
      { value: env },
      createElement(MailCardView, {
        card: { id: "mail-1", status } as ApprovalCard,
        mail: { ...MAIL, state },
        domId: "mail",
        ...AROUND,
      }),
    );
};
const alertsIn = (root: Instance) => root.findAll((node) => node.props.role === "alert");
const sendIn = (root: Instance) =>
  root.findAll((node) => node.type === "button" && node.props["data-variant"] === "primary")[0]!
    .props.onClick as () => void;

it("#4108: a Send whose answer was lost says so only while the email still waits, never beside Sent", async () => {
  // The connection closes after the engine took the press, before its answer came.
  const element = pressing(new OutcomeUnknownError());
  let view!: Renderer;
  await act(() => {
    view = create(element("pending", "waiting"));
  });
  const { root } = view;
  const title = () => root.findAll((node) => node.type === "h2")[0]?.children;
  await act(async () => sendIn(root)());
  expect(alertsIn(root).map((node) => node.children)).toEqual([
    ["This may not have gone through."],
  ]);
  // Connected again, the record says what became of it.
  await act(() => view.update(element("allowed", "sent")));
  expect(title()).toEqual(["Sent"]);
  expect(alertsIn(root)).toEqual([]);
  await act(() => view.unmount());
});

it.each([
  [
    "a lost answer, as the desktop app passes it on",
    new Error(
      "Error invoking remote method 'command': OutcomeUnknownError: Your bots' computer didn't confirm this. Check whether it changed before you try again.",
    ),
    "This may not have gone through.",
  ],
  [
    "the engine's refusal",
    new Error("This email changed. Review it again before sending."),
    "This didn't go through.",
  ],
])("#4108: a press that failed never claims more than is known: %s", async (_, error, words) => {
  let view!: Renderer;
  await act(() => {
    view = create(pressing(error)("pending", "waiting"));
  });
  await act(async () => sendIn(view.root)());
  expect(alertsIn(view.root).map((node) => node.children)).toEqual([[words]]);
  await act(() => view.unmount());
});

it.each([
  ["this device is theirs", { you: { answer: true, decline: true } }, ["Send", "Don’t send"], null],
  [
    "the device is nobody's",
    { you: { answer: false, decline: true } },
    ["Don’t send"],
    "Only the person who connected desk@example.com can send this email. If that's you, use Clawtrate on Studio, or mark this device as yours there.",
  ],
  [
    "it is someone else's",
    { you: { answer: false, decline: false }, canAnswer: [{ owner: true, name: "Noor" }] },
    [],
    "Only Noor can send this email.",
  ],
  [
    "it is someone else's, who gave no name",
    { you: { answer: false, decline: true }, canAnswer: [{ owner: true }] },
    ["Don’t send"],
    "Only the owner can send this email.",
  ],
  [
    "the account is from before",
    { you: { answer: false, decline: true }, canAnswer: [{ owner: true, you: true }] },
    ["Don’t send"],
    "Clawtrate on Studio, where desk@example.com was connected, can send this email.",
  ],
  [
    "the engine doesn't say",
    {},
    ["Don’t send"],
    "Clawtrate on Studio, where desk@example.com was connected, can send this email.",
  ],
] as const)(
  "#4146: on a paired device the card offers what the engine says and names who can send: %s",
  async (_, says, buttons, line) => {
    const card = approvalCard(
      {
        id: "mail-1",
        turnId: "turn-1",
        taskId: "t1",
        kind: "approval",
        prompt: "Send this email from desk@example.com?",
        options: [],
        status: "open",
        answer: null,
        createdAt: 12,
        action: { kind: "access", mail: MAIL },
        ...(says as Pick<ApprovalCard, "you" | "canAnswer">),
      },
      "ada",
    );
    const env = {
      taskKey: "t1",
      bot: undefined,
      connection: {
        ...initialState.connection,
        status: "connected",
        scopes: ["read", "operate", "manage"],
        engine: true,
        computer: "Studio",
        canApprove: true,
      },
      connected: true,
      invoke: async () => {},
    } as unknown as CardEnv;
    let view!: Renderer;
    await act(() => {
      view = create(
        createElement(
          CardEnvContext.Provider,
          { value: env },
          createElement(MailCardView, { card, mail: MAIL, domId: "mail", ...AROUND }),
        ),
      );
    });
    const { root } = view;
    expect(root.findAll((node) => node.type === "button").map((node) => node.children[0])).toEqual(
      buttons,
    );
    const [title, words] = [
      root.findAll((node) => node.type === "h2")[0]!.children,
      root.findAll((node) => String(node.props.className).includes("mail-line"))[0]!.children,
    ];
    expect([title, words]).toEqual(
      line === null
        ? [["Send this email?"], ["The bot asks to send it from desk@example.com."]]
        : [["Waiting for approval"], [line]],
    );
    await act(() => view.unmount());
  },
);

it("#4146: an email refused as its account's sign-in ended says so, and any other that sending was stopped", () => {
  const line = (mail: Omit<ApprovalMail, "files">) => {
    const card = approvalCard(
      {
        id: "mail-1",
        turnId: "turn-1",
        taskId: "t1",
        kind: "approval",
        prompt: "Send this email from desk@example.com?",
        options: [],
        status: "closed",
        answer: null,
        createdAt: 12,
        action: { kind: "access", mail },
      },
      "ada",
    );
    const shown = card.action!.mail!;
    return mailWords(mailShown(card, shown), shown, "Ada", true);
  };
  expect(line({ ...MAIL, state: "refused", signInEnded: true })).toEqual({
    title: "Not sent",
    line: "desk@example.com needed to sign in again.",
  });
  expect(line({ ...MAIL, state: "refused" })).toEqual({
    title: "Not sent",
    line: "Sending was stopped before this email went.",
  });
});

const asked = "Robin was asked about an email.";

it.each([
  ["sending", asked],
  ["sent", asked],
  ["not-sent", asked],
  ["unconfirmed", `${asked} Gmail didn't say whether it went.`],
] as const)(
  "#3617: someone else's email that is %s has the title its person's card has, over who was asked, and nothing to press",
  async (mailState, line) => {
    const card = approvalCard(
      {
        ...{ id: "mail-1", turnId: "turn-1", taskId: "t1", kind: "approval" as const },
        ...{ prompt: asked, options: [{ id: "decline", label: "Don't send" }] },
        ...{ status: "answered", answer: { optionId: "allow_once" }, createdAt: 12, mailState },
      },
      "ada",
    );
    const env = {
      ...{ taskKey: "t1", bot: undefined, bots: [], connected: true },
      connection: { ...initialState.connection, status: "connected", canApprove: true },
      runOf: () => undefined,
      invoke: async () => {},
    } as unknown as CardEnv;
    let view!: Renderer;
    await act(() => {
      view = create(
        createElement(
          CardEnvContext.Provider,
          { value: env },
          createElement(ApprovalCardView, { card, domId: "mail" }),
        ),
      );
    });
    const { root } = view;
    expect(root.findAll((node) => node.type === "h2")[0]!.children).toEqual([
      mailWords(mailState, MAIL, "Ada", true).title,
    ]);
    const status = root.findAll((node) => node.props.role === "status");
    expect(status.map((node) => node.children)).toEqual([[line]]);
    expect(root.findAll((node) => node.type === "button")).toEqual([]);
    await act(() => view.unmount());
  },
);

it("#4348: a card the engine's restart closed unanswered reads Not sent, with nothing to press", async () => {
  // As the engine serves it once it starts again: the turn not taken up yet, the request closed,
  // its email still as it was when nobody answered it.
  const record = fromSnapshot({
    t: "task.snapshot",
    taskId: "t1",
    sequence: 3,
    task: { id: "t1", botId: "ada" },
    messages: [],
    turns: [
      {
        id: "turn-1",
        taskId: "t1",
        messageId: "m1",
        status: "running",
        canSteer: false,
        stopRequested: false,
        createdAt: 10,
        startedAt: 11,
        endedAt: null,
        failureKind: null,
        failureMessage: null,
        resetsAt: null,
        stopReason: null,
        handed: true,
      },
    ],
    items: [],
    requests: [
      {
        id: "mail-1",
        taskId: "t1",
        turnId: "turn-1",
        kind: "approval",
        prompt: "Send this email from desk@example.com?",
        options: [
          { id: "send", label: "Send" },
          { id: "decline", label: "Don't send" },
        ],
        status: "closed",
        answer: null,
        createdAt: 12,
        action: { kind: "access", mail: MAIL },
      },
    ],
    earlier: false,
  } as unknown as Parameters<typeof fromSnapshot>[0]);
  const card = transcriptOf("t1", record, 1).approvals[0]!;
  let view!: Renderer;
  await act(() => {
    view = create(
      createElement(
        CardEnvContext.Provider,
        {
          value: {
            taskKey: "t1",
            bot: undefined,
            connection: {
              ...initialState.connection,
              status: "connected",
              scopes: ["read", "operate", "manage", "owner"],
              canApprove: true,
            },
            connected: true,
            invoke: async () => {},
          } as unknown as CardEnv,
        },
        createElement(MailCardView, {
          card,
          mail: card.action!.mail!,
          domId: "mail",
          ...AROUND,
        }),
      ),
    );
  });
  const { root } = view;
  expect(root.findAll((node) => node.type === "h2")[0]?.children).toEqual(["Not sent"]);
  expect(root.findAll((node) => node.props.role === "status")[0]?.children).toEqual([
    "The request ended before anyone approved it.",
  ]);
  expect(root.findAll((node) => node.type === "button")).toEqual([]);
  await act(() => view.unmount());
});

it("#4244: an email closed when its sending was stopped says that, on the owner's app and on any other, and nothing of what the bot may do now", async () => {
  // The record keeps the same card for Send turned Off, for Off and back to Ask, and for a
  // disconnected account.
  for (const mine of [true, false])
    expect(mailWords("refused", MAIL, "Otto", mine, "studio")).toEqual({
      title: "Not sent",
      line: "Sending was stopped before this email went.",
    });
  let view!: Renderer;
  await act(() => {
    view = create(pressing(new Error("unused"))("closed", "refused"));
  });
  const { root } = view;
  expect(root.findAll((node) => node.type === "h2")[0]?.children).toEqual(["Not sent"]);
  expect(root.findAll((node) => node.props.role === "status")[0]?.children).toEqual([
    "Sending was stopped before this email went.",
  ]);
  expect(root.findAll((node) => node.type === "button")).toEqual([]);
  await act(() => view.unmount());
});

const OPENS = "they open";
const NAMES = "names and sizes only";

it.each([
  ["open", "waiting", null, OPENS],
  // Send answers the card in the commit that makes the email `sending`, events apart: never names
  // only between them.
  ["answered", "waiting", { optionId: "send" }, OPENS],
  ["answered", "sending", { optionId: "send" }, OPENS],
  ["answered", "sent", { optionId: "send" }, OPENS],
  ["answered", "unconfirmed", { optionId: "send" }, OPENS],
  ["closed", "waiting", null, NAMES],
  ["answered", "waiting", { optionId: "decline" }, NAMES],
  ["answered", "declined", { optionId: "decline" }, NAMES],
  ["answered", "not-sent", { optionId: "send" }, NAMES],
  ["closed", "voided", null, NAMES],
  ["closed", "refused", null, NAMES],
] as const)(
  "#4176: an email's files on a card %s as %s (answer %o) are each listed by its whole name and size: %s",
  (status, state, answer, shown) => {
    // Longer than a file of a message between bots shows whole.
    const name = `${"Harbour supper menu, ".repeat(20)}final.txt`;
    const card = approvalCard(
      {
        id: "mail-1",
        turnId: "turn-1",
        taskId: "t1",
        kind: "approval",
        prompt: "Send this email from desk@example.com?",
        options: [],
        status,
        answer,
        createdAt: 12,
        action: {
          kind: "access",
          mail: {
            ...MAIL,
            state,
            files: [
              { id: "f1", name, type: "text/plain", size: 9, hash: "a1".repeat(32) },
              { id: "f2", name: "seating.csv", type: "text/csv", size: 15, hash: "b2".repeat(32) },
            ],
          },
        },
      },
      "ada",
    );
    const opens = shown === OPENS;
    expect(card.action?.mail?.files).toEqual([
      { artifactId: opens ? "f1" : null, name, mimeType: "text/plain", sizeBytes: 9 },
      { artifactId: opens ? "f2" : null, name: "seating.csv", mimeType: "text/csv", sizeBytes: 15 },
    ]);
  },
);

it("#4176: an email's file is never drawn as a page that runs in the card, whatever type it came with", () => {
  const card = approvalCard(
    {
      id: "mail-1",
      turnId: "turn-1",
      taskId: "t1",
      kind: "approval",
      prompt: "Send this email from desk@example.com?",
      options: [],
      status: "open",
      answer: null,
      createdAt: 12,
      action: {
        kind: "access",
        mail: {
          ...MAIL,
          files: [
            {
              id: "f1",
              name: "menu",
              type: "application/vnd.clawtrate.page",
              size: 9,
              hash: "a1".repeat(32),
            },
          ],
        },
      },
    },
    "ada",
  );
  const [file] = card.action!.mail!.files!;
  expect(file).toMatchObject({ artifactId: "f1", mimeType: "application/octet-stream" });
  expect(interactivePage(file as ChatFile)).toBe(false);
});
