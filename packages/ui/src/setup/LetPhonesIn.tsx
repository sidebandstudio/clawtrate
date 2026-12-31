// Let devices in, on this Mac's page in Settings › Computers (#4124): while no phone can reach this
// Mac's background engine, the button that turns on the one way the engine has for them, Tailscale
// or the Wi-Fi. The host turns it on (`backgroundEngineLetIn`); once the engine says a phone can get
// in, the row that makes its code takes this card's place.
import type { BackgroundEngine, BackgroundEngineAnswer, LetInWay } from "@clawtrate/core";
import { useEffect, useId, useRef, useState, type MouseEvent } from "react";
import { BACKGROUND_WORDS, drawnOf } from "../background-engine.ts";
import { FailedNote } from "../BackgroundEngine.tsx";
import { useBridge } from "../bridge.tsx";
import { askedAgain, KEY_WORDS, MakeNewKey, type KeyStop } from "../EngineKey.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import {
  OpenTailscale,
  tailscaleOpener,
  problemLine,
  tailscaleLine,
  WIFI_WORDS,
} from "../ThisMacPhone.tsx";

const W = BACKGROUND_WORDS.phonesIn;
const HERE = "this Mac";

/** Why no phone was let in, and what to do next; null where the state says what is so. */
export function letInFailedWords(way: LetInWay, answer: BackgroundEngineAnswer): string | null {
  if (answer.kind === "done" || answer.kind === "changed") return null;
  if (answer.kind === "busy" || answer.kind === "refused") return answer.message;
  if (answer.kind === "not-let-in") {
    if ("tailscale" in answer) return tailscaleLine(answer.tailscale, HERE);
    if (answer.wifi.kind !== "no-key") return problemLine(answer.wifi, HERE);
    const { why, again }: KeyStop = answer.wifi;
    if (why === "gone") return W.keyGone;
    return again ? `${KEY_WORDS.again} ${W.keyUnreadable}` : W.keyUnreadable;
  }
  return way === "tailscale"
    ? tailscaleLine("refused", HERE)
    : problemLine({ kind: "failed" }, HERE);
}

/** What helps beside Try again: the Wi-Fi in place of Tailscale, or a new key. */
export function letInHelp(
  way: LetInWay,
  answer: BackgroundEngineAnswer,
  /** The engine says its Wi-Fi is off, and not that it is on and doesn't listen. */
  wifiOff: boolean,
): "wifi" | "key" | null {
  if (answer.kind !== "not-let-in" && answer.kind !== "failed") return null;
  if (way === "tailscale") return wifiOff ? "wifi" : null;
  return "wifi" in answer && answer.wifi.kind === "no-key" ? "key" : null;
}

export function LetPhonesIn({
  engine,
  way,
  wifiOff,
  onClickCapture,
}: {
  engine: BackgroundEngine;
  /** What the engine says it would turn on now. */
  way: LetInWay;
  /** Whether the engine says its Wi-Fi is off. */
  wifiOff: boolean;
  onClickCapture: (event: MouseEvent) => void;
}) {
  const bridge = useBridge();
  const info = useId();
  const running = useRef(false);
  const button = useRef<HTMLButtonElement>(null);
  const [askingKey, setAskingKey] = useState(false);
  /**
   * The press under way, or the one that failed. The card stays on its way until the next: an
   * engine that finds Tailscale closed says it has none, and Try again is for once it is open.
   */
  const [press, setPress] = useState<{
    way: LetInWay;
    failed: BackgroundEngineAnswer | null;
  } | null>(null);
  const shown = press?.way ?? way;
  const failed = press?.failed ?? null;
  const words = failed && letInFailedWords(shown, failed);
  const help = failed && letInHelp(shown, failed, wifiOff);
  const busy = press !== null && failed === null;
  const reason =
    shown === "tailscale" && failed?.kind === "not-let-in" && "tailscale" in failed
      ? failed.tailscale
      : undefined;
  const open = tailscaleOpener(reason, bridge);
  useEffect(() => {
    if (!open || typeof window === "undefined") return;
    const { gatewayId: engineId, target, hello } = bridge.getState().connection;
    if (typeof engineId !== "string") return;
    let live = true;
    const current = () => {
      const c = bridge.getState().connection;
      return (
        live &&
        !running.current &&
        c.status === "connected" &&
        c.gatewayId === engineId &&
        c.target === target &&
        c.hello === hello
      );
    };
    const look = () => {
      if (!current()) return;
      void bridge.invoke({ type: "phoneTailscaleLook", engineId }).then(
        (answer) => {
          if (current() && answer.kind === "looked" && answer.available === true) {
            if (
              typeof document !== "undefined" &&
              document.activeElement?.closest('[data-testid="let-phones-in"]')
            )
              button.current?.focus();
            setPress((now) => (now === press ? null : now));
          }
        },
        () => {},
      );
    };
    window.addEventListener("focus", look);
    return () => {
      live = false;
      window.removeEventListener("focus", look);
    };
  }, [bridge, open, press]);
  const letIn = (by: LetInWay) => {
    if (running.current) return;
    running.current = true;
    const before = failed?.kind === "not-let-in" && "wifi" in failed ? failed.wifi : null;
    setPress({ way: by, failed: null });
    const settle = (answer: BackgroundEngineAnswer) => {
      // On: the engine's own word of it, a moment later, puts the code's row here.
      if (answer.kind === "done") return;
      running.current = false;
      const said =
        answer.kind === "not-let-in" && "wifi" in answer
          ? { ...answer, wifi: askedAgain(before, answer.wifi) }
          : answer;
      setPress(letInFailedWords(by, said) === null ? null : { way: by, failed: said });
    };
    bridge
      .invoke({ type: "backgroundEngineLetIn", drawn: drawnOf(engine), way: by })
      .then(settle, () => settle({ kind: "failed" }));
  };
  return (
    <>
      <div
        className="facts settings-card"
        data-testid="let-phones-in"
        onClickCapture={onClickCapture}
      >
        <div className="settings-card-row">
          <span className="settings-card-text">
            <span className="settings-card-title">
              {WIFI_WORDS.phone} <InfoTip id={info} about={WIFI_WORDS.phone} />
            </span>
            <small>{W.line[shown]}</small>
          </span>
          <button
            type="button"
            className="button"
            data-variant="primary"
            ref={button}
            aria-disabled={busy || undefined}
            onClick={() => letIn(shown)}
          >
            {busy ? W.running : press === null ? W.press : WIFI_WORDS.tryAgain}
          </button>
        </div>
        <InfoCard id={info}>{W.info[shown]}</InfoCard>
        <FailedNote failed={words === null ? null : { words }}>
          {open && <OpenTailscale key={reason} open={open} busy={busy} />}
          {help === "wifi" && (
            <button
              type="button"
              className="button"
              data-size="sm"
              onClick={() => {
                // This button goes with the note: the keyboard stays on the one that says it runs.
                button.current?.focus();
                letIn("wifi");
              }}
            >
              {W.useWifi}
            </button>
          )}
          {help === "key" && (
            <button
              type="button"
              className="button"
              data-size="sm"
              onClick={() => setAskingKey(true)}
            >
              {KEY_WORDS.make}
            </button>
          )}
        </FailedNote>
      </div>
      {askingKey && (
        <MakeNewKey
          here={HERE}
          after={button}
          onMade={() => letIn("wifi")}
          onClose={() => setAskingKey(false)}
        />
      )}
    </>
  );
}
