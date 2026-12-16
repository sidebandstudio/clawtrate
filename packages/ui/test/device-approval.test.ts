// F-550: the sheet that approves a waiting device, its words for each outcome, the quiet line,
// the notice without admin, the Settings list and the waiting device's code
// (docs/design/setup-effortless.md §5).
import {
  FULL_SCOPES,
  initialDeviceRequests,
  initialState,
  type ClawtrateBridge,
  type ClawtrateState,
  type DeviceDecision,
  type DeviceRequest,
  type DeviceRequestBlock,
  type DeviceRequestsState,
  type HostInfo,
} from "@clawtrate/core";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import {
  ALLOWED_WORDS,
  ALREADY_PAIRED_WORDS,
  DECIDING_WORDS,
  decisionWords,
  DeviceRequestBody,
  DeviceRequestView,
  DeviceRequestsList,
  DevicesAsking,
  EMPTY_REQUESTS,
  emptyRequestsWords,
  NONE_ASKING,
  NOTICE_WITHOUT_ADMIN,
  CHECKING_WORDS,
  NOT_FULL_CONTROL_WORDS,
  REMOVED_WORDS,
  removeFailedWords,
  REREAD_WORDS,
  REREADING_WORDS,
  rereadFailedWords,
  checkFailedWords,
  CHECKED_WORDS,
  SPENT_WORDS,
  type SheetOutcome,
} from "../src/DeviceApproval.tsx";
import { sectionNameOn, SETTINGS_SECTIONS } from "../src/Settings.tsx";

const info: HostInfo = { kind: "desktop", version: "test", devGateway: null };
const CODES = ["4C7R-MZ2D", "9H3K-TQ8B", "K7QF-2MXA", "WX5N-0PJ6"];
const request = (extra: Partial<DeviceRequest> = {}): DeviceRequest => ({
  requestId: "req-1",
  deviceId: "d".repeat(64),
  publicKey: "k".repeat(43),
  name: "Clawtrate Desktop",
  platform: "darwin",
  app: "gateway-client · ui",
  remoteIp: "203.0.113.7",
  origin: null,
  originDigest: null,
  roles: ["operator"],
  scopes: [...FULL_SCOPES],
  at: 1,
  repair: false,
  paired: null,
  blocked: null,
  choices: CODES,
  spent: false,
  deciding: false,
  ...extra,
});

function render(
  element: ReactElement,
  deviceRequests: Partial<DeviceRequestsState>,
  scopes: string[] = [...FULL_SCOPES],
): string {
  const state: ClawtrateState = {
    ...initialState,
    connection: { ...initialState.connection, gatewayUrl: "wss://gateway.example", scopes },
    deviceRequests: { ...initialDeviceRequests, access: "admin", ...deviceRequests },
  };
  const bridge = {
    info,
    getState: () => state,
    subscribe: () => () => {},
  } as unknown as ClawtrateBridge;
  return renderToStaticMarkup(createElement(BridgeProvider, { bridge, children: element })).replace(
    /&#x27;/g,
    "'",
  );
}
const sheet = (shown: DeviceRequest) =>
  render(createElement(DeviceRequestView, { requestId: shown.requestId, onClose: () => {} }), {
    requests: [shown],
  });
/** The buttons in document order, by their accessible name. */
const buttons = (html: string) =>
  [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/g)].map(
    ([, attributes, text]) => /aria-label="([^"]*)"/.exec(attributes!)?.[1] ?? text!,
  );

describe("the sheet", () => {
  it("F-550: puts both refusals before the codes, reads the codes as codes, and starts on the title", () => {
    const html = sheet(request());
    expect(buttons(html)).toEqual([
      "I didn't start this",
      "None of these match",
      "Code 4 C 7 R, M Z 2 D",
      "Code 9 H 3 K, T Q 8 B",
      "Code K 7 Q F, 2 M X A",
      "Code W X 5 N, 0 P J 6",
      "Not now",
    ]);
    // Focus starts on the title, outside the decisions: no control asks for it.
    expect(html).toContain('<h2 id="device-ask-title" tabindex="-1">');
    expect(html).not.toContain("data-b-focus");
    expect(html).toContain("<legend>Which code does the waiting device show?</legend>");
  });

  it("F-550: marks what the device reports, and the gateway's address apart", () => {
    const html = sheet(request());
    expect(html).toContain("Clawtrate Desktop (reported)");
    expect(html).toContain("darwin · gateway-client · ui (reported)");
    expect(html).toContain("From 203.0.113.7");
    for (const scope of FULL_SCOPES) expect(html).toContain(ALLOWED_WORDS[scope]!);
    const bare = sheet(request({ name: null, platform: null, app: null, remoteIp: null }));
    expect(bare).toContain("No name given");
    expect(bare).toContain("Address not reported");
  });

  it("F-550: shows a scope named like an object's own property as its own text, and stays usable", () => {
    // A waiting device names its own scopes: none may reach into the words' object.
    const odd = ["__proto__", "constructor", "toString", "hasOwnProperty"];
    const html = sheet(request({ scopes: odd, blocked: "unknown-scope", choices: [] }));
    for (const scope of odd) expect(html).toContain(`<li>${scope}</li>`);
    expect(buttons(html)).toEqual(["I didn't start this", "Not now"]);
    expect(html).toContain("It asks for access Clawtrate can't describe");
  });

  it("F-550: offers no code for a request it doesn't approve, and still lets it be denied", () => {
    for (const blocked of [
      "not-operator",
      "repair",
      "unknown-scope",
      "bad-key",
      "same-code",
      "too-many",
    ] as const) {
      const html = sheet(request({ blocked, choices: [] }));
      expect(buttons(html)).toEqual(["I didn't start this", "Not now"]);
      expect(html).toMatch(/doesn't approve|is approved here/);
    }
    expect(sheet(request({ blocked: "same-code", choices: [] }))).toContain(
      "Deny both, then ask again from the new device.",
    );
  });

  it("F-550: takes no second pick after one approved nothing, and offers Deny", () => {
    const html = sheet(request({ spent: true }));
    expect(buttons(html)).toEqual(["Deny it", "Not now"]);
    expect(html).toContain("A pick on this device already approved nothing for this request.");
  });

  it("F-550: says a request that is gone is no longer pending", () => {
    const html = render(
      createElement(DeviceRequestView, { requestId: "gone", onClose: () => {} }),
      {},
    );
    expect(html).toContain("This request is no longer pending.");
    expect(buttons(html)).toEqual(["Close"]);
  });

  it("F-550: says a request past the newest sixteen isn't among those shown, not that it is gone", () => {
    const html = render(
      createElement(DeviceRequestView, { requestId: "hidden", onClose: () => {} }),
      { requests: [request()], omitted: 1 },
    );
    expect(html).toContain(
      "This request isn't among the newest 16 Clawtrate shows, so it can't be decided here.",
    );
    expect(html).not.toContain("no longer pending");
    expect(buttons(html)).toEqual(["Close"]);
  });

  it("F-550: says what each outcome did, and only an approval says approved", () => {
    const words: Array<[DeviceDecision, string]> = [
      [{ kind: "approved", deviceId: "d" }, "Approved. The device connects in a moment."],
      [
        { kind: "wrong-code" },
        "That isn't this request's code, so nothing was approved. This request can't be picked again here.",
      ],
      [
        { kind: "none-match" },
        "Nothing was approved. The waiting request isn't from the device you're looking at.",
      ],
      [{ kind: "denied" }, "Denied. The device can ask again."],
      [{ kind: "gone" }, "This request is no longer pending."],
      [
        { kind: "changed", what: ["key", "access"] },
        "The request changed after it was shown (its key and access). Nothing was approved.",
      ],
      [
        { kind: "undone", what: ["access"] },
        "The gateway paired the device with another access than shown, so Clawtrate removed that pairing at once. Nothing stays approved.",
      ],
      [
        { kind: "undo-failed", what: ["role"], message: "busy." },
        "The gateway paired the device with another role than shown, and Clawtrate couldn't remove it: busy. It stays paired until an admin connection to the gateway removes it.",
      ],
      [
        { kind: "refused", message: "missing scope: operator.admin." },
        "The gateway refused: missing scope: operator.admin. Nothing was approved.",
      ],
      [
        { kind: "unknown" },
        "Clawtrate didn't get the gateway's answer, so it can't say whether the device was approved.",
      ],
      [
        { kind: "interrupted" },
        "The connection changed before Clawtrate could approve it. Nothing was approved.",
      ],
      [{ kind: "not-allowed" }, "This request can't be approved here."],
    ];
    for (const [decision, sentence] of words) expect(decisionWords(decision)).toBe(sentence);
    expect(words.filter(([, s]) => s.startsWith("Approved"))).toHaveLength(1);
  });
});

describe("a decision under way", () => {
  const body = (props: Partial<Parameters<typeof DeviceRequestBody>[0]>) =>
    render(
      createElement(DeviceRequestBody, {
        gateway: "gateway.example",
        request: request(),
        result: null,
        pending: null,
        onDecide: () => {},
        onClose: () => {},
        ...props,
      }),
      {},
    );
  /** The decision buttons that can't be pressed now, by their accessible name. */
  const held = (html: string) =>
    [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/g)]
      .filter(([, attributes]) => attributes!.includes('aria-disabled="true"'))
      .map(([, attributes, text]) => /aria-label="([^"]*)"/.exec(attributes!)?.[1] ?? text!);

  it("F-550: holds every decision on the request while one is under way, and says so", () => {
    const html = body({ pending: { type: "approveDevice", code: "K7QF-2MXA" } });
    expect(html).toContain(DECIDING_WORDS);
    expect(held(html)).toEqual([
      "I didn't start this",
      "None of these match",
      "Code 4 C 7 R, M Z 2 D",
      "Code 9 H 3 K, T Q 8 B",
      "Code K 7 Q F, 2 M X A",
      "Code W X 5 N, 0 P J 6",
    ]);
    // The pick under way is marked as the one pressed; Not now stays.
    expect(html).toMatch(/aria-pressed="true"[^>]*data-code="K7QF-2MXA"/);
    expect(html).toContain('aria-busy="true"');
    // Deny after a pick that approved nothing waits too.
    const deny = body({
      request: request({ spent: true }),
      pending: { type: "refuseDevice", why: "not-mine" },
    });
    expect(held(deny)).toEqual(["Deny it"]);
    expect(deny).toContain(DECIDING_WORDS);
    // Nothing under way: nothing is held and nothing says it is being decided.
    const idle = body({});
    expect(held(idle)).toEqual([]);
    expect(idle).not.toContain(DECIDING_WORDS);
  });

  it("F-550: a sheet opened again while this host's decision on the request is under way holds every decision, and says so", () => {
    const html = sheet(request({ deciding: true }));
    expect(html).toContain(DECIDING_WORDS);
    expect(held(html)).toEqual([
      "I didn't start this",
      "None of these match",
      "Code 4 C 7 R, M Z 2 D",
      "Code 9 H 3 K, T Q 8 B",
      "Code K 7 Q F, 2 M X A",
      "Code W X 5 N, 0 P J 6",
    ]);
  });

  it("F-550: after a decision that wasn't allowed, holds every decision until the list is read again", () => {
    // Reading: it says so, says nothing of a read done, and takes no decision.
    const reading = body({ held: true, note: REREADING_WORDS });
    expect(reading).toContain(REREADING_WORDS);
    expect(reading).not.toContain(REREAD_WORDS);
    expect(held(reading)).toEqual([
      "I didn't start this",
      "None of these match",
      "Code 4 C 7 R, M Z 2 D",
      "Code 9 H 3 K, T Q 8 B",
      "Code K 7 Q F, 2 M X A",
      "Code W X 5 N, 0 P J 6",
    ]);
    expect(reading).not.toContain(DECIDING_WORDS);
    // Read: the request as it is now takes a pick again.
    const read = body({ note: REREAD_WORDS });
    expect(read).toContain(REREAD_WORDS);
    expect(held(read)).toEqual([]);
    // Failed: it says so, and that the list is the last that worked.
    const failed = body({ note: rereadFailedWords("The gateway didn't answer.") });
    expect(failed).toContain(
      "Nothing was approved or denied. Clawtrate couldn't read the waiting devices again: The gateway didn't answer. What is listed here is from the last read that worked.",
    );
    expect(failed).not.toContain(REREAD_WORDS);
    // An outcome takes the note's place above the pick, and says it under itself instead.
    const checking = body({ result: { kind: "unknown" }, note: CHECKING_WORDS });
    expect(checking).toContain(CHECKING_WORDS);
  });

  it("F-550: says each way an approval can end without a plain approval", () => {
    for (const [result, words] of [
      [
        { kind: "unknown" },
        "Clawtrate didn't get the gateway's answer, so it can't say whether the device was approved.",
      ],
      [
        { kind: "undone", what: ["access"] },
        "Clawtrate removed that pairing at once. Nothing stays approved.",
      ],
      [
        { kind: "undo-failed", what: ["access"], message: "busy." },
        "Clawtrate couldn't remove it: busy. It stays paired until an admin connection to the gateway removes it.",
      ],
      [
        { kind: "undo-unknown", what: ["access"] },
        "Clawtrate asked to remove that pairing but couldn't confirm it is gone. If it isn't, it stays paired until an admin connection to the gateway removes it.",
      ],
      [
        { kind: "unread", message: "timed out." },
        "Clawtrate couldn't read the request again before approving it: timed out. Nothing was approved.",
      ],
      [
        { kind: "not-sent", message: "Clawtrate is connected to another gateway now." },
        "Clawtrate couldn't send this: Clawtrate is connected to another gateway now. Nothing was approved.",
      ],
    ] as Array<[SheetOutcome, string]>) {
      const html = body({ result });
      expect(html).toContain(words);
      expect(html).not.toContain("Approved.");
      expect(buttons(html)).toEqual(["Close"]);
    }
  });

  it("F-550: says only what is known of a denial or a pick whose answer didn't come", () => {
    expect(decisionWords({ kind: "unknown" }, "deny")).toBe(
      "Clawtrate didn't get the gateway's answer, so it can't say whether the request was denied.",
    );
    expect(decisionWords({ kind: "unknown" }, "none-match")).toBe(
      "Clawtrate didn't get an answer, so it can't say whether this pick was kept. Nothing was approved.",
    );
    expect(decisionWords({ kind: "refused", message: "busy." }, "deny")).toBe(
      "The gateway refused: busy. Nothing was denied.",
    );
    expect(decisionWords({ kind: "not-sent", message: "Too many requests." }, "deny")).toBe(
      "Clawtrate couldn't send this: Too many requests. Nothing was denied.",
    );
    // Only the gateway's refusal is called one.
    for (const kind of ["unknown", "unread", "not-sent", "undo-unknown"] as const)
      expect(
        decisionWords({ kind, message: "x", what: ["access"] } as SheetOutcome, "approve"),
      ).not.toMatch(/refused|failed/);
  });
});

describe("where waiting requests show", () => {
  it("F-550: a connection without admin shows only the notice", () => {
    const html = render(createElement(DevicesAsking, { onReview: () => {} }), {
      access: "notice",
      noticed: 1,
    });
    expect(html).toContain(NOTICE_WITHOUT_ADMIN);
    expect(buttons(html)).toEqual([]);
    expect(render(createElement(DeviceRequestsList), { access: "notice", noticed: 1 })).toContain(
      NOTICE_WITHOUT_ADMIN,
    );
  });

  it("F-550: several waiting requests are one quiet line", () => {
    const html = render(createElement(DevicesAsking, { onReview: () => {} }), {
      requests: [request(), request({ requestId: "req-2" })],
      omitted: 1,
    });
    expect(html).toContain("3 devices are asking to use this gateway.");
    expect(buttons(html)).toEqual(["Review"]);
    expect(render(createElement(DevicesAsking, { onReview: () => {} }), {})).toBe("");
  });

  it("F-550: a setup connection lists nothing, and says only where requests appear", () => {
    // The engine publishes no list on a setup connection: access stays "none".
    // Even a list left from before shows nothing once access is "none".
    const setup = { access: "none" as const, requests: [request()] };
    expect(render(createElement(DevicesAsking, { onReview: () => {} }), setup)).toBe("");
    // The place focus can return to, with where requests appear and no claim that none is asking.
    expect(render(createElement(DeviceRequestsList), setup)).toBe(
      `<div class="device-requests-place" tabindex="-1"><p class="settings-note" role="status" data-testid="device-requests-empty">${EMPTY_REQUESTS}</p></div>`,
    );
  });

  it("F-550: Settings, Gateway says none is asking only after a list read on this connection found none", () => {
    // Read on this connection, and nothing waiting: where they appear, and that none is asking.
    const read = { listedOn: 3, requests: [] };
    expect(emptyRequestsWords({ ...initialDeviceRequests, access: "admin", ...read })).toBe(
      `${EMPTY_REQUESTS} ${NONE_ASKING}`,
    );
    expect(render(createElement(DeviceRequestsList), read)).toContain(
      `${EMPTY_REQUESTS} ${NONE_ASKING}`,
    );
    // Before that read (a hello or a close sets listedOn back to 0), or with no state at all:
    // only where they appear.
    const pending = render(createElement(DeviceRequestsList), { listedOn: 0 });
    expect(pending).toContain(EMPTY_REQUESTS);
    expect(pending).not.toContain(NONE_ASKING);
    expect(emptyRequestsWords(undefined)).toBe(EMPTY_REQUESTS);
    // A list, a failed read or the notice says what it says, and no empty words.
    for (const shown of [
      { requests: [request()], listedOn: 3 },
      { error: "The gateway didn't answer.", listedOn: 3 },
      { access: "notice" as const, noticed: 1 },
    ]) {
      const html = render(createElement(DeviceRequestsList), shown);
      expect(html).not.toContain(EMPTY_REQUESTS);
      expect(
        emptyRequestsWords({ ...initialDeviceRequests, access: "admin", ...shown }),
      ).toBeNull();
    }
  });

  it("F-550: the last request leaving the list leaves the empty words in the place focus returns to", () => {
    const before = render(createElement(DeviceRequestsList), {
      requests: [request()],
      listedOn: 1,
    });
    expect(before).toContain("Devices asking");
    const after = render(createElement(DeviceRequestsList), { requests: [], listedOn: 1 });
    expect(after).not.toContain("Devices asking");
    expect(after).toBe(
      `<div class="device-requests-place" tabindex="-1"><p class="settings-note" role="status" data-testid="device-requests-empty">${EMPTY_REQUESTS} ${NONE_ASKING}</p></div>`,
    );
  });

  it("F-550: a request the quiet minutes keep from opening by itself is still listed", () => {
    // After a refusal or wrong pick the host offers no prompt; the request stays in the rail
    // and in Settings, Gateway.
    const quiet = { requests: [request()], prompt: null };
    expect(render(createElement(DevicesAsking, { onReview: () => {} }), quiet)).toContain(
      "A device is asking to use this gateway.",
    );
    expect(render(createElement(DeviceRequestsList), quiet)).toContain(
      "Clawtrate Desktop (reported)",
    );
  });

  it("F-550: after failed reads, keeps the last list and says it is from the last read that worked", () => {
    const html = render(createElement(DeviceRequestsList), {
      requests: [request()],
      error: "The gateway didn't answer.",
    });
    expect(html).toContain("Clawtrate Desktop (reported)");
    expect(html).toContain(
      "Clawtrate couldn't read the waiting devices: The gateway didn't answer. What is listed here is from the last read that worked.",
    );
    const none = render(createElement(DeviceRequestsList), { error: "The gateway didn't answer." });
    expect(none).toContain(
      "Clawtrate couldn't read the waiting devices: The gateway didn't answer.",
    );
    expect(none).not.toContain("last read that worked");
  });

  it("F-550: Settings, Gateway lists each request and counts those past the bound", () => {
    const html = render(createElement(DeviceRequestsList), {
      requests: [request(), request({ requestId: "req-2", name: "Work laptop", remoteIp: null })],
      omitted: 4,
    });
    expect(html).toContain("Devices asking");
    expect(html).toContain("Clawtrate Desktop (reported)");
    expect(html).toContain("Work laptop (reported)");
    expect(html).toContain("Address not reported");
    expect(html).toContain("4 more are waiting. Clawtrate shows the newest 2.");
  });
});

describe("a paired device asking for more (F-621)", () => {
  const READ = ["operator.read"];
  const FOUR = ["operator.read", "operator.write", "operator.approvals", "operator.questions"];
  const more = (extra: Partial<DeviceRequest> = {}) =>
    request({
      name: "Pip's phone",
      platform: "ios",
      app: "clawtrate-ios · ui",
      scopes: FOUR,
      repair: true,
      paired: { name: "Pip's phone", nameReported: true, scopes: READ },
      choices: [],
      ...extra,
    });
  /** The list labelled by the element with `id`, as its items' text. */
  const listed = (html: string, id: string) =>
    [
      ...(
        new RegExp(`<ul[^>]*aria-labelledby="${id}"[^>]*>(.*?)</ul>`).exec(html)?.[1] ?? ""
      ).matchAll(/<li>(.*?)<\/li>/g),
    ].map(([, text]) => text);
  const body = (props: Partial<Parameters<typeof DeviceRequestBody>[0]>) =>
    render(
      createElement(DeviceRequestBody, {
        gateway: "gateway.example",
        request: more(),
        result: null,
        pending: null,
        onDecide: () => {},
        onRemove: () => {},
        fullControl: true,
        onClose: () => {},
        ...props,
      }),
      {},
    );

  it("F-621: says which paired device asks, that it is paired, and what it has beside what it asks to add", () => {
    const html = sheet(more());
    expect(html).toContain(ALREADY_PAIRED_WORDS);
    expect(html).toContain("<dt>Paired as</dt><dd>Pip's phone (reported)</dd>");
    expect(html).toContain("<dt>It says it is</dt><dd>Pip's phone (reported)</dd>");
    expect(html).toContain("ios · clawtrate-ios · ui (reported)");
    expect(html).toContain("From 203.0.113.7");
    expect(html).toContain('id="device-has">Has now</p>');
    expect(html).toContain('id="device-adds">Asks to add</p>');
    expect(listed(html, "device-has")).toEqual([ALLOWED_WORDS["operator.read"]]);
    expect(listed(html, "device-adds")).toEqual(
      ["operator.write", "operator.approvals", "operator.questions"].map((s) => ALLOWED_WORDS[s]),
    );
    expect(html).not.toContain("It would be allowed to");
  });

  it("F-621: shows a name given on the gateway as it is, not as reported", () => {
    const html = sheet(
      more({ paired: { name: "Kitchen iPad", nameReported: false, scopes: READ } }),
    );
    expect(html).toContain("<dt>Paired as</dt><dd>Kitchen iPad</dd>");
  });

  it("F-621: offers I didn't start this, Approve and Not now, no code, and starts on the title", () => {
    const html = sheet(more());
    expect(buttons(html)).toEqual(["I didn't start this", "Approve", "Not now"]);
    expect(html).not.toContain("Which code does the waiting device show?");
    expect(html).toContain("Approve it only if you started it on a device you can see.");
    expect(html).toContain('<h2 id="device-ask-title" tabindex="-1">');
    expect(html).not.toContain("data-b-focus");
  });

  it.each([
    [
      "asks-settings",
      "With this it could change the gateway's settings, bots and accounts, so Clawtrate doesn't approve it here.",
    ],
    [
      "asks-pairing",
      "With this it could approve and remove other devices, so Clawtrate doesn't approve it here.",
    ],
    ["nothing-new", "It asks for nothing it doesn't already have, so there is nothing to approve."],
    [
      "paired-beyond",
      "This device is paired for more than Clawtrate can describe, so Clawtrate doesn't approve more for it here.",
    ],
    [
      "repair",
      "Clawtrate can't tell what this device holds now, so it doesn't approve more for it here.",
    ],
    [
      "unknown-scope",
      "It asks for access Clawtrate can't describe, so Clawtrate doesn't approve it here.",
    ],
  ] as const)(
    "F-621: says in one sentence why a %s request isn't approved here, and offers no Approve",
    (blocked, sentence) => {
      const html = sheet(more({ blocked }));
      expect(html).toContain(`data-testid="device-blocked">${sentence}</p>`);
      expect(buttons(html)).toEqual(["I didn't start this", "Not now"]);
    },
  );

  it("F-621: a request for settings shows what it would add, settings among it", () => {
    const html = sheet(more({ scopes: [...FOUR, "operator.admin"], blocked: "asks-settings" }));
    expect(listed(html, "device-adds")).toContain(ALLOWED_WORDS["operator.admin"]);
  });

  it("F-621: a request asking for nothing new shows what it has and no list of what it adds", () => {
    const html = sheet(
      more({
        scopes: READ,
        paired: { name: null, nameReported: true, scopes: FOUR },
        blocked: "nothing-new",
      }),
    );
    expect(listed(html, "device-has")).toHaveLength(4);
    expect(html).not.toContain("Asks to add");
    expect(html).toContain("<dt>Paired as</dt><dd>No name given</dd>");
  });

  it("F-621: without what it holds, lists what it asks for, and offers no Approve", () => {
    const html = sheet(more({ paired: null, blocked: "repair" }));
    expect(html).toContain(ALREADY_PAIRED_WORDS);
    expect(html).toContain('id="device-allowed">It asks for</p>');
    expect(html).not.toContain("Paired as");
    expect(buttons(html)).toEqual(["I didn't start this", "Not now"]);
  });

  it("F-621: holds every decision while an approval is under way, and says so", () => {
    const html = body({ pending: { type: "approveMoreAccess" } });
    expect(html).toContain(DECIDING_WORDS);
    expect(html).toMatch(/aria-disabled="true"[^>]*>I didn't start this</);
    expect(html).toMatch(/aria-disabled="true" aria-pressed="true"[^>]*>Approve</);
  });

  it("F-621: says it is approved and what the device can do now", () => {
    const html = body({
      result: { kind: "access-approved", deviceId: "d", holds: [...FOUR].sort() },
    });
    expect(html).toContain('id="device-result">Approved. The device can now:</p>');
    expect(listed(html, "device-result")).toEqual(
      [...FOUR].sort().map((scope) => ALLOWED_WORDS[scope]),
    );
    expect(buttons(html)).toEqual(["Close"]);
  });

  it("F-621: says exactly what differs after the approval, and offers Remove this device", () => {
    const html = body({
      result: {
        kind: "access-differs",
        deviceId: "d",
        what: ["access"],
        holds: [...FOUR, "operator.admin"].sort(),
      },
    });
    expect(html).toContain(
      "The gateway gave the device another access than shown. It stays paired until you remove it. It can now:",
    );
    expect(listed(html, "device-result")).toContain(ALLOWED_WORDS["operator.admin"]);
    expect(buttons(html)).toEqual(["Remove this device", "Close"]);
    expect(html).not.toContain("Approved.");
  });

  it("F-621: removes only on the press, says when it is removed, and says when it couldn't", () => {
    const differs: SheetOutcome = {
      kind: "access-differs",
      deviceId: "d",
      what: ["key"],
      holds: FOUR,
    };
    const removing = body({ result: differs, removal: { state: "removing" } });
    expect(removing).toContain("Removing the device.");
    expect(removing).toMatch(/aria-disabled="true"[^>]*>Remove this device</);
    const removed = body({ result: differs, removal: { state: "removed" } });
    expect(removed).toContain(REMOVED_WORDS);
    expect(buttons(removed)).toEqual(["Close"]);
    const failed = body({
      result: differs,
      removal: { state: "failed", error: "The gateway still lists this device." },
    });
    expect(failed).toContain(
      "Clawtrate couldn't remove it: The gateway still lists this device. Press Remove this device to try again.",
    );
    expect(buttons(failed)).toEqual(["Remove this device", "Close"]);
    expect(removeFailedWords(null)).toBe(
      "Clawtrate couldn't remove it. Press Remove this device to try again.",
    );
  });

  it("F-621: an admin connection without all six offers no Approve, and says why", () => {
    const admin = FULL_SCOPES.filter((scope) => scope !== "operator.pairing");
    const html = render(
      createElement(DeviceRequestView, { requestId: "req-1", onClose: () => {} }),
      { requests: [more()] },
      admin,
    );
    expect(buttons(html)).toEqual(["I didn't start this", "Not now"]);
    expect(html).toContain(`data-testid="device-blocked">${NOT_FULL_CONTROL_WORDS}</p>`);
    expect(NOT_FULL_CONTROL_WORDS).toBe(
      "This connection doesn't have full control of the gateway, so Clawtrate doesn't approve more access here.",
    );
    // A first pairing on the same connection is as before: it offers its codes.
    const first = render(
      createElement(DeviceRequestView, { requestId: "req-1", onClose: () => {} }),
      { requests: [request()] },
      admin,
    );
    expect(buttons(first)).toContain("Code K 7 Q F, 2 M X A");
  });

  it("F-621: when the device hasn't exactly one live token, lists nothing it can do", () => {
    const html = body({
      result: { kind: "access-differs", deviceId: "d", what: ["token"], holds: null },
    });
    expect(html).toContain(
      "The gateway gave the device another token than shown. It stays paired until you remove it.</p>",
    );
    expect(html).not.toContain("It can now:");
    expect(listed(html, "device-result")).toEqual([]);
    expect(buttons(html)).toEqual(["Remove this device", "Close"]);
  });

  it("F-621: a connection without full control shows only the notice, as before", () => {
    const html = render(createElement(DevicesAsking, { onReview: () => {} }), {
      access: "notice",
      noticed: 1,
      requests: [more()],
    });
    expect(html).toContain(NOTICE_WITHOUT_ADMIN);
    expect(buttons(html)).toEqual([]);
    const gone = render(
      createElement(DeviceRequestView, { requestId: "req-1", onClose: () => {} }),
      {
        access: "notice",
      },
    );
    expect(buttons(gone)).toEqual(["Close"]);
    expect(gone).toContain("This request can't be approved here.");
  });
});

// Settings › Computer, with the gateway's paired devices, is gone (#2734), and the engine's
// Settings › Machines › Paired devices lists an engine's devices, never a gateway's. What the
// sheet says names only a place a gateway connection has.
describe("where the sheet sends the person on a gateway", () => {
  /** Settings' sections as a gateway connection names them. */
  const sections = SETTINGS_SECTIONS.map(([id, name]) => sectionNameOn(false, id, name));
  /** Every place named as "Settings, X" or "Settings › X". */
  const routes = (text: string) =>
    [...text.matchAll(/Settings(?:, | › )([A-Z][a-z]+)/g)].map(([, name]) => name!);
  // One of each outcome: a kind added to the sheet without one here fails to compile.
  const OUTCOMES: { [K in SheetOutcome["kind"]]: Extract<SheetOutcome, { kind: K }> } = {
    approved: { kind: "approved", deviceId: "d" },
    "wrong-code": { kind: "wrong-code" },
    "none-match": { kind: "none-match" },
    denied: { kind: "denied" },
    gone: { kind: "gone" },
    "not-shown": { kind: "not-shown" },
    changed: { kind: "changed", what: ["access"] },
    "access-approved": { kind: "access-approved", deviceId: "d", holds: ["operator.read"] },
    "access-differs": { kind: "access-differs", deviceId: "d", what: ["access"], holds: null },
    undone: { kind: "undone", what: ["access"] },
    "undo-failed": { kind: "undo-failed", what: ["access"], message: "busy." },
    "undo-unknown": { kind: "undo-unknown", what: ["access"] },
    refused: { kind: "refused", message: "busy." },
    unknown: { kind: "unknown" },
    interrupted: { kind: "interrupted" },
    unread: { kind: "unread", message: "timed out." },
    "not-allowed": { kind: "not-allowed" },
    "not-sent": { kind: "not-sent", message: "busy." },
  };
  const BLOCKS: Record<DeviceRequestBlock, true> = {
    "not-operator": true,
    repair: true,
    "paired-beyond": true,
    "asks-settings": true,
    "asks-pairing": true,
    "nothing-new": true,
    "unknown-scope": true,
    "bad-key": true,
    "same-code": true,
    "too-many": true,
  };
  const refusal = (blocked: DeviceRequestBlock) =>
    render(
      createElement(DeviceRequestBody, {
        gateway: "gateway.example",
        request: request({ blocked }),
        result: null,
        pending: null,
        onDecide: () => {},
        onClose: () => {},
      }),
      {},
    );

  it("F-550: names no page a gateway lacks, in any outcome, note or refusal", () => {
    expect(sections).toEqual(["Accounts", "Usage", "Gateway", "General", "Appearance", "Updates"]);
    const said = [
      ...Object.values(OUTCOMES).flatMap((outcome) =>
        (["approve", "deny", "none-match"] as const).flatMap((act) => [
          decisionWords(outcome, act),
          decisionWords(outcome, act, true),
        ]),
      ),
      ...(Object.keys(BLOCKS) as DeviceRequestBlock[]).map(refusal),
      removeFailedWords(null),
      removeFailedWords("busy."),
      REMOVED_WORDS,
      CHECKING_WORDS,
      CHECKED_WORDS,
      checkFailedWords(null),
      REREADING_WORDS,
      REREAD_WORDS,
      rereadFailedWords(null),
      SPENT_WORDS,
      NOTICE_WITHOUT_ADMIN,
      NOT_FULL_CONTROL_WORDS,
      EMPTY_REQUESTS,
      NONE_ASKING,
    ];
    for (const text of said) {
      // Neither the page that is gone nor the engine's own.
      expect(text).not.toMatch(/Computer|Paired devices|Machines|Providers/);
      for (const route of routes(text)) expect(sections).toContain(route);
    }
  });

  it("F-550: after an answer that didn't come, sends the person to Settings, Gateway for what still waits", () => {
    expect(CHECKED_WORDS).toBe(
      "Clawtrate read the waiting devices again: Settings, Gateway shows the ones still waiting.",
    );
    expect(routes(CHECKED_WORDS)).toEqual(["Gateway"]);
    expect(decisionWords({ kind: "unknown" })).toBe(
      "Clawtrate didn't get the gateway's answer, so it can't say whether the device was approved.",
    );
  });

  it("F-550: a pairing Clawtrate couldn't undo is said to stay until an admin connection removes it, never that it is gone", () => {
    const failed = decisionWords(OUTCOMES["undo-failed"]);
    const unknown = decisionWords(OUTCOMES["undo-unknown"]);
    expect(failed).toMatch(
      / It stays paired until an admin connection to the gateway removes it\.$/,
    );
    expect(unknown).toMatch(
      / If it isn't, it stays paired until an admin connection to the gateway removes it\.$/,
    );
    for (const text of [failed, unknown]) expect(text).not.toMatch(/Removed\.|no longer paired/);
  });
});
