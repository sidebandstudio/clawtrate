# Contributing

Clawtrate is young and moves fast. A small team builds most of it, a lot of it with coding agents, against a plan that is public down to the last issue. Help is welcome. This page explains how to take part without building something twice or colliding with work that is already under way.

## Where things stand

- Clawtrate is in beta on macOS. Windows builds are not published yet, and the iPhone app is in development in `apps/mobile` on `main` with no release yet.
- The app runs bots on its own engine (`packages/engine`), which drives the agent program a person already has, Claude Code or Codex. [docs/engine-v2.md](docs/engine-v2.md) describes it. The remaining legacy gateway code is being phased out; build nothing new on it.
- Open work is tracked in GitHub issues.
- Done means a passing automated check whose title names the behavior. Existing checks keep their `F-NNN` ids as plain names, and new checks start with their issue number (`#3035: ...`). `test/parity.test.ts` checks that titled ids are well-formed and that files naming ids do not skip tests.
- The maintainers merge their own work once its checks pass. Review time for outside pull requests is limited for now, so talk on the issue before you start anything large.

## Picking something to work on

Issues marked `help wanted` are written so that someone new can start from the issue text alone. Comment on an open issue before you start, with a short plan, and a maintainer assigns it to you.

For a bug, open a bug report. For something new, open an idea first. A pull request for a feature that has no agreed issue may be closed.

## Setup

You need Node.js 26 and pnpm 11. No agent program is needed: the checks and the web preview run a scripted agent in place of Claude Code and Codex.

```bash
pnpm install
pnpm exec playwright install chromium   # once, for the end-to-end and visual tests
pnpm preview:web                        # the interface on an engine of its own
```

[docs/development](docs/development/README.md) covers the web preview, the desktop app, the tests and packaging. On Windows, clone with `git clone -c core.autocrlf=false` to keep the LF line endings that oxfmt checks.

Never point a check or a development run at your own agent programs, their homes or their sign-ins. Stop only processes you started, by PID.

## Checks

Run `pnpm check:changed` while you work. It checks the files on your branch, including edits you haven't committed. Use `pnpm check:changed --plan` to see the commands first.

Run `pnpm ci:plan --committed` before you push to see which GitHub jobs your commits will start and why. Leave out `--committed` to include local edits and new files.

Run the full checks before handing over your work.

```bash
pnpm lint        # oxlint and oxfmt
pnpm typecheck
pnpm test        # unit tests
pnpm e2e:engine  # end-to-end tests: the app on an engine of its own, with the scripted agent
pnpm visual      # the fixture mode's screens: their words, rule checks and behavior (no Docker)
```

The screenshot tests gate on each screen's text record (`.aria.yml` in `visual/baselines/linux/`) and rule checks, with no picture: `pnpm visual:update <spec>` writes the records, and the `pictures` label on a pull request makes pictures to look at. [Testing](docs/development/testing.md) explains what each check covers and what CI runs.

## Signing and releases

CI packages macOS builds with an ad hoc signature and Windows builds without a signature. The owner runs the packaging scripts with signing credentials for a release. Enabled macOS notarization submits the build to Apple. The owner publishes releases separately. These are the variables, all read at build time only; never commit their values:

- macOS signing: `CSC_LINK` and `CSC_KEY_PASSWORD` (set empty for a certificate without a password), or `CSC_NAME`.
- macOS notarizing, with signing on, one complete set: `APPLE_API_KEY`, `APPLE_API_KEY_ID` and `APPLE_API_ISSUER`; or `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID`; or `APPLE_KEYCHAIN_PROFILE`, optionally with `APPLE_KEYCHAIN`.
- Windows signing: `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD` (or `CSC_LINK` and `CSC_KEY_PASSWORD` on Windows).
- The update feed: `CLAWTRATE_UPDATE_FEED_URL`, an `https` address such as `https://updates.example/clawtrate/feed.json`, and `SOURCE_DATE_EPOCH`, the build's release date in seconds.

[Packaging](docs/development/packaging.md#signing-and-notarizing) says what each does, and [docs/decisions.md](docs/decisions.md#updates-and-release-signing) what an update verifies.

## Pull requests

One issue, one pull request. Start the body with `Closes #123`, or `Part of #123` when the issue needs more than one pull request. Smaller pull requests merge sooner. Every pull request gets a `size:` label, from XS to XXL, so you can see how big yours is.

A draft runs only the quick checks: format, lint, types and unit tests. Mark it ready, or add the `full checks` label, to run everything.

Maintainers add ready pull requests to the [merge queue](https://github.com/sidebandstudio/clawtrate/queue/main). GitHub checks your change with the latest `main` and the entries ahead of it. You can leave your branch alone when `main` moves. If GitHub reports a conflict, merge `main` into your branch, resolve the conflict and run the checks again. If a queue check fails, open the failed run on the queue commit. The branch can still show green.

`main` gets one squashed commit per pull request, and its whole message is the pull request's title with its number. Write the title for someone reading the history a year from now, who sees nothing else.

The title says what changes for the person using Clawtrate, in plain words and under 72 characters, after a type: `feat`, `fix`, `docs`, `test`, `ci`, `refactor` or `chore`.

| Good                                                      | Not like this                                                                                       |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `feat: watch a bot's browser and take control`            | `fix(core): guard the lease generation in releaseControl`                                           |
| `fix: a stopped run no longer restarts after a reconnect` | `Merge the engine follow-up: Stop on every path, checks that wait on the gateway's own state, and…` |
| `docs: explain how to add a scenario`                     | `Update files`                                                                                      |

Describe the problem in a sentence or two, then explain the change and how you checked it. Use short, plain sentences, and delete the template's comments. An interface change shows its before and after. The visual records it updates under `visual/baselines/` do that. When it changes no record, before and after screenshots at desktop and phone width do it instead, uploaded to the pull request body and never committed to the repository.

CodeRabbit reviews every pull request into `main` that is not a draft. Its comments are advice: check each one against the code, fix the real ones, and reply with the reason when one is wrong. Nothing waits on it.

You are responsible for every line you submit. Read the diff before opening the pull request. Keep co-author trailers, "generated with" lines and tool credits out of commit messages and pull request titles.

## Publication

The repository is public, so every commit, pull request and issue is published. Commit no secrets or tokens, no private hostnames or IP addresses, no usernames or home-directory paths, no email addresses and no personal data. The same goes for pull request titles and bodies. Describe Clawtrate on its own terms: never describe a feature as matching, copying or improving on another product, whether that product is named or not. Naming what Clawtrate works with, such as Claude Code, Codex, OpenClaw and T3 Code, is fine. Clawtrate is an independent project and is not affiliated with OpenClaw. Third-party logos, icons and SVGs are welcome in the apps, documentation and website. The sources for model provider logos are in `packages/ui/src/bots/logos/SOURCES.md`. Commits on your branch are small and describe the change.

## Security

Report security problems privately, as [SECURITY.md](SECURITY.md) describes, and never in a public issue.

## License and credits

Clawtrate is MIT licensed, and so is everything you contribute to it. When you add or update ported code, third-party marks, embedded fonts, or runtime dependencies, update `tools/credits/manual.json` when needed and run `pnpm credits:build` to refresh [CREDITS.md](CREDITS.md), [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), and the shipped app notices.
