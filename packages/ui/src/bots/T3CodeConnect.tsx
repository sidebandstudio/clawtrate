// T3 Code, a page of Settings › Gateway drawn as one card (docs/design/bots.md section 16): its
// mark, its name, one line, its state and one action; the address field inside it. One press connects it. Connect
// saves T3 Code's address on the gateway, switches its server on at the gateway while the person
// approves in their browser, and switches it off again at the first of: the sign-in
// proved, Cancel, the bound (`T3_WINDOW_MS`). The engine runs that window (`t3-sign-in.ts`); this
// part shows its state (`ClawtrateState.t3Code`), which is what the gateway holds now. The gateway
// runs the sign-in and keeps the token; Clawtrate itself never connects to T3 Code. Every press is
// bound to the gateway and connection the part was read on.

import {
  CONNECTION_CHANGED,
  initialT3Code,
  t3Address,
  type ConnectionState,
  type GatewayStamp,
  type HostInfo,
  type T3Outcome,
} from "@clawtrate/core";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { useNow } from "../StatusLine.tsx";
import { sameShown, screenStamp, shownStamp, type ShownStamp } from "../stamp.ts";
import {
  T3_CARD_WAITING,
  T3_DESKTOP_ADDRESS_WORDS,
  t3Refusal,
  t3Shown,
  type T3Shown,
} from "./t3-code-words.ts";
import { AdminBar } from "./parts.tsx";
import { CardWait, ConnectCard } from "./connect-card.tsx";
import { CopyFace, useCopied } from "../copied.tsx";
import { ChevronIcon, CopyIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { AgentMark } from "../cards/parts.tsx";
import { daysAgo } from "../format.ts";
import { OpenOpenClawUpdates, useUpdateLinkLine } from "./UpdateOpenClaw.tsx";

/** T3 Code's state in a word or two, at the right end of its row and its card's first row. */
const T3_ROW_WORDS: Record<T3Shown, string> = {
  "not-connected": "Not connected",
  approving: "Waiting for you",
  on: "On",
  connected: "Connected",
  expired: "Sign-in expired",
  "not-completed": "Not finished",
  unreachable: "Didn't start",
  "needs-update": "Needs an update",
  unapplied: "Not applied yet",
  theirs: "Added elsewhere",
};

/** The dot beside the state: connected, something to look at, or nothing on. */
type T3Tone = "ok" | "warn" | "off";
const T3_TONES: Record<T3Shown, T3Tone> = {
  "not-connected": "off",
  approving: "warn",
  on: "ok",
  connected: "ok",
  expired: "warn",
  "not-completed": "warn",
  unreachable: "warn",
  "needs-update": "warn",
  unapplied: "warn",
  theirs: "off",
};

/** What T3 Code is for: the line under its name, true connected or not. */
const T3_FOR = "Lets your bots send work to your T3 Code threads.";
/** A Connect the gateway couldn't start: the card's top line. */
const T3_UNREACHABLE = "The gateway couldn't start the sign-in at this address.";
/** A gateway without the sign-in by link: the card's top line, the state's next step. */
const T3_UPDATE = "Update OpenClaw in Settings, Updates, then connect.";

/** T3 Code's mark: its own logo, as the chat's cards draw it (`AgentMark`). */
export function T3Mark() {
  return (
    <span className="t3-mark">
      <AgentMark />
    </span>
  );
}

/** A state at the right end of a row: a dot and its words, never the colour alone. */
function T3State({ tone, words, testId }: { tone: T3Tone; words: string; testId?: string }) {
  return (
    <span className="settings-card-state" data-testid={testId}>
      <span className="settings-card-dot" data-tone={tone} aria-hidden="true" />
      <span key={words} className="t3-connect-words">
        {words}
      </span>
    </span>
  );
}

/**
 * T3 Code's state for the Gateway's Connected services row, read from the gateway while the
 * Gateway is shown; null while not connected, where the row isn't offered.
 */
export function useT3CodeWord(
  connection: ConnectionState,
  shown: boolean,
): { words: string; tone: T3Tone } | null {
  const bridge = useBridge();
  const { view, readFailed, waiting, ended } = useClawtrateState().t3Code ?? initialT3Code;
  const now = useNow(view?.signedInAt != null);
  const connected = connection.status === "connected";
  useEffect(() => {
    if (shown && connected) bridge.invoke({ type: "readT3Code" }).catch(() => {});
  }, [shown, connected, bridge, connection.gatewayUrl, connection.connectedAt, connection.target]);
  if (!connected) return null;
  if (readFailed) return { words: "Couldn't read", tone: "warn" };
  if (!view) return { words: "Reading…", tone: "off" };
  const at = t3Shown(view, now, waiting, ended);
  return { words: T3_ROW_WORDS[at], tone: T3_TONES[at] };
}

/** The Gateway's Connected services row: T3 Code's mark, name, line and state, opening its card. */
export function T3CodeRow({
  state,
  onOpen,
}: {
  state: { words: string; tone: T3Tone };
  onOpen: () => void;
}) {
  return (
    <div>
      <button
        type="button"
        className="b-open settings-card-row settings-service-row"
        data-page="t3"
        aria-labelledby="t3-row-title t3-row-state"
        aria-describedby="t3-row-line"
        onClick={onOpen}
      >
        <T3Mark />
        <span className="settings-card-text">
          <span className="settings-card-title" id="t3-row-title">
            T3 Code
          </span>
          <small id="t3-row-line">{T3_FOR}</small>
        </span>
        <span className="settings-service-state" id="t3-row-state">
          <T3State tone={state.tone} words={state.words} />
        </span>
        <span className="settings-card-open" aria-hidden="true">
          Open
          <ChevronIcon />
        </span>
      </button>
    </div>
  );
}

/** When the sign-in was proved, as a person says it. */
function signedInWords(at: number, now: number): string {
  const days = daysAgo(at, now);
  return days <= 0
    ? "Signed in today."
    : days === 1
      ? "Signed in yesterday."
      : `Signed in ${days} days ago.`;
}

/** An address's host alone, for the line under the name: the address is on the gateway. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** An address as the field shows it: T3 Code's page, without the `/mcp` the press adds back. */
function pageOf(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.pathname === "/mcp" ? `${parsed.protocol}//${parsed.host}` : url;
  } catch {
    return url;
  }
}

export function T3CodeConnect({
  connection,
  info,
  announce,
}: {
  connection: ConnectionState;
  info: HostInfo;
  announce: (text: string) => void;
}) {
  const bridge = useBridge();
  const openUpdates = useContext(OpenOpenClawUpdates);
  const updateLine = useUpdateLinkLine();
  const state = useClawtrateState();
  const t3 = state.t3Code ?? initialT3Code;
  // The bot whose small creature waits with the card while the person signs in.
  const waitBot = state.bots.find((bot) => bot.isDefault) ?? state.bots[0] ?? null;
  const { view, readFailed, waiting, ended, tried, away, planned, started } = t3;
  // Where the view shown was read: a press goes only to that gateway, on that connection.
  const [readOn, setReadOn] = useState<ShownStamp | null>(null);
  // What the person typed in the field, once they type. The field also shows after a press that
  // couldn't reach T3 Code, holding what was tried; on a gateway not known to be on this computer,
  // after any press that didn't connect; and after Change, holding the address step one shows,
  // which an untouched field leaves as it is.
  const [typed, setTyped] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const address = typed ?? (ended === "unreachable" || away ? tried : null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const card = useRef<HTMLFormElement>(null);
  // The link this attempt's start returned: cleared as the next press starts, and shown only while
  // the engine says a sign-in is under way, which ends with the attempt and with the connection.
  const [kept, setLink] = useState<string | null>(null);
  const link = started ? kept : null;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const connected = connection.status === "connected";
  const admin = connected && connection.canAdmin && !info.readOnly;
  // A sign-in's 30 days are counted on a running clock.
  const now = useNow(view?.signedInAt != null);

  // The page's own read while it is out: a press made before it lands waits for it.
  const reading = useRef<Promise<ShownStamp | null> | null>(null);
  const read = useCallback(() => {
    const stamp = shownStamp(bridge.getState().connection);
    const out: Promise<ShownStamp | null> = bridge.invoke({ type: "readT3Code" }).then(
      () => {
        if (mounted.current) setReadOn(stamp);
        return stamp;
      },
      () => null,
    );
    reading.current = out;
    void out.then(() => {
      if (reading.current === out) reading.current = null;
    });
  }, [bridge]);
  useEffect(() => {
    if (connected) read();
  }, [connected, read, connection.gatewayUrl, connection.connectedAt, connection.target]);

  // The app comes back to the front: an open window asks at once whether its link was used.
  useEffect(() => {
    if (!waiting || !readOn) return;
    const back = () => {
      if (document.visibilityState !== "visible") return;
      void screenStamp(bridge, readOn)
        .then((stamp) => bridge.invoke({ type: "checkT3SignIn", stamp }))
        .catch(() => {});
    };
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [waiting, readOn, bridge]);

  const shown = view ? t3Shown(view, now, waiting, ended) : null;
  const before = useRef(shown);
  useEffect(() => {
    if (before.current !== "connected" && before.current !== null && shown === "connected")
      announce("T3 Code is connected.");
    before.current = shown;
  }, [shown, announce]);
  // Focus: the first thing to press once the card first shows its state; and when a step finishes
  // or a press is answered, the next thing to press, so focus never leaves the card for the page.
  // A control stays focusable while its press is out (`aria-disabled`), so focus has somewhere to
  // stay meanwhile.
  const focusedOnce = useRef(false);
  const focusKey = readFailed ? "read-failed" : shown;
  useEffect(() => {
    if (focusKey === null || busy) return;
    const first = !focusedOnce.current;
    focusedOnce.current = true;
    requestAnimationFrame(() => {
      const at = card.current;
      if (!at) return;
      // After a step, only where the control that had focus went with it. The first time, only
      // where focus is still where Settings put it as the page opened (its heading), or nowhere:
      // never off a control the person reached while the first read was out.
      const active = document.activeElement;
      const away = active !== null && active !== document.body;
      if (away && (!first || active.id !== "b-section-title")) return;
      at.querySelector<HTMLElement>("[data-t3-focus]:not([disabled])")?.focus();
    });
  }, [focusKey, busy]);
  const { copied: linkCopied, copy: copyTheLink } = useCopied();

  if (!connected) return null;

  /** A press: only on the connection the part was read on, and only to that gateway. */
  const pressStamp = async () => {
    setProblem(null);
    // Pressed before the page's own read landed (opened from the Gateway's row): the button
    // shows it working until the read is in, then the press goes on.
    const on = readOn ?? (reading.current ? await reading.current : null);
    const current = shownStamp(bridge.getState().connection);
    if (!on || !sameShown(on, current)) {
      setProblem(CONNECTION_CHANGED);
      read();
      return null;
    }
    return screenStamp(bridge, on);
  };

  /** One press, its refusal said in a person's words; what is shown comes from the engine. */
  const press = async (run: (stamp: GatewayStamp) => Promise<T3Outcome | null>) => {
    if (busy) return;
    setBusy(true);
    try {
      const stamp = await pressStamp();
      if (!stamp) return;
      const outcome = await run(stamp);
      if (outcome?.status === "refused" && mounted.current)
        setProblem(t3Refusal(outcome, T3_DESKTOP_ADDRESS_WORDS));
    } catch (error) {
      if (mounted.current) setProblem(error instanceof Error ? error.message : String(error));
      read();
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  /** Opens the sign-in's link: the one this attempt's start returned. */
  const openLink = (out: { link: string }) => {
    if (mounted.current) setLink(out.link);
    window.open(out.link, "_blank", "noopener,noreferrer");
  };

  const connect = async () => {
    // What step one shows is the engine's choice: an untouched field sends nothing new.
    const chosen = address ?? planned;
    if (!chosen) {
      setTyped("");
      setTimeout(() => field.current?.focus(), 0);
      return;
    }
    const checked = t3Address(chosen);
    if ("problem" in checked) {
      setTyped(chosen);
      setProblem(T3_DESKTOP_ADDRESS_WORDS[checked.problem]);
      field.current?.focus();
      return;
    }
    // What the person typed stays until an attempt opens with it: a failed Connect keeps it.
    setLink(null);
    await press(async (stamp) => {
      const out = await bridge.invoke({
        type: "connectT3Code",
        address: checked.url,
        stamp,
        // Not from the field: the address the engine chose, which it chooses again.
        ...(address === null ? { remembered: true as const } : {}),
      });
      if (out.status === "link") {
        if (mounted.current) {
          setTyped(null);
          setChanging(false);
        }
        openLink(out);
      }
      if (out.status !== "stopped") return null;
      if (out.outcome.status === "refused" && out.outcome.reason === "address") setTyped(chosen);
      return out.outcome;
    });
  };

  // Open browser again while the person signs in: the same link, which the engine hands to a
  // press while its window is open (a tab closed, or the card opened again).
  const reopen = () => {
    if (link) return openLink({ link });
    const at = view?.url ?? planned;
    if (!at) return;
    void press(async (stamp) => {
      const out = await bridge.invoke({
        type: "connectT3Code",
        address: at,
        stamp,
        remembered: true,
      });
      if (out.status === "link") openLink(out);
      return out.status === "stopped" ? out.outcome : null;
    });
  };

  const switchOff = () => press((stamp) => bridge.invoke({ type: "endT3SignIn", stamp }));
  const disconnect = () =>
    press(async (stamp) => {
      const out = await bridge.invoke({ type: "disconnectT3Code", stamp });
      if (out.status === "done") announce("T3 Code is disconnected.");
      return out;
    });

  const noReceipts = view?.entry === "none" && !view.receipts;
  const canConnect =
    !readFailed &&
    (shown === "not-connected" ||
      shown === "expired" ||
      shown === "not-completed" ||
      shown === "unreachable");
  const ours = view?.entry === "ours";
  const actions = !readFailed;
  const signing = actions && shown === "approving";
  // Found, and the approval asked for, only once this attempt's sign-in has started.
  const found = signing && started !== null;

  const words = readFailed ? "Couldn't read" : shown ? T3_ROW_WORDS[shown] : "Reading…";
  const tone: T3Tone = readFailed ? "warn" : shown ? T3_TONES[shown] : "off";
  // The card's one grey line: what T3 Code is for, unless the state has more to say than its
  // words: the address it is on at, the failure, the update.
  const line =
    actions && view?.entry === "theirs" && view.url ? (
      <small className="t3-line" data-testid="t3-url" title={view.url}>
        {view.url}
      </small>
    ) : actions && (shown === "connected" || shown === "on") && ours && view.url ? (
      <small className="t3-line">{hostOf(view.url)}</small>
    ) : actions && shown === "on" ? null : actions && shown === "unreachable" ? (
      <small className="t3-line">{T3_UNREACHABLE}</small>
    ) : actions && shown === "needs-update" ? (
      <small className="t3-line">{T3_UPDATE}</small>
    ) : (
      <small className="t3-line">{T3_FOR}</small>
    );
  const fieldShown = canConnect && (changing || address !== null || planned === null);
  const change = () => {
    setChanging(true);
    setTimeout(() => field.current?.focus(), 0);
  };
  // Under the field, one line: what went wrong.
  const under = problem ? (
    <p className="t3-field-line" id="t3-address-error" role="alert">
      <span className="settings-card-dot" data-tone="warn" aria-hidden="true" />
      {problem}
    </p>
  ) : null;
  // The field: what the person typed, else what it was opened with, as T3 Code's page (the press
  // goes to `/mcp` on a page, `t3McpAddress`).
  const opened = address ?? (changing ? planned : null);
  const addressField = (
    <input
      ref={field}
      id="t3-address"
      className="input mono"
      placeholder={away ? "https://t3.example.net" : undefined}
      value={typed ?? (opened ? pageOf(opened) : "")}
      spellCheck={false}
      autoComplete="off"
      disabled={!admin || noReceipts}
      readOnly={busy}
      aria-invalid={problem !== null}
      aria-describedby={problem ? "t3-address-error" : "t3-address-line"}
      onChange={(event) => setTyped(event.target.value)}
    />
  );
  // Step one: where T3 Code is, found once the gateway has started a sign-in there.
  const whereStep = fieldShown ? (
    <li>
      <label className="b-step-title" htmlFor="t3-address">
        T3 Code&apos;s address
      </label>
      <p className="b-hint" id="t3-address-line">
        As the gateway&apos;s computer reaches it.
      </p>
      {addressField}
      {under}
    </li>
  ) : (
    <li data-done={found || undefined}>
      <div className="b-step-head">
        <p data-testid="t3-where">
          {/* Found: the address this attempt sent, as the engine recorded it. */}
          {found && started !== null ? "Found T3 Code at " : "T3 Code at "}
          {found && started !== null
            ? hostOf(started)
            : planned
              ? hostOf(planned)
              : view?.url
                ? hostOf(view.url)
                : ""}
        </p>
        {canConnect && (
          <button
            type="button"
            className="button"
            disabled={!admin || noReceipts}
            aria-disabled={busy || undefined}
            onClick={() => !busy && change()}
          >
            Change
          </button>
        )}
      </div>
      {under}
    </li>
  );
  // Where T3 Code's page may ask for a code: T3 Code's own setting (its public docs).
  const codeLine = (
    <p className="b-step-line">
      If T3 Code asks for a pairing code, it is in T3 Code&apos;s Settings, Sharing &amp; access.
    </p>
  );
  // The link this attempt's start returned, to copy for another device; no link, no copy.
  const copyLink = found && link && (
    <button
      type="button"
      className="icon-button copy"
      data-variant="quiet"
      aria-label="Copy the sign-in link"
      title="Copy the link, to open it on another device"
      onClick={() =>
        void copyTheLink(link).then((done) => {
          if (done === "copied") announce("Link copied");
        })
      }
    >
      <CopyFace copied={linkCopied}>
        <CopyIcon />
      </CopyFace>
    </button>
  );
  // Each action is its own button, never one button that changes what it does under a press:
  // a Cancel held down while the sign-in completes must not become Disconnect on its release.
  // Open browser is the same button from the press to the approval, so focus stays on it.
  const steps =
    canConnect || signing ? (
      <>
        <ol className="b-steps b-card-steps">
          {whereStep}
          <li>
            <p data-testid="t3-step-two">
              {found ? "Choose Full access in T3 Code, then approve" : "Sign in with your browser"}
            </p>
            {signing && codeLine}
            <div className="b-connect-actions">
              <button
                key="open"
                type={signing ? "button" : "submit"}
                className="button"
                data-variant="primary"
                data-t3-focus=""
                disabled={!admin || noReceipts}
                aria-disabled={busy || undefined}
                onClick={signing ? reopen : undefined}
              >
                {busy && !signing
                  ? "Connecting…"
                  : signing || shown === "not-connected" || shown === "unreachable"
                    ? "Open browser"
                    : "Connect again"}
              </button>
              {copyLink}
              {signing && admin && (
                <>
                  <span className="spacer" />
                  <button
                    key="cancel"
                    type="button"
                    className="button"
                    data-t3-focus=""
                    aria-disabled={busy || undefined}
                    onClick={() => void switchOff()}
                  >
                    Cancel
                  </button>
                </>
              )}
            </div>
          </li>
        </ol>
        {signing && <CardWait bot={waitBot}>{T3_CARD_WAITING}</CardWait>}
      </>
    ) : null;
  // The card's foot, for a state with no steps: its one line and its one action.
  const footLine =
    actions && noReceipts ? (
      <span className="settings-note" data-testid="t3-no-receipts">
        This connection keeps no preferences on the gateway, so Clawtrate can&apos;t connect T3 Code
        from here.
      </span>
    ) : actions && shown === "connected" && view?.signedInAt != null ? (
      <span className="settings-note">{signedInWords(view.signedInAt, now)}</span>
    ) : null;
  const action = readFailed ? (
    <button key="try-again" type="button" className="button" data-t3-focus="" onClick={read}>
      Try again
    </button>
  ) : actions && shown === "needs-update" && openUpdates && updateLine !== null ? (
    <button
      key="update"
      type="button"
      className="button"
      data-testid="t3-update"
      onClick={openUpdates}
    >
      Update OpenClaw
    </button>
  ) : actions && shown === "on" && ours && admin ? (
    <button
      key="turn-off"
      type="button"
      className="button"
      data-t3-focus=""
      aria-disabled={busy || undefined}
      onClick={() => void switchOff()}
    >
      Turn off
    </button>
  ) : actions && shown === "unapplied" ? (
    <button key="read-again" type="button" className="button" onClick={read}>
      Read again
    </button>
  ) : actions && shown === "connected" && admin ? (
    <button
      key="disconnect"
      type="button"
      className="button"
      data-t3-focus=""
      aria-disabled={busy || undefined}
      onClick={() => void disconnect()}
    >
      {busy ? "Disconnecting…" : "Disconnect"}
    </button>
  ) : null;

  return (
    <section className="t3-connect" aria-labelledby="b-section-title" data-testid="t3-connect">
      <form
        className="t3-card"
        ref={card}
        onSubmit={(event) => {
          event.preventDefault();
          if (canConnect) void connect();
        }}
      >
        <ConnectCard
          mark={<T3Mark />}
          title={
            <>
              T3 Code
              <InfoTip id="t3-keeps-note" about="T3 Code" />
            </>
          }
          line={
            <>
              {line}
              <InfoCard id="t3-keeps-note">
                Clawtrate keeps no T3 Code sign-in. The gateway does.
              </InfoCard>
            </>
          }
          state={{ tone, words, testId: "t3-state", motion: true }}
          foot={
            (footLine || action) && (
              <>
                {footLine ?? <span />}
                {action}
              </>
            )
          }
        >
          {/* A state with no steps and nothing gone wrong has no body: the card is its top row. */}
          {steps ?? under}
        </ConnectCard>
      </form>
      {!admin && view?.entry !== "theirs" && (
        <AdminBar
          connection={connection}
          info={info}
          need={
            ours ? "Changing T3 Code needs admin access." : "Connecting T3 Code needs admin access."
          }
        />
      )}
    </section>
  );
}
