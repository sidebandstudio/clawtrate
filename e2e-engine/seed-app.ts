import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import type { AppCollection, AppField, AppIcon, AppTint } from "../packages/core/src/index.ts";
import { openRecord } from "../packages/engine/src/index.ts";
import type { ScriptEngine } from "./script-engine.ts";

type App = {
  name: string;
  icon: AppIcon;
  tint: AppTint;
  collections: AppCollection[];
  html: string;
};

type Proposal = {
  note: string;
  html: string;
  adds?: { key: string; fields: AppField[] }[];
};

/** Start with the app already made. Only the creation check needs the temporary browser
 * that make_app and revise_app start to try each design. */
export async function seedApp(
  engine: ScriptEngine,
  botId: string,
  taskId: string,
  { html, ...app }: App,
  state: "unsaved" | "saved" | Proposal,
) {
  await engine.drop();
  const record = openRecord(join(engine.home, "record.sqlite"));
  let appId: string;
  try {
    const commit = (kind: string, payload: Record<string, unknown>) => {
      const { receipt } = record.commit({ id: kind, kind, at: Date.now(), payload });
      expect(receipt.error).toBeNull();
      return receipt.made;
    };
    appId = commit("app.make", { botId, taskId, ...app, kind: "html", source: html })[0]!;
    if (state !== "unsaved") commit("app.save", { appId });
    if (typeof state === "object") {
      const { html: source, ...proposal } = state;
      commit("app.revise", { botId, appId, ...proposal, kind: "html", source });
    }
  } finally {
    record.close();
  }
  await engine.back();
  return appId;
}

export async function openSavedApp(page: Page, url: string, name: string) {
  await page.goto(url);
  await page.getByRole("button", { name: "Apps", exact: true }).click();
  const view = page.getByTestId("apps-view");
  await view.getByTitle(name, { exact: true }).click();
  return view;
}
