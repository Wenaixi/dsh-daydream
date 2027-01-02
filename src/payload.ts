import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

declare const __DD_RELEASE__: boolean
type Package = {name?:string;version:string;os?:string[];cpu?:string[];libc?:string[];optionalDependencies?:Record<string,string>}

export function checkTarget(pkg:Package,target:string,version:string) {
  const [os,cpu] = target.split('-')
  if (pkg.version !== version || pkg.os?.length !== 1 || pkg.os[0] !== os ||
      pkg.cpu?.length !== 1 || pkg.cpu[0] !== cpu ||
      (os === 'linux' && (pkg.libc?.length !== 1 || pkg.libc[0] !== 'glibc'))) {
    throw Object.assign(Error('平台载荷版本或架构不匹配'),{code:'ENOTSUP'})
  }
}

let root: string | undefined
export function payloadRoot(): string {
  if (root) return root
  const base = dirname(import.meta.dirname)
  if (typeof __DD_RELEASE__ === 'undefined' || !__DD_RELEASE__) return join(base,'lib')
  const target = `${process.platform}-${process.arch}`
  if (process.platform === 'linux') {
    const report = process.report.getReport() as {header:{glibcVersionRuntime?:string}}
    if (!report.header.glibcVersionRuntime) throw Object.assign(Error('仅支持 glibc Linux'),{code:'ENOTSUP'})
  }
  const load = createRequire(import.meta.url)
  const pkg:Package = load('../package.json')
  let dir = base
  if (pkg.os) {
    checkTarget(pkg,target,pkg.version)
  } else {
    const name = `@wenaixi/dsh-daydream-${target}`
    if (pkg.optionalDependencies?.[name] !== pkg.version) throw new Error('未声明当前平台依赖')
    const file = load.resolve(`${name}/package.json`)
    const dep:Package = load(file)
    if (dep.name !== name) throw new Error('平台包名不匹配')
    checkTarget(dep,target,pkg.version)
    dir = dirname(file)
  }
  return root = join(dir,'payload')
}
