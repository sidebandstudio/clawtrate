// A Node-only proof of the decisions that let one signed-in phone join one computer by scanning
// its code. The TLS session, the account service and the relay are stand-ins given by the test. It
// opens no port, keeps no sign-in and starts no work. No build uses it.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { PIN_PATTERN } from "../src/link.ts";

/** The longest a request lasts, from when the phone made it. */
export const REQUEST_MS = 15 * 60_000;
/** The longest one code lasts, from Show code. It never outlasts its request. */
export const CODE_MS = 5 * 60_000;

const CODE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const UUID_V4 = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const LINK = new RegExp(
  `^clawtrate://enroll\\?target=(${UUID_V4})&code=([A-Z2-7]{20})&pin=([A-Za-z0-9_-]{43})$`,
);

export type EnrollLink = Readonly<{ target: string; code: string; pin: string }>;

/** The one spelling. `target` names a request on one engine and says nothing else about it. */
export const enrollLink = ({ target, code, pin }: EnrollLink): string =>
  `clawtrate://enroll?target=${target}&code=${code}&pin=${pin}`;

/** Null for anything but that exact spelling. It never says which part was wrong. */
export function parseEnrollLink(text: string): EnrollLink | null {
  const [, target, code, pin] = LINK.exec(text) ?? [];
  if (!target || !code || !pin || !PIN_PATTERN.test(pin)) return null;
  return { target, code, pin };
}

/** What the phone asks every computer linked to its account. The key is public. */
export type Ask = Readonly<{ id: string; account: string; key: string; endsAt: number }>;
type Clock = { now(): number; after(ms: number, fire: () => void): () => void };

const digest = (text: string) => createHash("sha256").update(text).digest();

type Pending = Readonly<{ selector: string; account: string; key: string; endsAt: number }> & {
  offer: { hash: Buffer; person: string; until: number } | null;
  /** Used or cancelled. It stays known, so a repeated notice can't bring it back. */
  over: boolean;
};

/**
 * One computer. Every use reads the clock, so nothing here waits for a timer or for the service to
 * say a request is over.
 */
export function engineEnrollment(options: {
  pin: string;
  clock: Clock;
  /** The account linked on this computer and the local owner who linked it. Asked at every use. */
  linked: () => { account: string; person: string } | null;
  conflict: (message: string) => void;
}) {
  const { pin, clock, linked } = options;
  const requests = new Map<string, Pending>();
  /** Requests that were over before this computer heard of them. */
  const early = new Set<string>();
  /** By the device's key. `pending` until the phone settles it on a connection of its own. */
  type Pairing = { person: string; pending: Pending | null };
  const paired = new Map<string, Pairing>();
  // A receipt can only take access away. It never opens a route after a code was used.
  const receipts = new Map<string, { key: string; pairing: Pairing; until: number }>();

  const live = (request: Pending) => !request.over && clock.now() < request.endsAt;
  const isLinked = (account: string, person: string) => {
    const link = linked();
    return link?.account === account && link.person === person;
  };

  function offered(request: Pending) {
    const { offer } = request;
    if (!offer || !live(request) || clock.now() >= offer.until) return null;
    return isLinked(request.account, offer.person) ? offer : null;
  }

  function end(request: Pending) {
    request.over = true;
    request.offer = null;
    // The code won the race with this cancellation. What it opened closes again.
    if (paired.get(request.key)?.pending === request) paired.delete(request.key);
  }

  return {
    /** A notice from the service. The first one for a request counts. Returns its selector. */
    asked(ask: Ask): string | null {
      const known = requests.get(ask.id);
      if (known) return live(known) ? known.selector : null;
      if (early.has(ask.id)) return null;
      const endsAt = Math.min(ask.endsAt, clock.now() + REQUEST_MS);
      if (linked()?.account !== ask.account || !(clock.now() < endsAt)) return null;
      const { account, key } = ask;
      const selector = randomUUID();
      requests.set(ask.id, { selector, account, key, endsAt, offer: null, over: false });
      return selector;
    },
    /** The owner pressed Show code here. Any code shown before stops working. */
    showCode(id: string, by: { person: string; role: string }): string | null {
      const request = requests.get(id);
      if (!request || !live(request)) return null;
      if (by.role !== "owner" || !isLinked(request.account, by.person)) return null;
      const code = [...randomBytes(20)].map((byte) => CODE_ALPHABET[byte & 31]).join("");
      const until = Math.min(clock.now() + CODE_MS, request.endsAt);
      request.offer = { hash: digest(code), person: by.person, until };
      return enrollLink({ target: request.selector, code, pin });
    },
    /**
     * The enrollment entrance, with the key the TLS session proved. It is closed without a code
     * showing for exactly that key. It takes one code and answers only yes or no.
     */
    enter(selector: string, peerKey: string): { redeem(code: string): boolean } | null {
      const request = [...requests.values()].find((each) => each.selector === selector);
      if (!request || request.key !== peerKey) return null;
      const offer = offered(request);
      if (!offer) return null;
      let used = false;
      return {
        redeem(code) {
          if (used || offered(request) !== offer || paired.has(peerKey)) return false;
          used = true;
          const hash = digest(code);
          const index = hash.toString("hex");
          const prior = receipts.get(index);
          if (prior && clock.now() < prior.until) {
            if (prior.key !== peerKey && paired.get(prior.key) === prior.pairing) {
              paired.delete(prior.key);
              end(request);
              options.conflict(
                "This code was used by two phones, so neither was added. Show a new code.",
              );
            }
            return false;
          }
          if (!timingSafeEqual(offer.hash, hash)) return false;
          end(request);
          const pairing = { person: offer.person, pending: request };
          paired.set(peerKey, pairing);
          const receipt = { key: peerKey, pairing, until: offer.until };
          receipts.set(index, receipt);
          clock.after(offer.until - clock.now(), () => {
            if (receipts.get(index) === receipt) receipts.delete(index);
          });
          return true;
        },
      };
    },
    /**
     * A fresh connection, with the key it proved. It allows no work until the phone settles the
     * pairing on it. Until then a cancellation or the deadline still takes the pairing away.
     */
    connect(peerKey: string): { settle(): { ownerDevice: true } | null } | null {
      const pairing = paired.get(peerKey);
      if (!pairing) return null;
      const stands = () => {
        if (paired.get(peerKey) !== pairing) return false;
        const { pending, person } = pairing;
        if (!pending) return true;
        if (clock.now() < pending.endsAt && isLinked(pending.account, person)) return true;
        paired.delete(peerKey);
        return false;
      };
      if (!stands()) return null;
      return {
        settle() {
          if (!stands()) return null;
          pairing.pending = null;
          return { ownerDevice: true };
        },
      };
    },
    /** The phone's own word that its request is over, however early or late the service brings it. */
    ended(id: string) {
      const request = requests.get(id);
      if (request) end(request);
      else early.add(id);
    },
    /** The owner cancelled or closed the request on this computer. */
    cancel(id: string) {
      const request = requests.get(id);
      if (request) end(request);
    },
    /** The service is out of reach. A code needs another press once it is back. */
    disconnected() {
      for (const request of requests.values()) request.offer = null;
    },
    /** How many used codes it still has a digest of. */
    remembered: () => receipts.size,
  };
}

/** What the phone asks of the account service. None of it carries the link, the code or the pin. */
export type Service = {
  ask(ask: Ask): void;
  /** The selectors the computers gave for this request of this account. */
  selectors(account: string, id: string): Promise<readonly string[]>;
  /** A way to one of them, made when a code is scanned. */
  ticket(account: string, id: string, selector: string): Promise<string | null>;
  ended(id: string): void;
};
/** An open TLS session. `peerPin` is the key the other end proved. */
export type Session = {
  readonly peerPin: string;
  redeem(code: string): Promise<boolean>;
  close(): void;
};
export type Scan =
  | "joined"
  | "not-a-link"
  | "no-request"
  | "not-this-request"
  | "wrong-computer"
  | "refused"
  | "over";

/** Stand-in for the shared result the phone will display. */
export const scanAdvice = (result: Scan) =>
  result === "refused" || result === "wrong-computer"
    ? "This iPhone wasn't added. On your Mac, look in Paired devices and remove any phone you don't know. Then show a new code."
    : null;

/** One phone. */
export function phoneEnrollment(options: {
  clock: Clock;
  service: Service;
  dial: (ticket: string, key: string) => Promise<Session | null>;
  /** A separate device connection. It must prove both identities again. */
  connect: (
    target: string,
    key: string,
    expectedPin: string,
  ) => Promise<{ settle(): Promise<boolean> } | null>;
  /** The account signed in on this phone now. */
  account: () => string | null;
  newKey: () => string;
}) {
  const { clock, service, dial, account, newKey } = options;
  type Request = { ask: Ask; over: boolean; scanning: boolean };
  let request: Request | null = null;
  let joined: { key: string; pin: string } | null = null;

  /** Ends the request everywhere and drops its key. */
  function end(which: Request) {
    if (which.over) return;
    which.over = true;
    if (request === which) request = null;
    service.ended(which.ask.id);
  }

  function live(which: Request): boolean {
    if (clock.now() >= which.ask.endsAt || account() !== which.ask.account) end(which);
    return !which.over;
  }

  async function join(which: Request, link: EnrollLink): Promise<Scan> {
    const { id, key, account: owner } = which.ask;
    const selectors = await service.selectors(owner, id);
    if (!live(which)) return "over";
    if (!selectors.includes(link.target)) return "not-this-request";
    const ticket = await service.ticket(owner, id, link.target);
    if (!live(which)) return "over";
    const session = ticket === null ? null : await dial(ticket, key);
    if (!session) return "refused";
    try {
      // The code leaves the phone only for the computer that showed it.
      if (session.peerPin !== link.pin) return "wrong-computer";
      if (!live(which)) return "over";
      if (!(await session.redeem(link.code))) return "refused";
    } finally {
      session.close();
    }
    if (!live(which)) return "over";
    const own = await options.connect(link.target, key, link.pin);
    // Cancelled or too late. The computer hasn't kept this phone, and now never will.
    if (!live(which)) return "over";
    // Cancel ends here. From now on only the computer's answer says whether it kept this phone.
    request = null;
    const kept = own !== null && (await own.settle().catch(() => false));
    end(which);
    if (!kept) return "refused";
    joined = { key, pin: link.pin };
    return "joined";
  }

  return {
    /** "Allow and connect". Each request needs its own, and makes its own key. */
    start(allowed: boolean): Ask | null {
      const owner = account();
      if (!allowed || owner === null) return null;
      if (request) end(request);
      const endsAt = clock.now() + REQUEST_MS;
      const ask = { id: randomUUID(), account: owner, key: newKey(), endsAt };
      request = { ask, over: false, scanning: false };
      service.ask(ask);
      return ask;
    },
    /** One code at a time, so one request can't join two computers. */
    async scan(text: string): Promise<Scan> {
      const link = parseEnrollLink(text);
      if (!link) return "not-a-link";
      const which = request;
      if (!which || !live(which) || which.scanning) return "no-request";
      which.scanning = true;
      try {
        return await join(which, link);
      } catch {
        // The computer may have said yes. Trying another could leave two joined.
        if (!live(which)) return "over";
        end(which);
        return "refused";
      } finally {
        which.scanning = false;
      }
    },
    cancel() {
      if (request) end(request);
    },
    /** The computer this phone joined, and the key it made for it. */
    joined: () => joined,
  };
}
