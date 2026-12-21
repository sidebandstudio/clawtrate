// An email a bot asks to send (#4108), in the desktop app: what a press whose answer was lost
// leaves on the card. The card's words and looks are in visual/mail-card-engine.visual.spec.ts.
// Every address is at example.com.
import { initialState, type ApprovalCard, type ApprovalMail } from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { expect, it } from "vitest";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { MailCardView } from "../src/cards/MailCard.tsx";
import { OutcomeUnknownError } from "../../engine-client/src/errors.ts";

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

const MAIL: ApprovalMail = {
  from: "desk@example.com",
  to: ["ferry@example.com"],
  cc: [],
  bcc: [],
  subject: "Ferry times",
  body: "The ferry leaves at six.",
  digest: "5f".repeat(32),
  state: "waiting",
};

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
      "Error invoking remote method 'command': OutcomeUnknownError: The engine didn't confirm it.",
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
