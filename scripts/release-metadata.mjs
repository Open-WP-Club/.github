/**
 * Release metadata Plugin Hub reads from catalog.json: the SHA-256 of the
 * package it downloads and the WordPress/PHP requirements of the release.
 *
 * The checksum costs nothing: the asset digests come with the catalog query.
 * Requirements are read from the release tag (readme.txt, else the main
 * plugin file) once per release and kept in data/release-metadata.json, so
 * a run without new releases sends no extra request.
 */

const VERSION = /^\d+(?:\.\d+){0,2}$/;
const HEADERS = {
  requires: /^[ \t/*#@]*Requires at least:[ \t]*([^\r\n]+)/im,
  tested: /^[ \t/*#@]*Tested up to:[ \t]*([^\r\n]+)/im,
  requires_php: /^[ \t/*#@]*Requires PHP:[ \t]*([^\r\n]+)/im,
};
const BATCH = 25;

/**
 * The release asset Plugin Hub installs, if its checksum is unambiguous.
 *
 * Plugin Hub prefers `{repository}.zip`, then the first .zip asset, then the
 * source zipball. A checksum is published only where it is certain to describe
 * that package: the conventional asset, or the only .zip asset of the release.
 */
export function packageAsset(repositoryName, assets = []) {
  const zips = assets.filter(({ name }) => name?.toLowerCase().endsWith('.zip'));
  const asset = zips.find(({ name }) => name === `${repositoryName}.zip`)
    || (zips.length === 1 ? zips[0] : null);
  const sha256 = asset?.digest?.match(/^sha256:([a-f0-9]{64})$/i)?.[1]?.toLowerCase();
  return asset && sha256 ? { name: asset.name, sha256 } : null;
}

/** WordPress and PHP requirements from a readme.txt or plugin file header. */
export function parseRequirements(text = '') {
  const head = text.slice(0, 8192);
  const requirements = {};
  for (const [key, pattern] of Object.entries(HEADERS)) {
    const value = head.match(pattern)?.[1]?.trim().replace(/^v/i, '');
    if (value && VERSION.test(value)) requirements[key] = value;
  }
  return requirements;
}

/** Root PHP files that may hold the plugin header, most likely first. */
export function pluginFileCandidates(repositoryName, entries = []) {
  const expected = `${repositoryName.toLowerCase()}.php`;
  return entries
    .filter(({ name, type }) => type === 'blob' && /\.php$/i.test(name) && !/^(?:index|uninstall)\.php$/i.test(name))
    .map(({ name }) => name)
    .sort((left, right) => Number(right.toLowerCase() === expected) - Number(left.toLowerCase() === expected)
      || left.localeCompare(right))
    .slice(0, 3);
}

function chunks(items, size) {
  const result = [];
  for (let index = 0; index < items.length; index += size) result.push(items.slice(index, index + size));
  return result;
}

function repositoryField(alias, organization, name, body) {
  return `${alias}: repository(owner: ${JSON.stringify(organization)}, name: ${JSON.stringify(name)}) { ${body} }`;
}

function blob(alias, expression) {
  return `${alias}: object(expression: ${JSON.stringify(expression)}) { ... on Blob { text } }`;
}

/**
 * Requirements of each release not yet in the cache.
 *
 * @param {Array<{name: string, tag: string}>} releases Catalog plugins and their latest tags.
 * @param {Record<string, object>} cache Previous data/release-metadata.json.
 * @param {(query: string) => Promise<object>} graphql Runs one GraphQL query.
 * @returns {Promise<{cache: Record<string, object>, queries: number}>}
 */
export async function collectRequirements(releases, cache, graphql, organization) {
  const next = {};
  const pending = [];
  for (const release of releases) {
    if (cache[release.name]?.tag === release.tag) next[release.name] = cache[release.name];
    else pending.push(release);
  }

  let queries = 0;
  const fallback = [];
  for (const batch of chunks(pending, BATCH)) {
    const fields = batch.map(({ name, tag }, index) => repositoryField(`r${index}`, organization, name, [
      blob('readme', `${tag}:readme.txt`),
      `root: object(expression: ${JSON.stringify(`${tag}:`)}) { ... on Tree { entries { name type } } }`,
    ].join(' ')));
    const data = await graphql(`query { ${fields.join('\n')} }`);
    queries += 1;

    batch.forEach((release, index) => {
      const repository = data[`r${index}`];
      const requirements = parseRequirements(repository?.readme?.text);
      if (requirements.requires || requirements.requires_php) {
        next[release.name] = { tag: release.tag, ...requirements };
        return;
      }
      const files = pluginFileCandidates(release.name, repository?.root?.entries);
      if (files.length) fallback.push({ ...release, files, requirements });
      else next[release.name] = { tag: release.tag, ...requirements };
    });
  }

  for (const batch of chunks(fallback, BATCH)) {
    const fields = batch.map(({ name, tag, files }, index) => repositoryField(`r${index}`, organization, name,
      files.map((file, fileIndex) => blob(`f${fileIndex}`, `${tag}:${file}`)).join(' ')));
    const data = await graphql(`query { ${fields.join('\n')} }`);
    queries += 1;

    batch.forEach((release, index) => {
      const repository = data[`r${index}`] || {};
      const header = release.files
        .map((_, fileIndex) => repository[`f${fileIndex}`]?.text || '')
        .find((text) => /^[ \t/*#@]*Plugin Name:/im.test(text.slice(0, 8192)));
      next[release.name] = { tag: release.tag, ...release.requirements, ...parseRequirements(header) };
    });
  }

  const sorted = Object.fromEntries(Object.keys(next).sort().map((name) => [name, next[name]]));
  return { cache: sorted, queries };
}

const PASS_THROUGH = ['requires', 'tested', 'requires_php', 'yanked', 'abandoned', 'replaced_by'];

/**
 * Add checksums, requirements and catalog overrides to the plugin products.
 *
 * Overrides from data/product-overrides.json win over values read from the
 * release, so a maintainer can correct a header or mark a release withdrawn.
 */
export function applyReleaseMetadata(catalog, repositories, requirements, overrides = {}) {
  const byName = new Map(repositories.map((repository) => [repository.name, repository]));
  for (const product of catalog.products) {
    if (product.type !== 'plugin') continue;
    const release = byName.get(product.repo_name)?.latestRelease;
    const asset = release ? packageAsset(product.repo_name, release.releaseAssets?.nodes) : null;
    if (asset) product.sha256 = asset.sha256;

    const known = requirements[product.repo_name];
    const override = overrides[product.repo_name] || {};
    for (const key of PASS_THROUGH) {
      const value = override[key] ?? (release && known?.tag === release.tagName ? known[key] : undefined);
      if (value !== undefined && value !== '') product[key] = value;
    }
  }
  return catalog;
}
