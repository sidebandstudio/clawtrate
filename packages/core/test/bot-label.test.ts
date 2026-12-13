// A bot's label, the line under its name (F-039): `identity.theme` in the bot's config entry,
// written with one `config.patch` held to the config's hash. The answers are as development
// gateways gave them on OpenClaw 2026.10.6 and 2026.11.12: `agents.update` refuses `theme`
// ("unexpected property 'theme'"), a patch with a stale hash is refused with "config changed since
// last load; re-run config.get and retry", a merge `null` takes the label away, and `agents.list`
// shows the config's label at once.

import { describe, expect, it } from "vitest";
import {
  LabelChangedError,
  MAX_BOT_LABEL_CHARS,
  plainLabel,
  saveBotLabel,
  type LabelContext,
} from "../src/bot-label.ts";

const STALE = "config changed since last load; re-run config.get and retry";

function gateway(theme: string | null = null) {
  const state = {
    theme,
    hash: 1,
    patches: [] as Array<{ raw: unknown; baseHash: unknown }>,
    /** Runs before the next patch compares: another write to the config, say. */
    meddle: null as null | (() => void),
    /** The connection changed: nothing more may be sent. */
    gone: false,
  };
  const entry = () => ({
    name: "Pip",
    identity: { name: "Pip", ...(state.theme === null ? {} : { theme: state.theme }) },
  });
  const ctx: LabelContext = {
    request: async (method, raw) => {
      const params = raw as Record<string, unknown>;
      if (method === "config.get")
        return { hash: `h${state.hash}`, config: { agents: { entries: { pip: entry() } } } };
      if (method === "config.patch") {
        state.patches.push({ raw: JSON.parse(String(params.raw)), baseHash: params.baseHash });
        state.meddle?.();
        state.meddle = null;
        if (params.baseHash !== `h${state.hash}`) throw new Error(STALE);
        const patch = JSON.parse(String(params.raw)) as {
          agents: { entries: Record<string, { identity: { theme: string | null } }> };
        };
        state.theme = patch.agents.entries.pip!.identity.theme;
        state.hash += 1;
        return { ok: true };
      }
      throw new Error(`unexpected ${method}`);
    },
    sameConnection: (sent) => {
      if (state.gone) throw new Error(sent ? "changed after send" : "changed");
    },
    refreshBots: async () => [{ id: "pip", theme: state.theme }],
  };
  return { state, ctx };
}

describe("F-039: a bot's label", () => {
  it("F-039: a label is saved with one config.patch of the bot's identity.theme, held to the config's hash", async () => {
    const gw = gateway();
    const saved = await saveBotLabel(gw.ctx, "pip", "  Research   help ", null);
    expect(saved).toEqual({ label: "Research help", confirmed: true });
    expect(gw.state.patches).toEqual([
      {
        raw: { agents: { entries: { pip: { identity: { theme: "Research help" } } } } },
        baseHash: "h1",
      },
    ]);
  });

  it("F-039: an emptied field takes the label away", async () => {
    const gw = gateway("Research help");
    const saved = await saveBotLabel(gw.ctx, "pip", "   ", "Research help");
    expect(saved).toEqual({ label: null, confirmed: true });
    expect(gw.state.patches[0]!.raw).toEqual({
      agents: { entries: { pip: { identity: { theme: null } } } },
    });
    expect(gw.state.theme).toBeNull();
  });

  it("F-039: a label changed elsewhere while the person typed is said and not overwritten", async () => {
    const gw = gateway("Writing");
    const saving = saveBotLabel(gw.ctx, "pip", "Research help", "Planning");
    await expect(saving).rejects.toBeInstanceOf(LabelChangedError);
    await expect(saveBotLabel(gw.ctx, "pip", "Research help", "Planning")).rejects.toThrow(
      "The label was changed elsewhere to Writing. Press Enter to use yours.",
    );
    await expect(saveBotLabel(gw.ctx, "pip", "Research help", null)).rejects.toMatchObject({
      now: "Writing",
    });
    expect(gw.state.patches).toEqual([]);
    expect(gw.state.theme).toBe("Writing");
  });

  it("F-039: a config changed meanwhile for another reason is read again, and the patch sent again held to the new hash", async () => {
    const gw = gateway();
    gw.state.meddle = () => (gw.state.hash += 1);
    const saved = await saveBotLabel(gw.ctx, "pip", "Research help", null);
    expect(saved.confirmed).toBe(true);
    expect(gw.state.patches.map((each) => each.baseHash)).toEqual(["h1", "h2"]);
  });

  it("F-039: a label taken away elsewhere meanwhile isn't put back by the patch sent again", async () => {
    const gw = gateway("Planning");
    gw.state.meddle = () => {
      gw.state.theme = null;
      gw.state.hash += 1;
    };
    await expect(saveBotLabel(gw.ctx, "pip", "Research help", "Planning")).rejects.toThrow(
      "The label was taken away elsewhere. Press Enter to use yours.",
    );
    expect(gw.state.patches).toHaveLength(1);
    expect(gw.state.theme).toBeNull();
  });

  it("F-039: a label changed elsewhere by a single space, met on a stale hash, is said and not written over", async () => {
    const gw = gateway("Research help");
    gw.state.meddle = () => {
      gw.state.theme = "Research  help";
      gw.state.hash += 1;
    };
    await expect(saveBotLabel(gw.ctx, "pip", "Planning", "Research help")).rejects.toThrow(
      "The label was changed elsewhere to Research  help. Press Enter to use yours.",
    );
    expect(gw.state.patches).toHaveLength(1);
    expect(gw.state.theme).toBe("Research  help");
  });

  it("F-039: the connection is checked as the patch leaves: changed after the read, nothing is patched", async () => {
    const gw = gateway();
    let checks = 0;
    gw.ctx.sameConnection = () => {
      checks += 1;
      if (checks >= 3) throw new Error("changed");
    };
    await expect(saveBotLabel(gw.ctx, "pip", "Research help", null)).rejects.toThrow("changed");
    expect(gw.state.patches).toEqual([]);
  });

  it("F-039: the same label sends nothing", async () => {
    const gw = gateway("Planning");
    expect(await saveBotLabel(gw.ctx, "pip", " Planning ", "Planning")).toEqual({
      label: "Planning",
      confirmed: true,
    });
    expect(gw.state.patches).toEqual([]);
  });

  it("F-039: a label past its bound is refused before anything is read", async () => {
    const gw = gateway();
    await expect(
      saveBotLabel(gw.ctx, "pip", "x".repeat(MAX_BOT_LABEL_CHARS + 1), null),
    ).rejects.toThrow(`A label is at most ${MAX_BOT_LABEL_CHARS} characters.`);
    expect(gw.state.patches).toEqual([]);
    expect(await saveBotLabel(gw.ctx, "pip", "x".repeat(MAX_BOT_LABEL_CHARS), null)).toMatchObject({
      confirmed: true,
    });
  });

  it("F-039: nothing is sent once the connection the field was read on has changed", async () => {
    const gw = gateway();
    gw.state.gone = true;
    await expect(saveBotLabel(gw.ctx, "pip", "Research help", null)).rejects.toThrow("changed");
    expect(gw.state.patches).toEqual([]);
  });

  it("F-039: a refusal for any other reason is said as the gateway says it, and not sent again", async () => {
    const gw = gateway();
    gw.ctx.request = async (method) => {
      if (method === "config.get")
        return { hash: "h1", config: { agents: { entries: { pip: { identity: {} } } } } };
      gw.state.patches.push({ raw: null, baseHash: null });
      throw new Error("missing scope: operator.admin");
    };
    await expect(saveBotLabel(gw.ctx, "pip", "Research help", null)).rejects.toThrow(
      "missing scope: operator.admin",
    );
    expect(gw.state.patches).toHaveLength(1);
  });

  it("F-039: a label is one plain line", () => {
    expect(plainLabel(`  a\nb\t c${String.fromCharCode(0x202e)}  `)).toBe("a b c");
    expect(plainLabel(" \n ")).toBeNull();
  });
});
