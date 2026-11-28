/**
 * Behaviour of the scorer, exercised without a ledger.
 *
 * The case that motivated this file: a drive-letter path carries the same file
 * and folder names on every entry of a machine — the same `文档` / `工作` / `src` /
 * `node_modules`. Token evidence from a path therefore appeared in unrelated
 * texts and vouched for entries that had nothing to do with each other. A plain
 * `old_string was not found in D:\文档\1工作站\...` error matched a Windows ACL
 * entry at score 13 purely because both contained the same Chinese folder names.
 *
 * Run with `node scripts/check-search.mjs`.
 */
import { scoreEntry, tokenize } from '../lib/search.js'

let failures = 0
const expect = (label, ok, detail) => {
  if (!ok) failures += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok || detail === undefined ? '' : ` → ${detail}`}`)
}

/** The push threshold these cases are judged against. */
const GATE = 10

/** A real confirmed entry about Windows sandbox ACLs, path and all. */
const aclEntry = {
  id: 'acl',
  kind: 'troubleshoot',
  domain: 'environment',
  title: 'workspace-write 下工作区写入被拒的根因：子目录缺 Low Mandatory Level 标签',
  problem:
    'Furrity（Astro 7.2.0 + vite 8.2.0，工作区 D:\\文档\\1工作站\\testTheme\\Furrity）在 workspace-write 档位下，工作区根、dist、.astro 内写文件正常，但 src、src\\constants 内写文件一律 EPERM。',
  resolution: '用 diagnose 脚本修复，改前备份 DACL',
  rejected: 'EPERM: operation not permitted',
  signals: [
    'EPERM: operation not permitted',
    'Mandatory Label',
    'Mandatory Level',
    'require is not defined',
    'Unable to load your Astro config',
    'npm-cache',
  ],
  tags: ['windows', 'sandbox'],
  scope: 'machine',
  status: 'confirmed',
  archived: false,
  createdAt: 0,
  updatedAt: 0,
  lastHitAt: 0,
  hits: 0,
  pushed: 0,
  source: {},
}

const score = (text, entry = aclEntry) =>
  scoreEntry(entry, { text, tokens: tokenize(text), platform: 'win32', cwd: 'D:\\work' }).score

console.log('--- a shared directory path is not evidence ---')
{
  const unrelated = 'Error: old_string was not found in "D:\\文档\\1工作站\\dsh-plugins\\solution-ledger\\lib\\client.js"'
  const value = score(unrelated)
  expect('unrelated error stays under the gate', value < GATE, `score ${value}, gate ${GATE}`)
  expect('its path contributed no chinese tokens', !tokenize(unrelated).has('文档'), `tokens ${[...tokenize(unrelated)].join('|')}`)
}

console.log('\n--- the failure the entry was recorded for still matches ---')
{
  const real =
    'Error: [sandbox: file access denied under workspace-write mode] EPERM: operation not permitted, write D:\\文档\\1工作站\\testTheme\\Furrity\\src'
  const value = score(real)
  expect('real sandbox error clears the gate', value >= GATE, `score ${value}`)
}

console.log('\n--- signals still match verbatim, paths included ---')
{
  const locked = 'EPERM: npm-cache is locked'
  const value = score(locked)
  expect('a signal hit still counts', value >= 5, `score ${value}`)
}

console.log('\n--- urls are not mistaken for drive letters ---')
{
  const tokens = tokenize('fetch failed for https://api.example.com/v1/users')
  expect('the scheme survives intact', tokens.has('https'), `tokens ${[...tokens].join('|')}`)
  expect('the scheme is not truncated to http', !tokens.has('http'), `tokens ${[...tokens].join('|')}`)
  expect(
    'the host still contributes',
    [...tokens].some((token) => token.startsWith('api.example.com')),
    `tokens ${[...tokens].join('|')}`,
  )
}

console.log('\n--- every path style collapses to its basename ---')
{
  const win = tokenize("ENOENT: open 'D:\\文档\\1工作站\\lib\\client.js'")
  expect('windows path keeps its file name', win.has('client.js'), `tokens ${[...win].join('|')}`)
  expect('windows path drops its folders', !win.has('文档'), `tokens ${[...win].join('|')}`)

  const posix = tokenize('ENOENT: open /home/qiyao/文档/project/app.js')
  expect('posix path keeps its file name', posix.has('app.js'), `tokens ${[...posix].join('|')}`)
  expect('posix path drops its folders', !posix.has('文档'), `tokens ${[...posix].join('|')}`)

  const unc = tokenize('copy \\\\server\\share\\文档\\file.txt')
  expect('unc path keeps its file name', unc.has('file.txt'), `tokens ${[...unc].join('|')}`)
  expect('unc path drops its folders', !unc.has('文档'), `tokens ${[...unc].join('|')}`)
}

console.log('\n--- a slash between words is not a path ---')
{
  const slash = tokenize('A/B 测试 and/or 读写')
  expect('a word-adjacent slash is kept', slash.has('a/b'), `tokens ${[...slash].join('|')}`)
  expect('the chinese beside it survives', slash.has('测试'), `tokens ${[...slash].join('|')}`)
}

console.log('\n--- a chinese predicate glued to a path survives ---')
{
  const glued = tokenize('错误：D:\\文档\\我的项目不存在')
  expect('the directory is gone', !glued.has('文档'), `tokens ${[...glued].join('|')}`)
  expect('the predicate is kept', glued.has('存在'), `tokens ${[...glued].join('|')}`)
}

console.log('\n--- a compound word counts once, not once per fragment ---')
{
  // `tokenize` also emits `danger`, `full` and `access` for this title, so the
  // fragments alone used to fill the title bucket and carry a completely
  // unrelated entry to 18 points.
  const entry = {
    ...aclEntry,
    title: 'pnpm 链接在沙箱内会被拒，需一次性 danger-full-access',
    problem: '',
    resolution: '',
    rejected: '',
    signals: [],
  }
  const value = score('the user rejected escalating to danger-full-access', entry)
  expect('one compound cannot saturate the title bucket', value < GATE, `score ${value}, gate ${GATE}`)
}

console.log('\n--- a lone fragment still matches the compound ---')
{
  const entry = { ...aclEntry, title: 'pnpm needs danger-full-access', problem: '', resolution: '', rejected: '', signals: [] }
  const value = score('danger', entry)
  expect('typing one fragment still finds the entry', value > 0, `score ${value}`)
}

console.log('\n--- two compounds sharing a fragment still count once ---')
{
  // `sandbox-local` against `sandbox-local-store`: the two fragment hits (`sandbox`,
  // `local`) name one concept, so the field is worth 2 text points, not 4.
  const entry = {
    ...aclEntry,
    title: 'sandbox-local-store needs a writable volume',
    problem: '',
    resolution: '',
    rejected: '',
    signals: [],
  }
  const value = score('sandbox-local', entry)
  expect('a shared fragment is one piece of evidence', value === 4, `score ${value}, expected 4 (2 text + 2 confirmed)`)
}

console.log('\n--- chinese text keeps working without paths ---')
{
  const entry = { ...aclEntry, title: '工作区写入被拒', problem: '工作区写入被拒，子目录缺标签' }
  const value = score('工作区写入被拒', entry)
  expect('a chinese query still matches chinese text', value >= GATE, `score ${value}`)
}

console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`}`)
process.exitCode = failures === 0 ? 0 : 1
