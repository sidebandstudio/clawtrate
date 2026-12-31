// Agent setup from the iPhone, for Get help, Subscriptions and making a bot.
// The engine starts it away, so its page, and a device sign-in's code, come in its
// answer to the screen that asked alone. Where the person chooses how they sign in (a row's
// `signInAccounts`, as Kiro's), the system's action sheet asks first and the choice goes as
// `account`. The engine's record says how the sign-in ended, as first run reads it; past its time,
// on Cancel, or once the screen is left, the engine's sign-in is stopped.
import {
  gatewayStamp,
  randomId,
  sameStamp,
  type ClawtrateState,
  type EngineAgentKind,
  type SignInAccount,
} from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Alert, Linking } from "react-native";
import { ENGINE_AGENT_NAMES } from "../../../packages/ui/src/bots/words.ts";
import { machineName } from "../../../packages/ui/src/format.ts";
import { mayUpdateAgent } from "../../../packages/ui/src/setup/agent-update.ts";
import { agentOf } from "../../../packages/ui/src/help-prompt.ts";
import {
  AGENT_FACTS,
  DEVICE_START,
  FIRST_RUN_WORDS as W,
  SIGN_IN_ACCOUNTS,
  INSTALL_ENDS,
} from "../../../packages/ui/src/setup/first-run-words.ts";
import { refusalWords } from "./presentation/composer.ts";
import { useRuntime } from "./runtime.ts";
import { dismissSheet, showSheet } from "./system-sheet.ts";
import { useTheme } from "./theme/index.ts";

/**
 * An install or sign-in pressed for subscription `key`: its answer awaited, with what it is doing;
 * a sign-in's page and code, held by this screen alone; or how it ended.
 */
export type Doing =
  | {
      key: string;
      step: "busy" | "said";
      words: string | null;
      ref?: string;
      stopped?: string | null;
      /** Cancelled, until the engine has stopped it. */
      stopping?: true;
    }
  | ({ key: string; step: "device"; url: string; code: string; expiresAt: number } & Mark)
  | ({ key: string; step: "paste"; url: string; expiresAt: number; sent: boolean } & Mark);
/** A sign-in's own mark (`id`); from an engine that gives none, whether it was seen running. */
type Mark = { id?: string; running?: boolean; ref?: string };

type SignInState = Pick<ClawtrateState, "engineAgents" | "accounts" | "connection">;

/** Whose sign-in a subscription's is: the agent's own, or a named subscription's. */
export const signInOf = (account: string) => {
  const agent = agentOf(account) as EngineAgentKind;
  return account === `${agent}:${agent}` ? { agent } : { agent, profileId: account };
};

/**
 * Why a sign-in didn't finish, where the engine says no more, as first run says it: what Try again
 * does, or where the agent's command stands. `way`: how the engine started it, which names the
 * button that opens its page; before one started, the device way's.
 */
const didntLine = (state: SignInState, account: string, way?: "device" | "paste") => {
  const { agent, profileId } = signInOf(account);
  if (profileId !== undefined) return W.signInDidntNamedLine;
  const row = state.engineAgents?.find((each) => each.agent === agent);
  const button = way === "paste" ? W.openSignInPage : W.openThePage;
  // An agent this app doesn't know yet has no account to name.
  return row?.signsInBy === undefined && agent in AGENT_FACTS
    ? W.signInDidntPress(button, AGENT_FACTS[agent].account)
    : W.signInDidntLine(ENGINE_AGENT_NAMES[agent] ?? agent);
};

/**
 * The engine's record of a subscription's sign-in: the agent's row, or a named subscription's own
 * marks on its account, as first run reads them.
 */
const signInRecord = (state: SignInState, account: string) => {
  const { agent, profileId } = signInOf(account);
  if (profileId === undefined) return state.engineAgents?.find((each) => each.agent === agent);
  const own = state.accounts.accounts.find((each) => each.id === profileId);
  return own === undefined
    ? undefined
    : {
        signingIn: own.ownSigningIn === true,
        lastSignIn: own.ownLastSignIn ?? null,
        lastSignInId: own.ownLastSignInId,
      };
};

/** The agents that aren't on the computer. */
const missing = ({ engineAgents }: Pick<SignInState, "engineAgents">) =>
  (engineAgents ?? []).filter((each) => each.state === "not-found").map((each) => each.agent);

/** `onFinished`: the engine recorded a sign-in as finished, and the screen looks again. */
export function useAgentSignIn(state: SignInState, onFinished?: () => void) {
  const { client, send, redactExcerpt } = useRuntime();
  const { scheme } = useTheme();
  const [doing, setDoing] = useState<Doing | null>(null);
  const held = useRef(doing);
  held.current = doing;
  /** Set the moment a code goes: a second press sends nothing. */
  const codeSent = useRef(false);
  /** Once the screen is left, what is answered after opens and shows nothing. */
  const left = useRef(false);
  const sheet = useRef({});
  const { connection } = state;
  /**
   * What wasn't there as Check again was pressed, once it was answered: `missedNow` until one of
   * them is found. One still being looked at then isn't counted: a look shows every agent so.
   */
  const [missed, setMissed] = useState<EngineAgentKind[] | null>(null);
  const [opened, setOpened] = useState(() => gatewayStamp(connection));
  if (opened.gatewayId !== connection.gatewayId || opened.target !== connection.target) {
    setOpened(gatewayStamp(connection));
    setDoing(null);
    setMissed(null);
  }
  const current = () => {
    const now = client.store.get().connection;
    return sameStamp(connection, now) && now.status === "connected" && mayUpdateAgent(now);
  };
  const checking = useRef(false);
  /** `pressed`: the person pressed Check again, and hears when it found nothing. */
  const check = (pressed = false) => {
    if (left.current || checking.current || !current()) return;
    if (onFinished) return onFinished();
    checking.current = true;
    const before = missing(client.store.get());
    setMissed(null);
    void send({ type: "refreshAccounts", fresh: true })
      .then(
        () => {
          if (pressed && !left.current) setMissed(before);
        },
        () => {},
      )
      .finally(() => {
        checking.current = false;
      });
  };
  const stop = async (key: string, ref?: string) => {
    if (!sameStamp(connection, client.store.get().connection)) return;
    await send({
      type: "stopAgentSignIn",
      ...signInOf(key),
      away: true,
      ...(ref && { ref }),
    }).catch(() => {});
  };
  const said = (key: string, words: string, stopped?: string | null) => {
    setDoing({ key, step: "said", words, ...(stopped !== undefined && { stopped }) });
    AccessibilityInfo.announceForAccessibilityWithOptions(words, { queue: true });
  };
  const stopHeld = () => {
    const now = held.current;
    if (now?.step === "device" || now?.step === "paste" || now?.ref) stop(now.key, now.ref);
  };
  /** Leaving leaves no sign-in waiting for a code that can't come. */
  const leave = () => {
    if (left.current) return;
    left.current = true;
    dismissSheet(sheet.current);
    stopHeld();
  };
  useEffect(() => {
    left.current = false;
    return leave;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection.gatewayId, connection.target]);
  // Past its time the code is gone: the engine's sign-in is ended too.
  useEffect(() => {
    if (doing === null || !("expiresAt" in doing)) return;
    const timer = setTimeout(() => {
      said(doing.key, W.expired);
      stop(doing.key, doing.ref);
    }, doing.expiresAt - Date.now());
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doing]);
  // The engine's record says how the sign-in ended, as first run reads it: by its own mark; from an
  // engine that gives none, once it was seen running and is no longer. Signed in, the steps go and
  // the screen looks again; otherwise it says why, and Sign in is offered again.
  const record =
    doing !== null && "expiresAt" in doing ? signInRecord(state, doing.key) : undefined;
  useEffect(() => {
    if (doing === null || !("expiresAt" in doing) || record === undefined) return;
    if (doing.id === undefined && !doing.running && record.signingIn)
      return setDoing({ ...doing, running: true });
    const ended =
      doing.id === undefined
        ? doing.running && !record.signingIn
        : record.lastSignInId === doing.id;
    if (!ended) return;
    const end = record.lastSignIn;
    if (end === "finished") {
      setDoing(null);
      return check();
    }
    said(
      doing.key,
      end === "code-refused"
        ? W.codeRefused
        : end === "expired"
          ? W.expired
          : `${W.signInDidnt} ${didntLine(state, doing.key, doing.step)}`,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doing, record?.signingIn, record?.lastSignIn, record?.lastSignInId]);
  const install = (key: string) => {
    if (left.current || !current() || (held.current && held.current.step !== "said")) return;
    const { agent } = signInOf(key);
    const name = ENGINE_AGENT_NAMES[agent] ?? agent;
    const busy: Doing = { key, step: "busy", words: W.installing(name) };
    held.current = busy;
    setDoing(busy);
    void send({ type: "installAgent", agent }).then(
      (end) => {
        if (left.current || held.current !== busy) return;
        if (!current()) return setDoing(null);
        if (end.result !== "failed") {
          setDoing(null);
          return check();
        }
        const title = end.reason === "busy" ? W.beingInstalled(name) : W.didntInstall(name);
        const why = INSTALL_ENDS[end.reason]?.(name, machineName(connection), end.during);
        said(key, why ? `${title} ${why}` : title);
      },
      (failure: unknown) => {
        if (!left.current && held.current === busy) said(key, refusalWords(failure, redactExcerpt));
      },
    );
  };
  const begin = (key: string, account?: SignInAccount) => {
    if (left.current || !current()) return;
    stopHeld();
    const page = state.connection.clientId ? { ref: randomId() } : {};
    const busy: Doing = { key, step: "busy", words: null, ...page };
    held.current = busy;
    setDoing(busy);
    codeSent.current = false;
    const asked = { type: "signInAgent", ...signInOf(key), away: true, ...page } as const;
    void send(account === undefined ? asked : { ...asked, account }).then(
      (answer) => {
        if (left.current || held.current !== busy)
          return !page.ref && answer.result === "started" ? stop(key) : undefined;
        if (!current()) return setDoing(null);
        if (answer.result === "failed")
          return said(key, `${W.signInDidnt} ${answer.line ?? didntLine(state, key)}`);
        if (!("way" in answer)) {
          setDoing(null);
          return check();
        }
        // Only an https page is opened.
        if (!answer.url.startsWith("https://")) {
          stop(key, page.ref);
          return said(key, W.signInDidnt);
        }
        const { url, expiresAt } = answer;
        const mark = { ...page, ...(answer.id === undefined ? {} : { id: answer.id }) };
        if (answer.way === "device")
          return setDoing({ key, step: "device", url, code: answer.code, expiresAt, ...mark });
        setDoing({ key, step: "paste", url, expiresAt, sent: false, ...mark });
        void Linking.openURL(url).catch(() => {});
      },
      (failure: unknown) => {
        if (!left.current && held.current === busy) said(key, refusalWords(failure, redactExcerpt));
      },
    );
  };
  /**
   * Signs in subscription `key`, once the person has said how where the engine asks them to. This
   * screen holds one page or code at a time, on its way or shown, so starting another asks first.
   */
  const start = (key: string) => {
    const going = held.current;
    if (left.current || !current() || (going?.key === key && going.step !== "said")) return;
    const signsIn =
      going !== null && ("expiresAt" in going || (going.words === null && !going.stopping));
    if (!signsIn) return choose(key);
    const { agent } = signInOf(going.key);
    Alert.alert(
      W.stopSigningIn(ENGINE_AGENT_NAMES[agent] ?? agent),
      W.stopSigningInLine,
      [
        { text: W.keepSigningIn, style: "cancel" },
        { text: W.stopAndSignIn, onPress: () => choose(key) },
      ],
      { userInterfaceStyle: scheme },
    );
  };
  const choose = (key: string) => {
    const { agent } = signInOf(key);
    const accounts = state.engineAgents?.find((each) => each.agent === agent)?.signInAccounts;
    if (accounts === undefined) return begin(key);
    const line = DEVICE_START[agent];
    showSheet(
      sheet.current,
      {
        title: W.signInHow(ENGINE_AGENT_NAMES[agent] ?? agent),
        ...(line === undefined ? {} : { message: line }),
        options: [...accounts.map((each) => SIGN_IN_ACCOUNTS[each]), W.cancel],
        cancelButtonIndex: accounts.length,
        userInterfaceStyle: scheme,
      },
      (choice) => {
        const account = accounts[choice];
        if (account !== undefined && !left.current) begin(key, account);
      },
    );
  };
  /** Cancel beside a code: Sign in is offered again once the engine's sign-in is stopped. */
  const cancel = (key: string) => {
    if (left.current || !current() || held.current?.step !== "device") return;
    const ref = held.current.ref;
    const stopping: Doing = { key, step: "busy", words: null, stopping: true };
    held.current = stopping;
    setDoing(stopping);
    void stop(key, ref).then(() => setDoing((now) => (now === stopping ? null : now)));
  };
  /** The code a sign-in by its page gave, once; false where none goes. */
  const sendCode = (paste: Extract<Doing, { step: "paste" }>, code: string) => {
    if (left.current || !current() || held.current !== paste || codeSent.current || code === "")
      return false;
    codeSent.current = true;
    setDoing({ ...paste, sent: true });
    void send({ type: "sendAgentSignInCode", ...signInOf(paste.key), code }).catch(() => {
      if (
        left.current ||
        !sameStamp(connection, client.store.get().connection) ||
        held.current?.step !== "paste" ||
        held.current.ref !== paste.ref
      )
        return;
      // The client retries a referenced stop on reconnect, never the code.
      stop(paste.key, paste.ref);
      said(paste.key, current() ? W.codeRefused : W.signInDidnt, paste.id ?? null);
    });
    return true;
  };
  const busy = doing !== null && doing.step !== "said";
  const missedNow = missed !== null && missed.every((agent) => missing(state).includes(agent));
  return { doing, busy, install, start, cancel, sendCode, leave, current, check, missedNow };
}
