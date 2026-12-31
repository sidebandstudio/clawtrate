import {
  gatewayStamp,
  STARTER_BOTS,
  type ClawtrateState,
  type StarterBotId,
} from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { Creature } from "../Avatar.tsx";
import { useBridge } from "../bridge.tsx";
import { pictureFor } from "./AvatarPicker.tsx";
import { Confirm } from "./Dialog.tsx";
import { connectionKey, readMade } from "./first-request-window.ts";
import {
  forgetStarters,
  missingStarters,
  starterLeft,
  starterUse,
  stillOffered,
  type StarterOffer,
} from "./starter-recovery.ts";
import {
  makeStarter,
  NOT_CONFIRMED,
  PICTURE_NOT_DRAWN,
  STARTERS_MADE_HEADING,
} from "./starters.tsx";

export function useStarterOffer(state: ClawtrateState, blocked: boolean) {
  const bridge = useBridge();
  const { connection, discovery } = state;
  const on = connection.gatewayId;
  const key =
    !blocked &&
    on &&
    connection.engine &&
    connection.status === "connected" &&
    !connection.saved &&
    connection.canManage &&
    connection.canOperate &&
    discovery.botsRead?.gatewayId === on &&
    state.bots.length
      ? connectionKey(connection)
      : null;
  const [offer, setOffer] = useState<{ key: string; found: StarterOffer } | null>(null);
  useEffect(() => {
    if (!key) return;
    let live = true;
    const stamp = gatewayStamp(bridge.getState().connection);
    void missingStarters(bridge, stamp)
      .then((found) => {
        if (live) setOffer(found ? { key, found } : null);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [bridge, key]);
  return offer && offer.key === key ? { offer: offer.found, close: () => setOffer(null) } : null;
}

export function StarterOfferDialog({ offer, close }: { offer: StarterOffer; close: () => void }) {
  const bridge = useBridge();
  const { plan, stamp } = offer;
  const [missing, setMissing] = useState(offer.missing);
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const here = useRef(true);
  const working = useRef(false);
  const pictures = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const left = STARTER_BOTS.filter((s) => missing.includes(s.id));
  const names = left.map((s) => s.name);
  const one = names.length === 1;
  const dismiss = () => {
    here.current = false;
    forgetStarters(plan);
    close();
  };
  const add = async () => {
    if (working.current || !here.current) return;
    if (!stillOffered(plan)) return dismiss();
    working.current = true;
    setBusy(true);
    setFailure("");
    const failed: StarterBotId[] = [];
    const errors: string[] = [];
    for (const starter of left) {
      if (!here.current) return;
      try {
        const id = await starterLeft(bridge, stamp, plan, starter.id);
        if (id === null) continue;
        if (!id) throw new Error(NOT_CONFIRMED);
        const avatar = await pictureFor(
          { choice: starter.picture, upload: null },
          pictures.current?.querySelector(`[data-starter="${starter.id}"] svg`),
        );
        if (!here.current) return;
        // The first bot could have been removed, or the offer closed, while this was open.
        const first = await readMade(bridge, stamp, plan.id);
        if (!here.current) return;
        if (first.kind === "removed" || first.kind === "refused" || !stillOffered(plan))
          return dismiss();
        if (first.kind !== "made") throw new Error(NOT_CONFIRMED);
        if (!avatar) throw new Error(PICTURE_NOT_DRAWN);
        const row = await makeStarter(bridge, starter, starterUse(plan, stamp), avatar, id);
        if (row.at !== "added") throw new Error(row.at === "failed" ? row.reason : NOT_CONFIRMED);
      } catch (error) {
        failed.push(starter.id);
        errors.push(
          `Couldn’t add ${starter.name}. ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    if (!here.current) return;
    if (!failed.length) return dismiss();
    setMissing(failed);
    setFailure(errors.join(" "));
    working.current = false;
    setBusy(false);
  };
  return (
    <Confirm
      plain
      focusSelf
      title={STARTERS_MADE_HEADING}
      text={
        <>
          <span role="status">
            {busy
              ? "Adding starter bots…"
              : failure ||
                (one
                  ? `${names[0]} wasn't added.`
                  : `${new Intl.ListFormat("en").format(names)} weren't added.`)}
          </span>
          <span hidden ref={pictures}>
            {left.map((s) => (
              <span key={s.id} data-starter={s.id}>
                <Creature choice={s.picture} />
              </span>
            ))}
          </span>
        </>
      }
      action={failure ? "Try again" : one ? `Add ${names[0]}` : "Add them"}
      busy={busy}
      cancel="Close"
      onCancel={dismiss}
      onAction={() => void add()}
    />
  );
}
