// The first run's welcome. For an install that connected to an OpenClaw gateway it says that
// Clawtrate now runs the bots itself, with the way back behind its "i".
import { firstChoice } from "@clawtrate/core";
import { useId } from "react";
import { Creature } from "../Avatar.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { MACHINE_WORDS as W } from "./machine-words.ts";
import { WAY_BACK_VERSION, wayBackLink, wayBackUntil } from "./way-back.ts";

const HERO = firstChoice("clawling", "blue");

export function Welcome({
  title,
  lead,
  answer,
  gateway = false,
}: {
  title: string;
  lead: string;
  /** Once the first bot has a starting agent, it takes the place of the introduction. */
  answer?: string | null;
  /** The install connected to an OpenClaw gateway: the move takes the welcome's place. */
  gateway?: boolean;
}) {
  const infoId = useId();
  // The "i" stays with the line's last word, so the words before them wrap balanced.
  const cut = W.gatewayLead.lastIndexOf(" ") + 1;
  return (
    <div className="fr-hero">
      <Creature choice={HERO} />
      <h2 id="first-run-title" tabIndex={-1}>
        {gateway ? W.gatewayTitle : title}
      </h2>
      {gateway ? (
        <>
          <p className="fr-tipped">
            {W.gatewayLead.slice(0, cut)}
            <span className="fr-keep">
              {W.gatewayLead.slice(cut)}
              <InfoTip id={infoId} about={W.gatewayTitle} />
            </span>
          </p>
          <InfoCard id={infoId}>
            {W.gatewayInfo(WAY_BACK_VERSION, wayBackUntil())}{" "}
            <a className="fr-link" href={wayBackLink()} target="_blank" rel="noreferrer noopener">
              {W.gatewayDownload(WAY_BACK_VERSION)}
            </a>
          </InfoCard>
        </>
      ) : answer ? (
        <p className="fr-answer">{answer}</p>
      ) : (
        <p>{lead}</p>
      )}
    </div>
  );
}
