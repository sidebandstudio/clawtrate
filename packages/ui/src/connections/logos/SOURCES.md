# Where each logo came from

## Google

Google's own files, taken from Google on 2026-12-22 and kept byte for byte. They are shown with `<img>`, never recoloured, cropped, reshaped or redrawn.

| File           | Mark            | Source                                                                                                                        |
| -------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `google-g.png` | Google "G"      | https://www.gstatic.com/images/branding/productlogos/googleg_gradient/v1/web-96dp/logo_googleg_gradient_color_2x_web_96dp.png |
| `gmail.svg`    | Gmail           | https://www.gstatic.com/images/branding/productlogos/gmail_2026/v2/web/192px.svg                                              |
| `calendar.svg` | Google Calendar | https://www.gstatic.com/images/branding/productlogos/calendar_2026/v2/web/192px.svg                                           |

The "G" is the one Google's sign-in branding guidelines ask for (https://developers.google.com/identity/branding-guidelines). The Gmail and Calendar marks are the ones Google shows for each product on https://workspace.google.com/products/gmail/. Each mark belongs to Google LLC and is shown only to identify the Google account and the product a permission is for. The credit is tracked in [`tools/credits/manual.json`](../../../../../tools/credits/manual.json) and generated into [`THIRD_PARTY_NOTICES.md`](../../../../../THIRD_PARTY_NOTICES.md) by `pnpm credits:build`.

The "G" also stands on the Continue with Google button, which keeps the light button's colours from the same guidelines in every theme: a white fill, a `#747775` line and `#1f1f1f` letters.

## Slack and Discord

Each service's own file, taken on 2026-12-22 with no sign-in and no terms to accept, and kept byte for byte. They are shown with `<img>`, never recoloured, cropped, reshaped or redrawn, and always beside the service's name.

| File          | Mark                    | Source                                                                                                                                                                                                 |
| ------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `slack.svg`   | Slack icon, full colour | `SLA-Slack-icon-RGB.svg`, from the logo collection https://salesforce.widencollective.com/c/yn6bxnam that https://slack.com/media-kit links to                                                         |
| `discord.svg` | Discord symbol, Blurple | `Discord_Symbol_Color/Discord-Symbol-Blurple.svg`, in https://cdn.discordapp.com/assets/content/a736b95923ddbc155e828651c92471292e40727655d770a06cec89c48ba0b41f.zip from https://discord.com/branding |

Slack's rules are at https://slack.com/terms-of-service/slack-brand: the icon keeps its colours and shape and has clear space around it, so it is drawn smaller than its tile. Discord's are at https://discord.com/branding: the symbol is shown only where the Discord name is clearly visible, in its own colour, unchanged. Each mark belongs to its owner, Slack Technologies, LLC or Discord Inc., and is shown only to say which service a bot is linked to. The credit is tracked in [`tools/credits/manual.json`](../../../../../tools/credits/manual.json) with the Google one.
