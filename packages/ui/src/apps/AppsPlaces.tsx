import type { ClawtrateState } from "@clawtrate/core";
import { useState, type ComponentProps } from "react";
import { RestingBridge } from "../bridge.tsx";
import { PanelBoundary } from "../PanelBoundary.tsx";
import { AppsView } from "./AppsView.tsx";

type Place = {
  key: string;
  engine: string | null;
  state: ClawtrateState;
};

/** The library on this computer, and only the unfinished forms on the others. */
export function AppsPlaces({
  engine,
  active,
  over,
  ...props
}: ComponentProps<typeof AppsView> & {
  engine: string | null;
  active: boolean;
  over: boolean;
}) {
  const { state, nav, covered, onClose } = props;
  const { botHomeId, botHomes, connection } = state;
  // A fresh pairing can have the very same home and engine ids.
  const key = JSON.stringify([botHomeId, engine, connection.pairingId ?? ""]);
  const [edited, setEdited] = useState<Place[]>([]);
  // Until the welcome, engine can still name the computer we just left. This
  // Mac's own engine has no pairing id, but a paired place needs its id back.
  const current = botHomes?.find((home) => home.id === botHomeId);
  const gone = current?.ended || current?.replaced || (botHomeId && botHomes && !current);
  const held = edited.find((place) => place.state.botHomeId === botHomeId);
  const confirmed =
    connection.status === "connected" &&
    connection.gatewayId !== null &&
    (!held?.state.connection.pairingId || !!connection.pairingId);
  const kept = edited.filter((place) => {
    const id = place.state.botHomeId;
    if (id === botHomeId) return !gone && (!confirmed || (active && place.key === key));
    const home = botHomes?.find((each) => each.id === id);
    const known = home?.gatewayId ?? home?.engineId;
    return home && !home.ended && !home.replaced && (!known || known === place.engine);
  });
  if (kept.length !== edited.length) setEdited(kept);

  const live = active && !gone && (!held || confirmed) ? { key, engine, state } : null;
  function report(place: Place, holds: boolean) {
    setEdited((all) => {
      const old = all.find((item) => item.key === place.key);
      if (!holds) return old ? all.filter((item) => item !== old) : all;
      if (place !== live) return all;
      // Refresh the snapshot only from the computer that owns this form.
      const away: ClawtrateState = {
        ...state,
        connection: { ...connection, status: "disconnected" },
      };
      return [...all.filter((item) => item !== old), { ...place, state: away }];
    });
  }

  const places = kept.filter((place) => place.key !== live?.key);
  if (live) places.push(live);
  // React moves a keyed node when its order changes. That would reload its iframe.
  return places
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map((place) => {
      const here = active && place.state.botHomeId === botHomeId;
      const visit = here ? nav : null;
      const hidden = !visit || covered;
      return (
        <div key={place.key} className="a-place" hidden={hidden} inert={hidden || over}>
          <PanelBoundary
            onFailed={(failed) => {
              if (failed) report(place, false);
            }}
            shows={visit?.app ?? (visit ? "" : "closed")}
            back={{ label: "Close Apps", onClick: onClose }}
          >
            <RestingBridge state={place === live ? null : place.state}>
              <AppsView
                {...props}
                under={over}
                state={place.state}
                nav={visit}
                resting={!here}
                interactive={place === live && props.interactive}
                onEdited={(holds) => report(place, holds)}
              />
            </RestingBridge>
          </PanelBoundary>
        </div>
      );
    });
}
