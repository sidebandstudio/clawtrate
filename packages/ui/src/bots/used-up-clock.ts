import type { GatewayAccount } from "@clawtrate/core";
import { useEffect, useState } from "react";

/**
 * The time subscriptions' used-up marks are judged at: now, and again the moment the nearest of
 * their resets comes, so each mark ends on its own clock. Nothing is written when one does.
 */
export function useUsedUpClock(
  accounts: readonly GatewayAccount[],
  deadlines: readonly number[] = [],
): number {
  const [now, setNow] = useState(() => Date.now());
  const next = Math.min(
    ...deadlines.filter((at) => at > now),
    ...accounts.flatMap((each) =>
      each.out?.until !== undefined && each.out.until !== null && each.out.until > now
        ? [each.out.until]
        : [],
    ),
  );
  useEffect(() => {
    if (next === Infinity) return;
    // No longer than a timer can hold: a far reset is waited for in steps.
    const timer = setTimeout(() => setNow(Date.now()), Math.min(next - Date.now(), 2 ** 31 - 1));
    return () => clearTimeout(timer);
  }, [next, now]);
  return now;
}
