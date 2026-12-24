// The app carries out what a bot asks of its own settings on this device (#3873). The app decides,
// never the engine that asks: it takes only the settings its parts name, and makes the write each
// one's own control makes, nothing more. The engine asks only the app the person's message came
// from. Nothing of a request is kept but its id, so it is never carried out twice.
import {
  PAGE_SETTINGS,
  type AppSettingAnswer,
  type AppSettingAsk,
  type AppUpdateAct,
  type AppUpdateAsk,
  type NoticeState,
  type PageSetting,
  SPEECH_KEY,
  type SpeechKeyAsk,
} from "@clawtrate/core";
import type { EngineClient } from "@clawtrate/engine-client";
import { onEachHome } from "./home-clients.ts";
import type { MachinesRuntime } from "./machines.ts";

/** The engine that asked, as this app knows it: its id in the app's list, and what it shows now. */
export interface AskingHome {
  readonly id: string;
  readonly state: NoticeState;
}

/** Some of the app's settings and what carries them out: the page, or a part of the main process. */
export interface AppSettingsPart {
  readonly settings: readonly string[];
  /** `ask` names only a setting of `settings`. A `read` is answered with all of them. */
  ask(ask: AppSettingAsk, home: AskingHome): AppSettingAnswer | Promise<AppSettingAnswer>;
  /** Looks for an update of the app, or downloads it; only the part that keeps the updates. */
  update?(act: AppUpdateAct): Promise<AppSettingAnswer>;
  /**
   * Offers the person the page of a speech service's key, and waits until something came of it;
   * only the part that keeps those pages.
   */
  open?(ask: SpeechKeyAsk, home: AskingHome): Promise<AppSettingAnswer>;
}

/** The most request ids the app keeps for each engine, so none is carried out twice; oldest go first. */
export const MAX_KEPT_REQUESTS = 64;
/** The most characters of a value in a request. */
const MAX_VALUE_CHARS = 300;
/** A request's id, as an engine makes one. */
const REQUEST_ID = /^[A-Za-z0-9-]{1,64}$/;

const isValue = (value: unknown): value is string =>
  typeof value === "string" && value !== "" && value.length <= MAX_VALUE_CHARS;

/** What a request asks, with exactly the fields its kind has; undefined for anything else. */
export function askOf(request: unknown): AppSettingAsk | AppUpdateAsk | SpeechKeyAsk | undefined {
  if (typeof request !== "object" || request === null) return undefined;
  const { requestId, do: act, ...rest } = request as Record<string, unknown>;
  if (typeof requestId !== "string" || !REQUEST_ID.test(requestId)) return undefined;
  if (act === "check" || act === "download")
    return Object.keys(rest).length === 0 ? { do: act } : undefined;
  const { setting, value, was, of: given, ...other } = rest;
  if (Object.keys(other).length > 0 || (Object.hasOwn(rest, "of") && !isValue(given)))
    return undefined;
  const of = isValue(given) ? { of: given } : {};
  if (act === "read")
    return ["setting", "value", "was"].some((key) => Object.hasOwn(rest, key))
      ? undefined
      : { do: act, ...of };
  if (typeof setting !== "string" || !isValue(value)) return undefined;
  if (act === "open")
    return setting === SPEECH_KEY && isValue(given) && !Object.hasOwn(rest, "was")
      ? { do: act, setting, value, of: given }
      : undefined;
  if (act === "set")
    return Object.hasOwn(rest, "was") ? undefined : { do: act, setting, value, ...of };
  return act === "put-back" && isValue(was) ? { do: act, setting, value, was, ...of } : undefined;
}

/**
 * Carries out on `client` what its engine asks of `parts`. `inTurn` runs one at a time, whichever
 * engine asked. What it returns stops it.
 */
export function carryOn(
  client: Pick<EngineClient, "carryAppSettings" | "state">,
  parts: readonly AppSettingsPart[],
  inTurn: <T>(work: () => Promise<T>) => Promise<T>,
  id = "",
): () => void {
  // Bound: at most MAX_KEPT_REQUESTS ids, the oldest dropped first.
  const kept: string[] = [];
  const updated = async (act: AppUpdateAct): Promise<AppSettingAnswer> =>
    (await parts.find(({ update }) => update !== undefined)?.update?.(act)) ?? {
      refused: "not-allowed",
    };
  const opened = async (ask: SpeechKeyAsk): Promise<AppSettingAnswer> =>
    (await parts
      .find(({ open }) => open !== undefined)
      ?.open?.(ask, { id, state: client.state })) ?? { refused: "not-allowed" };
  const carriedOut = async (ask: AppSettingAsk): Promise<AppSettingAnswer> => {
    const home: AskingHome = { id, state: client.state };
    if (ask.do !== "read") {
      const part = parts.find(({ settings }) => settings.includes(ask.setting));
      return part === undefined ? { refused: "not-allowed" } : part.ask(ask, home);
    }
    const answers = await Promise.all(parts.map((part) => part.ask(ask, home)));
    const settings = answers.flatMap((each) => ("settings" in each ? each.settings : []));
    // With nothing read at all, the first part's own reason.
    return settings.length === 0 ? answers[0]! : { settings };
  };
  return client.carryAppSettings(
    (request, answer) => {
      const { requestId } = request;
      if (kept.includes(requestId)) return;
      kept.push(requestId);
      if (kept.length > MAX_KEPT_REQUESTS) kept.shift();
      const ask = askOf(request);
      if (ask === undefined) return answer({ refused: "not-allowed" });
      // One that throws may have been half done: that isn't known, so it isn't said to be nothing.
      // A look for an update can take a while, and the person's own time for a key longer still:
      // neither holds up a change of a setting.
      void (
        ask.do === "check" || ask.do === "download"
          ? updated(ask.do)
          : ask.do === "open"
            ? opened(ask)
            : inTurn(() => carriedOut(ask))
      )
        .catch((): AppSettingAnswer => ({ refused: "no-answer" }))
        .then(answer);
    },
    parts.flatMap(({ settings }) => settings),
  );
}

/** Carries out what each engine the app is connected to asks of `parts`; what it returns stops it. */
export function carryAppSettings(
  runtime: Pick<MachinesRuntime, "homeClients" | "client">,
  parts: readonly AppSettingsPart[],
): () => void {
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const next = last.then(work);
    last = next.catch(() => {});
    return next;
  };
  return onEachHome(runtime, (client, id) => carryOn(client, parts, inTurn, id));
}

/** How long the page has to answer. Its own writes take no time, so a page this late has stopped. */
export const PAGE_WAIT_MS = 10_000;

/**
 * The settings the window's page keeps, asked over the window's own channel. `send` hands one to the
 * page, and answers false where no page of the app is there. `answered` takes the page's answer.
 */
export function pageSettings(
  send: (id: number, ask: AppSettingAsk<PageSetting>) => boolean,
): AppSettingsPart & { answered(id: unknown, answer: unknown): void } {
  const waiting = new Map<number, (answer: AppSettingAnswer) => void>();
  let asked = 0;
  return {
    settings: PAGE_SETTINGS,
    ask(ask) {
      const id = ++asked;
      return new Promise((resolve) => {
        const settle = (answer: AppSettingAnswer) => {
          if (!waiting.delete(id)) return;
          clearTimeout(timer);
          resolve(answer);
        };
        const timer = setTimeout(() => settle({ refused: "no-answer" }), PAGE_WAIT_MS);
        waiting.set(id, settle);
        if (!send(id, ask as AppSettingAsk<PageSetting>)) settle({ refused: "no-window" });
      });
    },
    answered(id, answer) {
      // Its shape is checked by the engine that is sent it, as every answer's is.
      if (typeof answer === "object" && answer !== null)
        waiting.get(id as number)?.(answer as AppSettingAnswer);
    },
  };
}
