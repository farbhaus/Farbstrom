---
name: release
description: Cut a new Farbstrom release end to end — choose the version, write its CHANGELOG.md entry, bump the version files, commit, push a signed vX.Y.Z tag, and watch CI publish the Docker image and the GitHub Release. Use when the user says "make a new release", "cut a release", "release 1.4.2", "ship a new version", or types /release.
---

# Releasing Farbstrom

A release is a signed `vX.Y.Z` tag on `main`. Pushing it runs
`.github/workflows/docker-single.yml`, which:

1. refuses the tag unless it is on `main`, the four version files say the same
   version (`scripts/bump-version.sh --check`), and `CHANGELOG.md` has a
   `## vX.Y.Z` section (`scripts/release-notes.sh`). A refusal publishes nothing;
2. pushes `farbhaus/farbstrom:vX.Y.Z`, `:vX.Y` and `:latest` to Docker Hub;
3. creates the GitHub Release from that changelog section, plus a compare link
   to the previous tag (job `release`);
4. commits refreshed third-party notices to `main` (job `notices`).

So the only things written by hand are the version number and the changelog
entry. Everything below is the procedure.

The user asking for a release is the go-ahead to commit, push `main` and push
the tag **for that release**. It does not cover deleting or moving a tag,
force-pushing, or editing a published release; ask before any of those. Never
add a `Co-Authored-By` or any other AI attribution to the commit.

## 1. Preflight — stop and report if any check fails

```bash
git fetch origin --tags
git status --porcelain          # must be empty
git branch --show-current       # must be main
git rev-list --count HEAD..origin/main   # pull --ff-only if > 0
git rev-list --count origin/main..HEAD   # must be 0: nothing unpushed you didn't make for this release
git rev-list --count origin/main..origin/dev   # if > 0, dev has work main lacks: ask whether to merge it first
prev=$(git describe --tags --abbrev=0 --match 'v*.*.*' origin/main)
git log --no-merges --format='%h %s' "$prev"..origin/main
```

- If the only commits since `$prev` are the notices refresh
  (`chore(licenses): …`), there is nothing to release: say so and stop.
- CI must be green on `main`'s head:
  `gh run list --commit "$(git rev-parse origin/main)" --json workflowName,status,conclusion`.
  A run still going: wait for it (`gh run watch <id> --exit-status`). A failure:
  stop and report it; do not release over red CI.

## 2. Choose the version

If the user named one, use it. Otherwise, from the commits since `$prev`:

- **minor** (`1.4.0 → 1.5.0`) when anything new reaches users or operators: a
  `feat` commit, a new setting, a new env var, a new endpoint;
- **patch** (`1.4.0 → 1.4.1`) when it is only fixes, dependency bumps,
  refactors, docs or CI;
- **major** only when the user asks for it.

Don't ask the user to confirm the number; state it in the final report.

## 3. Write the changelog entry

Read every commit since `$prev`: full messages
(`git log --no-merges --format='%h %s%n%n%b' "$prev"..origin/main`), and the
diff of any commit whose subject doesn't make the user-visible effect clear.
Then insert a section into `CHANGELOG.md` directly below the intro paragraph,
above the previous release:

```markdown
## v1.4.1 — 2026-12-14

* **Admin dashboard.** The OME Logs panel's Copy button takes the last 5 minutes to 8 hours of the log as plain text.
* **Stream Keys.** The tab shows ingest URLs only; the playback URL buttons are gone, since SRT playback needs a signed, short-lived link.
* **Viewer.** A solo, muted self tile no longer clips its empty-state text.
* Dependency updates: OvenPlayer 0.11.0, livekit-client 2.26.3, and Rust crates and GitHub Actions.
```

The date is today's, in UTC (`date -u +%F`).

The readers are people who run a Farbstrom deployment or use one, reading
on a public GitHub page. Write for them:

- One bullet per change someone would notice, with a bold lead naming the area
  (Viewer, Admin, Room, Stream Keys, Farbplay, Security, Deployment, …),
  then what changed in plain words. Say what it does now, not how the code
  changed. Cite the GitHub issue as `(#263)` when the commit names one.
- Security fixes get their own bullet, lead **Security.**, saying what was
  exposed and to whom, without a recipe for exploiting it.
- Collapse every dependency bump into one closing line. Name the three player
  libraries (OvenPlayer, hls.js, livekit-client) and the four components (OME,
  LiveKit, Caddy, Valkey) with their new versions when they moved, since those
  change what viewers run. Everything else is "Rust crates", "npm packages",
  "GitHub Actions".
- Leave out what no reader can notice: CLAUDE.md and other docs-only commits,
  test-only changes, notices refreshes, version bumps, CI changes that don't
  change what gets published.
- Add an **Upgrading:** paragraph only when an operator must do something
  beyond pulling the image: a new or renamed env var, a new port to open, a
  one-time manual step, a change in what `.env` must contain. Omit it otherwise.
- Terse: state the change and stop. No marketing language, no "we're excited".
- Don't name competing or comparable products.

Check what the GitHub Release will show:

```bash
./scripts/release-notes.sh vX.Y.Z
```

## 4. Bump, commit, tag, push

```bash
./scripts/bump-version.sh X.Y.Z
git add CHANGELOG.md backend/Cargo.toml backend/Cargo.lock frontend/package.json frontend/package-lock.json
git commit -m "release vX.Y.Z"
git push origin main
git tag -s vX.Y.Z -m "vX.Y.Z"     # tags are SSH-signed (tag.gpgSign); -m keeps the editor shut
git push origin vX.Y.Z
```

The commit and the tag are signed by the user's git config. If signing fails,
stop and report it. Don't pass `--no-sign` or `--no-gpg-sign`.

## 5. Watch it publish

```bash
gh run list --workflow docker-single.yml --branch vX.Y.Z -L 1 --json databaseId,status
gh run watch <id> --exit-status       # the image build takes a while: run it in the background
gh release view vX.Y.Z --json url -q .url
git pull --ff-only                    # picks up the notices job's commit, if it made one
```

If the run fails:

- **A refusal step** (not on main / version files / changelog entry): nothing
  was published. Fix it on `main`, then tell the user the tag has to be moved to
  the fixed commit (delete and re-push it). Ask before doing that.
- **The `release` job** after the image went out: the image is live without a
  release. Fix the cause, then `gh run rerun <id> --failed`.
- **The build itself**: report the failing step and its log
  (`gh run view <id> --log-failed`). Don't retry blindly.

## 6. Report

Say which version was released and why that number, give the GitHub Release URL,
and list the image tags published (`farbhaus/farbstrom:vX.Y.Z`, `:vX.Y`,
`:latest`). Production is updated by the user (`make update` on the host, after
moving `FARBSTROM_TAG` if it is pinned). Never run it yourself.
