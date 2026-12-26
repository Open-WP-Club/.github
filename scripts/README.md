# Repository automation

The scripts in this directory power the scheduled GitHub Actions workflows.
They require Node.js 24 or newer and intentionally use only built-in Node APIs,
so there are no runtime packages to install or audit.

## Product catalog

`update-catalog.mjs` uses a paginated GraphQL query to fetch up to 100 public,
non-fork, non-archived repositories per API call, then writes the shared
`catalog.json` and refreshes the generated sections in `profile/README.md`. The
product catalog workflow runs it every hour, so a new release reaches Plugin Hub
sites within the hour without any per-repository setup; a run without changes
costs one GraphQL query and commits nothing. The weekly traffic job runs it as
well, and it can be run manually for an immediate refresh.

For plugins, the catalog also carries what Plugin Hub uses to verify and gate a
release (`scripts/release-metadata.mjs`):

- `sha256`: the digest GitHub computed for the package Plugin Hub installs,
  `{repository}.zip` or the release's only .zip asset. It arrives with the same
  query, so it costs nothing. Releases with several .zip assets, or with only
  the source zipball, get no checksum, because it could describe another file.
- `requires`, `tested`, `requires_php`: read from `readme.txt` at the release
  tag, or from the plugin file header when there is no readme.txt. Each
  release is read once; `data/release-metadata.json` remembers it, so later
  runs send no extra request until a new release is published.
- `yanked`, `abandoned`, `replaced_by`, and corrections of the requirements
  come from `data/product-overrides.json`, for example:

```json
"demo-plugin": {
  "yanked": { "1.4.0": "Deletes settings on update; use 1.4.1." },
  "abandoned": "No longer developed.",
  "replaced_by": "better-demo-plugin"
}
```

```sh
GITHUB_TOKEN="$(gh auth token)" ORGANIZATION=Open-WP-Club \
  node scripts/update-catalog.mjs
```

`catalog.json` is the single source of truth for the organization profile,
website, `plugin-hub`, and every other consumer. There is no CSV feed anymore
— read `catalog.json` directly (raw URL:
`https://raw.githubusercontent.com/Open-WP-Club/.github/main/catalog.json`).

Classification is automatic. Repository topics such as `desktop-app`,
`mobile-app`, `electron-app`, `react-native`, `wordpress-plugin`,
`woocommerce-plugin`, and platform names are preferred; PHP and conventional
WordPress repository names provide a fallback. Exceptional repositories and
editorial app metadata live in `data/product-overrides.json`.

Featured apps and plugins are selected automatically from product type, stars,
forks, topics, and description completeness. Release data is not used, and the
profile intentionally contains no recent-release section or versions, so
publishing a release does not cause profile churn.

Published releases should normally update only their own catalog row from the
existing release job. Add the following step after a successful release build:

```yaml
- name: Create a catalog-only token
  id: catalog-token
  uses: actions/create-github-app-token@v3
  with:
    client-id: ${{ vars.CATALOG_APP_CLIENT_ID }}
    private-key: ${{ secrets.CATALOG_APP_PRIVATE_KEY }}
    owner: Open-WP-Club
    repositories: .github
    permission-contents: write

- name: Update plugin catalog
  uses: Open-WP-Club/.github/actions/update-plugin-catalog@main
  with:
    token: ${{ steps.catalog-token.outputs.token }}
    repo-name: ${{ github.event.repository.name }}
    version: ${{ github.event.release.tag_name }}
    release-url: ${{ github.event.release.html_url }}
```

The GitHub App should be installed only on `Open-WP-Club/.github` with
`Contents: write`. Store its client ID as the organization variable
`CATALOG_APP_CLIENT_ID` and its private key as the organization secret
`CATALOG_APP_PRIVATE_KEY`, scoped to the plugin repositories. The installation
token is short-lived and automatically revoked after the job. The catalog
action uses the existing release runner, updates the product's `catalog.json`
row, makes no catalog read API requests, and retries a rebased push if two
releases update concurrently. It drops the previous release's `sha256` and
requirements; the next hourly run adds those of the new release.

## Plugin release packages

Plugin Hub installs `{repository}.zip` from a release and verifies it against
`{repository}.zip.sha256` and the catalog's `sha256`; with the optional
attestation check it also verifies the build provenance. Two shared pieces
publish those files:

- `.github/workflows/plugin-release.yml`, a reusable workflow that builds the
  plugin from the release tag (files minus `.distignore`, or minus a default
  list of development files; Composer runtime dependencies, or Composer's
  autoloader when the plugin loads `vendor/autoload.php`; an optional
  `build-command`) and publishes it. With `repackage: true` it publishes the
  release's existing .zip asset under the standard name instead. Inputs:
  - `build-command`: runs before packaging, with Node 24 (pnpm and yarn from
    corepack at the `packageManager` version) and `PLUGIN_VERSION`, the tag
    without a leading `v`, for stamping the version into the plugin files.
  - `plugin-folder`: the zip's top folder, when sites have the plugin in a
    folder other than the repository name.
  - `check-version`: fail when the plugin's `Version:` header is not the tag.
  - `require-files`: paths, one per line, the zip must hold (build output).
    Every zip is also refused when it holds `node_modules/`, `.git/` or
    `.github/`.
  - `create-release`: create the GitHub release once the zip is built, for
    plugins released by pushing a tag; `release-notes` is `generate`
    (GitHub's notes) or `commits` (the commits since the previous version
    tag).
- `actions/publish-plugin-package`, the publishing step on its own, for
  plugins whose release workflow builds the zip itself. It checks that the zip
  holds one plugin folder with a plugin header, names it `{repository}.zip`,
  writes the .sha256 file, attests it and uploads both to the release.

A plugin without its own build uses `.github/workflows/plugin-package.yml`:

```yaml
name: Release package

on:
  release:
    types: [published]
  workflow_dispatch:
    inputs:
      tag:
        description: Release tag to package
        required: true

permissions:
  contents: write
  id-token: write
  attestations: write

jobs:
  package:
    uses: Open-WP-Club/.github/.github/workflows/plugin-release.yml@main
    with:
      tag: ${{ inputs.tag || github.event.release.tag_name }}
```

Checks that must pass before a release go in a job the `package` job
`needs`, for example the repository's own test workflow, given an
`on: workflow_call` trigger:

```yaml
jobs:
  tests:
    uses: ./.github/workflows/tests.yml
  package:
    needs: tests
    uses: Open-WP-Club/.github/.github/workflows/plugin-release.yml@main
```

A plugin released by pushing a tag lets the workflow create the release:

```yaml
on:
  push:
    tags: ['[0-9]*']
  workflow_dispatch:
    inputs:
      tag:
        description: Release tag to package
        required: true

permissions:
  contents: write
  id-token: write
  attestations: write

jobs:
  package:
    uses: Open-WP-Club/.github/.github/workflows/plugin-release.yml@main
    with:
      tag: ${{ inputs.tag || github.ref_name }}
      create-release: ${{ github.event_name == 'push' }}
```

Every plugin uses the shared workflow. When one needs something it cannot
do, add it to the workflow as an input rather than a release workflow of the
plugin's own. The publishing action alone remains for a build outside it,
after the step that creates the zip (with the same three permissions on the
job):

```yaml
- uses: Open-WP-Club/.github/actions/publish-plugin-package@main
  with:
    zip: path/to/built.zip
    tag: ${{ github.event.release.tag_name }}
```

## Plugin Check

`.github/workflows/plugin-check.yml` runs the official WordPress.org Plugin
Check (security, performance and general categories) for every plugin. It
installs the Composer runtime dependencies first, like the release zip
(`actions/install-plugin-dependencies`, shared with the release workflow), so
the plugin activates, and checks the text domain against the plugin's
`Text Domain` header. A plugin calls it from `.github/workflows/plugin-check.yml`:

```yaml
on:
  push:
    branches: [main, master]
  pull_request:
    branches: [main, master]
  workflow_dispatch:

jobs:
  plugin-check:
    uses: Open-WP-Club/.github/.github/workflows/plugin-check.yml@main
    with:
      advisory: true # until the existing findings are fixed
```

Inputs: `advisory` (report without failing), `strict` (warnings fail too),
`ignore-warnings`, `slug`, `exclude-directories`, `exclude-files`. Remove
`advisory` once a plugin's findings are fixed, so new ones fail the run.

## Traffic tracking

`track-repository-traffic.mjs` updates `stats.csv` and `traffic-state.json`.
GitHub only exposes repository traffic for the trailing
14 days, so the state file records the last counted clone and view dates to
avoid double-counting overlapping weekly windows.

The default workflow token can list public repositories but normally cannot
read organization-wide traffic. Add a `WORKFLOW_TOKEN` repository secret with
access to the organization's repositories to enable clone and view metrics. The workflow falls back to `github.token` when the secret is absent.

Run the local checks with:

```sh
npm run check
```
