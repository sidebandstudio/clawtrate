// The theme designer's answers, for `designer=on`: Claude Code and Codex as subscriptions an engine
// says can be asked, each with one model, Claude Code's listing five quality levels and Codex's
// none, on an engine that takes a level for both; and a question that waits until the check
// answers it (`clawtrateDesigner.answer`) or it is stopped. Every other scene answers none of
// them, as a gateway or an engine from before the call does, so its Appearance shows no designer.
import type {
  AgentAskEnd,
  BridgeCommand,
  BridgeResultFor,
  ClawtrateBridge,
  ClawtrateState,
  GatewayAccount,
} from "@clawtrate/core";

const subscription = (provider: string, title: string): GatewayAccount => ({
  id: `${provider}:${provider}`,
  provider,
  label: "Default",
  type: null,
  status: "ok",
  expiresAt: null,
  kind: "subscription",
  made: null,
  keptBy: null,
  logoutSupported: false,
  title,
  subscription: provider,
});

const model = (
  provider: string,
  id: string,
  name: string,
  levels: string[] = [],
  defaultLevel: string | null = null,
) => ({ provider, id, name, available: true, levels, defaultLevel });

const STOPPED: AgentAskEnd = { refused: "The question was stopped." };

export function withThemeDesigner(
  bridge: ClawtrateBridge & { setState(change: (state: ClawtrateState) => ClawtrateState): void },
  illustration: string | null = null,
  /** `designerimages=off`: Claude Code's model takes words only, no pictures. */
  images = true,
) {
  bridge.setState((state) => ({
    ...state,
    accounts: {
      ...state.accounts,
      accounts: [
        ...state.accounts.accounts,
        subscription("claude", "Your Claude plan"),
        {
          ...subscription("codex", "Your ChatGPT plan"),
          ...(illustration === "on" ? { plan: "plus" } : {}),
        },
      ],
      models: [
        ...state.accounts.models,
        model("claude", "sonnet", "Sonnet", ["low", "medium", "high", "xhigh", "max"], "high"),
        model("codex", "gpt-6-luna", "Luna"),
      ],
    },
  }));
  let waiting: ((end: AgentAskEnd) => void) | null = null;
  let asked: BridgeCommand | null = null;
  const own = bridge.invoke.bind(bridge);
  bridge.invoke = (<C extends BridgeCommand>(command: C): Promise<BridgeResultFor<C>> => {
    const answered = (value: unknown) => Promise.resolve(value as BridgeResultFor<C>);
    switch (command.type) {
      case "listAskableSubscriptions":
        return answered({
          subscriptions: ["claude", "codex"],
          asks: {
            claude: { effort: true, images },
            codex: {
              effort: true,
              images: true,
              ...(illustration === "on" || illustration === "no-plan"
                ? { illustration: true, long: { firstReplyMs: 600000, totalMs: 3600000 } }
                : {}),
            },
          },
        });
      case "askAgent":
        asked = command;
        return new Promise<AgentAskEnd>((resolve) => (waiting = resolve)) as Promise<
          BridgeResultFor<C>
        >;
      case "stopAskingAgent":
        waiting?.(STOPPED);
        waiting = null;
        return answered(undefined);
      default:
        return own(command);
    }
  }) as ClawtrateBridge["invoke"];
  return {
    /** Ends the question out with the answer as the engine passes it on: checked against the shape. */
    answer(value: unknown) {
      waiting?.({ answer: value });
      waiting = null;
    },
    /** The quality level the last question carried, if it carried one. */
    request() {
      return asked;
    },
    effort() {
      return asked?.type === "askAgent" ? asked.effort : undefined;
    },
    /** Ends it with the engine's refusal. */
    refuse(line: string) {
      waiting?.({ refused: line });
      waiting = null;
    },
  };
}
