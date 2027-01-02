// The way to mark this device as the owner's, beside what only the owner may do in Connections.

import { useContext, type ReactNode } from "react";
import type { ChatServiceName } from "@clawtrate/core";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { hereOf, machineName } from "../format.ts";
import { NodesIcon } from "../icons.tsx";
import { OpenSettings } from "../settings-close.ts";
import { SettingsRow } from "../settings/parts.tsx";
import { useMarkOffered } from "../setup/mark-offered.ts";
import { OWN_MARK_FROM_CONNECTIONS, OWN_MARK_WORDS } from "../setup/own-mark-words.ts";
import { onceMarkedLine, servicesNamed } from "./service-words.ts";

/** This device's name and its Mark as yours, while `asked` and it can be marked; else null. */
export function useMarkAsYours(asked: boolean): { here: string; button: ReactNode } | null {
  const bridge = useBridge();
  const { connection } = useClawtrateState();
  const openSettings = useContext(OpenSettings);
  const offered = useMarkOffered(asked, connection);
  if (!offered || openSettings === null) return null;
  const here = hereOf(connection, bridge.info.setup?.platform);
  return {
    here,
    button: (
      <button
        type="button"
        className="button"
        data-size="sm"
        aria-label={OWN_MARK_WORDS.title(here)}
        onClick={() => openSettings("gateway", false, OWN_MARK_FROM_CONNECTIONS)}
      >
        {OWN_MARK_WORDS.makeCode}
      </button>
    ),
  };
}

/** On the list in place of Slack and Discord, on a device that isn't marked as the owner's. */
export function ServicesOnceMarked({ services }: { services: readonly ChatServiceName[] }) {
  const { connection } = useClawtrateState();
  const mark = useMarkAsYours(true);
  return (
    <SettingsRow
      icon={<NodesIcon />}
      tile
      title={servicesNamed(services, "and")}
      line={onceMarkedLine(services, mark?.here ?? null, machineName(connection))}
      testId="services-once-marked"
    >
      {mark?.button}
    </SettingsRow>
  );
}
