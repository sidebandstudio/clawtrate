// OpenClaw's own settings (docs/design/gateway-settings.md section 3), as two pages of Settings:
// Models, behind Accounts' "Default model", and All OpenClaw settings, behind the Gateway's
// "OpenClaw settings". Changes that restart OpenClaw wait in the foot of both, whichever page
// they were made on, for one Save and restart (section 7).

import { type AccountsState, type Bot, type ConnectionState, type HostInfo } from "@clawtrate/core";
import type { SectionView } from "./AccountsSection.tsx";
import { useAllSettingsPart } from "./AllSettings.tsx";
import { useModelsSection } from "./ModelsSection.tsx";
import { useSettingsFoot } from "./SettingsFoot.tsx";

/** The Gateway's row, and its page's heading. */
export const OPENCLAW_SETTINGS_NAME = "OpenClaw settings";

type Page = Pick<SectionView, "body" | "foot">;

export function useOpenClawPages(options: {
  accounts: AccountsState;
  bots: readonly Bot[];
  connection: ConnectionState;
  info: HostInfo;
  announce: (text: string) => void;
  /** All OpenClaw settings is the page shown: only then is the gateway's schema read. */
  allShown: boolean;
  showGatewayBot?: boolean;
}): { models: Page; all: Page } {
  const models = useModelsSection({ ...options, toNav: null });
  const all = useAllSettingsPart({ ...options, active: options.allShown });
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
  return { models: withGathered(models), all: withGathered(all) };
}
