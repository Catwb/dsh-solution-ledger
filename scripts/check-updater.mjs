/**
 * Assertions for the in-place updater.
 *
 * The interesting part is not the happy path: it is that this plugin refuses to
 * hand `updateBundle` anything it was not asked to install, and that the
 * coordinator survives the removal half of an update without also surviving the
 * plugin being switched off.
 *
 * The Host is faked here rather than imported: a test that needed a live
 * `pluginManager` could not run in CI, and the contracts being checked are the
 * ones this plugin owns.
 *
 * Each assertion runs immediately, because several of them read state that the
 * next setup step is about to change.
 */
import assert from 'node:assert/strict'

import {
  coordinatorFor,
  describeCapability,
  judgeInstall,
  registerUpdater,
  summarizeOutcome,
} from '../lib/updater.js'

let failures = 0
const check = async (name, body) => {
  try {
    await body()
    console.log(`ok   ${name}`)
  } catch (error) {
    failures += 1
    console.log(`FAIL ${name}\n     ${error?.message ?? error}`)
  }
}

// ---- capability ---------------------------------------------------------
// The page branches on `mode`, so every shape the Host can return has to land on
// exactly one of them. A guessed 'registry' on a link: install would offer a
// button whose install always fails.
await check('absent when the bundle is not installed', () => {
  assert.equal(describeCapability(undefined).mode, 'absent')
  assert.equal(describeCapability({ installed: false, availability: 'missing' }).mode, 'absent')
})

await check('external when the runtime owns the package', () => {
  assert.equal(describeCapability({ installed: true, availability: 'installation' }).mode, 'external')
})

await check('broken when the bundle reports a load error', () => {
  assert.equal(describeCapability({ installed: true, availability: 'profile', error: { code: 'x' } }).mode, 'broken')
})

await check('registry only when the Host says update:registry', () => {
  const mode = describeCapability({
    name: 'dsh-solution-ledger',
    installed: true,
    availability: 'profile',
    source: 'dsh-solution-ledger',
    update: 'registry',
  })
  assert.equal(mode.mode, 'registry')
})

await check('a link: install is local, never registry', () => {
  const mode = describeCapability({
    installed: true,
    availability: 'profile',
    source: 'link:D:/work/solution-ledger',
  })
  assert.equal(mode.mode, 'local')
})

await check('a file: source and a bare drive path are local too', () => {
  assert.equal(describeCapability({ installed: true, availability: 'profile', source: 'file:./x' }).mode, 'local')
  assert.equal(describeCapability({ installed: true, availability: 'profile', source: 'D:\\work\\x' }).mode, 'local')
})

await check('a git copy is reported as git, not registry', () => {
  assert.equal(
    describeCapability({ installed: true, availability: 'profile', source: 'github:me/repo#abc', update: undefined }).mode,
    'git',
  )
})

await check('an unrecognized source is other, not registry', () => {
  assert.equal(describeCapability({ installed: true, availability: 'profile', source: 'npm:weird' }).mode, 'other')
})

// ---- install vetting ----------------------------------------------------
const registry = { mode: 'registry' }

await check('accepts a newer stable release on a registry copy', () => {
  assert.equal(judgeInstall({ capability: registry, current: '0.2.17', version: '0.3.0' }).ok, true)
})

await check('refuses every capability mode but registry', () => {
  for (const mode of ['local', 'git', 'other', 'absent', 'external', 'broken', 'unknown', 'unavailable', 'error']) {
    assert.equal(judgeInstall({ capability: { mode }, current: '0.2.17', version: '0.3.0' }).ok, false, mode)
  }
})

await check('refuses a downgrade and an equal version', () => {
  assert.equal(judgeInstall({ capability: registry, current: '0.3.0', version: '0.2.17' }).ok, false)
  assert.equal(judgeInstall({ capability: registry, current: '0.3.0', version: '0.3.0' }).ok, false)
})

await check('refuses a prerelease', () => {
  assert.equal(judgeInstall({ capability: registry, current: '0.2.17', version: '0.3.0-beta.1' }).ok, false)
})

await check('refuses anything that is not a release version', () => {
  for (const version of ['', 'latest', '^0.3.0', '0.3', 42, null, undefined]) {
    assert.equal(judgeInstall({ capability: registry, current: '0.2.17', version }).ok, false, String(version))
  }
})

await check('refuses when the running version is unknown', () => {
  assert.equal(judgeInstall({ capability: registry, current: '', version: '0.3.0' }).ok, false)
})

// ---- outcome summary ----------------------------------------------------
await check('summarizes a successful update', () => {
  const summary = summarizeOutcome({
    from: '0.2.17',
    to: '0.3.0',
    step: 'install',
    result: { changed: true, application: 'applied', stage: 'install', target: 'dsh-solution-ledger', version: '0.3.0' },
  })
  assert.equal(summary.to, '0.3.0')
  assert.equal(summary.result.application, 'applied')
  assert.equal(summary.result.restartReason, null)
  assert.equal(summary.restore, null)
})

await check('keeps the restart reason and the restore step', () => {
  const summary = summarizeOutcome({
    from: '0.2.17',
    to: '0.3.0',
    step: 'restore',
    result: { changed: true, application: 'restart-required', stage: 'install', restartReason: 'no-hmr' },
    restore: { changed: true, application: 'applied', stage: 'install', version: '0.2.17' },
  })
  assert.equal(summary.result.restartReason, 'no-hmr')
  assert.equal(summary.restore.version, '0.2.17')
})

await check('returns null for no outcome', () => {
  assert.equal(summarizeOutcome(null), null)
  assert.equal(summarizeOutcome(undefined), null)
})

// ---- coordinator lifetime ----------------------------------------------
/**
 * A Host just real enough to run `registerUpdater`: services, one root, and a
 * `plugin()` that applies a definition immediately.
 *
 * `instance()` models one plugin instance. Its `effect` stack is that instance's
 * fiber, so `unload()` is exactly what an update's removal half does.
 */
function fakeHost(services) {
  const fibers = []
  const root = {
    plugin(definition) {
      const effects = []
      const child = {
        get: (name) => services[name],
        on: () => {},
        effect(fn) {
          const dispose = fn()
          effects.push(dispose)
          return dispose
        },
      }
      Promise.resolve(definition.apply(child)).catch(() => {})
      const fiber = {
        dispose: () => {
          for (const dispose of effects.splice(0).reverse()) {
            if (typeof dispose === 'function') dispose()
          }
        },
      }
      fibers.push(fiber)
      return fiber
    },
  }

  const instance = () => {
    const effects = []
    const injected = []
    const ctx = {
      get: (name) => services[name],
      inject(deps, callback) {
        injected.push(callback)
      },
      effect(fn) {
        const dispose = fn()
        effects.push(dispose)
        return dispose
      },
      root,
    }
    const host = {
      get: (name) => services[name],
      effect: ctx.effect,
      on: () => {},
      root,
    }
    return {
      ctx,
      run() {
        for (const callback of injected.splice(0)) callback(host)
      },
      unload() {
        for (const dispose of effects.splice(0).reverse()) {
          if (typeof dispose === 'function') dispose()
        }
      },
    }
  }

  return { root, instance, fibers }
}

function registryServices(dir) {
  const calls = []
  const routes = new Map()
  // Flipped by a test to make the Host report a refused or rolled-back install,
  // which arrives as a resolved result rather than as a throw.
  let application = 'applied'
  const services = {
    profileContext: { dir },
    connection: { requestRejection: () => undefined },
    webServer: {
      register: ({ path, handler }) => {
        routes.set(path, handler)
        return () => routes.delete(path)
      },
    },
    pluginManager: {
      async listBundles() {
        return [
          {
            name: 'dsh-solution-ledger',
            installed: true,
            availability: 'profile',
            source: 'dsh-solution-ledger',
            update: 'registry',
            version: '0.2.17',
          },
        ]
      },
      async updateBundle(name, version, options) {
        calls.push({ name, version, options })
        const failed = application === 'failed' || application === 'cancelled'
        return {
          from: '0.2.17',
          to: version,
          step: 'install',
          result: {
            changed: application === 'applied',
            application,
            stage: 'install',
            target: name,
            version,
            ...(failed ? { error: { code: 'install-failed' } } : {}),
          },
          ...(failed
            ? { restore: { changed: true, application: 'applied', stage: 'install', version: '0.2.17' } }
            : {}),
        }
      },
    },
  }
  return { services, calls, routes, setApplication: (value) => { application = value } }
}

/**
 * One request/response pair for a route handler.
 *
 * `readJsonBody` iterates the request, and `reply` writes through `writeHead` and
 * `end`; that is the whole contract the handlers use.
 */
function exchange(body, method = 'POST') {
  const payload = body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body))
  const req = {
    method,
    url: '/solution-ledger/install',
    headers: {},
    async *[Symbol.asyncIterator]() {
      if (payload.length > 0) yield payload
    },
  }
  const res = {
    statusCode: 0,
    headersSent: false,
    text: '',
    writeHead(code) {
      this.statusCode = code
      this.headersSent = true
    },
    end(text) {
      this.text = text
    },
  }
  return { req, res, answer: () => (res.text === '' ? null : JSON.parse(res.text)) }
}

const PROFILE_A = 'C:/profile-updater-a'
{
  const { services, calls } = registryServices(PROFILE_A)
  const host = fakeHost(services)

  const first = host.instance()
  const handle = registerUpdater(first.ctx, { packageName: 'dsh-solution-ledger', version: '0.2.17' })
  first.run()

  const record = coordinatorFor(PROFILE_A)
  await check('a coordinator is created for the profile', () => {
    assert.ok(record !== undefined, 'no coordinator was created')
  })
  await check('one plugin instance holds one reference', () => {
    assert.equal(record.refs.size, 1)
  })
  await check('the capability probe reports a registry install', async () => {
    const capability = await handle.capability()
    assert.equal(capability.mode, 'registry')
  })

  // The removal half of an update: the reference goes away, the coordinator must
  // not. This is the invariant the whole delay exists for.
  first.unload()
  await check('unloading the last instance drops the reference', () => {
    assert.equal(record.refs.size, 0)
  })
  await check('an unreferenced coordinator is not stopped immediately', () => {
    assert.equal(record.stopping, false, 'coordinator stopped instead of waiting out the delay')
  })

  // The installed half arrives before the delay expires.
  const second = host.instance()
  const next = registerUpdater(second.ctx, { packageName: 'dsh-solution-ledger', version: '0.3.0' })
  second.run()
  await check('the installed half rejoins the same coordinator', () => {
    assert.equal(record.refs.size, 1)
    assert.equal(coordinatorFor(PROFILE_A), record)
  })
  await check('rejoining refreshes the reported version', () => {
    assert.equal(record.version, '0.3.0')
  })
  await check('the rejoined handle still probes', async () => {
    const capability = await next.capability()
    assert.equal(capability.mode, 'registry')
  })
  await check('an exact target reaches updateBundle, not a spec the page chose', async () => {
    const outcome = await record.manager.updateBundle('dsh-solution-ledger', '0.3.1', { requestId: 'r1' })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].name, 'dsh-solution-ledger')
    assert.equal(calls[0].version, '0.3.1')
    assert.equal(calls[0].options.requestId, 'r1')
    assert.equal(summarizeOutcome(outcome).result.application, 'applied')
  })
}

// ---- the routes themselves ----------------------------------------------
// The two handlers live on the coordinator, not on the plugin, so an update can
// still answer the request that triggered it. That is also why they need their
// own tests: everything above exercises the helpers, none of it the wire.
const PROFILE_ROUTES = 'C:/profile-updater-routes'
{
  const { services, calls, routes, setApplication } = registryServices(PROFILE_ROUTES)
  const host = fakeHost(services)
  const instance = host.instance()
  registerUpdater(instance.ctx, { packageName: 'dsh-solution-ledger', version: '0.2.17' })
  instance.run()

  const install = routes.get('/solution-ledger/install')
  const state = routes.get('/solution-ledger/install-state')

  await check('the coordinator serves its own routes', () => {
    assert.equal(typeof install, 'function', 'install route is missing')
    assert.equal(typeof state, 'function', 'state route is missing')
  })

  await check('a successful install answers 200 with the target version', async () => {
    const { req, res, answer } = exchange({ version: '0.3.1', confirmation: 'update-installed-plugin' })
    await install(req, res)
    assert.equal(res.statusCode, 200)
    assert.equal(answer().ok, true)
    assert.equal(answer().job.result.to, '0.3.1')
  })

  await check('a refused install is never reported as a success', async () => {
    // `updateBundle` resolves with `application: 'failed'`; nothing throws. This is
    // the case that showed "updated to vX" while the old version was still running.
    setApplication('failed')
    const { req, res, answer } = exchange({ version: '0.3.2', confirmation: 'update-installed-plugin' })
    await install(req, res)
    assert.notEqual(res.statusCode, 200, 'a failed install answered 200')
    assert.equal(answer().ok, false)
  })

  await check('a rollback names the version that is still installed', async () => {
    const { req, res, answer } = exchange({ version: '0.3.3', confirmation: 'update-installed-plugin' })
    await install(req, res)
    assert.equal(answer().ok, false)
    assert.match(String(answer().error), /rolled back to v/)
  })

  await check('a cancellation is not reported as a success either', async () => {
    setApplication('cancelled')
    const { req, res, answer } = exchange({ version: '0.3.4', confirmation: 'update-installed-plugin' })
    await install(req, res)
    assert.notEqual(res.statusCode, 200)
    assert.equal(answer().ok, false)
  })

  await check('two clicks in one tick start exactly one Host update', async () => {
    // The reservation has to be taken before the capability probe awaits, or both
    // requests pass the "already running" check and the Host sees two removes.
    setApplication('applied')
    calls.length = 0
    const first = exchange({ version: '0.4.0', confirmation: 'update-installed-plugin' })
    const second = exchange({ version: '0.4.0', confirmation: 'update-installed-plugin' })
    await Promise.all([install(first.req, first.res), install(second.req, second.res)])
    assert.equal(calls.length, 1, `updateBundle ran ${calls.length} times`)
    const codes = [first.res.statusCode, second.res.statusCode].sort()
    assert.deepEqual(codes, [200, 409], `codes ${codes.join(', ')}`)
  })

  await check('a missing confirmation is refused before anything runs', async () => {
    calls.length = 0
    const { req, res } = exchange({ version: '0.4.1' })
    await install(req, res)
    assert.equal(res.statusCode, 400)
    assert.equal(calls.length, 0)
  })

  await check('the state route reports the finished job', async () => {
    const { req, res, answer } = exchange(undefined, 'GET')
    await state(req, res)
    assert.equal(answer().ok, true)
    assert.equal(answer().running, false)
    assert.equal(answer().job.result.to, '0.4.0')
  })
}

// A configuration switch has to hold at the route, not only in the page that
// hides its button.
const PROFILE_OFF = 'C:/profile-updater-off'
{
  const { services, calls, routes } = registryServices(PROFILE_OFF)
  const host = fakeHost(services)
  const instance = host.instance()
  registerUpdater(instance.ctx, { packageName: 'dsh-solution-ledger', version: '0.2.17', directUpdate: false })
  instance.run()
  const install = routes.get('/solution-ledger/install')

  await check('directUpdate:false is enforced by the route', async () => {
    const { req, res, answer } = exchange({ version: '0.3.1', confirmation: 'update-installed-plugin' })
    await install(req, res)
    assert.equal(res.statusCode, 403)
    assert.equal(answer().ok, false)
    assert.equal(calls.length, 0, 'the package manager was asked anyway')
  })
}

// A plugin instance with no Host services must not create anything, and must
// still hand back a handle the caller can call.
const PROFILE_BARE = 'C:/profile-updater-bare'
{
  const bare = fakeHost({})
  const instance = bare.instance()
  const handle = registerUpdater(instance.ctx, { packageName: 'dsh-solution-ledger', version: '0.2.17' })
  instance.run()
  await check('no pluginManager means no coordinator', () => {
    assert.equal(coordinatorFor(PROFILE_BARE), undefined)
    assert.equal(bare.fibers.length, 0)
  })
  await check('the fallback capability is unavailable', async () => {
    const capability = await handle.capability()
    assert.equal(capability.mode, 'unavailable')
  })
}

if (failures > 0) {
  console.log(`\n${failures} updater assertion(s) failed`)
  process.exitCode = 1
} else {
  console.log('\nall updater assertions passed')
}
