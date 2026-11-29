/**
 * Assertions for the panel's update state machine.
 *
 * The page cannot be rendered here: it is a `window.__ModuleLoader__` bundle whose
 * half needs a browser and a live Host. But the part that decides what the user is
 * told after an install settles is plain arithmetic over the route's answer, and
 * that part is where the expensive mistakes live — reporting a refused install as
 * success is exactly what once made a rolled-back update look like it worked.
 *
 * Those functions are lifted straight out of `lib/client.js` and evaluated here, so
 * nothing has to be exported for the test's benefit and the code under test is the
 * code that ships.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const CLIENT = new URL('../lib/client.js', import.meta.url)

let failures = 0
const check = (name, body) => {
  try {
    body()
    console.log(`ok   ${name}`)
  } catch (error) {
    failures += 1
    console.log(`FAIL ${name}\n     ${error?.message ?? error}`)
  }
}

/**
 * Copy one function declaration out of the bundle.
 *
 * Brace counting is enough here because neither function contains a brace inside a
 * string or a template literal. A function that disappears or changes shape fails
 * loudly instead of quietly testing nothing.
 * @param source - the whole client bundle.
 * @param name - the function to lift.
 * @returns its source, ready to evaluate.
 */
function lift(source, name) {
  const marker = `function ${name}(`
  const start = source.indexOf(marker)
  assert.ok(start >= 0, `${name} is gone from lib/client.js — update this test`)
  let depth = 0
  let index = source.indexOf('{', start)
  const bodyStart = index
  for (; index < source.length; index += 1) {
    const ch = source[index]
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, index + 1)
    }
  }
  throw new Error(`unbalanced braces after ${name} at ${bodyStart}`)
}

const source = readFileSync(CLIENT, 'utf8')

/** Evaluate one lifted function in its own scope and hand it back. */
const build = (name) => {
  const body = lift(source, name)
  // eslint-disable-next-line no-new-func -- the point is to run the shipped source
  return new Function(`${body}\nreturn ${name};`)()
}

let describeInstall
let describeHintKey
let shouldShowUpdateStrip
let canStartCheck
try {
  describeInstall = build('describeInstall')
  describeHintKey = build('describeHintKey')
  shouldShowUpdateStrip = build('shouldShowUpdateStrip')
  canStartCheck = build('canStartCheck')
} catch (error) {
  console.log(`FAIL the panel functions could not be lifted\n     ${error?.message ?? error}`)
  process.exitCode = 1
  describeInstall = null
}

if (describeInstall !== null) {
  // ---- what the page says after an install ----
  check('a normal install reports the version the Host installed', () => {
    const settled = describeInstall(
      { steps: ['remove', 'install'], result: { to: '0.3.1', result: { application: 'applied', version: '0.3.1' } } },
      { latest: '0.3.1' },
    )
    assert.equal(settled.to, '0.3.1')
    assert.equal(settled.restart, '')
    assert.deepEqual(settled.phases, ['remove', 'install'])
  })

  check('the installed version wins over the requested one', () => {
    // pnpm's minimumReleaseAge can install something older than `to`.
    const settled = describeInstall({ result: { to: '0.3.1', result: { version: '0.3.0' } } }, null)
    assert.equal(settled.to, '0.3.0')
  })

  check('it falls back to the request, then to the check', () => {
    assert.equal(describeInstall({ result: { to: '0.3.1' } }, null).to, '0.3.1')
    assert.equal(describeInstall(null, { latest: '0.3.2' }).to, '0.3.2')
  })

  check('an empty job does not produce a version', () => {
    assert.equal(describeInstall(null, null).to, '')
    assert.equal(describeInstall(undefined, undefined).to, '')
    assert.equal(describeInstall({}, {}).to, '')
  })

  check('a restart reason survives, so the page can ask for a restart', () => {
    const settled = describeInstall({ result: { result: { restartReason: 'no-hmr', version: '0.3.1' } } }, null)
    assert.equal(settled.restart, 'no-hmr')
  })

  check('a missing restart reason reads as an in-place swap', () => {
    assert.equal(describeInstall({ result: { result: { version: '0.3.1' } } }, null).restart, '')
    assert.equal(describeInstall({ result: { restorchReason: 'typo' } }, null).restart, '')
  })

  check('phases are passed through only when they are a list', () => {
    assert.deepEqual(describeInstall({ steps: ['a', 'b'] }, null).phases, ['a', 'b'])
    assert.deepEqual(describeInstall({ steps: 'a,b' }, null).phases, [])
    assert.deepEqual(describeInstall(null, null).phases, [])
  })

  // ---- which explanation the strip prints ----
  check('each capability mode gets its own explanation', () => {
    assert.equal(describeHintKey({ mode: 'registry' }), 'updateInstallHint')
    assert.equal(describeHintKey({ mode: 'local' }), 'updateLocalInstall')
    assert.equal(describeHintKey({ mode: 'disabled' }), 'updateDirectDisabled')
  })

  check('every other mode shares the generic explanation', () => {
    for (const mode of ['git', 'other', 'absent', 'external', 'broken', 'unknown', 'unavailable', 'error']) {
      assert.equal(describeHintKey({ mode }), 'updateDirectUnavailable', mode)
    }
  })

  check('no capability means no explanation', () => {
    assert.equal(describeHintKey(null), null)
    assert.equal(describeHintKey(undefined), null)
    assert.equal(describeHintKey('registry'), null, 'a bare string is not a capability')
  })
}

// ---- when the update strip is on screen at all ----
if (describeInstall !== null) {
  const state = (over) => ({ phase: 'idle', report: null, error: null, backup: null, job: null, reveal: false, ...over })

  check('a background check that found nothing shows nothing', () => {
    // The complaint this answers: a grey "up to date · v0.2.17 · checked 22:41"
    // line was on screen on every visit to the panel.
    assert.equal(shouldShowUpdateStrip(state({ phase: 'ready', report: { hasUpdate: false } })), false)
  })

  check('a background check that is still running shows nothing', () => {
    assert.equal(shouldShowUpdateStrip(state({ phase: 'checking' })), false)
  })

  check('a background check that failed shows nothing', () => {
    assert.equal(shouldShowUpdateStrip(state({ phase: 'failed', error: 'timeout' })), false)
  })

  check('a background check that found an update shows it', () => {
    assert.equal(shouldShowUpdateStrip(state({ phase: 'ready', report: { hasUpdate: true } })), true)
  })

  check('asking from the footer reveals any answer', () => {
    for (const phase of ['checking', 'ready', 'failed']) {
      assert.equal(shouldShowUpdateStrip(state({ phase, report: { hasUpdate: false }, reveal: true })), true, phase)
    }
  })

  check('an install in flight is always shown', () => {
    // The user started it, so it must not be hidden by the silence rule.
    for (const phase of ['installing', 'installed', 'install-failed', 'backing-up']) {
      assert.equal(shouldShowUpdateStrip(state({ phase })), true, phase)
    }
  })

  check('nothing is shown before the first check or when it is off', () => {
    assert.equal(shouldShowUpdateStrip(state({ phase: 'idle' })), false)
    assert.equal(shouldShowUpdateStrip(state({ phase: 'disabled' })), false)
  })

  check('a malformed state does not throw', () => {
    assert.equal(shouldShowUpdateStrip(null), false)
    assert.equal(shouldShowUpdateStrip(undefined), false)
    assert.equal(shouldShowUpdateStrip({ phase: 'ready', report: 'nonsense' }), false)
  })

  check('a check answered "disabled" stays invisible even when asked for', () => {
    // The Host refuses the check because configuration turned it off; there is no
    // answer to show, and the footer says so instead.
    assert.equal(shouldShowUpdateStrip(state({ phase: 'disabled', reveal: true })), false)
  })

  check('a finished backup keeps the strip up before the install starts', () => {
    // `backupFirst` returns to `ready` and `directInstall` sets `installing` one
    // tick later. If a check failed during the backup, `report` is null, so the
    // strip would vanish in the middle of updating without this case.
    const backup = { path: 'C:/b', restoreCommand: 'dsh plugin add file:C:/b' }
    assert.equal(shouldShowUpdateStrip(state({ phase: 'ready', report: null, backup })), true)
    assert.equal(shouldShowUpdateStrip(state({ phase: 'ready', report: { hasUpdate: false } })), false)
  })
}

// ---- which phases may start a new check ----
if (canStartCheck !== null) {
  check('a check may not start while another one runs', () => {
    assert.equal(canStartCheck('checking'), false)
  })

  check('a check may not start while an install owns the phase', () => {
    // Firing one mid-backup turned a running install back into "update available";
    // its button then hit a Host answering 409 and the page reported a failure.
    assert.equal(canStartCheck('backing-up'), false)
    assert.equal(canStartCheck('installing'), false)
  })

  check('every other phase may start a check', () => {
    for (const phase of ['idle', 'ready', 'failed', 'disabled', 'installed', 'install-failed']) {
      assert.equal(canStartCheck(phase), true, phase)
    }
  })
}

// ---- every key the panel can print must exist in both dictionaries ----
check('the hint keys exist in zh and en', () => {
  const start = source.indexOf('const zh = {')
  const end = source.indexOf('const en = {')
  assert.ok(start >= 0 && end > start, 'the dictionaries moved; update this test')
  const zh = source.slice(start, end)
  const en = source.slice(end)
  for (const key of ['updateInstallHint', 'updateLocalInstall', 'updateDirectDisabled', 'updateDirectUnavailable']) {
    assert.ok(zh.includes(`${key}:`), `${key} missing from zh`)
    assert.ok(en.includes(`${key}:`), `${key} missing from en`)
  }
})

if (failures > 0) {
  console.log(`\n${failures} panel assertion(s) failed`)
  process.exitCode = 1
} else {
  console.log('\nall panel assertions passed')
}
