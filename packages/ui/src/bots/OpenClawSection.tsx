// OpenClaw's own settings (docs/design/gateway-settings.md section 3): Models, behind Accounts'
// "Default model". Changes that restart OpenClaw wait in the foot for one Save and restart
// (section 7).

import { type AccountsState, type Bot, type ConnectionState, type HostInfo } from "@clawtrate/core";
import type { SectionView } from "./AccountsSection.tsx";
import { useModelsSection } from "./ModelsSection.tsx";
import { useSettingsFoot } from "./SettingsFoot.tsx";

type Page = Pick<SectionView, "body" | "foot">;

export function useOpenClawPages(options: {
  accounts: AccountsState;
  bots: readonly Bot[];
  connection: ConnectionState;
  info: HostInfo;
  announce: (text: string) => void;
  allShown?: boolean;
  showGatewayBot?: boolean;
}): { models: Page; all: Page } {
  const models = useModelsSection({ ...options, toNav: null });
  const gathered = useSettingsFoot(options);
  const withGathered = (page: Page): Page => ({
    body: page.body,
    foot:
      gathered && page.foot ? (
        <>
          {gathered}
          {page.foot}
        </>
      ) : (
        (gathered ?? page.foot)
      ),
  });
  return { models: withGathered(models), all: { body: null, foot: gathered } };
}
