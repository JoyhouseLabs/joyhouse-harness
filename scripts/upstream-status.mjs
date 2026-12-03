import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'

const root = new URL('../', import.meta.url)
const metadata = JSON.parse(await readFile(new URL('upstream.json', root), 'utf8'))

console.log(`repository: ${metadata.repository}`)
console.log(`source:     ${metadata.source.version} @ ${metadata.source.commit}`)
console.log(`runtime:    ${metadata.runtime.package}@${metadata.runtime.version}`)
console.log(`release:    ${metadata.runtime.release.tag} @ ${metadata.runtime.release.commit}`)
console.log(`product:    ${metadata.product.plugin}@${metadata.product.version}`)

if (process.argv.includes('--remote')) {
  const output = execFileSync('git', ['ls-remote', metadata.repository, 'HEAD'], { encoding: 'utf8' }).trim()
  const remoteHead = output.split(/\s+/)[0]
  console.log(`remote HEAD: ${remoteHead}`)
  console.log(remoteHead === metadata.source.commit ? 'status:      current' : 'status:      update available')
}
