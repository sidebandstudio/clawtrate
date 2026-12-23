// The cards in a task's transcript: approvals, questions and the Messaged
// cards. The transcript mounts them through CardScope, CardSlot and
// TrailingCards; the shell supplies OpenTaskContext.
export { CardThoughtContext, OpenTaskContext, useStepHandover } from "./context.tsx";
export {
  CardFor,
  CardScope,
  CardSlot,
  PlacedCardsContext,
  refKey,
  useScopeCards,
  focusPending,
  TrailingCards,
} from "./TranscriptCards.tsx";
export { NO_WAITS, openWaits, ServiceWaitsContext, useServiceWaits } from "./service-waits.ts";
export {
  codingCalls,
  coversQuestion,
  oldestPending,
  pendingCards,
  type CardRef,
} from "./placement.ts";
