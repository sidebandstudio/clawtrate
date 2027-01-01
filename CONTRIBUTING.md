# Contributing

Clawtrate is young and moves fast. A small team builds most of it, a lot of it with coding agents, against a plan that is public down to the last issue. Help is welcome. This page explains how to take part without building something twice or colliding with work that is already under way.

## Where things stand

- Clawtrate is in beta on macOS, and on the iPhone through TestFlight. Windows builds are not published yet.
- Open work is tracked in GitHub issues.
- The maintainers merge their own work once its checks pass. Review time for outside pull requests is limited for now, so talk on the issue before you start anything large.

[AGENTS.md](AGENTS.md) has the rules every change follows, for people and coding agents alike. Read it first. It covers privacy, credentials and approvals, how to stay clear of your own agent programs, [when work is done](AGENTS.md#done-means-a-passing-check) and [where code lives](AGENTS.md#where-code-lives).

## Picking something to work on

Issues marked `help wanted` are written so that someone new can start from the issue text alone. Comment on an open issue before you start, with a short plan, and a maintainer assigns it to you.

For a bug, open a bug report. For something new, open an idea first. A pull request for a feature that has no agreed issue may be closed.

## Setup

You need Node.js 26 and pnpm 11. No agent program is needed: the checks, the web preview and `pnpm desktop` run a scripted agent in its place.

```bash
pnpm install
pnpm exec playwright install chromium   # once, for the end-to-end and visual tests
pnpm preview:web                        # the interface on an engine of its own
pnpm desktop                            # the desktop app on an engine of its own
```

[Developing Clawtrate](docs/development/README.md) says more about both. On Windows, clone with `git clone -c core.autocrlf=false` to keep the LF line endings that oxfmt checks.

Never point a check or a development run at your own agent programs, their homes or their sign-ins. Stop only processes you started, by PID. [AGENTS.md](AGENTS.md#the-three-ways-to-hurt-yourself) says why.

## Checks

Run `pnpm check:changed` while you work. It checks the files on your branch, including edits you haven't committed. Run the affected browser specs by file while you edit. Collect the output and exit status of a running check before starting it again. Before you hand over your work, all of these must pass:

```bash
pnpm lint        # oxlint and oxfmt
pnpm typecheck
pnpm test        # unit tests
pnpm e2e:engine  # end-to-end tests: the app on an engine of its own, with the scripted agent
pnpm visual      # the fixture mode's screens: their words, rule checks and behavior (no Docker)
```

Some changes need one more:

- Packaging or the desktop app's main process: `pnpm check:packaged` ([Packaging](docs/development/packaging.md)).
- The iPhone app, on a Mac: `pnpm mobile:build`, then `pnpm mobile:check` ([The iOS app](docs/development/ios.md)).
- The words or layout of a screen: `pnpm visual:update <spec>` writes its text records. Read them before you commit. The `pictures` label on a pull request makes pictures to look at.

`pnpm ci:plan --committed` shows which jobs your commits would select on a ready pull request and why. Check the latest run on GitHub for live results. [Testing](docs/development/testing.md) explains what each check covers and what CI runs.

## Pull requests

One issue, one pull request. Start the body with `Closes #123`, or `Part of #123` when the issue needs more than one pull request. Smaller pull requests merge sooner. Every pull request gets a `size:` label, from XS to XXL, so you can see how big yours is.

On a draft, the main CI workflow runs the quick checks that apply. Other workflows have their own triggers. Mark the pull request ready or add the `full checks` label to run the rest of the CI plan. Packaged first run needs a ready pull request with matching changes.

Maintainers add ready pull requests to the [merge queue](https://github.com/sidebandstudio/clawtrate/queue/main). GitHub checks your change with the latest `main` and the entries ahead of it. Leave your branch alone when only `main` has moved. Pushing to catch up restarts the checks. If GitHub reports a conflict, merge `main` into your branch, resolve the conflict and run the checks again. Use a completion notification if your tools offer one. If a queue check fails, open the failed run on the queue commit. The branch can still show green.

`main` gets one squashed commit per pull request, and its whole message is the pull request's title with its number. Write the title for someone reading the history a year from now, who sees nothing else.

The title says what changes for the person using Clawtrate, in plain words and under 72 characters, after a type: `feat`, `fix`, `docs`, `test`, `ci`, `refactor` or `chore`. It names what someone can now do or what stops going wrong, not the function you changed.

| Good                                                      | Not like this                                                                                       |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `feat: watch a bot's browser and take control`            | `fix(core): guard the lease generation in releaseControl`                                           |
| `fix: a stopped run no longer restarts after a reconnect` | `Merge the engine follow-up: Stop on every path, checks that wait on the gateway's own state, and…` |
| `docs: explain how to add a scenario`                     | `Update files`                                                                                      |

Describe the problem in a sentence or two, then explain the change and how you checked it. Use short, plain sentences, and delete the template's comments.

An interface change shows its before and after. The visual records it updates under `visual/baselines/` do that. When it changes no record, before and after screenshots at desktop and phone width do it instead, uploaded to the pull request body and never committed to the repository.

CodeRabbit reviews every pull request into `main` that is not a draft. Its comments are advice: check each one against the code, fix the real ones, and reply with the reason when one is wrong. Nothing waits on it.

You are responsible for every line you submit. The repository is public, so every commit, pull request and issue is published the moment you push it. Before every push, read the diff, the title and the body against [what stays out of them](AGENTS.md#the-repository-is-public). Commits on your branch are small and describe the change. Keep co-author trailers, "generated with" lines and tool credits out of commit messages and pull request titles.

## Signing and releases

CI packages macOS builds with an ad hoc signature and Windows builds without a signature. Only the owner signs and publishes a release. The signing credentials are read from the environment at build time: never commit their values. [Packaging](docs/development/packaging.md#signing-and-notarizing) lists the variables, and [Desktop releases](docs/development/releases.md) has the owner's steps.

## Security

Report security problems privately, as [SECURITY.md](SECURITY.md) describes, and never in a public issue.

## License and credits

Clawtrate is MIT licensed, and so is everything you contribute to it. When you add or update ported code, third-party marks, embedded fonts, or runtime dependencies, update `tools/credits/manual.json` when needed and run `pnpm credits:build` to refresh [CREDITS.md](CREDITS.md), [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), and the shipped app notices. The sources for model provider logos are in `packages/ui/src/bots/logos/SOURCES.md`.
