// The fixture made the engine's, for the Routines view and a bot's memory: its one flag, the
// engine inside this app on this Mac with its owner, and no check-ins of a bot's own, since the
// engine's check-ins are its routines. What the screens read is folded as the engine's client
// folds its check-ins and runs (packages/engine-client/src/commands/routines.ts): every routine an
// instruction that runs in a task of its own or in one task, delivered nowhere else, never gated
// or running on the routine itself, a cron in a zone and a one-time run at an instant; every run
// when it fired, how it went and why, with no summary, model, tokens or duration, and a run that
// sent its message done once its reply came. The fixture's routines are made up
// (apps/desktop/src/fixture/routines.ts).
import type { Page } from "@playwright/test";
import type { ClawtrateBridge, ClawtrateState } from "../packages/core/src/index.ts";

export async function onEngine(page: Page): Promise<void> {
  await page.evaluate(() => {
    type Any = Record<string, unknown>;
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: ClawtrateBridge & {
        setState(change: (state: ClawtrateState) => ClawtrateState): void;
      };
    };
    // This computer's zone, the fixture's: a cron the engine is given with none is kept in it.
    const HERE = "America/New_York";
    // The engine's own words where the fixture says the gateway didn't answer.
    const words = (text: unknown) =>
      text === "The gateway didn't answer in time." ? "The engine didn't confirm it." : text;
    // The engine's refusal of a schedule it can't read, where the fixture gives the gateway's.
    const refusal = (text: unknown) =>
      typeof text === "string" && /^invalid cron\.(add|update) params/u.test(text)
        ? "That cron schedule cannot be read."
        : text;
    const routine = (each: Any): Any => {
      const { sharedSessionKey, ...rest } = each as Any & { sharedSessionKey?: string };
      const own = each.target === "isolated";
      const schedule = each.schedule as Any;
      return {
        ...rest,
        payload: "agentTurn",
        target: own ? "isolated" : "other",
        ...(!own && each.target === "other" && sharedSessionKey !== undefined
          ? { sharedSessionKey }
          : {}),
        canRecreate: own,
        delivery: "none",
        deliveryChannel: null,
        gated: false,
        runningAt: null,
        // A run that sent its message got its reply: its turn is done.
        ...(each.lastStatus === "ok" ? { lastTurn: "done" } : {}),
        schedule:
          schedule.kind === "cron"
            ? { ...schedule, tz: schedule.tz ?? HERE }
            : schedule.kind === "at"
              ? { ...schedule, tz: null }
              : schedule,
      };
    };
    const REASONS = { error: "That bot is not ready.", skipped: "Its last run has not finished." };
    const run = (each: Any): Any => ({
      ...each,
      completion: null,
      error: each.status === "error" || each.status === "skipped" ? REASONS[each.status] : null,
      summary: null,
      durationMs: null,
      model: null,
      provider: null,
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
      manual: false,
      ...(each.status === "ok" ? { turn: "done" } : {}),
    });
    const folded = new WeakMap<object, ClawtrateState>();
    const fold = (state: ClawtrateState): ClawtrateState => {
      const known = folded.get(state);
      if (known) return known;
      const { checkIns: _, ...rest } = state;
      const routines = state.routines as unknown as Any;
      const next = {
        ...rest,
        connection: {
          ...state.connection,
          engine: true,
          computer: "this Mac",
          scopes: [...new Set([...state.connection.scopes, "owner"])],
        },
        routines: {
          ...routines,
          error: words(routines.error),
          schedulerOn: true,
          routines: (routines.routines as Any[]).map(routine),
        },
      } as unknown as ClawtrateState;
      folded.set(state, next);
      return next;
    };
    const getState = clawtrateFixture.getState.bind(clawtrateFixture);
    clawtrateFixture.getState = () => fold(getState());
    // A new snapshot, so what is already drawn is drawn again from the folded state.
    clawtrateFixture.setState((state) => ({ ...state }));
    // The engine doesn't answer a bot's own check-ins.
    const send = clawtrateFixture.send.bind(clawtrateFixture);
    clawtrateFixture.send = ((command: { type: string }) =>
      command.type === "refreshCheckIns"
        ? Promise.reject(new Error("This isn't available yet."))
        : send(command as never)) as ClawtrateBridge["send"];
    const invoke = clawtrateFixture.invoke.bind(clawtrateFixture);
    clawtrateFixture.invoke = (async (command: Any) => {
      let answer: unknown;
      try {
        answer = await invoke(command as never);
      } catch (error) {
        throw new Error(String(words(error instanceof Error ? error.message : error)), {
          cause: error,
        });
      }
      if (answer === null || typeof answer !== "object") return answer;
      const each = answer as Any;
      switch (command.type) {
        case "readRoutine":
          return routine(each);
        case "readBotRoutines":
          return { ...each, routines: (each.routines as Any[]).map(routine) };
        case "readRoutineRuns":
        case "readCalendarRuns":
          return { ...each, runs: (each.runs as Any[]).map(run) };
        // A run whose bot replied has the opening of that reply.
        case "readRoutineHistory":
          return {
            ...each,
            runs: (each.runs as Any[]).map((one) => ({
              ...run(one),
              ...(one.status === "ok"
                ? { summary: `${String(one.name)}: all done, nothing needs you.` }
                : {}),
            })),
          };
        case "readRunConversation": {
          // The engine heads a run with the routine's own message, as it was sent.
          const sent = (getState().routines.routines as unknown as Any[]).find(
            (one) => one.id === command.id,
          );
          return each.status === "kept" && sent ? { ...each, message: sent.text } : each;
        }
      }
      return {
        ...each,
        ...("error" in each ? { error: refusal(words(each.error)) } : {}),
        ...(each.routine && typeof each.routine === "object"
          ? { routine: routine(each.routine as Any) }
          : {}),
      };
    }) as ClawtrateBridge["invoke"];
  });
}
