// Connect an account's tiles (bots.md section 5): the gateway's sign-in methods grouped by
// provider. The table is the one place that says which provider a method belongs to, its name and
// logo, and the order and plain names of its methods, the usual one first. A provider or method
// the table doesn't have still shows, under the gateway's own name, after the ones it has. The
// tiles with a sign-in to a plan the person already pays for (`SignInMethod.billing`) come first,
// in the order of the app's list (`planFirst`); the rest wait behind "Show more".

import {
  providerName,
  signInRank,
  SETUP_TOKEN_METHOD,
  type GatewayAccount,
  type KeyProvider,
  type SignInMethod,
} from "@clawtrate/core";
import type { LogoKey } from "./logos/ProviderLogo.tsx";

type Known = {
  key: string;
  name: string;
  logo: LogoKey;
  /** The gateway's provider ids that are this provider: a method's, and an account's. */
  providers: readonly string[];
  /** Its methods by id, the usual one first, each with a short plain name. */
  methods: ReadonlyArray<{ id: string; name: string }>;
  /** The tile also offers the gateway's key for it, and shows for the key alone. */
  byKey?: true;
};

/**
 * The providers Clawtrate knows, the most used first: this order is the grid's. The methods are
 * every sign-in OpenClaw 2026.10.6 and 2026.11.10 can offer from their bundled plugins.
 */
export const KNOWN_PROVIDERS: readonly Known[] = [
  {
    key: "openai",
    name: "OpenAI",
    logo: "openai",
    providers: ["openai", "openai-codex"],
    methods: [
      { id: "openai/openai-device-code", name: "Use a device code" },
      { id: "openai/openai", name: "Sign in with a browser" },
      { id: "openai/openai-token-sharing", name: "Sign in with ChatGPT" },
    ],
  },
  {
    // A Claude plan through the gateway's setup sign-in, with a setup token pasted in (#932), and
    // an Anthropic key, billed per token, beside it.
    key: "claude",
    name: "Claude",
    logo: "claude",
    providers: ["anthropic"],
    methods: [{ id: SETUP_TOKEN_METHOD, name: "Paste a setup token" }],
    byKey: true,
  },
  {
    key: "github-copilot",
    name: "GitHub Copilot",
    logo: "github-copilot",
    providers: ["github-copilot"],
    methods: [
      { id: "github-copilot/github-copilot", name: "Use a device code" },
      { id: "github-copilot/github-copilot-enterprise", name: "GitHub Enterprise" },
    ],
  },
  {
    key: "xai",
    name: "xAI",
    logo: "xai",
    providers: ["xai"],
    methods: [{ id: "xai/xai-oauth", name: "Use a device code" }],
  },
  {
    key: "openrouter",
    name: "OpenRouter",
    logo: "openrouter",
    providers: ["openrouter"],
    methods: [{ id: "openrouter/openrouter-oauth", name: "Sign in with a browser" }],
  },
  {
    key: "minimax",
    name: "MiniMax",
    logo: "minimax",
    providers: ["minimax-portal", "minimax"],
    methods: [
      { id: "minimax/minimax-global-oauth", name: "Global account" },
      { id: "minimax/minimax-cn-oauth", name: "China account" },
    ],
  },
  {
    key: "opencode-go",
    name: "OpenCode Go",
    logo: "opencode",
    providers: ["opencode-go"],
    methods: [{ id: "opencode-go/opencode-go-console", name: "Sign in with a browser" }],
  },
];

export type TileMethod = { method: SignInMethod; name: string };

export type ProviderTile = {
  key: string;
  name: string;
  /** Null for a provider the app has no logo for. */
  logo: LogoKey | null;
  /** The usual one first. */
  methods: TileMethod[];
  /** The gateway already has an account of this provider. */
  connected: boolean;
  /** It takes only a key, or every sign-in of it is known to save a key billed per token. */
  perToken: boolean;
  /** One of its methods signs in to a plan the person already pays for. */
  plan: boolean;
  /** The tile also takes this provider's key, in the API key path: alone, when it has no sign-in. */
  keyProvider: string | null;
};

/**
 * One tile per provider, from the methods the gateway can start (those that take a typed key stay
 * in the API key path): the known providers in the table's order, then the others in the
 * gateway's order. `claudeCode`: the gateway found Claude Code on its computer and can switch the
 * bot to it (#934), so Claude's tile is a plan's, whatever else it offers.
 */
export function providerTiles(
  methods: readonly SignInMethod[],
  accounts: readonly GatewayAccount[],
  keyProviders: readonly KeyProvider[] = [],
  claudeCode = false,
): ProviderTile[] {
  const startable = methods.filter((m) => m.flow !== "key");
  const known: ProviderTile[] = [];
  for (const entry of KNOWN_PROVIDERS) {
    const own = startable.filter((m) => entry.providers.includes(m.provider));
    const connected = accounts.some((a) => entry.providers.includes(a.provider));
    const code = claudeCode && entry.key === "claude";
    if (own.length === 0) {
      const byKey = entry.byKey
        ? keyProviders.find((each) => entry.providers.includes(each.provider))
        : undefined;
      if (byKey || code)
        known.push({
          key: entry.key,
          name: entry.name,
          logo: entry.logo,
          methods: [],
          connected,
          perToken: !code,
          plan: code,
          keyProvider: byKey?.provider ?? null,
        });
      continue;
    }
    const rank = (m: SignInMethod) => {
      const at = entry.methods.findIndex((each) => each.id === m.id);
      return at < 0 ? entry.methods.length : at;
    };
    known.push({
      key: entry.key,
      name: entry.name,
      logo: entry.logo,
      // A stable sort: methods the table doesn't name keep the gateway's order, after its own.
      methods: [...own]
        .sort((a, b) => rank(a) - rank(b))
        .map((m) => ({ method: m, name: entry.methods[rank(m)]?.name ?? m.label })),
      connected,
      perToken: !code && own.every((m) => m.billing === "per-token"),
      plan: code || own.some((m) => m.billing === "plan"),
      keyProvider: entry.byKey
        ? (keyProviders.find((each) => entry.providers.includes(each.provider))?.provider ?? null)
        : null,
    });
  }
  const others: ProviderTile[] = [];
  for (const m of startable) {
    if (KNOWN_PROVIDERS.some((entry) => entry.providers.includes(m.provider))) continue;
    const key = `gateway:${m.provider}`;
    let tile = others.find((each) => each.key === key);
    if (!tile) {
      tile = {
        key,
        name: m.providerLabel ?? providerName(m.provider),
        logo: null,
        methods: [],
        connected: accounts.some((a) => a.provider === m.provider),
        perToken: true,
        plan: false,
        keyProvider: null,
      };
      others.push(tile);
    }
    tile.methods.push({ method: m, name: m.label });
    tile.plan ||= m.billing === "plan";
    tile.perToken &&= m.billing === "per-token";
  }
  return [...known, ...others];
}

/**
 * The tiles with a plan's sign-in, first, in the order of the app's list (`signInRank` of their
 * first listed plan); then every other tile, in the order it had.
 */
export function planFirst(tiles: readonly ProviderTile[]): {
  first: ProviderTile[];
  rest: ProviderTile[];
} {
  const at = (tile: ProviderTile) =>
    Math.min(
      ...tile.methods
        .filter((m) => m.method.billing === "plan")
        .map((m) => signInRank(m.method.id)),
    );
  return {
    first: tiles.filter((tile) => tile.plan).sort((a, b) => at(a) - at(b)),
    rest: tiles.filter((tile) => !tile.plan),
  };
}

/**
 * A tile's one grey line: "Connected" when the gateway has an account of it; else "Billed per
 * token" where the app's list, or a tile that takes only a key, says so; else none.
 */
export const tileLine = (tile: Pick<ProviderTile, "connected" | "perToken">): string | null =>
  tile.connected ? "Connected" : tile.perToken ? "Billed per token" : null;
