import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyReleaseMetadata,
  collectRequirements,
  packageAsset,
  parseRequirements,
  pluginFileCandidates,
} from '../scripts/release-metadata.mjs';
import { updateCatalogRelease } from '../scripts/product-catalog.mjs';

const DIGEST = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);

test('packageAsset publishes a checksum only for the package Plugin Hub installs', () => {
  assert.deepEqual(
    packageAsset('demo', [
      { name: 'other.zip', digest: `sha256:${OTHER}` },
      { name: 'demo.zip', digest: `sha256:${DIGEST.toUpperCase()}` },
      { name: 'demo.zip.sha256', digest: `sha256:${OTHER}` },
    ]),
    { name: 'demo.zip', sha256: DIGEST },
  );
  assert.deepEqual(packageAsset('demo', [{ name: 'demo-1.0.zip', digest: `sha256:${DIGEST}` }]), { name: 'demo-1.0.zip', sha256: DIGEST });
  assert.equal(packageAsset('demo', [{ name: 'a.zip', digest: `sha256:${DIGEST}` }, { name: 'b.zip', digest: `sha256:${OTHER}` }]), null, 'Two candidate zips are ambiguous.');
  assert.equal(packageAsset('demo', [{ name: 'demo.zip', digest: null }]), null, 'Older assets have no digest.');
  assert.equal(packageAsset('demo', []), null, 'The source zipball has no digest.');
});

test('parseRequirements reads readme.txt and plugin headers', () => {
  assert.deepEqual(
    parseRequirements('=== Demo ===\nRequires at least: 6.5\nTested up to: 7.0\nRequires PHP: 8.2\nStable tag: 1.0.0\n'),
    { requires: '6.5', tested: '7.0', requires_php: '8.2' },
  );
  assert.deepEqual(
    parseRequirements('<?php\n/**\n * Plugin Name: Demo\n * Requires at least: 6.0\r\n * Requires PHP:      7.4\n */'),
    { requires: '6.0', requires_php: '7.4' },
  );
  assert.deepEqual(parseRequirements('Requires at least: latest\nRequires PHP: 8.x'), {}, 'Only version numbers are published.');
  assert.deepEqual(parseRequirements(`${'x'.repeat(9000)}\nRequires PHP: 8.2`), {}, 'Only the header is read.');
  assert.deepEqual(parseRequirements(undefined), {});
});

test('pluginFileCandidates prefers the file named after the repository', () => {
  assert.deepEqual(
    pluginFileCandidates('Demo-Plugin', [
      { name: 'index.php', type: 'blob' },
      { name: 'helpers.php', type: 'blob' },
      { name: 'demo-plugin.php', type: 'blob' },
      { name: 'includes', type: 'tree' },
      { name: 'readme.md', type: 'blob' },
    ]),
    ['demo-plugin.php', 'helpers.php'],
  );
});

test('collectRequirements reads each release once', async () => {
  const queries = [];
  const graphql = async (query) => {
    queries.push(query);
    if (queries.length === 1) {
      return {
        r0: { readme: { text: 'Requires at least: 6.4\nRequires PHP: 8.1' }, root: { entries: [] } },
        r1: { readme: null, root: { entries: [{ name: 'beta.php', type: 'blob' }] } },
        r2: { readme: null, root: { entries: [] } },
      };
    }
    return { r0: { f0: { text: '<?php\n/*\n * Plugin Name: Beta\n * Requires PHP: 7.4\n */' } } };
  };

  const cache = { cached: { tag: '2.0.0', requires: '6.0' }, alpha: { tag: '0.9.0', requires: '5.0' } };
  const releases = [
    { name: 'alpha', tag: '1.0.0' },
    { name: 'beta', tag: 'v3.0.0' },
    { name: 'cached', tag: '2.0.0' },
    { name: 'empty', tag: '1.0.0' },
  ];
  const result = await collectRequirements(releases, cache, graphql, 'Open-WP-Club');

  assert.equal(result.queries, 2);
  assert.match(queries[0], /"1\.0\.0:readme\.txt"/);
  assert.doesNotMatch(queries[0], /cached/, 'A release already read is not requested again.');
  assert.match(queries[1], /"v3\.0\.0:beta\.php"/);
  assert.deepEqual(result.cache, {
    alpha: { tag: '1.0.0', requires: '6.4', requires_php: '8.1' },
    beta: { tag: 'v3.0.0', requires_php: '7.4' },
    cached: { tag: '2.0.0', requires: '6.0' },
    empty: { tag: '1.0.0' },
  });

  const again = await collectRequirements(releases, result.cache, graphql, 'Open-WP-Club');
  assert.equal(again.queries, 0, 'Nothing new, nothing requested.');
});

test('applyReleaseMetadata adds checksums, requirements and overrides to plugins only', () => {
  const catalog = {
    products: [
      { repo_name: 'alpha', type: 'plugin', version: '1.0.0' },
      { repo_name: 'beta', type: 'plugin', version: '2.0.0' },
      { repo_name: 'tool', type: 'tool', version: '1.0.0' },
    ],
  };
  const release = (tagName) => ({ tagName, releaseAssets: { nodes: [{ name: 'alpha.zip', digest: `sha256:${DIGEST}` }] } });
  applyReleaseMetadata(
    catalog,
    [{ name: 'alpha', latestRelease: release('1.0.0') }, { name: 'beta', latestRelease: { tagName: '2.0.0', releaseAssets: { nodes: [] } } }, { name: 'tool', latestRelease: release('1.0.0') }],
    { alpha: { tag: '1.0.0', requires: '6.4', requires_php: '8.1' }, beta: { tag: '1.0.0', requires: '5.0' } },
    { alpha: { requires_php: '8.2', yanked: { '0.9.0': 'Loses data.' } }, beta: { abandoned: 'Use alpha.', replaced_by: 'alpha' } },
  );

  assert.deepEqual(catalog.products[0], {
    repo_name: 'alpha', type: 'plugin', version: '1.0.0', sha256: DIGEST, requires: '6.4', requires_php: '8.2', yanked: { '0.9.0': 'Loses data.' },
  });
  assert.deepEqual(catalog.products[1], {
    repo_name: 'beta', type: 'plugin', version: '2.0.0', abandoned: 'Use alpha.', replaced_by: 'alpha',
  }, 'Requirements read for another tag are not applied.');
  assert.deepEqual(catalog.products[2], { repo_name: 'tool', type: 'tool', version: '1.0.0' });
});

test('a release update drops the checksum and requirements of the previous release', () => {
  const content = `${JSON.stringify({ products: [{ repo_name: 'alpha', version: '1.0.0', sha256: DIGEST, requires: '6.4', yanked: ['0.9.0'] }] })}\n`;
  const updated = JSON.parse(updateCatalogRelease(content, 'alpha', 'v1.1.0').content).products[0];
  assert.deepEqual(updated, { repo_name: 'alpha', version: '1.1.0', yanked: ['0.9.0'] });

  const same = JSON.parse(updateCatalogRelease(content, 'alpha', '1.0.0').content).products[0];
  assert.equal(same.sha256, DIGEST, 'Re-announcing the same release keeps its checksum.');
});
