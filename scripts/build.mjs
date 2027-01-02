import { build } from 'esbuild'
import { hash } from 'node:crypto'
import { chmod, copyFile, mkdir, readFile } from 'node:fs/promises'
import manifest from '../package.json' with { type: 'json' }

if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted') {
  throw Error('只允许由 GitHub 托管 CI 装配')
}
const universal = process.env.DD_BUILD_NATIVE === 'universal'
const targets = universal ? ['linux-x64','darwin-arm64','win32-x64'] : [`${process.platform}-${process.arch}`]
const engines = {}
await mkdir('lib', { recursive: true })
await mkdir('dist', { recursive: true })
for (const target of targets) {
  const exe = target.startsWith('win32-') ? 'dd-search.exe' : 'dd-search'
  const name = universal ? `${target}/${exe}` : exe
  if (!universal) await copyFile(`native/target/release/${exe}`, `lib/${exe}`)
  await chmod(`lib/${name}`, 0o755)
  engines[target] = { name, sha256: hash('sha256', await readFile(`lib/${name}`)) }
}

// 远程方法的参数名参与宿主协议，不能压缩重命名。
const host = await build({
  entryPoints: ['src/index.ts'], outfile: 'lib/index.js', format: 'esm', platform: 'node',
  target: 'node24', bundle: true, external: ['@deepseek-ai/*'], legalComments: 'eof',
  define: { __DD_SEARCH__: JSON.stringify(engines) }, metafile: true,
  banner: { js: `import {createRequire as ddRequire} from 'node:module';const require=ddRequire(import.meta.url);` },
})
const client = await build({
  entryPoints: ['src/client/index.ts'], outfile: 'lib/client.js', format: 'cjs', platform: 'browser',
  target: 'es2022', bundle: true, external: ['react'], legalComments: 'eof', metafile: true,
  banner: { js: `window.__ModuleLoader__.load({id:${JSON.stringify(manifest.name)},factory(require){const module={exports:{}};` },
  footer: { js: 'return module.exports;}});' },
})
if (universal) {
  const { notices } = await import('./notices.mjs')
  await notices(Object.keys({...host.metafile.inputs,...client.metafile.inputs}))
}
