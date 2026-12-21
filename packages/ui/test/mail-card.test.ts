// An email a bot asks to send (#4108), in the desktop app: what a press whose answer was lost
// leaves on the card. The card's words and looks are in visual/mail-card-engine.visual.spec.ts.
// Every address is at example.com.
import { initialState, type ApprovalCard, type ApprovalMail } from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { expect, it } from "vitest";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { MailCardView } from "../src/cards/MailCard.tsx";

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
  attachments: [],
  digest: "5f".repeat(32),
  state: "waiting",
};

it("#4108: a Send whose answer was lost says so only while the email still waits, never beside Sent", async () => {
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
    // The connection closes after the engine took the press, before its answer came.
    invoke: async () => {
      throw new Error("The connection closed.");
    },
  } as unknown as CardEnv;
  const element = (status: ApprovalCard["status"], state: ApprovalMail["state"]) =>
    createElement(
      CardEnvContext.Provider,
      { value: env },
      createElement(MailCardView, {
        card: { id: "mail-1", status } as ApprovalCard,
        mail: { ...MAIL, state },
        domId: "mail",
      }),
    );
  let view!: Renderer;
  await act(() => {
    view = create(element("pending", "waiting"));
  });
  const { root } = view;
  const alerts = () => root.findAll((node) => node.props.role === "alert");
  const title = () => root.findAll((node) => node.type === "h2")[0]?.children;
  const [send] = root.findAll(
    (node) => node.type === "button" && node.props["data-variant"] === "primary",
  );
  await act(async () => (send!.props.onClick as () => void)());
  expect(alerts()).toHaveLength(1);
  // Connected again, the record says what became of it.
  await act(() => view.update(element("allowed", "sent")));
  expect(title()).toEqual(["Sent"]);
  expect(alerts()).toEqual([]);
  await act(() => view.unmount());
});
