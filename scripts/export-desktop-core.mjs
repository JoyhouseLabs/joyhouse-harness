/** Export an immutable, reviewed source dependency; consumers never edit its files. */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
const root = resolve(import.meta.dirname, '..')
const destination = process.argv[2]
if (!destination) throw Error('Usage: node scripts/export-desktop-core.mjs <output-directory>')
const out = resolve(destination), version = '0.1.5'
const tracked = execFileSync('git', ['ls-files','-z'], {cwd:root,encoding:'utf8'}).split('\0').filter(Boolean)
const allowed = p => ['package.json','pnpm-workspace.yaml','pnpm-lock.yaml','desktop.product.json','upstream.json','integration/profile.manifest.json'].includes(p)
 || ['apps/desktop/','packages/joyhouse-ui/','packages/joyhouse-dsh-workbench/'].some(prefix=>p.startsWith(prefix))
 || ['scripts/desktop-dev.mjs','scripts/stage-desktop-resources.mjs','scripts/verify-product-resources.mjs'].includes(p)
 || ['runtime/package.json','runtime/package-lock.json','runtime/runtime.json'].includes(p) || p.startsWith('runtime/scripts/')
const files=tracked.filter(p=>allowed(p)&&!p.startsWith('apps/desktop/src-tauri/resources/joyhouse/'))
const temp=mkdtempSync(join(tmpdir(),'joyhouse-desktop-core-'))
try {
 const hashes={}
 for(const p of files){const data=readFileSync(join(root,p));hashes[p]=createHash('sha256').update(data).digest('hex');mkdirSync(dirname(join(temp,p)),{recursive:true});copyFileSync(join(root,p),join(temp,p))}
 const receipt={name:'@joyhouse/desktop-core',version,sourceRepository:'https://github.com/JoyhouseLabs/deepseek-harness-joyhouse',sourceCommit:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),files:hashes}
 writeFileSync(join(temp,'desktop-core.json'),JSON.stringify(receipt,null,2)+'\n')
 mkdirSync(out,{recursive:true})
 const artifact=`joyhouse-desktop-core-${version}.tgz`
 execFileSync('tar',['-czf',join(out,artifact),'-C',temp,'.'],{env:{...process.env,COPYFILE_DISABLE:'1'}})
 writeFileSync(join(out,'desktop-core.lock.json'),JSON.stringify({...receipt,files:undefined,artifact,sha256:createHash('sha256').update(readFileSync(join(out,artifact))).digest('hex')},null,2)+'\n')
 console.log(`Exported ${artifact}: ${files.length} source files`)
} finally {rmSync(temp,{recursive:true,force:true})}
