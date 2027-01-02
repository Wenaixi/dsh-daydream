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
  const sysroot = execFileSync('rustc',['--print','sysroot'],{encoding:'utf8'}).trim()
  packages.push(['Rust standard library',join(sysroot,'share/doc/rust')])
  const texts = new Map()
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
