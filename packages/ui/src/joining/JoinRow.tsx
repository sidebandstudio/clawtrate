// A device that waits to be let in, as a row at the top of "Needs you": it opens the question again.
import type { JoinRequest } from "@clawtrate/core";
import { LET_IN_WORDS as W } from "../join-words.ts";
import { useNow } from "../usage/parts.tsx";
import { minutesLeft } from "./opens.ts";

export function JoinRow({
  request,
  onAsk,
}: {
  request: JoinRequest;
  onAsk: (request: JoinRequest) => void;
}) {
  const left = W.left(minutesLeft(request.expiresAt, useNow()));
  return (
    <li>
      <button
        type="button"
        className="rail-need"
        data-testid="rail-join"
        aria-haspopup="dialog"
        aria-label={`${W.title} “${request.name}”, ${left}.`}
        onClick={() => onAsk(request)}
      >
        <span className="rail-need-decision" aria-hidden="true">
          {W.title}
        </span>
        <span className="rail-need-from" data-left aria-hidden="true">
          <bdi>{request.name}</bdi>
          <span>· {left}</span>
        </span>
      </button>
    </li>
  );
}
