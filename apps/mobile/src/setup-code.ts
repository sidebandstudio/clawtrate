import {
  openSetupCode,
  parseSetupCode,
  type ClawtrateClient,
  type SetupCodeAttempt,
  type SetupCodeOutcome,
  type WebSocketFactory,
} from "@clawtrate/core";
import { uprightFold, type WindowShape } from "./presentation/panes.ts";

// The phone's UI contract for shared setup-code validation and redemption.
export type SetupCodeSource = "scan" | "paste";

export type SetupCodeProblem =
  Exclude<SetupCodeOutcome["kind"], "waiting" | "paired" | "cancelled"> | "unavailable";

export type SetupCodeReview = {
  url: string;
  expiresAtMs: number;
  alternates?: readonly string[];
  discard?: () => void;
  redeem(): Promise<SetupCodeProblem | void>;
};

type Inspection = { review: SetupCodeReview } | { problem: SetupCodeProblem };
export type SetupCodes = {
  inspect(value: string): Inspection;
  /** End only the temporary setup connection. Keep previously saved gateways and drafts. */
  cancel(): Promise<void>;
};

/** Invalid camera frames are discarded. Paste gets an explanation for the same input. */
export function inspectSetupCode(
  codes: SetupCodes | undefined,
  source: SetupCodeSource,
  value: string,
): Inspection | null {
  let result: Inspection = { problem: codes ? "invalid" : "unavailable" };
  if (codes && value.trim()) {
    try {
      result = codes.inspect(value.trim());
    } catch {
      // A parser error can include its input. Show only the fixed copy for invalid codes.
    }
  }
  return source === "scan" && "problem" in result && result.problem === "invalid" ? null : result;
}

/** Review holds one credential at a time, and Connect consumes it before starting any work. */
export function setupCodeSelection() {
  let held: SetupCodeReview | null = null;
  return {
    get pending() {
      return held !== null;
    },
    choose(review: SetupCodeReview): boolean {
      if (held) return false;
      held = review;
      return true;
    },
    clear() {
      held?.discard?.();
      held = null;
    },
    take(now: number): Inspection | null {
      const review = held;
      held = null;
      if (!review) return null;
      if (review.expiresAtMs <= now) {
        review.discard?.();
        return { problem: "expired" };
      }
      return { review };
    },
  };
}

export function setupCodeConnectionProblem(code: string): SetupCodeProblem {
  switch (code) {
    case "AUTH_BOOTSTRAP_TOKEN_INVALID":
      // This gateway response does not say whether the code expired or was used.
      return "code-refused";
    case "PAIRING_ENDED":
      return "pairing-ended";
    case "UNREACHABLE":
      return "unreachable";
    default:
      return "failed";
  }
}

/** The app's one in-progress pairing. The code is owned and consumed by core. */
export function createSetupCodes(
  client: ClawtrateClient,
  createSocket: WebSocketFactory,
  markInstalled: () => void,
): SetupCodes {
  let active: SetupCodeAttempt | null = null;
  return {
    inspect(value) {
      const parsed = parseSetupCode(value);
      if (parsed.kind !== "ready") return { problem: parsed.kind };
      const { code } = parsed;
      const [url, ...alternates] = code.urls;
      return {
        review: {
          url: url!,
          alternates,
          expiresAtMs: code.expiresAtMs,
          discard: () => code.discard(),
          redeem: async () => {
            const attempt = openSetupCode(client, code, { createSocket });
            active = attempt;
            const outcome = await attempt.result;
            if (active !== attempt || outcome.kind === "cancelled") return;
            if (outcome.kind === "paired") {
              active = null;
              markInstalled();
              return;
            }
            return outcome.kind;
          },
        },
      };
    },
    async cancel() {
      const attempt = active;
      await attempt?.cancel();
      if (active === attempt) active = null;
    },
  };
}

/** Leave the setup form on one display when the Duo reports a fold through its window. */
export function setupWindowInsets(shape: WindowShape | null) {
  if (!shape?.hasHinge || shape.sizeClass !== "regular") return null;
  const upright = uprightFold(shape);
  if (upright) return { paddingRight: shape.width - upright.x };
  const across = shape.regions.find(
    (region) =>
      region.kind === "division" &&
      region.width >= shape.width / 2 &&
      region.width > region.height &&
      region.y > 0 &&
      region.y + region.height < shape.height,
  );
  return across ? { paddingBottom: shape.height - across.y } : null;
}
