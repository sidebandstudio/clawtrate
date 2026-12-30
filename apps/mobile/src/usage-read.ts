// One report at a time for the open Usage screen. The screen owns only its current answer.
import {
  type Bot,
  type BridgeCommand,
  type BridgeResultFor,
  type GatewayStamp,
  type ProviderLimits,
  type UsagePeriod,
  type UsageReport,
  type UsageRange,
} from "@clawtrate/core";
import { unread } from "../../../packages/ui/src/settings/usage-chart.ts";
import { isNotAvailable } from "./not-available.ts";

type Send = <C extends BridgeCommand>(
  command: C,
  current?: () => boolean,
) => Promise<BridgeResultFor<C>>;

export const usageBotKey = ({ id, createdAt, botSequence }: Bot) =>
  JSON.stringify([id, createdAt, botSequence]);

export async function readHistory(
  send: Send,
  stamp: GatewayStamp,
  range: UsageRange,
  timeZone: string,
) {
  try {
    return await send({ type: "readUsageHistory", stamp, range, timeZone });
  } catch (error) {
    if (unread(error) === "failed") throw error;
    return null;
  }
}

type Request = {
  stamp: GatewayStamp;
  botId: string | null;
  period: UsagePeriod;
  timeZone: string;
  /** False on an engine, whose history is read separately. */
  counts?: boolean;
};
export type UsageResult<T> =
  | { status: "ready"; value: T }
  | { status: "unavailable" }
  /** The engine doesn't answer it yet (`not-available.ts`). */
  | { status: "not-yet" }
  | { status: "error"; message: string }
  | { status: "busy" };

export type UsageRead = {
  limits: UsageResult<ProviderLimits> | null;
  report: UsageResult<UsageReport>;
};

/** Gateway errors can include credentials, URLs or the bare host and port. */
export function safeUsageError(
  error: unknown,
  url: string | null,
  redact: (text: string) => string,
  /** On the engine, its machine's name, said in place of the address. */
  on = "the gateway",
): string {
  let text = redact(error instanceof Error ? error.message : String(error));
  // Connection URLs have already passed core's validation.
  const address = url ? new URL(url) : null;
  text = text.replace(
    /\b(?:wss?|https?):\/\/[^\s<>"']+/gi,
    (address) => `${on}${address.match(/[,.!?;)]*$/)?.[0] ?? ""}`,
  );
  for (const part of [address?.host, address?.hostname]) {
    if (!part) continue;
    const escaped = part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    text = text.replace(new RegExp(escaped, "gi"), on);
  }
  return text.slice(0, 320);
}

async function result<T>(
  read: () => Promise<T>,
  safeError: (error: unknown) => string,
): Promise<UsageResult<T>> {
  try {
    return { status: "ready", value: await read() };
  } catch (error) {
    if (isNotAvailable(error)) return { status: "not-yet" };
    const message = safeError(error);
    if (
      (typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "UNKNOWN_METHOD") ||
      /\b(?:unknown|unsupported) method\b/i.test(message)
    )
      return { status: "unavailable" };
    return { status: "error", message };
  }
}

export function createUsageReader() {
  let pending = Promise.resolve();
  // Provider limits belong to the connection and the last explicit refresh, independent of period.
  let keptLimits: { key: string; result: UsageResult<ProviderLimits> } | undefined;
  return (
    send: Send,
    { stamp, botId, period, timeZone, counts = true }: Request,
    current: () => boolean,
    safeError: (error: unknown) => string,
    limitsKey?: string,
  ): Promise<UsageRead | null> => {
    const read = pending.then(async (): Promise<UsageRead | null> => {
      if (!current()) return null;
      const limits =
        botId === null
          ? keptLimits && keptLimits.key === limitsKey
            ? keptLimits.result
            : await result(() => send({ type: "readUsageLimits", stamp }), safeError)
          : null;
      if (limits && limitsKey !== undefined) keptLimits = { key: limitsKey, result: limits };
      if (!current()) return null;
      if (!counts) return { limits, report: { status: "unavailable" } };
      const report = await result(
        () =>
          send(
            { type: "readUsage", stamp, botId, period, timeZone, detail: botId !== null },
            current,
          ),
        safeError,
      );
      if (!current()) return null;
      if (report.status !== "ready") return { limits, report };
      const value = report.value;
      if ("busy" in value) return { limits, report: { status: "busy" } };
      if (value.botId !== botId || value.period !== period || value.range.timeZone !== timeZone)
        return {
          limits,
          report: {
            status: "error",
            message: "The gateway's answer was for a different selection.",
          },
        };
      return { limits, report: { status: "ready", value } };
    });
    pending = read.then(
      () => {},
      () => {},
    );
    return read;
  };
}
