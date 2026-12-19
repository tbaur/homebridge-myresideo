# Releasing

Releases are fully automated with [release-please](https://github.com/googleapis/release-please). Versions, `CHANGELOG.md`, git tags, GitHub Releases, and `npm publish` are all derived from commit messages — none are edited or run by hand.

## Flow

1. A branch is created and changes are committed.
2. A PR is opened with a **Conventional Commit title**. The title determines the next version when the PR is squash-merged into `main`:

   | PR title prefix | Example | Version bump |
   |---|---|---|
   | `fix:` | `fix: handle 401 during poll` | patch (0.1.0 → 0.1.1) |
   | `feat:` | `feat: add temperature sensor` | minor (0.1.0 → 0.2.0) |
   | `feat!:` / `fix!:` or a `BREAKING CHANGE:` footer | `feat!: drop Node 20` | major (0.1.0 → 1.0.0) |
   | `chore:`, `docs:`, `refactor:`, `test:`, `ci:` | `docs: fix typo` | no release |

3. The **Tests** workflow runs on the PR (matrix: Node 22, 24, 26, plus a security audit). The PR is squash-merged to `main`.
4. **release-please** opens or updates a **Release PR** titled `chore(main): release X.Y.Z`. It carries the version bump in `package.json` and the generated `CHANGELOG.md` entries. Multiple code PRs merged before a release are batched into one Release PR.
5. Merging the Release PR triggers the `release.yml` workflow, which:
   - creates the `vX.Y.Z` git tag,
   - publishes a GitHub Release with the changelog notes,
   - runs the `publish` job (install with `--ignore-scripts` → runtime audit → build → lint → test → `npm publish` with provenance) on Node 24.

A release therefore reduces to: merge the code PR(s), approve the Release PR's checks, then merge the Release PR.

## Approve the Release PR checks

The Release PR is authored by `github-actions[bot]`, because `release.yml` passes `github.token` to release-please. GitHub creates its checks but holds them until a user with write access approves.

**Approve the held runs before merging.** Either click "Approve and run" on the Release PR's Checks tab, or approve them from the command line:

```bash
gh api "repos/tbaur/homebridge-myresideo/actions/runs?status=action_required&per_page=30" --jq '.workflow_runs[].id'
gh api -X POST repos/tbaur/homebridge-myresideo/actions/runs/RUN_ID/approve
```

- GitHub documents the approve endpoint for forks from first-time contributors, but it also releases this gate. The v2.1.1 release used it.
- The approval does not stick. It is needed on every release, and again whenever release-please updates an open Release PR.
- **Merging without approving turns the runs red.** They finalise as `failure` with zero jobs and no logs. That means nobody approved them, not that anything broke.

This gate arrived with GitHub's [bot-created pull requests change](https://github.blog/changelog/2026-06-11-bot-created-pull-requests-can-run-workflows-if-approved/) and reached these repos in late August 2026. It applies to same-repo branches, not just forks, and has no repository-level opt-out. The only way to remove the step is to author the Release PR as a different identity, which needs a GitHub App or a PAT. Neither is set up here, and approving the runs is cheaper.

## Branch protection

`main` is protected with settings chosen to be compatible with the automated flow above:

- **Require a pull request before merging** (0 required approvals) — keeps direct pushes off `main` without blocking a solo maintainer.
- **Block force-pushes and deletions.**
- **`main` is protected** by the repository ruleset `main` (Settings → Rules → Rulesets): a PR is required (0 approvals) and merged by squash, force-pushes and deletions are blocked, and five checks from GitHub Actions must pass before a PR can merge: `test (22.x)`, `test (24.x)`, `test (26.x)`, `security` and `scan-pr / osv-scan`. The branch does not have to be up to date with `main` first. Nobody is on the bypass list, so a red check cannot be merged past, by the maintainer either. Renaming one of those jobs means updating the ruleset in the same change, or every PR waits on a check that never reports. A Release PR's checks are held until someone approves them, so it cannot merge before they pass. The `publish` job re-runs the runtime audit, build, lint and test before `npm publish`, so nothing ships untested.

> Required checks on the Release PR are now possible, because its runs do execute once approved. They would make approval mandatory instead of advisory. Removing the approval step altogether needs a GitHub App or a PAT.

## Publishing authentication

Publishing uses **npm Trusted Publishing (OIDC)** — there is no `NPM_TOKEN` secret. The package is linked to this repo's `release.yml` workflow on npmjs.com:

- Package → **Settings → Trusted Publisher** (Publishing access)
- GitHub Actions publisher: organization/user `tbaur`, repository `homebridge-myresideo`, workflow `release.yml`, no environment.

This link only needs to exist before the first Release PR is merged; it does not need to be reconfigured per release.

## Notes

- **PR titles drive releases.** With squash merges, the PR title becomes the commit release-please reads. `chore:`/`docs:`/`ci:` titles intentionally produce no release.
- **The Release PR's checks wait for approval.** They do not run on their own, and go red if the PR is merged first. See [Approve the Release PR checks](#approve-the-release-pr-checks). The code was already tested on its own PR, and the `publish` job builds, lints and tests again before publishing, so nothing ships untested.
- **Version source of truth** is `.release-please-manifest.json`. The `package.json` version is owned by release-please and is not hand-edited.
- Behavior is configured in `release-please-config.json`.

## Manual fallback

Manual publishing is rarely needed and bypasses CI provenance and manifest syncing. If unavoidable:

```bash
npm run clean && npm run build && npm run lint && npm test
npm publish --dry-run   # verify contents
npm publish             # requires npm login + OTP
```
