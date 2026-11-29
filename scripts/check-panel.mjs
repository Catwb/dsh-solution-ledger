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
try {
  describeInstall = build('describeInstall')
  describeHintKey = build('describeHintKey')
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
