import { build } from 'esbuild'
import { hash } from 'node:crypto'
import { chmod, copyFile, mkdir, readFile } from 'node:fs/promises'
import manifest from '../package.json' with { type: 'json' }
import { targets } from '../src/niu-runtime.ts'

if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted') {
  throw Error('只允许由 GitHub 托管 CI 装配')
}
const packaging = process.env.DD_BUILD_NATIVE === 'pack'
const engines = {}
await mkdir('lib', { recursive: true })
await mkdir('dist', { recursive: true })
for (const target of packaging ? targets : [`${process.platform}-${process.arch}`]) {
  const exe = target.startsWith('win32-') ? 'dd-search.exe' : 'dd-search'
  const file = packaging ? `dist/raw/${target}/${exe}` : `lib/${exe}`
  if (!packaging) await copyFile(`native/target/release/${exe}`,file)
  await chmod(file, 0o755)
  engines[target] = { name:exe, sha256:hash('sha256', await readFile(file)) }
}

// 远程方法的参数名参与宿主协议，不能压缩重命名。
const host = await build({
  entryPoints: ['src/index.ts'], outfile: 'lib/index.js', format: 'esm', platform: 'node',
  target: 'node24', bundle: true, external: ['@deepseek-ai/*'], legalComments: 'eof',
  define: { __DD_SEARCH__: JSON.stringify(engines), __DD_RELEASE__: JSON.stringify(packaging) }, metafile: true,
  banner: { js: `import {createRequire as ddRequire} from 'node:module';const require=ddRequire(import.meta.url);` },
})
const client = await build({
  entryPoints: ['src/client/index.ts'], outfile: 'lib/client.js', format: 'cjs', platform: 'browser',
  target: 'es2022', bundle: true, external: ['react','@deepseek-ai/dsh-client-ui-primitives'], legalComments: 'eof', metafile: true,
  banner: { js: `window.__ModuleLoader__.load({id:${JSON.stringify(manifest.name)},factory(require){const module={exports:{}};` },
  footer: { js: 'return module.exports;}});' },
})
if (packaging) {
  const { notices } = await import('./notices.mjs')
  await notices(Object.keys({...host.metafile.inputs,...client.metafile.inputs}))
}
