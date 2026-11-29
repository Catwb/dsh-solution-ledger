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

console.log('\n--- a shared install path is not evidence ---')
{
  // Reported from a live session: a `grep` failure that merely named the install
  // directory matched this entry at 13, over the gate, with no signal hit at all.
  // The words `dsh`, `deepseek` and `harness` are in the path of everything here,
  // so they have to be worth nothing.
  const entry = {
    ...aclEntry,
    title: 'DSH 工作区沙箱起不来时给目录补 WRITE_OWNER',
    problem:
      'sandbox-local: windows-acl workspace grant failed: Win32Error: SetNamedSecurityInfoW failed (Win32 5): grantWrite(D:\\Deepseek Harness)。任何 pwsh 命令都在执行前被拒。',
    resolution: '用 diagnose 脚本 repair',
    rejected: '',
    signals: ['windows-acl workspace grant failed', 'SetNamedSecurityInfoW', 'grantWrite', 'sandbox-local'],
  }
  const noise =
    'Error: grep search failed (exit 2): rg: D:\\Deepseek Harness\\resources\\app.asar\\dsh: IO error for operation on '
    + 'D:\\Deepseek Harness\\resources\\app.asar\\dsh: 系统找不到指定的路径。 (os error 3)'
  const value = score(noise, entry)
  expect('an install path shared by every entry is not evidence', value < GATE, `score ${value}, gate ${GATE}`)
}

console.log('\n--- a javascript stack trace is not evidence ---')
{
  // Reported from a live session: `TypeError: store.entries.find is not a
  // function` scored 20 against a pnpm sandbox entry, again with zero signal
  // hits, because `at`, `is`, `not`, `function`, `node`, `internal` and `module`
  // each counted as one concept at 2 points.
  const entry = {
    ...aclEntry,
    title: 'pnpm dev 报 require is not defined 是沙箱造成的，danger-full-access 下可正常启动',
    problem: '同一份代码在 workspace-write 下 pnpm dev 必定报 Unable to load your Astro config + require is not defined',
    resolution: '',
    rejected: '',
    signals: ['require is not defined', 'Unable to load your Astro config'],
  }
  const stack =
    'TypeError: store.entries.find is not a function\n'
    + '    at file:///D:/x/[eval1]:3:29\n'
    + '    at ModuleJob.run (node:internal/modules/esm/module_job:439:25)\n'
    + '    at async node:internal/modules/esm/loader:643:28'
  const value = score(stack, entry)
  expect('a stack trace is not evidence', value < GATE, `score ${value}, gate ${GATE}`)
}

console.log('\n--- the words a stack is made of are dropped, the code is kept ---')
{
  const trace = tokenize('TypeError: x is not a function\n    at ModuleJob.run (node:internal/modules/esm/module_job:439:25)')
  expect('function words are not tokens', trace.has('is') === false && trace.has('not') === false, [...trace].join(' '))
  expect('runtime plumbing is not a token', trace.has('node') === false, [...trace].join(' '))
  expect('a line number is not a token', trace.has('439') === false, [...trace].join(' '))
  expect('a whole stack-frame line is dropped', trace.has('modulejob.run') === false, [...trace].join(' '))
  // The other half of the trade. These words were tempting to stop precisely
  // because they fill a frame, but in prose they are the subject: this ledger
  // holds an entry about ESM resolution that `import` has to keep finding.
  const prose = tokenize('本地 link 插件不能 import @deepseek-ai/* ，ESM 解析失败')
  expect('module vocabulary survives outside a frame', prose.has('import') && prose.has('esm'), [...prose].join(' '))
  const code = tokenize('ERR_MODULE_NOT_FOUND')
  expect('an error code survives as one token', code.has('err_module_not_found'), [...code].join(' '))
}

console.log('\n--- a verbatim failure outranks any token count ---')
{
  // Token overlap cannot express "identical". With only the stopword pass, this
  // sentence scored 6 against the entry that recorded it word for word, below the
  // gate, while an unrelated entry could reach 6 on noise.
  const problem = 'TypeError: object is not iterable'
  const own = score(problem, { ...aclEntry, problem, signals: [] })
  expect('a verbatim problem clears the gate with no signal', own >= GATE, `score ${own}, gate ${GATE}`)
  const elsewhere = score(problem, { ...aclEntry, problem: 'pnpm needs danger-full-access', signals: [] })
  expect('the same words on another entry do not', elsewhere < GATE, `score ${elsewhere}, gate ${GATE}`)
  const short = score('error', { ...aclEntry, problem: 'error', signals: [] })
  expect('a generic phrase earns no verbatim bonus', short < GATE, `score ${short}, gate ${GATE}`)
}

console.log('\n--- the verbatim bonus has edges, and they hold ---')
{
  // The bonus is a +10 and a 20-character floor, both picked by judgement rather
  // than measurement. These cases are what the judgement has to survive.
  const verbatimScore = (query, problem) => score(query, { ...aclEntry, problem, signals: [] })
  const pad = (n) => 'x'.repeat(n)
  // Compared as a difference rather than an absolute: the bonus is +10 on top of
  // whatever the entry already scores, so the edge is what has to be right.
  const nineteen = verbatimScore(pad(19), `prefix ${pad(19)} suffix`)
  const twenty = verbatimScore(pad(20), `prefix ${pad(20)} suffix`)
  expect('the bonus starts at exactly 20 characters', twenty - nineteen >= 9, `${nineteen} -> ${twenty}`)

  // A generic phrase that a different entry could also contain must not carry an
  // entry over the gate on the bonus alone... unless the entry really did record
  // it, which is the point. What must not happen is the bonus firing when the
  // problem merely shares words.
  const nearMiss = 'TypeError: object is not iterable'
  expect('sharing words is not a verbatim match', verbatimScore(nearMiss, 'TypeError: object has no keys') < GATE, String(verbatimScore(nearMiss, 'TypeError: object has no keys')))

  // Whitespace around the query is trimmed before comparing, or a copy-paste with
  // a trailing newline would silently lose the strongest evidence there is.
  const padded = `\n  ${nearMiss}  \n`
  expect('surrounding whitespace is trimmed', verbatimScore(padded, `log:\n${nearMiss}\nend`) >= GATE, String(verbatimScore(padded, `log:\n${nearMiss}\nend`)))

  // Chinese is the common case in this ledger. Character counting is the same.
  const zh = '找不到指定的路径，错误码 os error 3'
  expect('a chinese verbatim problem matches', verbatimScore(zh, `context: ${zh}`) >= GATE, String(verbatimScore(zh, `context: ${zh}`)))

  // A multi-line query almost never matches verbatim, because the entry stores the
  // failure on one line. That is allowed to be weaker, but it must not be worse
  // than the token path it replaced.
  const multi = 'Error: connection refused\n    at connect (/srv/db.js:42:13)'
  expect('a multi-line query still scores on tokens', verbatimScore(multi, 'connect: connection refused on port 5432') > 0, String(verbatimScore(multi, 'connect: connection refused on port 5432')))
}

console.log('\n--- a file URL keeps its file name ---')
{
  // Measured: dropping the whole URL left `Failed to load file:///D:/app/dist/
  // index.html` with nothing but `load`, so the file was unfindable.
  const url = tokenize('Failed to load file:///D:/app/dist/index.html')
  expect('the file name survives a file:// URL', url.has('index.html'), [...url].join(' '))
}

console.log('\n--- an indented line is not automatically a stack frame ---')
{
  // Quoting an error inside a paragraph looks like a frame. A bare "indented line
  // starting with at" rule deleted this whole line and lost `pwsh` with it.
  const quoted = tokenize('沙箱拒绝写入\n  at 这一步之后所有 pwsh 命令都不行')
  expect('a quoted line keeps its content', quoted.has('pwsh'), [...quoted].join(' '))
}

console.log('\n--- chinese text keeps working without paths ---')
{
  const entry = { ...aclEntry, title: '工作区写入被拒', problem: '工作区写入被拒，子目录缺标签' }
  const value = score('工作区写入被拒', entry)
  expect('a chinese query still matches chinese text', value >= GATE, `score ${value}`)
}

console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`}`)
process.exitCode = failures === 0 ? 0 : 1
