import { readFile, writeFile } from 'node:fs/promises';
import { githubGraphqlRequest } from './github-api.mjs';
import { buildProductCatalog } from './product-catalog.mjs';
import { applyReleaseMetadata, collectRequirements } from './release-metadata.mjs';
import { refreshSponsorship } from './sponsorship-feed.mjs';
import { renderProfileReadme } from './profile-readme.mjs';

const token = process.env.GITHUB_TOKEN;
const organization = process.env.ORGANIZATION || process.env.GITHUB_REPOSITORY?.split('/')[0];
if (!token || !organization) {
  throw new Error('GITHUB_TOKEN and ORGANIZATION or GITHUB_REPOSITORY are required');
}

const query = `
  query PluginCatalog($organization: String!, $after: String) {
    organization(login: $organization) {
      repositories(
        first: 100
        after: $after
        isFork: false
        isArchived: false
        privacy: PUBLIC
        orderBy: {field: NAME, direction: ASC}
      ) {
        nodes {
          name
          description
          url
          isArchived
          isFork
          isPrivate
          stargazerCount
          forkCount
          primaryLanguage { name }
          repositoryTopics(first: 20) { nodes { topic { name } } }
          latestRelease { tagName url releaseAssets(first: 20) { nodes { name digest } } }
        }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
`;

const repositories = [];
let after = null;
do {
  const data = await githubGraphqlRequest(query, { organization, after }, token);
  const connection = data.organization?.repositories;
  if (!connection) {
    throw new Error(`Organization not found or inaccessible: ${organization}`);
  }
  repositories.push(...connection.nodes);
  after = connection.pageInfo.hasNextPage ? connection.pageInfo.endCursor : null;
  console.log(`Fetched ${connection.nodes.length} repositories with one GraphQL query`);
} while (after);

const overrides = JSON.parse(await readFile('data/product-overrides.json', 'utf8'));
const catalog = buildProductCatalog(repositories, overrides);

const REQUIREMENTS_FILE = 'data/release-metadata.json';
let knownRequirements = {};
try { knownRequirements = JSON.parse(await readFile(REQUIREMENTS_FILE, 'utf8')); } catch { /* First run. */ }
const plugins = new Set(catalog.products.filter(({ type }) => type === 'plugin').map(({ repo_name }) => repo_name));
const releases = repositories
  .filter(({ name, latestRelease }) => plugins.has(name) && latestRelease?.tagName)
  .map(({ name, latestRelease }) => ({ name, tag: latestRelease.tagName }));
const requirements = await collectRequirements(
  releases,
  knownRequirements,
  (text) => githubGraphqlRequest(text, {}, token),
  organization,
);
console.log(`Read the requirements of ${releases.length} plugin releases with ${requirements.queries} extra GraphQL queries`);
applyReleaseMetadata(catalog, repositories, requirements.cache, overrides);
await writeFile(REQUIREMENTS_FILE, `${JSON.stringify(requirements.cache, null, 2)}\n`, 'utf8');

let previousSponsorship;
try { previousSponsorship = JSON.parse(await readFile('catalog.json', 'utf8')).sponsorship; } catch { /* First catalog generation. */ }
catalog.sponsorship = await refreshSponsorship(previousSponsorship);

await writeFile('catalog.json', `${JSON.stringify(catalog, null, 2)}\n`, 'utf8');

const profileReadme = await readFile('profile/README.md', 'utf8');
await writeFile('profile/README.md', renderProfileReadme(profileReadme, catalog), 'utf8');

const pluginCount = catalog.products.filter(({ type }) => type === 'plugin').length;
console.log(`Updated catalog with ${catalog.products.length} products, ${pluginCount} plugins`);
