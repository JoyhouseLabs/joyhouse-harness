import { defineConfig } from 'tsdown'
import { readFileSync } from 'node:fs'
const product = JSON.parse(readFileSync(new URL('../../desktop.product.json', import.meta.url), 'utf8'))

const PACKAGE_NAME = '@joyhouse/dsh-workbench'
const NODE_EXTERNALS = new Set([
  '@deepseek-ai/cordis',
])
const CLIENT_EXTERNALS = new Set([
  'react',
  'react/jsx-runtime',
  'react-dom',
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-client-ui-layout/client',
  '@deepseek-ai/dsh-client-ui-sidebar/client',
  '@deepseek-ai/dsh-client-ui-slots',
])

export default defineConfig([
  {
    name: PACKAGE_NAME,
    entry: {
      index: 'src/index.ts',
    },
    outDir: 'lib',
    format: 'esm',
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    clean: false,
    sourcemap: true,
    deps: {
      neverBundle: (id: string) => NODE_EXTERNALS.has(id),
      alwaysBundle: (id: string) => !NODE_EXTERNALS.has(id),
    },
  },
  {
    name: `${PACKAGE_NAME}/client`,
    entry: { client: 'src/client/index.ts' },
    outDir: 'lib',
    format: 'cjs',
    platform: 'browser',
    define: { __JOYHOUSE_PRODUCT__: JSON.stringify({ name: product.name, edition: product.edition }) },
    target: 'es2022',
    fixedExtension: false,
    dts: false,
    clean: false,
    sourcemap: true,
    deps: {
      neverBundle: (id: string) => CLIENT_EXTERNALS.has(id),
      alwaysBundle: (id: string) => !CLIENT_EXTERNALS.has(id),
    },
    outputOptions: {
      entryFileNames: 'client.js',
      banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(PACKAGE_NAME)}, factory: (require) => {`,
      footer: 'return module.exports; } });',
      intro: 'var module = { exports: {} }; var exports = module.exports;',
    },
  },
])
