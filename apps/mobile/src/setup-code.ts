import {
  openSetupCode,
  SETUP_PAIRING_APPEARED,
  parseSetupCode,
  type ClawtrateClient,
  type SetupCodeAttempt,
  type SetupCodeClaim,
  type SetupCodeOutcome,
  type WebSocketFactory,
} from "@clawtrate/core";
import { uprightFold, type WindowShape } from "./presentation/panes.ts";

// The phone's UI contract for shared setup-code validation and redemption.
export type SetupCodeSource = "scan" | "paste";

export type SetupCodeProblem =
  | Exclude<SetupCodeOutcome["kind"], "waiting" | "paired" | "cancelled">
  | "unavailable"
  | "switch-waiting"
  | "gateway-limit";

export type SetupCodeReview = {
  url: string;
  expiresAtMs: number;
  discard?: () => void;
  redeem(): Promise<SetupCodeProblem | "paired" | void>;
};

type Inspection = { review: SetupCodeReview } | { problem: SetupCodeProblem };
export type SetupCodes = {
  inspect(value: string): Inspection;
  /** End only the temporary setup connection. Keep previously saved gateways and drafts. */
  cancel(): Promise<void>;
};

/** Keep parser failures independent of the input. */
export function inspectSetupCode(codes: SetupCodes | undefined, value: string): Inspection {
  let result: Inspection = { problem: codes ? "invalid" : "unavailable" };
  if (codes && value.trim()) {
    try {
      result = codes.inspect(value.trim());
    } catch {
      // A parser error can include its input. Show only the fixed copy for invalid codes.
    }
  }
  return result;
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
    case SETUP_PAIRING_APPEARED:
      return "pairing-appeared";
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

/**
 * A credential claim belongs to this run and ends at the code's expiry. An attempt that ended
 * with the code still good for this device (`release`) lets the same code go again to the address
 * it was sent to, compared as the code spells it, and to no other.
 */
export function setupCodeClaims(now = Date.now): {
  claim: SetupCodeClaim;
  release: (digest: string) => void;
} {
  const claims = new Map<
    string,
    {
      expiry: number;
      url: string | null;
      released: boolean;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  return {
    claim: async (digest, expiry, url) => {
      const time = now();
      for (const [key, claim] of claims) {
        if (claim.expiry > time) continue;
        clearTimeout(claim.timer);
        claims.delete(key);
      }
      if (expiry <= time) return false;
      const held = claims.get(digest);
      if (held) {
        if (!held.released || url === null || url !== held.url) return false;
        held.released = false;
        return true;
      }
      if (claims.size >= 128) return false;
      const expire = () => {
        if (claims.get(digest) !== claim) return;
        const remaining = expiry - now();
        if (remaining <= 0) claims.delete(digest);
        else claim.timer = setTimeout(expire, remaining);
      };
      const claim = { expiry, url, released: false, timer: setTimeout(expire, expiry - time) };
      claims.set(digest, claim);
      return true;
    },
    release: (digest) => {
      const held = claims.get(digest);
      if (held) held.released = true;
    },
  };
}

/** The app's one in-progress pairing. The code is owned and consumed by core. */
export function createSetupCodes(
  client: ClawtrateClient,
  createSocket: WebSocketFactory,
  onPaired: () => void,
  prepare?: () => SetupCodeProblem | void,
): SetupCodes {
  let active: SetupCodeAttempt | null = null;
  let pending = false;
  const claims = setupCodeClaims();
  return {
    inspect(value) {
      const parsed = parseSetupCode(value);
      if (parsed.kind !== "ready") return { problem: parsed.kind };
      const { code } = parsed;
      const url = code.urls[0]!;
      return {
        review: {
          url,
          expiresAtMs: code.expiresAtMs,
          discard: () => code.discard(),
          redeem: async () => {
            if (pending) {
              code.discard();
              return "code-refused";
            }
            const problem = prepare?.();
            if (problem) {
              code.discard();
              return problem;
            }
            const previous = active;
            let reserved = false;
            let paired = false;
            const attempt = openSetupCode(client, code, {
              createSocket,
              url,
              claim: async (digest, expiry, claimed) =>
                (reserved = await claims.claim(digest, expiry, claimed)),
              release: claims.release,
            });
            active = attempt;
            pending = true;
            try {
              const outcome = await attempt.result;
              if (active !== attempt || outcome.kind === "cancelled") return;
              if (outcome.kind === "paired") {
                paired = true;
                onPaired();
                return "paired";
              }
              return outcome.kind;
            } finally {
              if (active === attempt) {
                pending = false;
                active = paired ? null : reserved ? attempt : previous;
              }
            }
          },
        },
      };
    },
    async cancel() {
      const attempt = active;
      await attempt?.cancel();
      if (active === attempt) {
        active = null;
        pending = false;
      }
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
