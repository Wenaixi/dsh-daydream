import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

// 收集构建用到的 JS 包及锁定的 Rust 依赖，保留各自许可原文。
export async function notices(inputs) {
  const dirs = new Set(inputs.map(p=>p.match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0]).filter(Boolean))
  const packages = []
  for (const dir of dirs) {
    const pkg = JSON.parse(await readFile(join(dir,'package.json'),'utf8'))
    packages.push([`npm: ${pkg.name}@${pkg.version}`,dir])
  }
  const metadata = JSON.parse(execFileSync('cargo',['metadata','--format-version','1','--locked','--manifest-path','native/Cargo.toml'],{encoding:'utf8',maxBuffer:16<<20}))
  const nodes = new Map(metadata.resolve.nodes.map(node=>[node.id,node]))
  const shipped = new Set([metadata.resolve.root])
  for (const id of shipped) {
    for (const dep of nodes.get(id).deps) {
      if (dep.dep_kinds.some(edge=>edge.kind!=='dev')) shipped.add(dep.pkg)
    }
  }
  for (const pkg of metadata.packages) {
    if (pkg.source && shipped.has(pkg.id)) packages.push([`crates.io: ${pkg.name}@${pkg.version}`,dirname(pkg.manifest_path)])
  }
  const texts = new Map()
  const version=execFileSync('rustc',['-Vv'],{encoding:'utf8'})
  const commit=version.match(/^commit-hash: ([a-f0-9]{40})$/m)?.[1]
  assert.ok(commit,'无法确认 Rust 工具链版本')
  for(const file of ['COPYRIGHT','LICENSE-MIT','LICENSE-APACHE']) {
    const url=`https://raw.githubusercontent.com/rust-lang/rust/${commit}/${file}`
    const response=await fetch(url,{signal:AbortSignal.timeout(30000)})
    assert.ok(response.ok,`无法取得 ${url}`)
    const text=(await response.text()).trim()
    assert.ok(text.length>100)
    texts.set(text,[`Rust standard library: ${url}`])
  }
  for (const [label,dir] of packages) {
    const files = (await readdir(dir,{withFileTypes:true})).filter(e=>e.isFile() && /^(licen[cs]e|copying|notice|unlicense)([-_.]|$)/i.test(e.name))
    assert.ok(files.length,`缺少许可文本: ${label}`)
    for (const file of files.sort((a,b)=>a.name.localeCompare(b.name))) {
      const text = (await readFile(join(dir,file.name),'utf8')).trim()
      assert.ok(text,`${label}: ${file.name}`)
      if(!texts.has(text)) texts.set(text,[])
      texts.get(text).push(`${label} (${file.name})`)
    }
  }
  await writeFile('THIRD-PARTY-NOTICES.txt',[...texts].map(([text,labels])=>`${labels.join('\n')}\n\n${text}\n`).join('\n'))
}
