import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const sha1 = (type, body) => createHash('sha1').update(`${type} ${body.length}\0`).update(body).digest();
// Ordre de git : un dossier se compare comme si son nom finissait par « / ».
const sortKey = (e) => Buffer.from(e.dir ? `${e.name}/` : e.name);

async function tree(dir) {
  const entries = [];
  for (const d of await readdir(dir, { withFileTypes: true })) {
    if (d.name === 'node_modules' || d.name === '.git') continue;
    const p = path.join(dir, d.name);
    if (d.isDirectory()) { const h = await tree(p); if (h) entries.push({ name: d.name, dir: true, hash: h }); }
    else if (d.isFile()) entries.push({ name: d.name, dir: false, hash: sha1('blob', await readFile(p)) });
    else throw Object.assign(new Error('TREE_UNSUPPORTED'), { code: 'TREE_UNSUPPORTED' }); // lien, socket… : jamais dans un module
  }
  if (!entries.length) return null; // git n'enregistre pas les dossiers vides
  entries.sort((a, b) => Buffer.compare(sortKey(a), sortKey(b)));
  return sha1('tree', Buffer.concat(entries.flatMap((e) => [Buffer.from(`${e.dir ? '40000' : '100644'} ${e.name}\0`), e.hash])));
}

/**
 * Hash d'arbre git d'un dossier, identique à `git rev-parse HEAD:<dossier>` et à l'API `git/trees` de GitHub.
 * Les droits d'exécution sont ignorés (mode 100644 imposé) : ils varient selon la plateforme, et aucun fichier de module n'est exécutable.
 */
export async function treeHash(dir) { return (await tree(dir))?.toString('hex') ?? null; }

/** Hash de chaque module d'une racine : { id: hash } (`_template`, dossiers cachés et dossiers sans manifeste ignorés). */
export async function hashModules(root) {
  const out = {};
  for (const d of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!d.isDirectory() || /^[_.]/.test(d.name)) continue;
    const dir = path.join(root, d.name);
    if (!(await readFile(path.join(dir, 'module.json')).then(() => true, () => false))) continue;
    out[d.name] = await treeHash(dir);
  }
  return out;
}
