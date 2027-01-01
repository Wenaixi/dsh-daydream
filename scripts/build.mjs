import { build } from 'esbuild'
import manifest from '../package.json' with { type: 'json' }

// 远程方法的参数名参与宿主协议，不能压缩重命名。
await build({
  entryPoints: ['src/index.ts'], outfile: 'lib/index.js', format: 'esm', platform: 'node',
  target: 'node24', bundle: true, external: ['@deepseek-ai/*'], legalComments: 'eof',
  banner: { js: `import {createRequire as ddRequire} from 'node:module';const require=ddRequire(import.meta.url);` },
})
await build({
  entryPoints: ['src/client/index.ts'], outfile: 'lib/client.js', format: 'cjs', platform: 'browser',
  target: 'es2022', bundle: true, external: ['react'], legalComments: 'eof',
  banner: { js: `window.__ModuleLoader__.load({id:${JSON.stringify(manifest.name)},factory(require){const module={exports:{}};` },
  footer: { js: 'return module.exports;}});' },
})
