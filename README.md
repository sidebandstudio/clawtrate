<p align="center">
  <a href="https://clawtrate.dev/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/readme/cover-dark.webp">
      <img src=".github/readme/cover-light.webp" width="100%" alt="Clawtrate. Your agents, orchestrated.">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://clawtrate.dev/download/mac/"><strong>Download for Mac</strong></a> ·
  <a href="https://testflight.apple.com/join/eHGeScRV"><strong>iPhone on TestFlight</strong></a> ·
  <a href="https://clawtrate.dev/#demo">Try the demo</a> ·
  <a href="https://clawtrate.dev/integrations/">Integrations</a> ·
  <a href="https://clawtrate.dev/docs/">Docs</a> ·
  <a href="https://github.com/sidebandstudio/clawtrate/releases">Releases</a>
</p>

**Clawtrate** is a free, open-source Mac app for running your own team of bots. Give each bot a job and [see what it brings back](https://clawtrate.dev/#claws). Follow its work on your iPhone.

Choose [Claude Code](https://clawtrate.dev/integrations/#provider-claude), [Codex](https://clawtrate.dev/integrations/#provider-codex), [OpenCode](https://clawtrate.dev/integrations/#provider-opencode), [Kiro](https://clawtrate.dev/integrations/#provider-kiro), [pi](https://clawtrate.dev/integrations/#provider-pi), [Antigravity](https://clawtrate.dev/integrations/#provider-antigravity) or [GitHub Copilot](https://clawtrate.dev/integrations/#provider-copilot) for each bot. For [Gemini](https://clawtrate.dev/integrations/#provider-gemini), connect Google in OpenCode and select a Gemini model for your bot.

<a href="https://clawtrate.dev/#demo"><img width="100%" src=".github/readme/bakery.webp" alt="A baker asks Otto for an Instagram caption. With six of 18 guava rolls prepaid, the draft offers six boxes of two for $8 a box."></a>

[What happens when all 18 rolls are reserved?](https://clawtrate.dev/?held=18#demo) Change the count and read the new caption.

## Get started

[Download the signed Mac beta](https://clawtrate.dev/download/mac/) for Apple silicon or Intel, or use Homebrew. You’ll need macOS 13 or later.

```sh
brew install --cask sidebandstudio/tap/clawtrate
```

<details>
<summary>Install with curl</summary>

```sh
curl -fsSL https://clawtrate.dev/install.sh | sh
```

[Read the installer](site/install.sh)

</details>

1. Choose this Mac or [connect another computer](https://clawtrate.dev/docs/#other-machines) over SSH or with a setup code.
2. Sign in to your chosen agent program on that machine. Your sign-in stays with that program. Your provider’s rates and usage limits apply.
3. Create a bot, [import a starter](https://clawtrate.dev/docs/#import-bot-file) or [bring over bots from OpenClaw or Hermes](https://clawtrate.dev/docs/#import-bots). The originals stay in place.

To take a task with you, [install the iPhone beta on TestFlight](https://testflight.apple.com/join/eHGeScRV) and [connect it to your Mac](https://clawtrate.dev/docs/#iphone-beta).

## What would you hand off?

<a href="https://clawtrate.dev/#claws"><img src="site/media/agents-at-work.webp" width="100%" alt="Pip checks a floor plan, Otto photographs a box of guava rolls and Kit drafts a reply beside a camera."></a>

| Your day                                                              | What the bot gives you                                                                              |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| [Three apartment tours in a row](https://clawtrate.dev/#leasing)      | A CRM note and a personal follow-up for each renter, including the one who needs to measure a sofa. |
| [Two hours before the bakery closes](https://clawtrate.dev/#bakery)   | An Instagram caption for the boxes you can still sell after setting aside prepaid orders.           |
| [A gap in your photography calendar](https://clawtrate.dev/#outreach) | A reply to a local chef looking for a menu shoot, picked from the requests you saved on X.          |

[Try a starter bot](https://clawtrate.dev/#jobs) for research, inbox triage, meeting prep or a daily brief. Each bot has its own instructions, memory, skills and tasks. Set a schedule and decide when it should ask before changing files.

<a href="https://clawtrate.dev/#task-slack"><img src=".github/readme/threads.webp" alt="Otto works out how many boxes the bakery can sell in a team thread." width="100%"></a>

[Slack](https://clawtrate.dev/integrations/#slack) and [Discord](https://clawtrate.dev/integrations/#discord) are coming soon. A bot will reply when you mention it in a thread, and you can open the full task on your Mac or [paired iPhone](https://clawtrate.dev/integrations/#iphone).

## Where work happens

The [engine](docs/engine-v2.md) keeps tasks, files and history on the computer you choose. It runs the agent program installed there. That program sends the context it needs to its provider. [How Clawtrate handles your data](https://clawtrate.dev/privacy/)

## Run from source

With Node.js 26 and pnpm 11 installed, run these commands in a checkout.

```sh
pnpm install
pnpm preview:web
```

Open the private link it prints. The web preview and `pnpm desktop` use a scripted agent, so you can explore without a subscription.

[Development](docs/development/README.md) · [Design decisions](docs/decisions.md) · [All docs](docs/README.md) · [Contributing](CONTRIBUTING.md) · [Report a security issue privately](SECURITY.md)

## License and credits

[MIT](LICENSE). Clawtrate includes code ported from [OpenClaw](https://github.com/openclaw/openclaw) and [T3 Code](https://github.com/pingdotgg/t3code), both MIT licensed. Thanks to their maintainers and everyone listed in [CREDITS.md](CREDITS.md). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for licenses.

Clawtrate is independent of OpenClaw, T3 Code, Anthropic and OpenAI.
