# Open WP Club plugin standards

Every Open WP Club plugin follows this checklist. Reference implementations: [google-scholar-wp](https://github.com/Open-WP-Club/google-scholar-wp) and [wp-hopiday-card](https://github.com/Open-WP-Club/wp-hopiday-card). When bringing a plugin up to standard, keep its visitor-facing design looking the same.

## Versions (no legacy support)
- `Requires PHP: 8.2`, `Requires at least:` the current WordPress major minus 2–3 (6.8 while 7.1 is current), `Tested up to:` the value the sibling plugins use (currently 7.1.4).
- No polyfills, shims or workarounds for older PHP or WordPress.

## Plugin header (main file = `<repo-slug>.php`)
Plugin Name (English), Plugin URI `https://github.com/Open-WP-Club/<repo>`, Description, Version, Author `Open WP Club`, Author URI `https://openwpclub.com/`, License `GPL v2 or later`, License URI, Text Domain = repo slug, Domain Path `/languages`, Requires at least, Tested up to, Requires PHP.

## Code
- WordPress Coding Standards: **tabs** in PHP, JS and CSS. CSS uses one declaration per line.
- Prefix everything: use a namespace, or a slug prefix on functions, classes, options, hooks and handles.
- `defined( 'ABSPATH' ) || exit;` at the top of every PHP file. `uninstall.php` checks `WP_UNINSTALL_PLUGIN` and removes the plugin's options.
- Constants: `<PREFIX>_VERSION` (used for every enqueue version, never hard-coded), `_FILE`, `_DIR`, `_URL`.
- Main file = header, constants, `require_once` of `includes/*.php`, then every `add_action`/`add_filter`, all in one place. Logic goes in `includes/`, templates in `views/`.
- Assets in `assets/css/`, `assets/js/` and `assets/images/`. Admin assets load only on the plugin's screen. Front-end assets load only where they are used: register them on `init`, enqueue them where they render.
- Sanitize every input. Escape every output (`esc_html`, `esc_attr`, `esc_url`, `wp_kses*`). Use nonces and `current_user_can` for actions, and the Settings API with a `sanitize_callback`.
- When unescaped output is safe, explain why on a `phpcs:ignore <Sniff> -- reason` comment (for example `wp_get_attachment_image()` markup, or the output of a function that escapes its own values).
- Add a Settings link (`plugin_action_links_`) and Documentation and Report issues links (`plugin_row_meta`).

## Internationalization
- English source strings in `__()`, `_e()`, `esc_html__()`, `_x()` and so on, with the **literal** text domain. Never use a custom translation map.
- Put a `/* translators: */` comment before every string that has placeholders.
- `load_plugin_textdomain()` on `init`.
- Ship `languages/<slug>.pot`, plus `.po`, `.mo` and `.l10n.php` for every translation (Bulgarian when the plugin targets Bulgarian shops). Regenerate them with `wp i18n make-pot / make-mo / make-php`.
- JS strings come from PHP: through `wp_localize_script` or a data attribute.

## Repository files
- `README.md` in **English**. When the plugin targets Bulgarian users, put a Bulgarian version in `README.bg.md` and link the two to each other near the top.
- The README keeps the sponsors block between `<!-- OPENWPCLUB_SPONSORS_START -->` and `<!-- OPENWPCLUB_SPONSORS_END -->` (copy it from a sibling and use this repo's name in the campaign URLs).
- `LICENSE` (GPL-2.0), `CODE_OF_CONDUCT.md`, `CONTRIBUTING.md` (project layout, tests, translations), `SECURITY.md` (pointing to the repo's security advisory URL).
- `.github/ISSUE_TEMPLATE/bug_report.md` and `feature_request.md`.
- `.github/workflows/plugin-check.yml` calls `Open-WP-Club/.github/.github/workflows/plugin-check.yml@main`. Add `advisory: true` only while there are known findings left to fix.
- `.github/workflows/plugin-package.yml` runs on release published plus `workflow_dispatch` (tag, repackage). Its `tests` job uses `./.github/workflows/tests.yml`, and `package` needs `tests` and uses `Open-WP-Club/.github/.github/workflows/plugin-release.yml@main`.
- `.github/workflows/tests.yml` runs on push and pull requests to main, and on `workflow_call`. Its jobs: PHPUnit on PHP 8.6, `php -l` of every shipped PHP file on PHP 8.2, and Node 24 (`node --check` plus `node --test tests/js/*.test.cjs`) when there is JS logic.
- `.gitignore`: `.DS_Store`, `vendor/`, `coverage/`, `.phpunit.cache/`, `.phpunit.result.cache`, `composer.lock`, `node_modules/`.
- `composer.json`: `"license": "GPL-2.0-or-later"`, `"require": {"php": ">=8.2"}`, PHPUnit `^13.5` (add Brain Monkey or Mockery when needed), `"scripts": {"test": "phpunit"}`. No runtime dependencies unless they are really needed.
- Tests go in `tests/Unit/*Test.php` (strict `phpunit.xml.dist` with failOnWarning, failOnDeprecation and failOnRisky) and `tests/js/*.test.cjs` or `.mjs`.

## Quality checks (openwpclub/dev-tools)
- `composer.json` requires [`openwpclub/dev-tools`](https://github.com/Open-WP-Club/dev-tools) in `require-dev` (from the `vcs` repository `https://github.com/Open-WP-Club/dev-tools` with `"no-api": true`), allows the `dealerdirect/phpcodesniffer-composer-installer` and `digitalrevolution/php-codesniffer-baseline` plugins, and runs `test ! -f vendor/bin/owc-hooks || vendor/bin/owc-hooks install` in `post-install-cmd` and `post-update-cmd` (the test keeps `composer install --no-dev`, which the release package runs, working). `"check": "owc-check"` runs everything.
- `composer install` installs the git hooks: **pre-commit** runs `owc-check --staged` (secrets, lint, header, ABSPATH guards, PHPCS on the staged files), **pre-push** runs every check (plus PHPStan, PHPUnit, JS tests, `composer audit`/`npm audit`). Install `gitleaks` (`brew install gitleaks`) for the full secret scan.
- `phpcs.xml.dist` uses the `OpenWPClub` standard (WordPress-Extra, every security sniff an error) with the plugin's text domain and prefixes. `phpstan.neon.dist` includes `vendor/openwpclub/dev-tools/phpstan/openwpclub.neon` (level 5, PHP 8.2). `vendor/bin/owc-check --init` writes both.
- Existing findings live in `phpcs.baseline.xml` and `phpstan-baseline.neon` (`owc-check --baseline`): new code must be clean. Fix baseline entries over time, security ones first, and regenerate the baseline to shrink it. Never add to a baseline to get a new finding through.
- `vendor/bin/owc-check --fix` lets PHPCBF fix formatting (it never turns `==` into `===`).
- `tests.yml` has a `quality` job: `uses: Open-WP-Club/.github/.github/workflows/quality.yml@main`, so the release package runs it too.

## Release
- Bump `Version` and the version constant together (semver). Commit messages: short and user-facing, with the version in parentheses, e.g. `Show the block page, give roles back on unblock (1.2.0)`.

## Verify before reporting done
1. `vendor/bin/owc-check` passes (it runs PHPUnit, the JS tests and `php -l` too).
2. `php -l` passes on every shipped file on PHP 8.2 (the `tests.yml` lint job).
3. Run the plugin in WordPress Playground: `npx -y @wp-playground/cli@latest server --port=9400 --login --mount=<repo>:/wordpress/wp-content/plugins/<slug> --blueprint=<bp.json>`. Check the front end and the settings page in the browser, save the settings once, and check the log for PHP notices.
4. Compare the front end with how it looked before: it must look the same.
