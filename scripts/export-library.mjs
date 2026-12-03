import { cp, mkdir, readFile, writeFile, access } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { createRequire } from 'node:module'
const root = resolve(import.meta.dirname, '..'), source = join(root, 'packages/joyhouse-dsh-knowledge')
const target = process.argv[2] && resolve(process.argv[2])
if (!target || target === root || target.startsWith(source + '/')) throw new Error('Pass a separate checkout path')
await mkdir(target, { recursive: true })
// Explicit public allowlist. Never export product history, local vaults, profiles, runtime or credentials.
for (const name of ['src', 'scripts', 'tsconfig.json', 'tsconfig.client.json', 'tsdown.config.ts', 'cordis.patch.yml', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'licenses'])
  await cp(join(source, name), join(target, name), { recursive: true })
await cp(join(source, 'open-source'), target, { recursive: true })
const manifest = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'))
for (const name of Object.keys(manifest.devDependencies)) {
  const direct = join(source, 'node_modules', name, 'package.json')
  const file = await access(direct).then(() => direct, () => join(root, 'node_modules', name, 'package.json'))
  manifest.devDependencies[name] = JSON.parse(await readFile(file, 'utf8')).version
}
manifest.devDependencies.jsdom = JSON.parse(await readFile(join(root, 'node_modules/jsdom/package.json'), 'utf8')).version
manifest.packageManager = 'pnpm@10.28.2'
manifest.scripts.test = 'node --test tests/*.test.mjs'
manifest.scripts.check = 'pnpm typecheck && pnpm build && pnpm test'
manifest.scripts['test:official'] = 'node scripts/test-official.mjs'
await writeFile(join(target, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
await writeFile(join(target, 'pnpm-workspace.yaml'), 'packages:\n  - .\n')

// Export only the reviewed dependency closure, never sibling workspace links.
const yaml = createRequire(join(source, 'package.json'))('yaml')
const lock = yaml.parse(await readFile(join(root, 'pnpm-lock.yaml'), 'utf8'))
const sourceImporter=lock.importers['packages/joyhouse-dsh-knowledge'];
const imports={devDependencies:{}};
for(const [name,specifier] of Object.entries(manifest.devDependencies)){
 const entry=sourceImporter.devDependencies[name]||lock.importers['.'].devDependencies[name];
 if(!entry)throw Error('No lock for '+name);
 imports.devDependencies[name]={specifier,version:entry.version};
}
const snapshots={},packages={};
function visit(name,version){
 if(version.startsWith('link:'))throw Error('workspace dependency '+name);
 let key=name+'@'+version;
 if(!lock.snapshots[key] && lock.snapshots[version])key=version;
 if(snapshots[key])return;
 const snapshot=lock.snapshots[key];if(!snapshot)throw Error('Missing snapshot '+key);
 snapshots[key]=snapshot;
 const packageKey=key.split('(')[0];packages[packageKey]=lock.packages[packageKey];
 if(!packages[packageKey])throw Error('Missing package '+packageKey);
 for(const deps of [snapshot.dependencies,snapshot.optionalDependencies])for(const [n,v]of Object.entries(deps||{}))visit(n,v);
}
for(const [name,entry]of Object.entries(imports.devDependencies))visit(name,entry.version);
const sorted=o=>Object.fromEntries(Object.entries(o).sort(([a],[b])=>a.localeCompare(b)));
await writeFile(join(target, 'pnpm-lock.yaml'), yaml.stringify({lockfileVersion:'9.0',settings:lock.settings,importers:{'.':imports},packages:sorted(packages),snapshots:sorted(snapshots)},{lineWidth:0}))
await mkdir(join(target, 'tests/fixtures'), { recursive: true })
for (const name of ['library-host', 'library-ui', 'library-editor', 'library-voice', 'library-metadata', 'library-locale', 'clipboard', 'library']) {
  let content = await readFile(join(root, `scripts/${name}.test.mjs`), 'utf8')
  content = content.replaceAll('../packages/joyhouse-dsh-knowledge/', '../')
  if (name === 'library') {
    const begin = content.indexOf("test('library is independently versioned")
    const end = content.indexOf("test('daily and free-writing templates", begin)
    content = content.slice(0, begin) + content.slice(end)
  }
  await writeFile(join(target, `tests/${name}.test.mjs`), content)
}
let fixture = await readFile(join(root, 'scripts/fixtures/host-connection.mjs'), 'utf8')
fixture = fixture.replaceAll('../../packages/joyhouse-dsh-knowledge/package.json', '../../package.json')
await writeFile(join(target, 'tests/fixtures/host-connection.mjs'), fixture)
console.log(`Exported library ${manifest.version} to ${target}; source and test allowlists only.`)
