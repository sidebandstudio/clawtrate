// Connecting an account (bots.md sections 5 and 6): one component, inside New
// bot and in Settings → Accounts. It starts the gateway's own sign-in and
// shows its stages; the API key path is folded under its own option. The code
// pasted back and a typed key go to the gateway once and are kept nowhere:
// their fields are cleared as they are sent.

import {
  claudeCodeOn,
  CONNECTION_CHANGED_AFTER_SEND,
  isSignInActive,
  labelProblem,
  normalizeLabel,
  parseModelRef,
  SETUP_TOKEN_METHOD,
  signInTeamBilled,
  SWITCH_NOT_KEPT,
  type AccountsState,
  type Bot,
  type ClaudeCodeSwitch,
  type ConnectionState,
  type GatewayAccount,
  type HostInfo,
  type SignInState,
} from "@clawtrate/core";
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Presence } from "../Avatar.tsx";
import { useBridge } from "../bridge.tsx";
import { screenStamp, shownStamp } from "../stamp.ts";
import { copyText } from "../clipboard.ts";
import { ChevronIcon, CopyIcon, LockIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { recall, remember } from "./memory.ts";
import { AdminBar, CodeBlock, Note, Result, Wait } from "./parts.tsx";
import { AccountTitle } from "./AccountChoices.tsx";
import {
  foundChoices,
  foundPlace,
  FoundRows,
  useFindAccounts,
  type FoundPath,
} from "./FoundAccounts.tsx";
import { ProviderLogo } from "./logos/ProviderLogo.tsx";
import {
  CLAUDE_PLAN_TILE,
  ClaudePlanCard,
  ClaudePlanTile,
  WithPlanTile,
} from "./claude-plan-tile.tsx";
import { CLAUDE_PLAN_WORDS } from "./claude-plan-words.ts";
import { answerDigest, isPastedAnswer } from "./sign-in-answer.ts";
import {
  KNOWN_PROVIDERS,
  planFirst,
  providerTiles,
  tileLine,
  type ProviderTile,
} from "./provider-tiles.ts";
import {
  accountName,
  accountParts,
  flowWords,
  landedLine,
  providerName,
  recoveredSignInAccount,
} from "./words.ts";

/** An id for a sign-in this screen starts: the gateway's sign-in carries it back (`request`). */
const requestId = () =>
  `clawtrate-${Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;

/** A label step left before Done, kept until the app quits so it comes back (section 6). */
const LABEL_KEPT = "connect-label";
/** `found`: the account a read showed after a sign-in that wasn't confirmed. */
type KeptLabel = { account: string; byKey: boolean; found?: boolean };

/** The label step left open, when its account is still on the gateway. */
export function keptLabel(accounts: AccountsState): KeptLabel | null {
  const kept = recall<KeptLabel>(LABEL_KEPT);
  if (!kept) return null;
  const there =
    accounts.accounts.some((each) => each.id === kept.account) ||
    (accounts.signIn?.result?.added.includes(kept.account) ?? false);
  return there ? kept : null;
}

export type ConnectView = {
  title: string;
  backLabel: string;
  body: ReactNode;
  foot: ReactNode;
  /** Back: what it does depends on the view. */
  onBack: () => void;
  /** The providers' tiles, where a person chooses how to connect: nothing begun yet. */
  top?: boolean;
};

type Where =
  | { view: "methods" }
  /** A provider's several sign-in methods, from its tile. */
  | { view: "provider"; tile: string }
  /** The person's Claude plan through Claude Code, from its tile (the offer draws the card). */
  | { view: "claude-plan" }
  /**
   * Switching the bot to Claude Code's sign-in on the gateway's computer, from Claude's tile (#934).
   * `shownOn`: the hello of the connection whose find showed the offer; Use sends it.
   */
  | { view: "claude-code"; shownOn: number | null }
  /** `tile`: the provider whose methods it was chosen from, where Back goes. */
  | { view: "flow"; method: string; tile?: string }
  /** `foreign`: another screen's sign-in added it; first setup doesn't choose it for the person. */
  | { view: "label"; account: string; byKey: boolean; found?: boolean; foreign?: boolean }
  | { view: "same"; provider: string }
  /** A key the gateway took whose account the read after it didn't show. */
  | { view: "key-check"; provider: string; known: string[] };

/**
 * The connect component's state and views. The caller draws its head and
 * foot in its own frame (the New bot dialog, a Settings section).
 */
export function useConnect({
  from,
  draftName,
  forBot,
  accounts,
  bots,
  connection,
  info,
  announce,
  onDone,
  onLeave,
  startWith,
  startFound,
  skipLabel = false,
  waitingForGateway = false,
  onRetryGateway,
  ownSignIn,
  onBegin,
}: {
  from: "create" | "settings";
  draftName: string | null;
  /** The bot the person is working on, when there is one. */
  forBot: string | null;
  accounts: AccountsState;
  bots: readonly Bot[];
  connection: ConnectionState;
  info: HostInfo;
  announce: (text: string) => void;
  /** A sign-in or key finished with this account (or none appeared). */
  onDone: (account: string | null) => void;
  /** Back from the first screen. */
  onLeave: () => void;
  /** "Sign in again": start this method at once. */
  startWith?: string;
  /** A found account pressed in Accounts: open on the way it connects. */
  startFound?: FoundPath;
  /** First setup goes straight to the bot once the account reads back. */
  skipLabel?: boolean;
  /** First setup keeps the same sign-in open while its gateway reconnects. */
  waitingForGateway?: boolean;
  onRetryGateway?: () => void;
  /** First setup: the sign-in it started, the only ended one it takes up on opening. */
  ownSignIn?: string | null;
  /** A sign-in (or a key that goes through one) starts here, sent with this id. */
  onBegin?: (request: string) => void;
}): ConnectView {
  const bridge = useBridge();
  const admin = connection.canAdmin;
  useFindAccounts(connection);
  // Where Connect opened: a key typed here goes only to that gateway.
  const [openedOn] = useState(() => accounts.readOn ?? shownStamp(connection));
  // Done: the sign-in that finished is let go, so the component opens afresh next time.
  const finish = (account: string | null) => {
    remember(LABEL_KEPT, null);
    void bridge.send({ type: "dismissSignIn" }).catch(() => {});
    onDone(account);
  };
  const signIn = accounts.signIn;
  // First setup takes a result only from the sign-in it started (the id it sent, `request`).
  // Another screen's may be shown here, but the account it adds is the person's to name.
  const owns = (each: SignInState | null) =>
    ownSignIn === undefined || (!!each && each.request !== undefined && each.request === ownSignIn);
  const [where, setWhereState] = useState<Where>(() => {
    if (startWith && connection.canAdmin) return { view: "flow", method: startWith };
    if (startFound && "tile" in startFound && connection.canAdmin)
      return { view: "provider", tile: startFound.tile.key };
    // First setup opens again on an ending of its own sign-in that leaves the account to the
    // person; one under way is shown whoever started it.
    const unsure =
      (signIn?.stage === "failed" && signIn.unsure) ||
      signIn?.stage === "unconfirmed" ||
      signIn?.stage === "unverified";
    if (
      signIn &&
      (isSignInActive(signIn) ||
        (skipLabel && (signIn.stage === "ended" || unsure) && owns(signIn)))
    )
      return { view: "flow", method: signIn.method };
    const kept = skipLabel ? null : keptLabel(accounts);
    return kept ? { view: "label", ...kept } : { view: "methods" };
  });
  // The label step is kept while it is open; leaving it any other way than closing lets it go.
  const setWhere = (next: Where) => {
    remember(
      LABEL_KEPT,
      next.view === "label"
        ? { account: next.account, byKey: next.byKey, ...(next.found ? { found: true } : {}) }
        : null,
    );
    setWhereState(next);
  };
  const [label, setLabel] = useState("");
  const [labelError, setLabelError] = useState<string | null>(null);
  const foundKey = startFound && "key" in startFound && admin ? startFound.key : null;
  const [keyProvider, setKeyProvider] = useState(
    foundKey ?? accounts.keyProviders[0]?.provider ?? "",
  );
  const [keyOpen, setKeyOpen] = useState(foundKey !== null);
  const [keyAgain, setKeyAgain] = useState(0);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const keyRef = useRef<HTMLInputElement>(null);
  const pasteRef = useRef<HTMLInputElement>(null);
  // The connect card. The sign-in whose browser step was used. The codes its field sent for the
  // sign-in going on, as SHA-256 digests and never the codes, so none is sent twice; cleared when
  // that sign-in ends or another starts. The sign-in state a code was sent from: until the
  // gateway's next answer replaces it, the card shows its waiting face. Why a code wasn't sent.
  const [opened, setOpened] = useState<string | null>(null);
  const sentAnswers = useRef<{ signInId: string; digests: Set<string> } | null>(null);
  const [sentFrom, setSentFrom] = useState<SignInState | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);
  const liveSignIn = signIn && isSignInActive(signIn) ? signIn.id : null;
  useEffect(() => {
    if (sentAnswers.current && sentAnswers.current.signInId !== liveSignIn)
      sentAnswers.current = null;
  }, [liveSignIn]);
  // The control that sent the person to the browser (Open browser, or the copied link), for the
  // sign-in it was used for: coming back to the window then puts the cursor in the code's field,
  // unless focus has moved on to something else since.
  const toBrowser = useRef<{ signInId: string; control: HTMLElement } | null>(null);
  const awaitingCode =
    signIn?.stage === "entering" && signIn.flow !== "token" && signIn.step?.sensitive === true;
  const awaitingId = awaitingCode ? signIn.id : null;
  useEffect(() => {
    if (awaitingId === null) return;
    const back = () => {
      const armed = toBrowser.current;
      if (!armed || armed.signInId !== awaitingId) return;
      const active = document.activeElement;
      if (active && active !== document.body && active !== armed.control) return;
      pasteRef.current?.focus();
    };
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, [awaitingId]);
  // A label save that answers after Connect has gone with its bot finishes nothing: the sign-in it
  // would dismiss may be another bot's by then (#781).
  const mounted = useRef(true);
  // The caller's start hook, current at each start without making `begin` change with it.
  const onBeginRef = useRef(onBegin);
  useLayoutEffect(() => {
    onBeginRef.current = onBegin;
  });
  const openedSetup = useRef<string | null>(null);
  const visibleSetup = useRef<string | null>(null);
  const visibleSignIn = useRef<string | null>(null);
  useLayoutEffect(() => {
    visibleSignIn.current = signIn?.id ?? null;
    visibleSetup.current = signIn?.flow === "token" && isSignInActive(signIn) ? signIn.id : null;
  }, [signIn]);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const signInId = openedSetup.current ?? visibleSetup.current;
      if (signInId)
        void bridge.send({ type: "cancelSignIn", signInId, setupToken: true }).catch(() => {});
    };
  }, [bridge]);
  const [confirmDrop, setConfirmDrop] = useState<string | null>(null);
  // The grid: the tiles after the first few once "Show more" is pressed, and the tile last left,
  // which takes focus when the grid comes back.
  const [moreTiles, setMoreTiles] = useState(false);
  const [leftTile, setLeftTile] = useState<string | null>(null);
  const firstMoreRef = useRef<HTMLButtonElement>(null);
  // A plan's tile shows its listed ways first, the rest behind its own "Show more": for this tile.
  const [moreWays, setMoreWays] = useState<string | null>(null);
  const firstMoreWayRef = useRef<HTMLButtonElement>(null);
  // Why the last Disconnect of a sign-in's account was refused, said under it.
  const [dropError, setDropError] = useState<string | null>(null);
  // Put back of the model a setup sign-in gave the bot (#932).
  const [putBack, setPutBack] = useState<{
    signInId: string;
    status: "saving" | "done" | "failed";
    change: { before: string | null; after: string | null };
  } | null>(null);
  // Switching the bot to Claude Code's sign-in on the gateway's computer, and its Put back (#934).
  const [codeSwitch, setCodeSwitch] = useState<ClaudeCodeSwitch | "working" | null>(null);
  // `kept-none`: Clawtrate had no record of the switch, so Undo sent nothing.
  const [codeUndo, setCodeUndo] = useState<"idle" | "saving" | "done" | "failed" | "kept-none">(
    "idle",
  );

  // A sign-in that finished moves on to its label; one that found no new account says so.
  const stage = signIn?.stage ?? null;
  const result = signIn?.result ?? null;
  const [seen, setSeen] = useState<{ stage: string | null; result: unknown }>({ stage, result });
  if (seen.stage !== stage || seen.result !== result) {
    setSeen({ stage, result });
    // Connected: the read after it showed the account. Refreshed: it finished with no new one.
    if (where.view === "flow" && signIn && signIn.method === where.method && result) {
      const added = result.added[0];
      if (stage === "connected" && added)
        setWhere({
          view: "label",
          account: added,
          byKey: signIn.byKey,
          ...(owns(signIn) ? {} : { foreign: true }),
        });
      else if (stage === "refreshed") setWhere({ view: "same", provider: signIn.provider });
    }
  }
  const recovered =
    where.view === "flow" && owns(signIn) ? recoveredSignInAccount(signIn, where.method) : null;
  useEffect(() => {
    if (!skipLabel || waitingForGateway) return;
    // Another screen's result is not chosen for the person: setup goes on with none chosen.
    if (where.view === "label") finish(where.foreign ? null : where.account);
    else if (recovered) finish(recovered);
    // Finish a particular sign-in once, even if the parent rerenders with the same label step.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [skipLabel, waitingForGateway, where, recovered]);
  useEffect(() => {
    if (!signIn) return;
    if (stage === "connected" && result)
      announce(signIn.byKey ? "Key saved" : `Connected to ${providerName(signIn.provider)}`);
    else if (stage === "cancelled") announce("Sign-in cancelled");
    // Once per stage reached.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, result === null]);

  const targetBot = accounts.mainShared
    ? "main"
    : (forBot ?? bots.find((bot) => bot.isDefault)?.id ?? bots[0]?.id ?? null);
  const targetName = bots.find((bot) => bot.id === targetBot)?.name ?? "this bot";
  const method = (id: string) => accounts.methods.find((each) => each.id === id) ?? null;

  // Each start's turn: leaving for the key form takes the turn, and a start whose turn has passed
  // sends nothing more. The start under way, for the key form to wait for.
  const starts = useStartTurns();
  const beginOnce = async (id: string, turn: number) => {
    await bridge.send({ type: "dismissSignIn" }).catch(() => {});
    if (!mounted.current || !starts.isTurn(turn)) return;
    const signInId = id === SETUP_TOKEN_METHOD || onBeginRef.current ? requestId() : null;
    if (signInId && id === SETUP_TOKEN_METHOD) openedSetup.current = signInId;
    if (signInId) onBeginRef.current?.(signInId);
    await bridge
      .send({
        type: "startSignIn",
        methodId: id,
        botId: forBot,
        ...(signInId === null ? {} : { signInId }),
      })
      .catch(() => {});
  };
  const begin = useCallback(
    (id: string) => {
      return starts.track((turn) => beginOnce(id, turn));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bridge, forBot],
  );
  const start = async (id: string, tile?: string) => {
    setWhere(tile ? { view: "flow", method: id, tile } : { view: "flow", method: id });
    await begin(id);
  };
  // A new view or stage moves focus on purpose: to its field, or else to its title.
  const shownView = waitingForGateway
    ? "reconnecting"
    : `${where.view}:${where.view === "flow" ? (stage ?? "") : ""}`;
  useEffect(() => {
    requestAnimationFrame(() => {
      const dialogs = document.querySelectorAll<HTMLElement>("dialog[open]");
      // In a dialog (New bot, Settings), or in a bot's Settings tab.
      const top =
        dialogs[dialogs.length - 1] ??
        document.querySelector<HTMLElement>('[data-testid="bot-settings"]');
      if (!top) return;
      (
        top.querySelector<HTMLElement>("[data-b-focus]:not([disabled])") ??
        top.querySelector<HTMLElement>("#create-title, #b-section-title, [data-bs-focus]")
      )?.focus();
    });
  }, [shownView]);
  // "Sign in again" opens on the sign-in itself.
  const [startedWith] = useState(startWith && admin ? startWith : null);
  useEffect(() => {
    if (startedWith) void begin(startedWith);
  }, [startedWith, begin]);
  const toMethods = async () => {
    // A sign-in under way is left only once the gateway confirms its cancel: otherwise it stays
    // on screen, saying the cancel is not known.
    if (signIn && isSignInActive(signIn)) {
      const answer = await bridge
        .invoke({ type: "cancelSignIn" })
        .catch(() => ({ cancelled: false }));
      if (!answer.cancelled) return;
    }
    await bridge.send({ type: "dismissSignIn" }).catch(() => {});
    // Back to the provider's methods when the sign-in was chosen from them.
    setWhere(
      where.view === "flow" && where.tile
        ? { view: "provider", tile: where.tile }
        : { view: "methods" },
    );
  };
  // A key's sign-in that ended without a key saved starts again where a key is typed; a tile that
  // takes a key opens there. Only the sign-in the key form replaces is let go, by its id.
  const toKey = async (provider: string, replaces: string | null = null) => {
    if (replaces !== null)
      await bridge.send({ type: "dismissSignIn", signInId: replaces }).catch(() => {});
    if (accounts.keyProviders.some((each) => each.provider === provider)) setKeyProvider(provider);
    setKeyError(null);
    setKeyOpen(true);
    setKeyAgain((n) => n + 1);
    setWhere({ view: "methods" });
  };
  // A key typed for one provider is never sent as another's: the field empties whenever the
  // provider changes, by the tile, the provider list or a sign-in started again.
  useEffect(() => {
    if (keyRef.current) keyRef.current.value = "";
  }, [keyProvider]);
  // The key's fields, brought into view as the disclosure opens (a phone shows little at once).
  useEffect(() => {
    if (keyOpen) requestAnimationFrame(() => keyRef.current?.scrollIntoView({ block: "nearest" }));
  }, [keyOpen]);
  useEffect(() => {
    if (keyAgain > 0) requestAnimationFrame(() => keyRef.current?.focus());
  }, [keyAgain]);

  // --- Choosing how -------------------------------------------------------------
  // Offered for a bot only: the gateway's activation switches that bot.
  const claudeCode = admin && forBot !== null ? claudeCodeOn(accounts.found, connection) : null;
  const tiles = providerTiles(
    accounts.methods,
    accounts.accounts,
    accounts.keyProviders,
    claudeCode !== null,
  );
  const switchToClaudeCode = async (shownOn: number | null) => {
    // One switch at a time: coming back while it runs shows it, and sends nothing more.
    if (codeSwitch === "working" || forBot === null) return;
    setCodeSwitch("working");
    setCodeUndo("idle");
    let ended: ClaudeCodeSwitch;
    try {
      ended = await bridge.invoke({
        type: "switchToClaudeCode",
        botId: forBot,
        stamp: await screenStamp(bridge, openedOn),
        connectedAt: shownOn,
      });
    } catch (error) {
      const said = error instanceof Error ? error.message : String(error);
      // Stopped after the activation went: whether it switched the bot isn't known.
      ended = {
        switched: said === CONNECTION_CHANGED_AFTER_SEND ? null : false,
        problem: said,
        modelChange: null,
      };
    }
    if (!mounted.current) return;
    setCodeSwitch(ended);
    if (ended.switched) announce("Switched to Claude Code");
  };
  // A provider by name: Clawtrate's name for one it knows, the gateway's own (`providerLabel`) for
  // one it doesn't, never a method's label.
  const shownName = (provider: string) =>
    (KNOWN_PROVIDERS.some((each) => each.providers.includes(provider))
      ? null
      : accounts.methods.find((each) => each.provider === provider)?.providerLabel) ??
    providerName(provider);

  if (waitingForGateway) {
    return {
      title: "Connect an account",
      backLabel: "Close",
      body: (
        <Wait>
          {onRetryGateway
            ? "Your gateway hasn’t reconnected. Try again to finish setup."
            : "Waiting for your gateway to reconnect. Clawtrate will check your account when it returns."}
        </Wait>
      ),
      foot: onRetryGateway ? (
        <button type="button" className="button" onClick={onRetryGateway}>
          Try again
        </button>
      ) : null,
      onBack: onLeave,
    };
  }

  // --- The person's Claude plan, from its tile: the card the offer around the picker has ---
  if (where.view === "claude-plan")
    return {
      title: CLAUDE_PLAN_WORDS.tileName,
      backLabel: CLAUDE_PLAN_WORDS.backToProviders,
      top: true,
      body: <ClaudePlanCard />,
      foot: null,
      onBack: () => {
        setLeftTile(CLAUDE_PLAN_TILE);
        setWhere({ view: "methods" });
      },
    };

  // --- A provider's methods -------------------------------------------------------
  if (where.view === "provider") {
    const tile = tiles.find((each) => each.key === where.tile);
    // A plan's tile: its listed ways first, every other behind "Show more", as on the first
    // screen. Any other tile shows all its ways.
    const ways = tile?.methods ?? [];
    const plans = ways.filter((each) => each.method.billing === "plan");
    const planWays = tile?.plan && plans.length > 0 ? plans : ways;
    const hiddenWays =
      ways.length - planWays.length + (tile?.keyProvider && planWays !== ways ? 1 : 0);
    const showWays = hiddenWays === 0 || moreWays === where.tile;
    const listedWays = showWays
      ? [...planWays, ...ways.filter((each) => !planWays.includes(each))]
      : planWays;
    const firstHiddenWay = planWays.length;
    const back = () => {
      setLeftTile(where.tile);
      setWhere({ view: "methods" });
    };
    return {
      title: tile?.name ?? "Connect an account",
      backLabel: "Back to providers",
      body: (
        <>
          <p className="b-lead">Choose how to sign in.</p>
          <ul className="b-choices" aria-label={`Ways to sign in to ${tile?.name ?? ""}`}>
            {where.tile === "claude" && claudeCode && (
              <li>
                <button
                  type="button"
                  className="b-choice"
                  data-method="claude-code"
                  onClick={() => setWhere({ view: "claude-code", shownOn: connection.connectedAt })}
                >
                  <span className="b-choice-text">
                    <span className="b-choice-title">Use Claude Code's sign-in</span>
                    <span className="b-choice-sub">Found on {foundPlace(connection)}</span>
                  </span>
                  <ChevronIcon />
                </button>
              </li>
            )}
            {listedWays.map(({ method: m, name }, index) => (
              <li key={m.id}>
                <button
                  ref={index === firstHiddenWay ? firstMoreWayRef : undefined}
                  type="button"
                  className="b-choice"
                  data-method={m.id}
                  aria-disabled={!admin || undefined}
                  onClick={() => admin && void start(m.id, where.tile)}
                >
                  <span className="b-choice-text">
                    <span className="b-choice-title">{name}</span>
                    <span className="b-choice-sub">
                      {m.flow === "token" && !admin
                        ? "Your Claude plan · needs full control"
                        : flowWords(m.flow)}
                    </span>
                  </span>
                  <ChevronIcon />
                </button>
              </li>
            ))}
            {tile?.keyProvider && showWays && (
              <li>
                <button
                  ref={listedWays.length === firstHiddenWay ? firstMoreWayRef : undefined}
                  type="button"
                  className="b-choice"
                  data-method="api-key"
                  onClick={() => {
                    const provider = tile.keyProvider!;
                    setWhere({ view: "methods" });
                    void toKey(provider);
                  }}
                >
                  <span className="b-choice-text">
                    <span className="b-choice-title">API key</span>
                    <span className="b-choice-sub">Billed per token</span>
                  </span>
                  <ChevronIcon />
                </button>
              </li>
            )}
          </ul>
          {!showWays && (
            <button
              type="button"
              className="b-more"
              onClick={() => {
                setMoreWays(where.tile);
                // The button goes once pressed: focus moves to the first way it showed.
                requestAnimationFrame(() => firstMoreWayRef.current?.focus());
              }}
            >
              Show more
              <ChevronIcon />
            </button>
          )}
        </>
      ),
      foot: admin ? null : (
        <AdminBar
          connection={connection}
          info={info}
          need="Connecting an account needs admin access. The gateway lets only admin connections start a sign-in."
        />
      ),
      onBack: back,
    };
  }

  if (where.view === "methods") {
    // The tiles of a plan the person already pays for, the rest behind "Show more"; all of them
    // when there is no plan's tile, or the tile last left is among the rest, so that it can take
    // focus again.
    const { first, rest: hidden } = planFirst(tiles);
    const showAll = moreTiles || first.length === 0 || hidden.some((tile) => tile.key === leftTile);
    const shown = showAll ? [...first, ...hidden] : first;
    const claudeAt = shown[0]?.key === "openai" ? 1 : 0;
    // A tile with a Claude plan's way opens its ways without admin access too: the plan's way then
    // says it needs full control, beside the request for it (#932).
    const hasPlan = (tile: ProviderTile) => tile.methods.some((m) => m.method.flow === "token");
    const choose = (tile: ProviderTile) => {
      if (!admin && !hasPlan(tile)) return;
      setLeftTile(tile.key);
      if (!admin) return setWhere({ view: "provider", tile: tile.key });
      const code = tile.key === "claude" && claudeCode !== null;
      const only =
        tile.methods.length === 1 && !tile.keyProvider && !code ? tile.methods[0]! : null;
      // A tile that takes only a key (it says so) opens the key's fields with its provider chosen.
      if (tile.keyProvider && tile.methods.length === 0 && !code) void toKey(tile.keyProvider);
      else if (only) void start(only.method.id);
      else setWhere({ view: "provider", tile: tile.key });
    };
    const tileButton = (tile: ProviderTile, index: number) => {
      const line = tileLine(tile);
      const notes = line === null ? [] : [line];
      return (
        <li key={tile.key}>
          <button
            ref={index === first.length ? firstMoreRef : undefined}
            type="button"
            className="b-tile"
            data-tile={tile.key}
            data-b-focus={tile.key === leftTile ? "" : undefined}
            aria-disabled={(!admin && !hasPlan(tile)) || undefined}
            onClick={() => choose(tile)}
          >
            <ProviderLogo logo={tile.logo} name={tile.name} />
            <span className="b-tile-text">
              <span className="b-tile-name">{tile.name}</span>
              {notes.length > 0 && (
                // A long note wraps between its parts, after a dot, never inside one.
                <span className="b-tile-note">
                  {notes.map((note, at) => (
                    <Fragment key={note}>
                      {at > 0 && "\u00a0· "}
                      <span>{note}</span>
                    </Fragment>
                  ))}
                </span>
              )}
            </span>
          </button>
        </li>
      );
    };
    // What the gateway's finder found, first: each goes on the way its account connects.
    const found = admin ? foundChoices(accounts, connection) : [];
    const kp = accounts.keyProviders.find((each) => each.provider === keyProvider);
    const saveKey = async () => {
      const key = keyRef.current?.value ?? "";
      if (!key.trim()) {
        setKeyError("Enter a key.");
        return;
      }
      // The field is cleared at once: the key is in this one request, and nowhere after it.
      if (keyRef.current) keyRef.current.value = "";
      const known = accounts.accounts.filter((a) => a.provider === keyProvider).map((a) => a.id);
      setKeyError(null);
      setSaving(true);
      try {
        if (kp?.method) setWhere({ view: "flow", method: kp.method });
        // A key that goes through a sign-in carries the id too, as a started sign-in does.
        const signInId = kp?.method && onBegin ? requestId() : null;
        if (signInId) onBegin?.(signInId);
        const { profileId } = await bridge.invoke({
          type: "saveApiKey",
          provider: keyProvider,
          key,
          botId: forBot,
          stamp: await screenStamp(bridge, openedOn),
          ...(signInId === null ? {} : { signInId }),
        });
        if (!kp?.method) {
          // Saved only when the read after it shows the account; otherwise it says so.
          if (profileId) {
            announce("Key saved");
            setWhere({ view: "label", account: profileId, byKey: true });
          } else setWhere({ view: "key-check", provider: keyProvider, known });
        }
      } catch (error) {
        setKeyError(error instanceof Error ? error.message : String(error));
        setWhere({ view: "methods" });
      } finally {
        setSaving(false);
      }
    };
    const body = (
      <>
        {!accounts.mainShared && !skipLabel && (
          <Note testId="kept-note">
            <p>
              This gateway keeps this sign-in for {targetName} only. Other bots
              {from === "create" ? ", and a bot you are creating," : ""} won't be able to use it.
            </p>
            {from === "create" && (
              <p>
                To give {draftName || "the new bot"} an account of its own, create it with "Let the
                gateway choose", then connect from its settings.
              </p>
            )}
          </Note>
        )}
        <FoundRows
          choices={found}
          connection={connection}
          onChoose={(path) => ("key" in path ? void toKey(path.key) : choose(path.tile))}
        />
        {/* The grid, with Claude's tile where the offer around the picker has one: drawn when
            either is there (#1657). */}
        <WithPlanTile>
          {(planTile) => (
            <>
              {found.length > 0 && (tiles.length > 0 || planTile) && (
                <h4 className="b-group">Choose a provider</h4>
              )}
              {(tiles.length > 0 || planTile) && (
                <ul className="b-tiles" aria-label="Providers">
                  {/* The person's Claude plan, where the offer around the picker has a tile
                      for it: second after OpenAI, else first (#1657). */}
                  {shown.slice(0, claudeAt).map(tileButton)}
                  <ClaudePlanTile
                    key={CLAUDE_PLAN_TILE}
                    focus={leftTile === CLAUDE_PLAN_TILE}
                    onOpen={() => {
                      setLeftTile(CLAUDE_PLAN_TILE);
                      setWhere({ view: "claude-plan" });
                    }}
                  />
                  {shown.slice(claudeAt).map((tile, index) => tileButton(tile, index + claudeAt))}
                </ul>
              )}
              {!showAll && hidden.length > 0 && (
                <button
                  type="button"
                  className="b-more"
                  onClick={() => {
                    setMoreTiles(true);
                    // The button goes once pressed: focus moves to the first tile it showed.
                    requestAnimationFrame(() => firstMoreRef.current?.focus());
                  }}
                >
                  Show more
                  <ChevronIcon />
                </button>
              )}
              {tiles.length === 0 && found.length === 0 && !planTile && (
                <p className="b-hint">
                  This gateway offers no sign-in Clawtrate can start. Sign in on the gateway's
                  machine.
                </p>
              )}
            </>
          )}
        </WithPlanTile>
        {accounts.keyProviders.length > 0 && (
          <details
            className="b-disclosure"
            open={keyOpen}
            onToggle={(event) => setKeyOpen(event.currentTarget.open)}
          >
            <summary>
              <ChevronIcon />
              Use an API key instead
            </summary>
            <div className="b-disclosure-body">
              <p className="b-hint" style={{ marginTop: 4 }}>
                With an API key, the provider bills each request by the tokens it uses, apart from
                any subscription you have. Most people don't need one.
                {keyProvider === "anthropic" && (
                  <InfoTip id="b-claude-plan-note" about="a Claude plan" />
                )}
              </p>
              {keyProvider === "anthropic" && (
                <InfoCard id="b-claude-plan-note">
                  A Claude plan needs no key when Claude Code is signed in to it on the computer
                  that runs your gateway. A bot's Connect an account then offers Claude Code's
                  sign-in on the Claude tile.
                </InfoCard>
              )}
              <label className="b-field">
                <span>Provider</span>
                <select
                  className="input"
                  value={keyProvider}
                  disabled={!admin}
                  onChange={(event) => {
                    setKeyProvider(event.target.value);
                    setKeyError(null);
                  }}
                >
                  {accounts.keyProviders.map((each) => (
                    <option key={each.provider} value={each.provider}>
                      {providerName(each.provider)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="b-field">
                <span>Key</span>
                <input
                  ref={keyRef}
                  className="input"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="Paste the key"
                  disabled={!admin}
                  aria-invalid={keyError ? true : undefined}
                  aria-describedby={keyError ? "b-key-error" : undefined}
                  data-testid="api-key"
                />
              </label>
              {keyError && (
                <p className="b-field-error" id="b-key-error" role="alert">
                  {keyError}
                </p>
              )}
              {kp?.hasKey && !kp.method && (
                <Note tone="warn">
                  <p>
                    This replaces the {providerName(keyProvider)} key your gateway already has. Bots
                    that use it switch to the new key. To keep both, add the second on the gateway's
                    machine.
                  </p>
                </Note>
              )}
              <p className="b-hint">
                The key goes to your gateway, which keeps it. It is not kept on this device, and
                Clawtrate can't read it back.
              </p>
              <div className="b-actions" style={{ marginTop: 12 }}>
                <button
                  type="button"
                  className="button"
                  data-size="sm"
                  disabled={!admin || saving}
                  onClick={() => void saveKey()}
                >
                  {saving ? "Saving…" : "Save key"}
                </button>
              </div>
            </div>
          </details>
        )}
      </>
    );
    return {
      title: "Connect an account",
      backLabel: "Back to accounts",
      top: true,
      body,
      foot: admin ? null : (
        <AdminBar
          connection={connection}
          info={info}
          need="Connecting an account needs admin access. The gateway lets only admin connections start a sign-in."
        />
      ),
      onBack: onLeave,
    };
  }

  // --- A key not confirmed --------------------------------------------------------
  if (where.view === "key-check") {
    const who = providerName(where.provider);
    const fresh = accounts.accounts
      .filter((a) => a.provider === where.provider && !where.known.includes(a.id))
      .map((a) => a.id);
    const found = accounts.status === "ready" && fresh.length === 1 ? fresh[0]! : null;
    return {
      title: "API key",
      backLabel: "Back to sign-in methods",
      body: (
        <Result tone="warn" mark="clock" title="Key sent, not confirmed">
          {accounts.write?.what === "key" && accounts.write.error
            ? accounts.write.error
            : `The gateway took the key, but Clawtrate hasn't seen its ${who} account yet.`}{" "}
          {found
            ? `The gateway now lists a new ${who} account.`
            : "Check again reads the gateway's accounts."}
        </Result>
      ),
      foot: found ? (
        <button
          type="button"
          className="button"
          data-variant="primary"
          data-size="lg"
          onClick={() => setWhere({ view: "label", account: found, byKey: true })}
        >
          Continue
        </button>
      ) : (
        <button
          type="button"
          className="button"
          data-variant="primary"
          data-size="lg"
          onClick={() => void bridge.send({ type: "refreshAccounts" }).catch(() => {})}
        >
          Check again
        </button>
      ),
      onBack: () => setWhere({ view: "methods" }),
    };
  }

  const modelWords = (ref: string) => {
    const parsed = parseModelRef(ref);
    const named = accounts.models.find(
      (each) => each.provider === parsed?.provider && each.id === parsed?.model,
    )?.name;
    return named ?? parsed?.model ?? ref;
  };

  // --- Claude Code's sign-in on the gateway's computer --------------------------------
  if (where.view === "claude-code") {
    const ended = codeSwitch === "working" ? null : codeSwitch;
    const bot = bots.find((each) => each.id === forBot)?.name ?? "The bot";
    const place = foundPlace(connection);
    const change = ended?.modelChange ?? null;
    const named = (ref: string | null) => (ref ? modelWords(ref) : "the gateway's default model");
    const undo = async (what: { before: string | null; after: string | null }) => {
      if (forBot === null) return;
      setCodeUndo("saving");
      try {
        await bridge.invoke({
          type: "putBackModel",
          botId: forBot,
          before: what.before,
          after: what.after,
          stamp: await screenStamp(bridge, openedOn),
        });
        if (!mounted.current) return;
        setCodeUndo("done");
        announce("Put back");
      } catch (error) {
        if (!mounted.current) return;
        setCodeUndo(
          error instanceof Error && error.message === SWITCH_NOT_KEPT ? "kept-none" : "failed",
        );
      }
    };
    const use = (label: string, size: "sm" | "lg") => (
      <button
        type="button"
        className="button"
        data-variant="primary"
        data-size={size}
        onClick={() => void switchToClaudeCode(where.shownOn)}
      >
        {label}
      </button>
    );
    const done = (
      <button
        type="button"
        className="button"
        data-variant="primary"
        data-size="lg"
        onClick={() => finish(null)}
      >
        Done
      </button>
    );
    const undoable = change !== null && (codeUndo === "idle" || codeUndo === "saving");
    let body: ReactNode;
    if (codeSwitch === null)
      body = (
        <>
          <p className="b-hint">Runs Claude Code on the computer that runs your gateway.</p>
          <Note icon={false} testId="claude-code-offer">
            <p>The gateway found Claude Code on {place}.</p>
            <p className="b-hint">
              It has Claude Code answer a test first, and switches {bot} only if it answers.
            </p>
            <div className="b-actions">{use("Use", "sm")}</div>
          </Note>
        </>
      );
    else if (!ended)
      body = (
        <Wait>
          The gateway is asking Claude Code on {place} to answer a test, which can take a minute.
        </Wait>
      );
    else
      body = (
        <>
          {codeUndo === "done" ? (
            <Result tone="ok" mark="check" title="Put back">
              {bot} uses {named(change!.before)} again.
            </Result>
          ) : ended.switched ? (
            <Result tone="ok" mark="check" title="Switched to Claude Code">
              Claude Code on {place} answered the gateway's test, so {bot} now runs on its sign-in.
            </Result>
          ) : ended.switched === null ? (
            <Result tone="warn" mark="warning" title="Switch not confirmed">
              {change
                ? `The gateway didn't answer, but its settings show ${bot} on ${named(change.after)}.`
                : ended.problem}
            </Result>
          ) : (
            <Result tone="warn" mark="warning" title={`${bot} wasn't switched`}>
              {ended.problem}
            </Result>
          )}
          {change && codeUndo !== "done" && (
            <p
              className="b-hint"
              role="status"
              style={{ textAlign: "center" }}
              data-testid="model-change"
            >
              {codeUndo === "kept-none"
                ? SWITCH_NOT_KEPT
                : codeUndo === "failed"
                  ? "The model wasn't put back: it has changed since, or the gateway didn't take it. Nothing else changed."
                  : `${bot} now uses ${named(change.after)} instead of ${named(change.before)}.`}
            </p>
          )}
        </>
      );
    return {
      title: "Claude Code's sign-in",
      backLabel: "Back to sign-in methods",
      body,
      // An unanswered switch the settings show made is done: Undo, never a second switch.
      foot: !ended ? null : change || ended.switched ? (
        <>
          {undoable && (
            <button
              type="button"
              className="button"
              data-size="lg"
              disabled={codeUndo === "saving"}
              onClick={() => void undo(change)}
            >
              Undo
            </button>
          )}
          {done}
        </>
      ) : (
        use("Try again", "lg")
      ),
      onBack: () => {
        if (codeSwitch !== "working") setCodeSwitch(null);
        setCodeUndo("idle");
        setWhere({ view: "provider", tile: "claude" });
      },
    };
  }

  // --- Naming the account -------------------------------------------------------
  if (where.view === "label" || where.view === "same") {
    if (where.view === "same") {
      const who = providerName(where.provider);
      return {
        title: "Connect an account",
        backLabel: "Back to sign-in methods",
        body: (
          <Result tone="ok" mark="check" title="Signed in">
            No new {who} account appeared: if this was an account you already have, the gateway may
            have refreshed its sign-in.
          </Result>
        ),
        foot: (
          <button
            type="button"
            className="button"
            data-variant="primary"
            data-size="lg"
            onClick={() => finish(null)}
          >
            Done
          </button>
        ),
        onBack: () => void toMethods(),
      };
    }
    const account: GatewayAccount | null =
      accounts.accounts.find((each) => each.id === where.account) ?? null;
    const provider = account?.provider ?? where.account.split(":")[0]!;
    const who = providerName(provider);
    const others = accounts.accounts.filter(
      (each) => each.provider === provider && each.id !== where.account,
    );
    const typed = normalizeLabel(label);
    const problem = typed ? labelProblem(accounts.accounts, where.account, typed) : null;
    const needed = others.length > 0;
    const landing =
      signIn?.result && signIn.result.added.includes(where.account) ? signIn.result : null;
    const landedText = landedLine(landing, account, bots);
    const locks = signIn?.result?.locks ?? [];
    // What the setup sign-in changed on the bot besides the account, with Put back (#932).
    const ownPutBack = putBack?.signInId === signIn?.id ? putBack : null;
    const change = ownPutBack?.change ?? landing?.modelChange ?? null;
    const putStatus = ownPutBack?.status ?? "idle";
    const changedBot = bots.find((bot) => bot.id === signIn?.forBot)?.name ?? "The bot";
    const putModelBack = async (what: { before: string | null; after: string | null }) => {
      if (!signIn) return;
      const signInId = signIn.id;
      setPutBack({ signInId, status: "saving", change: what });
      try {
        await bridge.invoke({
          type: "putBackModel",
          botId: signIn.forBot,
          before: what.before,
          after: what.after,
          stamp: await screenStamp(bridge, openedOn),
        });
        if (!mounted.current || visibleSignIn.current !== signInId) return;
        setPutBack({ signInId, status: "done", change: what });
        announce("Model put back");
      } catch {
        if (mounted.current && visibleSignIn.current === signInId)
          setPutBack({ signInId, status: "failed", change: what });
      }
    };
    const done = async () => {
      if (!typed) {
        finish(where.account);
        return;
      }
      setSaving(true);
      try {
        await bridge.invoke({ type: "setAccountLabel", profileId: where.account, label: typed });
        announce("Label saved");
        // Kept only for this account's label step, now done; a later Connect may keep another.
        if (recall<KeptLabel>(LABEL_KEPT)?.account === where.account) remember(LABEL_KEPT, null);
        if (mounted.current) finish(where.account);
      } catch (error) {
        setLabelError(error instanceof Error ? error.message : String(error));
      } finally {
        setSaving(false);
      }
    };
    const shownError = problem ?? labelError;
    // The one account on the row, by its provider and its label when it has one; never its id:
    // with a second account of the provider, the Label field under the row tells them apart.
    const doneLabel = account ? accountParts(account, accounts).label : null;
    const named = shownName(provider);
    const doneName = doneLabel ? `${named} · ${doneLabel}` : named;
    return {
      title: where.byKey ? "API key" : "Connect an account",
      backLabel: "Back to sign-in methods",
      body: (
        <>
          {where.found ? (
            // Found by a read after a sign-in whose end wasn't confirmed: never said to be connected.
            <Result tone="warn" mark="warning" title={`${who} account found`} focus={false}>
              The gateway lists it, but Clawtrate couldn't confirm the sign-in.
            </Result>
          ) : (
            // Done, the card is one row: the provider's mark, the account, and its state. Focus
            // comes here first.
            <div className="b-connect-card" data-testid="connect-done">
              <div className="b-connect-head" tabIndex={-1} data-b-focus="">
                {/* What happened, said first to a screen reader; the row shows it as its state. */}
                <h3 className="visually-hidden">
                  {where.byKey ? "Key saved" : `Connected to ${doneName}`}
                </h3>
                <ProviderLogo
                  logo={
                    KNOWN_PROVIDERS.find((each) => each.providers.includes(provider))?.logo ?? null
                  }
                  name={who}
                />
                <span className="b-connect-name">
                  <span className="b-connect-title">{doneName}</span>
                  <small>
                    {where.byKey
                      ? "Your gateway keeps the key."
                      : "Your gateway keeps the sign-in."}
                  </small>
                </span>
                <span className="settings-card-state">
                  <span className="settings-card-dot" data-tone="ok" aria-hidden="true" />
                  {where.byKey ? "Key saved" : "Connected"}
                </span>
              </div>
            </div>
          )}
          {landedText && (
            <p
              className="b-hint"
              role="status"
              style={{ textAlign: "center" }}
              data-testid="landed"
            >
              {landedText}
            </p>
          )}
          {change && (
            <p
              className="b-hint"
              role="status"
              style={{ textAlign: "center" }}
              data-testid="model-change"
            >
              {putStatus === "done"
                ? `${changedBot} uses ${change.before ? modelWords(change.before) : "the gateway's default model"} again.`
                : putStatus === "failed"
                  ? "The model wasn't put back: it has changed since, or the gateway didn't take it. Nothing else changed."
                  : `${changedBot} now uses ${change.after ? modelWords(change.after) : "the gateway's default model"}.`}{" "}
              {(putStatus === "idle" || putStatus === "saving") && (
                <button
                  type="button"
                  className="button"
                  data-variant="quiet"
                  data-size="sm"
                  disabled={putStatus === "saving"}
                  onClick={() => void putModelBack(change)}
                >
                  Put back {change.before ? modelWords(change.before) : "the default model"}
                </button>
              )}
            </p>
          )}
          <label className="b-field">
            <span>Label</span>
            <input
              className="input"
              maxLength={32}
              value={label}
              placeholder={needed ? "For example, Home or Studio" : "For example, Personal"}
              aria-describedby="b-label-help"
              aria-invalid={shownError ? true : undefined}
              data-b-focus={where.found ? "" : undefined}
              onChange={(event) => {
                setLabel(event.target.value);
                setLabelError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !(needed && !typed) && !problem) void done();
              }}
            />
          </label>
          {/* The error covers the hint in its place, so the dialog keeps its height as you type. */}
          <div className="b-field-note">
            <p
              className="b-hint"
              id={shownError ? undefined : "b-label-help"}
              data-covered={shownError ? "" : undefined}
            >
              {needed
                ? `You have another ${who} account, ${accountName(others[0]!, accounts)}. A label tells them apart everywhere.`
                : "Shown wherever this account is, so you can tell accounts apart."}
            </p>
            {shownError && (
              <p className="b-field-error" id="b-label-help" role="alert">
                {shownError}
              </p>
            )}
          </div>
          {locks.map((lock) => {
            const name = bots.find((bot) => bot.id === lock.botId)?.name ?? lock.botId;
            const locked = accounts.accounts.find((each) => each.id === lock.account);
            const lockedName = locked ? accountName(locked, accounts) : lock.account;
            // Each from the read after the sign-in: what it showed, or that it could not show it.
            return lock.outcome === "kept" ? (
              <Note key={lock.botId} icon={<LockIcon />} testId="lock-kept">
                <p>
                  Clawtrate checked {name}'s lock after this sign-in. It still allows only{" "}
                  {lockedName}.
                </p>
              </Note>
            ) : lock.outcome === "unchecked" ? (
              <Note key={lock.botId} tone="warn" testId="lock-unchecked">
                <p>
                  Clawtrate couldn't check {name}'s lock after this sign-in, so it can't say whether
                  the sign-in changed it. {name}'s Account page checks it again.
                </p>
              </Note>
            ) : lock.outcome === "widened" ? (
              <Note key={lock.botId} tone="warn" testId="lock-widened">
                <p>
                  This sign-in added the new account to {name}'s lock: the gateway's order for{" "}
                  {name} now names more than {lockedName}. Lock {name} again in its settings.
                </p>
              </Note>
            ) : (
              <Note key={lock.botId} tone="warn" testId="lock-changed">
                <p>
                  {name}'s order no longer names only {lockedName}, so {name} is not locked to it.
                  Lock {name} again in its settings.
                </p>
              </Note>
            );
          })}
        </>
      ),
      foot: (
        <button
          type="button"
          className="button"
          data-variant="primary"
          data-size="lg"
          disabled={(needed && !typed) || Boolean(problem) || saving}
          onClick={() => void done()}
        >
          {saving ? "Saving…" : "Done"}
        </button>
      ),
      onBack: () => void toMethods(),
    };
  }

  // --- A sign-in ------------------------------------------------------------------
  const chosen = method(where.method);
  const current: SignInState | null = signIn && signIn.method === where.method ? signIn : null;
  const who = providerName(current?.provider ?? chosen?.provider ?? "");
  const plan = (current?.flow ?? chosen?.flow) === "token";
  // The card's top says the way, so the title names the provider alone (`shownName`).
  const flowProvider = current?.provider ?? chosen?.provider ?? "";
  const providerTitle = flowProvider ? shownName(flowProvider) : "";
  const title = plan
    ? "Connect your Claude plan"
    : providerTitle
      ? `Sign in to ${providerTitle}`
      : "Connect an account";
  const cancelButton = current && isSignInActive(current) && (
    <button
      type="button"
      className="button"
      data-variant="quiet"
      disabled={current.saving || current.cancelling}
      onClick={() => void bridge.send({ type: "cancelSignIn" }).catch(() => {})}
    >
      {current.saving ? "Saving…" : "Cancel"}
    </button>
  );
  const again = (word: string, primary = true) => (
    <button
      type="button"
      className="button"
      data-variant={primary ? "primary" : undefined}
      data-size="lg"
      onClick={() =>
        void (current && (current.byKey || current.flow === "key")
          ? toKey(current.provider, current.id)
          : start(where.method, where.tile))
      }
    >
      {word}
    </button>
  );
  // More than one new account and the gateway didn't name one: the person says which is theirs.
  const chooser = (sign: SignInState) => (
    <ul className="b-choices" data-testid="several" aria-label="New accounts">
      {sign.result!.added.map((id) => {
        const listed = accounts.accounts.find((each) => each.id === id);
        const name = listed ? accountName(listed, accounts) : id;
        return (
          <li key={id}>
            <button
              type="button"
              className="b-choice"
              data-choose={id}
              aria-label={`${name}: this is the account I signed in to`}
              onClick={() =>
                void bridge
                  .invoke({ type: "chooseSignInAccount", profileId: id })
                  .catch((error: unknown) =>
                    announce(error instanceof Error ? error.message : String(error)),
                  )
              }
            >
              <span className="b-choice-text">
                <span className="b-choice-title">
                  {listed ? <AccountTitle account={listed} accounts={accounts} /> : id}
                </span>
                <span className="b-choice-sub">This is the account I signed in to</span>
              </span>
              <ChevronIcon />
            </button>
          </li>
        );
      })}
    </ul>
  );
  const another = (
    <button type="button" className="button" data-variant="quiet" onClick={() => void toMethods()}>
      Choose another way
    </button>
  );
  const hostOf = (url: string) => {
    try {
      return new URL(url).host;
    } catch {
      return url;
    }
  };
  const reread = (sign: SignInState) => {
    const res = sign.result;
    if (!res) return <Wait>Checking the gateway's accounts…</Wait>;
    // The bot's model, when the read after an unsure end has it: said in the same line.
    const model = res.model
      ? ` ${bots.find((bot) => bot.id === sign.forBot)?.name ?? "The bot"}'s model is ${modelWords(res.model)}.`
      : "";
    if (res.readFailed)
      return (
        <p className="b-hint" style={{ textAlign: "center" }}>
          Clawtrate couldn't read the gateway's accounts after the sign-in.{model}
        </p>
      );
    const added = res.added[0];
    if (added)
      return (
        <Note tone="warn" testId="reread">
          <p>
            The gateway now has a {who} account it didn't have before,{" "}
            <span className="mono">{added}</span>. It may not be ready to use.{model}
          </p>
          <div className="b-actions">
            <button
              type="button"
              className="button"
              data-size="sm"
              onClick={() =>
                setWhere({ view: "label", account: added, byKey: sign.byKey, found: true })
              }
            >
              Name it
            </button>
            <button
              type="button"
              className="button"
              data-size="sm"
              data-variant="quiet"
              data-tone="danger"
              onClick={() => setConfirmDrop(added)}
            >
              Disconnect it…
            </button>
          </div>
        </Note>
      );
    return (
      <p className="b-hint" style={{ textAlign: "center" }} data-testid="reread">
        Clawtrate checked the gateway's accounts: no new {who} account.{model}
      </p>
    );
  };

  // The connect card (the product desk's "Connecting, in one card"): the provider's mark and name
  // with the way it signs in, its steps in order, and a key as one quiet row at its foot.
  const flowTile =
    tiles.find((each) => each.key === where.tile) ??
    tiles.find((each) => each.methods.some((way) => way.method.id === where.method));
  const keyFor = flowTile?.keyProvider ?? null;
  // The bot whose small creature waits with the card: the one being connected for.
  const waitBot = bots.find((bot) => bot.id === targetBot) ?? null;
  // A key instead: a start not yet sent is never sent, one already sent is waited for, and the
  // sign-in under way ends first, as Back ends it. Nothing goes on behind the key form.
  const keyInstead = async (provider: string) => {
    await starts.leave();
    const live = bridge.getState().accounts.signIn;
    if (live && isSignInActive(live)) {
      const answer = await bridge
        .invoke({ type: "cancelSignIn" })
        .catch(() => ({ cancelled: false }));
      if (!answer.cancelled) return;
    }
    await toKey(provider, live?.id ?? null);
  };
  const card = (content: ReactNode) => (
    <div className="b-connect-card" data-testid="connect-card">
      <div className="b-connect-head">
        <ProviderLogo logo={flowTile?.logo ?? null} name={who} />
        <span className="b-connect-name">
          <span className="b-connect-title">{providerTitle}</span>
          {chosen && <small>{flowWords(chosen.flow)}</small>}
        </span>
      </div>
      <div className="b-connect-body">{content}</div>
      {keyFor && (
        <div className="b-connect-key">
          <span>Have a key instead?</span>
          <button type="button" className="link-button" onClick={() => void keyInstead(keyFor)}>
            Use an API key
          </button>
        </div>
      )}
    </div>
  );
  // Step one: the provider's page in the browser, its link to copy for another device, and Cancel.
  // Once it has been opened it says so, and the cursor goes to the code's field.
  // Without an address from the gateway, the step still says to open the page; only its button,
  // the copied link and the host need the address.
  const browserStep = (sign: SignInState, url: string | null, showHost = false) => {
    const done = opened === sign.id;
    return (
      <li data-done={done || undefined}>
        <p>{done ? `Opened ${who}'s sign-in page` : `Open ${who}'s sign-in page`}</p>
        {url && (
          <div className="b-connect-actions">
            <a
              className="button"
              data-variant="primary"
              href={url}
              target="_blank"
              rel="noreferrer noopener"
              data-testid="open-page"
              onClick={(event) => {
                toBrowser.current = { signInId: sign.id, control: event.currentTarget };
                setOpened(sign.id);
                requestAnimationFrame(() => pasteRef.current?.focus());
              }}
            >
              Open browser
            </a>
            <button
              type="button"
              className="icon-button copy"
              data-variant="quiet"
              aria-label="Copy the sign-in link"
              title="Copy the link, to open it on another device"
              onClick={(event) => {
                toBrowser.current = { signInId: sign.id, control: event.currentTarget };
                void copyText(url).then((done) => {
                  if (done === "copied") announce("Link copied");
                });
              }}
            >
              <CopyIcon />
            </button>
            <span className="spacer" />
            {cancelButton}
          </div>
        )}
        {url && showHost && <p className="b-hint">{hostOf(url)}</p>}
      </li>
    );
  };

  let body: ReactNode;
  let foot: ReactNode = null;
  if (!admin) {
    body = <p className="b-lead">{chosen ? flowWords(chosen.flow) : ""}.</p>;
    foot = (
      <AdminBar
        connection={connection}
        info={info}
        need="Signing in needs admin access. The gateway lets only admin connections start a sign-in."
      />
    );
  } else if (!current || current.stage === "starting") {
    body = card(<CardWait bot={waitBot}>Asking the gateway to start the sign-in…</CardWait>);
    foot = cancelButton;
  } else if (current.stage === "busy") {
    body = (
      <Result tone="warn" mark="clock" title="The gateway is busy">
        It is already running a sign-in or a setup, and does one at a time. Try again when that one
        finishes.
      </Result>
    );
    foot = (
      <>
        {again("Try again")}
        {another}
      </>
    );
  } else if (current.stage === "waiting" && current.step) {
    const step = current.step;
    const saving = current.saving ? (
      <p className="b-hint">Too late to cancel: the gateway is saving the sign-in.</p>
    ) : null;
    if (current.flow === "host" || !step.code) {
      body = card(
        <>
          <p className="b-lead">
            This sign-in finishes on the gateway's machine: {who} sends your browser back to an
            address there. The gateway says:
          </p>
          {step.message && <p className="b-step b-wrap">{step.message}</p>}
          {step.url && <ol className="b-steps b-card-steps">{browserStep(current, step.url)}</ol>}
          <CardWait bot={waitBot}>
            Waiting for {who} to send your browser back to the gateway…
          </CardWait>
          {saving}
        </>,
      );
    } else {
      body = card(
        <>
          <ol className="b-steps b-card-steps">
            {browserStep(current, step.url ?? null, true)}
            <li>
              <p>Enter this code there and approve</p>
              <CodeBlock code={step.code} />
            </li>
          </ol>
          <CardWait bot={waitBot}>
            Waiting for {who}.
            {step.expiresInMinutes ? ` The code works for ${step.expiresInMinutes} minutes.` : ""}
          </CardWait>
          <p className="b-hint">
            Keep this open until it finishes. Closing Clawtrate or losing the connection to the
            gateway ends the sign-in.
          </p>
          {saving}
        </>,
      );
    }
    foot = step.url ? null : cancelButton;
  } else if (current.stage === "entering" && current.step) {
    const step = current.step;
    const entering = current;
    // An answer goes to the gateway once: a paste or a press while one is out sends nothing
    // more, and for a code step, no code already sent for this sign-in goes again, by paste,
    // Enter or Continue. It leaves the field as it is sent. Refused before it went (too long,
    // say), it was never sent: the field is free again and says why.
    const codeStep = entering.flow !== "token" && entering.step?.sensitive === true;
    const submit = async (value = pasteRef.current?.value ?? "") => {
      if (!value.trim() || sentFrom === entering) return;
      let digest: string | null = null;
      if (codeStep) {
        digest = answerDigest(value);
        const sent =
          sentAnswers.current?.signInId === entering.id
            ? sentAnswers.current
            : (sentAnswers.current = { signInId: entering.id, digests: new Set<string>() });
        if (sent.digests.has(digest)) {
          setCodeError("That code was sent already.");
          return;
        }
        sent.digests.add(digest);
      }
      setCodeError(null);
      if (pasteRef.current) pasteRef.current.value = "";
      setSentFrom(entering);
      try {
        await bridge.send({ type: "answerSignIn", value, ...(plan ? { setupToken: true } : {}) });
      } catch (error) {
        // Still the step it was sent from: the answer never left, so it may go again.
        if (bridge.getState().accounts.signIn !== entering) return;
        if (digest !== null) sentAnswers.current?.digests.delete(digest);
        setSentFrom(null);
        setCodeError(error instanceof Error ? error.message : String(error));
      }
    };
    if (current.flow === "token") {
      body = (
        <>
          <ol className="b-steps">
            <li>
              <p>
                In a terminal on a computer where Claude Code is signed in, run{" "}
                <code>claude setup-token</code>. Paste what it prints here.
              </p>
              <label className="b-field">
                <span>Setup token</span>
                <input
                  ref={pasteRef}
                  className="input"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="Paste the token"
                  data-b-focus=""
                  data-testid="paste"
                  aria-invalid={current.error ? true : undefined}
                  aria-describedby={current.error ? "b-token-error" : undefined}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") void submit();
                  }}
                />
              </label>
              {current.error && (
                <p className="b-field-error" id="b-token-error" role="alert">
                  That isn't a setup token. Paste the whole line it printed.
                </p>
              )}
            </li>
          </ol>
          <p className="b-hint">
            It goes to this gateway, to connect your Claude plan. Clawtrate doesn't keep it.
          </p>
        </>
      );
    } else if (step.sensitive) {
      const pending = sentFrom === current;
      body = card(
        <>
          <ol className="b-steps b-card-steps">
            {browserStep(current, step.url ?? null)}
            <li>
              <p id="b-code-label">Code from the {who} page</p>
              <p className="b-hint">
                The page then shows a code, or your browser lands on an address that does not open.
                Copy the code, or that whole address, and paste it here.
              </p>
              <input
                ref={pasteRef}
                className="input"
                type="password"
                autoComplete="off"
                spellCheck={false}
                placeholder="Paste the code"
                aria-labelledby="b-code-label"
                aria-invalid={codeError ? true : undefined}
                aria-describedby={codeError ? "b-code-error" : undefined}
                disabled={pending}
                data-b-focus=""
                data-testid="paste"
                onPaste={(event) => {
                  // A paste that is recognisably a whole answer goes at once (`isPastedAnswer`);
                  // anything else stays as text, for Enter or Continue.
                  const text = event.clipboardData.getData("text");
                  if (!isPastedAnswer(text)) return;
                  event.preventDefault();
                  void submit(text.trim());
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void submit();
                }}
              />
              {codeError && (
                <p className="b-field-error" id="b-code-error" role="alert">
                  {codeError}
                </p>
              )}
            </li>
          </ol>
          {pending && <CardWait bot={waitBot}>Finishing the sign-in with {who}…</CardWait>}
          <p className="b-hint">
            It goes straight to your gateway, which finishes the sign-in. Clawtrate does not keep
            it.
          </p>
        </>,
      );
    } else {
      body = card(
        <>
          {/* The company address's own words are the card's grey line now. */}
          {current.flow !== "domain" && (
            <p className="b-lead">
              {step.message ?? "The gateway asks for this before the sign-in goes on."}
            </p>
          )}
          <label className="b-field">
            <span>{step.title ?? "GitHub Enterprise address"}</span>
            <input
              ref={pasteRef}
              className="input"
              placeholder={step.placeholder ?? ""}
              data-b-focus=""
              data-testid="paste"
              onKeyDown={(event) => {
                if (event.key === "Enter") void submit();
              }}
            />
          </label>
        </>,
      );
    }
    foot =
      current.flow === "token" ? (
        <>
          <button
            type="button"
            className="button"
            data-variant="primary"
            data-size="lg"
            onClick={() => void submit()}
          >
            Continue
          </button>
          {cancelButton}
        </>
      ) : (
        <>
          {/* A typed code goes by its own press; the browser step's white button is the page's. */}
          <button
            type="button"
            className="button"
            data-variant={step.sensitive && step.url ? undefined : "primary"}
            data-size="lg"
            disabled={sentFrom === current}
            onClick={() => void submit()}
          >
            Continue
          </button>
          {!(step.sensitive && step.url) && cancelButton}
        </>
      );
  } else if (current.stage === "checking" || (current.stage === "connected" && !current.result)) {
    body = card(<CardWait bot={waitBot}>Finishing the sign-in with {who}…</CardWait>);
    foot = cancelButton;
  } else if (current.stage === "failed" && current.unsure) {
    // The gateway may have connected the account: neither a failure nor a success is said (#848).
    body = (
      <>
        <Result tone="warn" mark="warning" title="Couldn't confirm the connection">
          Clawtrate couldn't read how the sign-in ended, so it can't tell whether the {who} account
          connected. Check again to read the gateway's accounts now.
        </Result>
        {reread(current)}
      </>
    );
    foot = (
      <>
        <button
          type="button"
          className="button"
          data-variant="primary"
          data-size="lg"
          onClick={() => void bridge.send({ type: "recheckSignIn" }).catch(() => {})}
        >
          Check again
        </button>
        {again("Try again", false)}
        {another}
      </>
    );
  } else if (current.stage === "failed") {
    body = (
      <>
        <Result tone="danger" mark="warning" title="Couldn't connect">
          {current.error ??
            (plan
              ? "Clawtrate couldn't confirm that your Claude plan connected."
              : `${who} refused the sign-in.`)}
        </Result>
        {reread(current)}
      </>
    );
    foot = (
      <>
        {again("Try again")}
        {another}
      </>
    );
  } else if (current.stage === "expired") {
    body = (
      <>
        <Result tone="warn" mark="clock" title="The sign-in expired">
          It wasn't finished in time. Start again for a new code.
        </Result>
        {reread(current)}
      </>
    );
    foot = (
      <>
        {again("Start again")}
        {another}
      </>
    );
  } else if (current.stage === "cancelled") {
    body = (
      <>
        <Result tone="" mark="x" title="Sign-in cancelled" />
        {reread(current)}
      </>
    );
    foot = (
      <>
        {again("Start again", false)}
        {another}
      </>
    );
  } else if (current.stage === "ended") {
    body = (
      <>
        <Result tone="warn" mark="warning" title="The sign-in ended">
          {current.error ??
            (plan
              ? "The connection dropped before Clawtrate got the gateway's final answer."
              : "The connection to the gateway dropped, and a sign-in ends with its connection.")}
        </Result>
        {reread(current)}
      </>
    );
    foot = (
      <>
        {again("Start again")}
        {another}
      </>
    );
  } else if (current.stage === "unverified") {
    body = (
      <Result tone="warn" mark="clock" title="Signed in, not confirmed">
        The sign-in finished, but Clawtrate couldn't read the gateway's accounts afterwards, so it
        can't say whether {who} has a new account or where it is.
      </Result>
    );
    foot = (
      <>
        <button
          type="button"
          className="button"
          data-variant="primary"
          data-size="lg"
          onClick={() => void bridge.send({ type: "recheckSignIn" }).catch(() => {})}
        >
          Check again
        </button>
        {another}
      </>
    );
  } else if (current.stage === "several") {
    body = (
      <>
        <Result tone="ok" mark="check" title={`Signed in to ${who}`} focus={false}>
          {current.result!.added.length} new {who} accounts appeared while this sign-in ran, and the
          gateway didn't say which is this one. Choose the account you signed in to: the label and
          the choice in New bot go to it.
        </Result>
        {chooser(current)}
      </>
    );
    foot = another;
  } else if (current.stage === "unconfirmed") {
    const several = (current.result?.added.length ?? 0) > 1;
    const added = several ? undefined : current.result?.added[0];
    body = (
      <>
        <Result tone="warn" mark="clock" title="Saved, not confirmed">
          {current.error}
        </Result>
        {several && chooser(current)}
      </>
    );
    foot = (
      <button
        type="button"
        className="button"
        data-variant="primary"
        data-size="lg"
        disabled={!current.result || several}
        onClick={() =>
          // Another screen's account, as on its connected ending: first setup doesn't choose it.
          added
            ? setWhere({
                view: "label",
                account: added,
                byKey: current.byKey,
                ...(owns(current) ? {} : { foreign: true }),
              })
            : finish(null)
        }
      >
        Continue
      </button>
    );
  } else {
    body = <Wait>Finishing the sign-in with {who}…</Wait>;
  }

  if (current?.cancelUnknown && isSignInActive(current)) {
    body = (
      <>
        <Note tone="warn" testId="cancel-unknown">
          <p>
            Clawtrate couldn't tell whether the gateway cancelled the sign-in
            {current.error ? ` (${current.error})` : ""}. It is reading the gateway's accounts
            again. Cancel again, or wait for the sign-in to end.
          </p>
        </Note>
        {body}
      </>
    );
  }

  if (dropError && !confirmDrop)
    body = (
      <>
        {body}
        <p className="b-field-error" role="alert" data-testid="drop-error">
          {dropError}
        </p>
      </>
    );
  if (confirmDrop) {
    body = (
      <>
        {body}
        <Note tone="danger">
          <p>
            Disconnect <span className="mono">{confirmDrop}</span>? Your gateway removes the
            sign-in.
          </p>
          <div className="b-actions">
            <button
              type="button"
              className="button"
              data-size="sm"
              data-variant="quiet"
              onClick={() => setConfirmDrop(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="button"
              data-size="sm"
              data-tone="danger"
              onClick={() => {
                const id = confirmDrop;
                setConfirmDrop(null);
                setDropError(null);
                void screenStamp(bridge, openedOn)
                  .then((stamp) => bridge.send({ type: "disconnectAccount", profileId: id, stamp }))
                  .catch((error: unknown) =>
                    setDropError(error instanceof Error ? error.message : String(error)),
                  );
              }}
            >
              Disconnect
            </button>
          </div>
        </Note>
      </>
    );
  }

  // A plan a team or organisation may pay past its allowance for, by the app's list: its own
  // sign-in screen says so, in one grey line (the product desk's rule 8).
  const team = chosen ? signInTeamBilled(chosen.provider, chosen.id) : false;
  return {
    title,
    backLabel: "Back to sign-in methods",
    // Under what the screen asks, before the person goes on: left-aligned under the card, centred
    // under the plan's own lead.
    body: (
      <>
        {body}
        {team && (
          <p
            className="b-hint b-team"
            data-in-card={plan ? undefined : ""}
            data-testid="team-billed"
          >
            {TEAM_BILLED}
          </p>
        )}
      </>
    ),
    foot,
    onBack: () => void toMethods(),
  };
}

/**
 * The card's waiting line: the bot's small creature at work, and words a light crosses, as in a
 * running turn. Without a bot, the waiting dot. Reduced motion holds both still.
 */
function CardWait({ bot, children }: { bot: Bot | null; children: ReactNode }) {
  return (
    <p className="b-wait b-connect-wait" role="status">
      {bot ? (
        <Presence bot={bot} state="working" hidden />
      ) : (
        <span className="status-dot" data-status="connecting" />
      )}
      <span className="b-connect-phrase">{children}</span>
    </p>
  );
}

/**
 * Starts in turn: `track` gives a start its turn and keeps it as the one under way; `leave` ends
 * the turn of any start not yet sent, so it sends nothing more, and waits for one already sent.
 */
function useStartTurns() {
  const turn = useRef(0);
  const running = useRef<Promise<void> | null>(null);
  const track = useCallback((run: (turn: number) => Promise<void>) => {
    const started = run(++turn.current);
    running.current = started;
    return started;
  }, []);
  const isTurn = useCallback((each: number) => each === turn.current, []);
  const leave = useCallback(async () => {
    turn.current += 1;
    await running.current;
  }, []);
  return { track, isTurn, leave };
}

/** The grey line on the sign-in screen of a plan a team or organisation may pay past its allowance for. */
export const TEAM_BILLED =
  "If your plan belongs to a team or organisation, usage past its allowance may be billed to them.";

/** The connect component, drawn by its caller's frame (`children`). */
export function Connect({
  children,
  ...options
}: Parameters<typeof useConnect>[0] & { children: (view: ConnectView) => ReactNode }) {
  return <>{children(useConnect(options))}</>;
}
