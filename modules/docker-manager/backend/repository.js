// Stack Compose liée à un dépôt (module github / gitea) : seul le fichier Compose est lu, jamais le reste du dépôt
// (pas de `build:` ni de montage de fichiers du dépôt). Les droits de l'appelant sont vérifiés par le cœur à la liaison ;
// le redéploiement d'une liaison enregistrée est un usage système.
import { DmError } from './validate.js';
import { loadStack } from './stacks-store.js';

export const DEFAULT_PATH = 'compose.yaml';
const MAX_COMPOSE = 262144;

const repositories = (ctx) => ctx.repositories ?? (() => { throw new DmError('no_repository_link'); })();

/** → { composeYaml, repository: { source, repo, ref, path, sha } } */
export async function loadFromRepository(ctx, { source, repo, ref, path }, principal) {
  const repos = repositories(ctx);
  const file = path || DEFAULT_PATH;
  const commit = await repos.resolve(source, repo, ref, principal);
  const composeYaml = await repos.readFile(source, repo, commit.sha, file, principal);
  if (composeYaml.length > MAX_COMPOSE) throw new DmError('invalid_compose');
  return { composeYaml, repository: { source, repo, path: file, ref: commit.ref, sha: commit.sha } };
}

/** Entrée de `deployStack` relue depuis le dépôt lié ; les variables enregistrées sont conservées. */
export async function prepareRedeploy(ctx, inst, stackName) {
  const stored = await loadStack(ctx, inst, stackName);
  if (!stored) throw new DmError('NOT_FOUND');
  if (!stored.repository) throw new DmError('no_repository_link');
  const loaded = await loadFromRepository(ctx, stored.repository, null);
  return { stackName, ...loaded, envVars: stored.env.map(({ key, isSecret }) => ({ key, isSecret })) };
}
