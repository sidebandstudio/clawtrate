// Settings › Models (docs/design/gateway-settings.md sections 4.1, 6 and 7): its words, the line a
// change leaves, the hold for a change that restarts OpenClaw, and Put back.
import {
  initialAccountsState,
  initialState,
  type AccountsState,
  type ClawtrateBridge,
  type ConnectionState,
  type DefaultsChange,
  type HostInfo,
} from "@clawtrate/core";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import {
  changeLine,
  modelWords,
  restartWords,
  useModelsSection,
  defaultModelName,
} from "../src/bots/ModelsSection.tsx";

const info: HostInfo = { kind: "desktop", version: "test", devGateway: null, fullControl: true };
const admin: ConnectionState = {
  ...initialState.connection,
  status: "connected",
  scopes: ["operator.read", "operator.write", "operator.admin"],
  canWrite: true,
  canAdmin: true,
  serverVersion: "2026.11.10",
};

const accounts: AccountsState = {
  ...initialAccountsState,
  status: "ready",
  labels: true,
  defaultModelAccounts: ["acme:work", "globex:team"],
  accounts: [
    {
      id: "acme:work",
      provider: "acme",
      label: "Work",
      status: "static",
    } as AccountsState["accounts"][number],
    {
      id: "globex:team",
      provider: "globex",
      label: "Team",
      status: "ok",
    } as AccountsState["accounts"][number],
  ],
  models: [
    {
      provider: "acme",
      id: "swift-1",
      alias: "Swift",
      name: "Swift 1",
      available: true,
      levels: ["low", "high"],
      defaultLevel: "low",
    },
    {
      provider: "acme",
      id: "swift-2",
      name: "Swift 2",
      available: true,
      levels: [],
      defaultLevel: null,
    },
    {
      provider: "globex",
      id: "one",
      name: "Globex One",
      available: true,
      levels: [],
      defaultLevel: null,
    },
  ],
  defaults: {
    primary: "acme/swift-1@acme:work",
    fallbacks: ["globex/one@globex:team"],
    thinking: "low",
    reloadOff: false,
  },
};

const change = (over: Partial<DefaultsChange>): DefaultsChange => ({
  id: "models-change",
  status: "saved",
  before: { primary: "acme/swift-1@acme:work" },
  after: { primary: "acme/swift-2@acme:work" },
  current: null,
  restart: false,
  putBack: false,
  error: null,
  at: 1,
  gatewayId: "gateway-a",
  ...over,
});

function render(state: AccountsState, connection: ConnectionState = admin): string {
  function Section(): ReactNode {
    const view = useModelsSection({
      accounts: state,
      bots: [
        { id: "main", name: "Gateway bot", isDefault: true },
        { id: "juniper", name: "Juniper" },
        { id: "otto", name: "Otto" },
      ] as never,
      connection,
      info,
      announce: () => {},
      toNav: null,
    });
    return createElement("div", null, view.title, view.body, view.foot);
  }
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge: { info, getState: () => ({ connection }) } as unknown as ClawtrateBridge,
      children: createElement(Section),
    }),
  );
}

describe("F-569: Settings › Models", () => {
  it("names a model with the account it runs on", () => {
    expect(modelWords("acme/swift-2@acme:work", accounts)).toBe("Swift 2, on Acme · Work");
    expect(modelWords(null, accounts)).toBe("None");
  });

  it("shows the default, the backups and thinking, and names a bot without a binding as unavailable", () => {
    const html = render(accounts);
    expect(html).toContain("Default model");
    expect(html).toContain(
      '<option value="acme/swift-1@acme:work" selected="">Swift 1 · Acme · Work</option>',
    );
    expect(html).toContain("Globex One, Globex");
    expect(html).toContain(
      "Bots that use the default model try these in order using their own accounts.",
    );
    expect(html).toContain("If it can&#x27;t answer");
    expect(html).toContain("Thinking");
    expect(html).toContain("Model unavailable");
    expect(html).not.toContain("The default:");
  });

  it("puts Default model's explanation behind its i, and the picker is described by it", () => {
    const html = render(accounts);
    expect(html).toContain('<span id="models-default-label">Default model</span>');
    expect(html).toContain('aria-label="About Default model"');
    expect(html).toContain(
      'aria-labelledby="models-default-label" aria-describedby="models-default-note"',
    );
    expect(html).toContain(
      '<p class="info-tip-card" id="models-default-note" role="note" hidden="">What a bot uses unless it has a model of its own.</p>',
    );
    // No paragraph under the control any more.
    expect(html).not.toContain('<span class="b-hint">What a bot uses');
  });

  it("puts the backups' explanation behind their i, and the list is described by it", () => {
    const html = render(accounts);
    expect(html).toContain('aria-label="About If it can&#x27;t answer"');
    expect(html).toContain(
      'aria-labelledby="b-models-backups" aria-describedby="models-backups-note"',
    );
    expect(html).toContain(
      '<p class="info-tip-card" id="models-backups-note" role="note" hidden="">Bots that use the default model try these in order using their own accounts.</p>',
    );
    expect(html).not.toContain('<span class="b-hint">Bots that use');
  });

  it("after a change: one line, and Put back with the earlier value", () => {
    const html = render({ ...accounts, defaultsChange: change({}) });
    expect(html).toContain("Default model is now Swift 2, on Acme · Work.");
    expect(html).toContain("Put back Swift 1, on Acme · Work");
  });

  it("no Put back when what the change replaced was too long to keep, and the line says why", () => {
    const html = render({
      ...accounts,
      defaultsChange: change({ before: { primary: "digest" }, cut: ["before.primary"] }),
    });
    expect(html).toContain("Default model is now Swift 2, on Acme · Work.");
    expect(html).toContain(
      "What this change replaced is too long for Clawtrate to keep, so it can&#x27;t be put back.",
    );
    expect(html).not.toContain("Put back ");
  });

  it("no Put back once another device changed the setting", () => {
    const since = change({
      status: "changedSince",
      current: { primary: "globex/one@globex:team" },
    });
    expect(changeLine(since, accounts)).toBe(
      "Changed on another device since: default model is now Globex One, on Globex · Team.",
    );
    expect(render({ ...accounts, defaultsChange: since })).not.toContain("Put back");
  });

  it("offers only accounts every bot sees: not one a single bot keeps", () => {
    const html = render({
      ...accounts,
      accounts: accounts.accounts.map((a) =>
        a.id === "globex:team" ? { ...a, keptBy: "otto" } : a,
      ),
    });
    expect(html).not.toContain('<option value="globex/one@globex:team">');
    expect(html).toContain('<option value="acme/swift-2@acme:work">');
  });

  it("leaves the gateway's own bot out of Each bot, as every bot list does", () => {
    const html = render(accounts);
    expect(html).not.toContain(">Gateway bot<");
    expect(html).toContain(">Juniper<");
  });

  it.each(["2026.10.6", "2026.11.10"])(
    "reload off shows Save and restart on %s",
    (serverVersion) => {
      const html = render(
        { ...accounts, defaultsChange: change({ status: "held", restart: true }) },
        { ...admin, serverVersion },
      );
      expect(html).toContain("A restart interrupts running tasks.");
      expect(html).toContain(">Save and restart</button>");
      expect(restartWords(false).button).toBe("Save");
    },
  );

  it("labels Put back with the currently reported reload mode", () => {
    const html = render({
      ...accounts,
      defaults: { ...accounts.defaults!, reloadOff: true },
      defaultsChange: change({}),
    });
    expect(html).toContain("Put back Swift 1, on Acme · Work and restart");
    expect(html).toContain("A restart interrupts running tasks.");
  });

  it("displays the whole backup list and leaves an oversized list read-only", () => {
    const fallbacks = Array.from({ length: 17 }, (_, i) => `acme/backup-${i + 1}`);
    const html = render({ ...accounts, defaults: { ...accounts.defaults!, fallbacks } });
    expect(html).toContain("backup-17, Acme");
    expect(html).toContain("Lists with more than 16 backup models can&#x27;t be edited here.");
    expect(html).not.toContain('aria-label="Add a backup model"');
    expect(html).not.toContain(">Remove<");
  });

  it("resolves the gateway's alias and displays a stored thinking level outside the catalog", () => {
    const html = render({
      ...accounts,
      defaults: { ...accounts.defaults!, primary: "SWIFT", thinking: "adaptive" },
    });
    expect(html).toContain('<option value="SWIFT" selected="">Swift 1, Acme</option>');
    expect(html).toContain('<option value="adaptive" selected="">adaptive</option>');
    expect(html).toContain('<option value="high">high</option>');
  });

  it("skips expired and missing accounts in the default picker and shows backup models without account choices", () => {
    const html = render({
      ...accounts,
      accounts: accounts.accounts.map((account) => ({
        ...account,
        status: account.id === "globex:team" ? "expired" : account.status,
      })),
      defaults: { ...accounts.defaults!, fallbacks: [] },
    });
    expect(html).not.toContain('<option value="globex/one@globex:team">');
    expect(html).not.toContain('<option value="globex/one">');
    expect(html).toContain('<option value="acme/swift-2">Swift 2 · Acme</option>');
  });

  it("the other outcomes say what Clawtrate knows, and never that a restart failed", () => {
    expect(changeLine(change({ status: "notApplied" }), accounts)).toBe(
      "Saved. OpenClaw hasn't applied it yet.",
    );
    expect(changeLine(change({ status: "unconfirmed" }), accounts)).toBe(
      "Clawtrate couldn't confirm whether OpenClaw applied the change.",
    );
    expect(changeLine(change({ status: "restarting" }), accounts)).toBe(
      "OpenClaw is restarting to apply default model.",
    );
  });

  it("without admin, the controls can't be changed and the bar asks for admin", () => {
    const html = render(accounts, { ...admin, canAdmin: false, scopes: ["operator.read"] });
    expect(html).toContain("disabled");
    expect(html).toContain("Changing the models needs admin access.");
    // Nothing that looks pressable is shown for what can't be changed.
    expect(html).not.toContain(">Remove<");
  });

  it("a backup list OpenClaw takes from a file or a variable is read-only up front, its source behind an i", () => {
    const shown = (
      backupsFrom: NonNullable<NonNullable<AccountsState["defaults"]>["backupsFrom"]>,
    ) => render({ ...accounts, defaults: { ...accounts.defaults!, backupsFrom } });
    const file = shown({ kind: "file", from: "backups.json5" });
    expect(file).toContain(
      "These backups can&#x27;t be changed here: OpenClaw&#x27;s settings include another file.",
    );
    expect(file).toContain('aria-label="About where these backups come from"');
    // Closed, the "i" is its label alone: the name is read only once the card is open.
    expect(file).not.toContain('aria-describedby="models-backups-from"');
    expect(file).toContain(
      '<p class="info-tip-card" id="models-backups-from" role="note" hidden="">Included file: backups.json5</p>',
    );
    // The list is shown, with nothing to change it by.
    expect(file).toContain("Globex One, Globex");
    expect(file).not.toContain(">Remove<");
    expect(file).not.toContain('aria-label="Add a backup model"');
    const variable = shown({ kind: "variable", from: "BACKUP_LIST" });
    expect(variable).toContain(
      "These backups can&#x27;t be changed here: OpenClaw fills them in from a variable.",
    );
    expect(variable).toContain(">Variable: BACKUP_LIST</p>");
    expect(variable).not.toContain(">Remove<");
    expect(variable).not.toContain('aria-label="Add a backup model"');
    // An included file with no plain name to say: the line alone, no "i".
    const unnamed = shown({ kind: "file", from: null });
    expect(unnamed).toContain("OpenClaw&#x27;s settings include another file.");
    expect(unnamed).not.toContain("models-backups-from");
    expect(unnamed).not.toContain(">Remove<");
    const other = shown({ kind: "other", from: null });
    expect(other).toContain(
      "These backups can&#x27;t be changed here: OpenClaw&#x27;s settings don&#x27;t write them as a list.",
    );
    expect(other).not.toContain("About where these backups come from");
    expect(other).not.toContain(">Remove<");
    // A list written in the config itself is unchanged.
    const ordinary = render(accounts);
    expect(ordinary).not.toContain("can&#x27;t be changed here");
    expect(ordinary).not.toContain("models-backups-from");
    expect(ordinary).toContain(">Remove<");
    expect(ordinary).toContain('aria-label="Add a backup model"');
  });

  it("offers no Remove for a backup longer than the bridge takes", () => {
    const long = `acme/${"x".repeat(600)}`;
    const html = render({
      ...accounts,
      defaults: { ...accounts.defaults!, fallbacks: ["globex/one@globex:team", long] },
    });
    expect(html).toContain('aria-label="Remove Globex One, Globex from the backups"');
    expect(html.match(/>Remove</g)).toHaveLength(1);
  });

  it("says a bot is waiting for the gateway to apply a change instead of naming the default model", () => {
    const html = render({
      ...accounts,
      bindings: [
        {
          botId: "otto",
          primary: null,
          provider: null,
          model: null,
          account: null,
          mode: "waiting",
          fallbacks: null,
          suffixLost: false,
          accountMissing: false,
          effort: null,
          order: null,
          evidence: {
            status: "none",
            checkedAt: 1,
            lastMatchAt: null,
            lostAt: null,
            readSeq: null,
            attemptSeq: null,
            startedSeq: null,
            readGateway: null,
            providerRead: false,
            error: null,
          },
          fallbacksUnwritten: false,
        },
      ],
    });
    expect(html).toContain("Waiting for the gateway to apply a change");
    expect(html).not.toContain("The default:");
  });
});

describe("Accounts' Default model row", () => {
  it("is the model's name with its account's label, and never an id, visible or spoken", () => {
    expect(defaultModelName(accounts)).toBe("Swift 1, on Work");
    // The same account with no label: its provider, not "acme:work".
    const unlabeled = {
      ...accounts,
      accounts: accounts.accounts.map((each) =>
        each.id === "acme:work" ? { ...each, label: null } : each,
      ),
    };
    expect(defaultModelName(unlabeled)).toBe("Swift 1, Acme");
    expect(defaultModelName(unlabeled)).not.toContain("acme:work");
    // A model the catalog doesn't know is named by its model, still without the account's id.
    expect(
      defaultModelName({
        ...accounts,
        defaults: { ...accounts.defaults!, primary: "initech/unlisted@initech:lab" },
      }) ?? "",
    ).not.toContain("initech:lab");
    expect(defaultModelName({ ...accounts, defaults: null })).toBeNull();
  });
});
