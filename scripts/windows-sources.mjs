import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { create } from 'tar'
import { download } from './pack-runtime.mjs'

// 与 v1.5.10 中 niugit、gawk 及其动态库一起提供；这些源码不进运行目录。
const inputs = [
  ['git-2.56.0.windows.4.tar.gz','https://codeload.github.com/git-for-windows/git/tar.gz/refs/tags/v2.56.0.windows.4','34f83d6af52f09b997e295db337ede5bbd1613db4405c4b32a05fc9c5363758c'],
  ['niu-git-2.56.0.3.tar.gz','https://codeload.github.com/unixwin/niu-git/tar.gz/refs/tags/v2.56.0.3','5a34f08d52be0cb70d6625cafa7e8b9b20a391dd76429ee0b4a8c5e09280783c'],
  ['build-gawk-ucrt.sh','https://github.com/unixwin/wpm-artifacts/releases/download/gawk-5.4.2-unixwin1/build-gawk-ucrt.sh','dc64abbfaf1a0db85c504967001c2b1e4c7bd76317737d1970c85e6e9f43aed2'],
  ['gawk-5.4.2.tar.xz','https://ftp.gnu.org/gnu/gawk/gawk-5.4.2.tar.xz','b95e4909533b5f988c6b5e5539b3b3ddf76e7d7df02ca2e5b5b7d6f62db78e6a'],
  ['gmp-6.3.0.tar.xz','https://ftp.gnu.org/gnu/gmp/gmp-6.3.0.tar.xz','a3c2b80201b89e68616f4ad30bc66aee4927c3ce50e33929ca819d5c43538898'],
  ['mpfr-4.2.2.tar.xz','https://ftp.gnu.org/gnu/mpfr/mpfr-4.2.2.tar.xz','b67ba0383ef7e8a8563734e2e889ef5ec3c3b898a01d00fa0a6869ad81c6ce01'],
  ['readline-8.3.tar.gz','https://ftp.gnu.org/gnu/readline/readline-8.3.tar.gz','fe5383204467828cd495ee8d1d3c037a7eba1389c22bc6a041f627976f9061cc'],
  ['ncurses-6.6.tar.gz','https://ftp.gnu.org/gnu/ncurses/ncurses-6.6.tar.gz','355b4cbbed880b0381a04c46617b7656e362585d52e9cf84a67e2009b749ff11'],
]

export async function collectSources(file) {
  const cwd='dist/windows-sources'
  await mkdir(cwd)
  for(const [name,url,digest] of inputs) {
    const body=await download(url)
    assert.equal(hash('sha256',body),digest,name)
    await writeFile(`${cwd}/${name}`,body,{flag:'wx'})
  }
  await writeFile(`${cwd}/SOURCES.txt`,inputs.map(([name,url,digest])=>`${digest}  ${name}\n${url}`).join('\n')+'\n')
  await create({cwd,file,portable:true,noMtime:true},['SOURCES.txt',...inputs.map(([name])=>name)])
}
