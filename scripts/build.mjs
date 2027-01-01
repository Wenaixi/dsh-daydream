import { build } from 'esbuild'
import { hash } from 'node:crypto'
import { chmod, copyFile, mkdir, readFile } from 'node:fs/promises'
import manifest from '../package.json' with { type: 'json' }

let engine = null
if (process.env.DD_BUILD_NATIVE === '1') {
  if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted') {
    throw Error('原生引擎只允许由 GitHub 托管 CI 装配')
  }
  const name = process.platform === 'win32' ? 'dd-search.exe' : 'dd-search'
  await mkdir('lib', { recursive: true })
  await mkdir('dist', { recursive: true })
  await copyFile(`native/target/release/${name}`, `lib/${name}`)
  await chmod(`lib/${name}`, 0o755)
  engine = { name, platform: process.platform, arch: process.arch, sha256: hash('sha256', await readFile(`lib/${name}`)) }
}

// 远程方法的参数名参与宿主协议，不能压缩重命名。
await build({
  entryPoints: ['src/index.ts'], outfile: 'lib/index.js', format: 'esm', platform: 'node',
  target: 'node24', bundle: true, external: ['@deepseek-ai/*'], legalComments: 'eof',
  define: { __DD_SEARCH__: JSON.stringify(engine) },
  banner: { js: `import {createRequire as ddRequire} from 'node:module';const require=ddRequire(import.meta.url);` },
})
await build({
  entryPoints: ['src/client/index.ts'], outfile: 'lib/client.js', format: 'cjs', platform: 'browser',
  target: 'es2022', bundle: true, external: ['react'], legalComments: 'eof',
  banner: { js: `window.__ModuleLoader__.load({id:${JSON.stringify(manifest.name)},factory(require){const module={exports:{}};` },
  footer: { js: 'return module.exports;}});' },
})
