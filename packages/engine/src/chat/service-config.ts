// The channel service as the build names it (#4187), as it does the notifications' sender: the
// address, and the key Discord signs the app's commands with. A build given none offers neither
// Slack nor Discord, and its engine never contacts a service. No setting of a running engine and
// nothing on its socket can name one.
import type { ChatServiceName } from "@clawtrate/core/chat-service";
import { httpsAddressProblem } from "../address.ts";

declare const __CLAWTRATE_ENGINE_CHAT_URL__: string | undefined;
declare const __CLAWTRATE_ENGINE_DISCORD_KEY__: string | undefined;

export interface ChatServiceConfig {
  /** The service's origin, as `https://chat.example.com`. */
  origin: string;
  /** The Discord app's public key, 64 hex digits; Discord isn't offered without it. */
  discordKey?: string;
  /**
   * Whether a person may let a bot work with its own tools from their own conversation there
   * (`work.ts`). A decision of its own, so the address alone never brings it: no build has it.
   */
  work?: true;
}

/** Why `origin` can't be the service's, or undefined when it can: an https origin and no more. */
export function chatOriginProblem(origin: string): string | undefined {
  return (
    httpsAddressProblem(origin) ??
    (new URL(origin).origin === origin ? undefined : "is more than an origin")
  );
}

export const discordKeyProblem = (key: string): string | undefined =>
  /^[0-9a-f]{64}$/.test(key) ? undefined : "is not 64 hex digits";

/** What a build carries of the two, checked; a build given a wrong one stops. */
export function chatDefines(
  origin: string | undefined,
  discordKey: string | undefined,
): Record<string, string> {
  const wrong = origin === undefined ? undefined : chatOriginProblem(origin);
  if (wrong !== undefined)
    throw new Error(`CLAWTRATE_ENGINE_CHAT_URL ${wrong}: ${JSON.stringify(origin)}.`);
  const key = discordKey === undefined ? undefined : discordKeyProblem(discordKey);
  if (key !== undefined)
    throw new Error(`CLAWTRATE_ENGINE_DISCORD_KEY ${key}: ${JSON.stringify(discordKey)}.`);
  if (discordKey !== undefined && origin === undefined)
    throw new Error("CLAWTRATE_ENGINE_DISCORD_KEY needs CLAWTRATE_ENGINE_CHAT_URL.");
  return {
    __CLAWTRATE_ENGINE_CHAT_URL__: JSON.stringify(origin ?? ""),
    __CLAWTRATE_ENGINE_DISCORD_KEY__: JSON.stringify(discordKey ?? ""),
  };
}

const given = (value: string | undefined): string | undefined => value || undefined;

const URL_BUILT = given(
  typeof __CLAWTRATE_ENGINE_CHAT_URL__ === "string" ? __CLAWTRATE_ENGINE_CHAT_URL__ : undefined,
);
const KEY_BUILT = given(
  typeof __CLAWTRATE_ENGINE_DISCORD_KEY__ === "string"
    ? __CLAWTRATE_ENGINE_DISCORD_KEY__
    : undefined,
);

/** What this build was given; undefined for one given none and for a run from source. */
export const ENGINE_CHAT: ChatServiceConfig | undefined =
  URL_BUILT === undefined
    ? undefined
    : { origin: URL_BUILT, ...(KEY_BUILT !== undefined && { discordKey: KEY_BUILT }) };

export const offeredServices = (config: ChatServiceConfig | undefined): ChatServiceName[] =>
  config === undefined ? [] : config.discordKey === undefined ? ["slack"] : ["slack", "discord"];
