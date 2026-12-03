import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildCatalog, knowledgeRelease, verifyArtifact, type PackageManifest } from './catalog.ts'

/** Fixed reviewed artifact only; read tar metadata without extracting or executing it. */
export function loadKnowledgeArtifact(filename: string) {
  const path = resolve(filename)
  if (statSync(path).size !== knowledgeRelease.artifact.bytes) throw new Error('CATALOG_ARTIFACT_MISMATCH')
  const bytes = readFileSync(path)
  verifyArtifact(knowledgeRelease, bytes)
  const manifest: PackageManifest = JSON.parse(execFileSync('tar', ['-xOf', path, 'package/package.json'], { encoding: 'utf8', maxBuffer: 1024 * 1024 }))
  const files = execFileSync('tar', ['-tf', path], { encoding: 'utf8', maxBuffer: 1024 * 1024 }).trim().split('\n')
  const catalog = buildCatalog(knowledgeRelease, bytes, manifest, files)
  return { bytes, manifest, files, catalog }
}
