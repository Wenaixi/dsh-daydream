import assert from 'node:assert/strict'
import { glob, readFile, access } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import pkg from '../package.json' with { type: 'json' }

for (const file of pkg.files) await access(file)
const log = await readFile('CHANGELOG.md','utf8')
assert.match(log,/^## \[Unreleased\]$/m)
assert.ok(log.includes(`## [${pkg.version}] - `) && log.includes(`/releases/tag/v${pkg.version}`))
for (const file of ['README.md','README.zh.md']) {
  const readme = await readFile(file,'utf8')
  for (const [engine,range] of Object.entries(pkg.engines)) {
    const label = engine==='dsh'?'DSH':engine
    const encoded = encodeURIComponent(range.replaceAll('-','--'))
    assert.ok(readme.includes(`badge/${label}-${encoded}-`),`${file}: ${engine}`)
  }
  for (const marker of [`npm/v/${pkg.name}?`,`License-${pkg.license}-`,`${pkg.name}@${pkg.version}`,`${pkg.name}-${pkg.version}.tgz`,'search.yml/badge.svg','benchmark.yml/badge.svg']) {
    assert.ok(readme.includes(marker),`${file}: ${marker}`)
  }
}
for await (const file of glob(['*.md','docs/**/*.md','.github/**/*.md'])) {
  const text = await readFile(file,'utf8')
  for (const [,link] of text.matchAll(/\]\(([^\s)]+)\)/g)) {
    if (/^https?:\/\//.test(link)) continue
    const [path,anchor] = link.split('#')
    const target=path?resolve(dirname(file),decodeURIComponent(path)):file
    await access(target)
    if(anchor && target.endsWith('.md')) {
      const headings=(await readFile(target,'utf8')).split('\n').filter(line=>line.startsWith('#'))
      assert.ok(headings.some(h=>h.replace(/^#+\s*/,'').trim().toLowerCase().replaceAll(' ','-')===decodeURIComponent(anchor)),`${file}: ${link}`)
    }
  }
  for (const [,example] of text.matchAll(/```json\s*\n([\s\S]*?)```/g)) JSON.parse(example)
}
