/**
 * In-place bundle updates for this plugin.
 *
 * The plugin cannot call `pluginManager.updateBundle` from its own `apply`: with
 * HMR that call removes the installed package first, which disposes the fiber the
 * request is running in. The answer would have nowhere to return to, and a failed
 * install would have nothing left to roll back to.
 *
 * So the code that performs the update lives one level up. A coordinator fiber is
 * parented to the profile root instead of to this bundle, which makes it a
 * SIBLING of the package it replaces rather than a descendant. Two details keep
 * it alive across the swap:
 *
 * - Participating plugins are counted by reference; this plugin's own disposal
 *   only drops its reference.
 * - A zero count schedules a stop after a short delay, and a running update keeps
 *   that schedule from firing. The removal half of `updateBundle` therefore drops
 *   the count to zero without stopping the coordinator, and the installed half
 *   adds a reference back before the delay expires.
 *
 * Everything is opt-in per installation. `updateBundle` knows only registry and
 * Git sources, so a `link:` or `file:` install reports no direct mode and the page
 * keeps its button that navigates to Plugins. Nothing here downloads anything or
 * spawns a package manager: the Host owns both, and this only asks it.
 */
import { randomUUID } from 'node:crypto'
import { compareVersions, parseVersion, readOwnVersion } from './update.js'
import { createGuard } from './guard.js'
import { readJsonBody, reply } from './http.js'

/** One coordinator per profile, found through a global symbol so a reload reuses it. */
const POOL = Symbol.for('solution-ledger.updater.v1')

/**
 * How long a reference-free coordinator waits before it disposes itself.
 *
 * Long enough to outlast the removal half of an in-place update, short enough
 * that switching the plugin off does not leave a fiber running behind it.
 */
const STOP_DELAY_MS = 2000

/**
 * The page sends this with an install request.
 *
 * Same shape as the Host's own install confirmation: a cross-site caller that
 * passes the Host/Origin fence by accident still cannot start an install, because
 * it cannot read this constant out of the bundle.
 */
const CONFIRMATION = 'update-installed-plugin'

const INSTALL_PATH = '/solution-ledger/install'
const STATE_PATH = '/solution-ledger/install-state'

/** Sources the Host already treats as a local copy rather than a published one. */
const LOCAL_SOURCE = /^(?:file:|link:|workspace:)|^(?:[A-Za-z]:[\\/]|\/|\.\.?[\\/])/i

/** Sources that need `updateBundle`'s Git path, which this plugin does not drive. */
const GIT_SOURCE = /^(?:git\+|git:|github:|https?:|ssh:)/i

/** The pool, created on first use so a module reload finds the live coordinator. */
function pool() {
  // Keyed by profile directory, which is a string — a WeakMap would reject it.
  if (globalThis[POOL] instanceof Map) return globalThis[POOL]
  globalThis[POOL] = new Map()
  return globalThis[POOL]
}

/**
 * Read one optional Host service without letting a missing one throw.
 * @param ctx - any context.
 * @param name - service key.
 * @returns the service, or undefined.
 */
function service(ctx, name) {
  try {
    return ctx.get?.(name)
  } catch {
    return undefined
  }
}

/**
 * Decide whether this installation can be replaced in place.
 *
 * The bundle's own `update` field is preferred over guessing from its source
 * string: the Host already made that decision, and disagreeing with it means
 * offering a button that `updateBundle` will refuse.
 * @param bundle - this package's row from `pluginManager.listBundles()`.
 * @returns one capability record; `mode` is what the page branches on.
 */
export function describeCapability(bundle) {
  if (bundle === null || bundle === undefined) return { mode: 'absent' }
  if (bundle.installed !== true) return { mode: 'absent' }
  if (bundle.availability !== 'profile') return { mode: 'external' }
  if (bundle.error !== undefined && bundle.error !== null) return { mode: 'broken', reason: 'load-error' }
  const source = typeof bundle.source === 'string' ? bundle.source : ''
  if (bundle.update === 'registry') return { mode: 'registry', source }
  if (bundle.update === 'git') return { mode: 'git', source }
  if (LOCAL_SOURCE.test(source)) return { mode: 'local', source }
  if (GIT_SOURCE.test(source)) return { mode: 'git', source }
  return source === '' ? { mode: 'unknown' } : { mode: 'other', source }
}

/**
 * Judge one install request before anything is touched.
 *
 * `updateBundle` would refuse a bad target on its own, but it refuses by removing
 * the installed copy first and installing again afterwards. Every check that can
 * run here runs here, so a request the Host is certain to reject never reaches the
 * package manager at all.
 * @param input - the capability, the running version, and the requested version.
 * @returns `{ ok: true }` or `{ ok: false, reason }`.
 */
export function judgeInstall(input) {
  const { capability, current, version } = input ?? {}
  if (capability === null || typeof capability !== 'object') return { ok: false, reason: 'no capability report' }
  if (capability.mode !== 'registry') {
    return { ok: false, reason: `this install cannot update in place (${capability.mode ?? 'unknown'})` }
  }
  const target = parseVersion(version)
  if (target === null) return { ok: false, reason: 'the target is not a release version' }
  // A prerelease is publishable but not something a one-click button should move
  // a working install onto; the Plugins page still offers it with a confirmation.
  if (target.prerelease !== '') return { ok: false, reason: 'refusing to install a prerelease' }
  const running = parseVersion(current)
  if (running === null) return { ok: false, reason: 'the running version is unknown' }
  if (compareVersions(version, current) <= 0) {
    return { ok: false, reason: `v${version} is not newer than v${current}` }
  }
  return { ok: true }
}

/**
 * Keep the newest progress step of one running install.
 * @param record - the coordinator state.
 * @param payload - a `plugin-manager/update-state` or `install-state` event.
 */
function noteProgress(record, payload) {
  const job = record.active
  if (job === null || payload === null || typeof payload !== 'object') return
  if (payload.requestId !== undefined && payload.requestId !== job.requestId) return
  const step = typeof payload.step === 'string'
    ? payload.step
    : typeof payload.phase === 'string'
      ? payload.phase
      : ''
  if (step === '' || job.steps.at(-1) === step) return
  job.steps.push(step)
  if (job.steps.length > 24) job.steps.shift()
}

/**
 * Reduce one `PluginUpdateResult` to the fields the page can render.
 *
 * Package-manager diagnostics stay out: the page shows a phase, not a build log,
 * and a truncated pnpm transcript in a narrow strip is unreadable anyway.
 * @param outcome - what `updateBundle` resolved to.
 * @returns the wire shape, or null.
 */
export function summarizeOutcome(outcome) {
  if (outcome === null || typeof outcome !== 'object') return null
  const describe = (value) => {
    if (value === null || typeof value !== 'object') return null
    return {
      changed: value.changed === true,
      application: typeof value.application === 'string' ? value.application : 'unknown',
      stage: typeof value.stage === 'string' ? value.stage : 'install',
      target: typeof value.target === 'string' ? value.target : '',
      version: typeof value.version === 'string' ? value.version : '',
      restartReason: typeof value.restartReason === 'string' ? value.restartReason : null,
      error: value.error !== null && typeof value.error === 'object' ? String(value.error.code ?? 'error') : null,
    }
  }
  return {
    from: typeof outcome.from === 'string' ? outcome.from : '',
    to: typeof outcome.to === 'string' ? outcome.to : '',
    step: typeof outcome.step === 'string' ? outcome.step : '',
    result: describe(outcome.result),
    restore: describe(outcome.restore),
  }
}

/**
 * Stop one coordinator after its last reference is gone.
 *
 * The delay is the whole mechanism: `updateBundle` removes the installed copy
 * before installing the new one, so for a moment nothing references the
 * coordinator. A running job cancels the schedule instead of the other way
 * around, because an install that stopped its own coordinator could no longer
 * report its result.
 * @param record - the coordinator state.
 */
function scheduleStop(record) {
  if (record.refs.size > 0 || record.stopping || record.timer !== null) return
  record.timer = setTimeout(() => {
    record.timer = null
    if (record.refs.size > 0 || record.stopping || record.active !== null) return
    record.stopping = true
    record.stopPromise = (async () => {
      try {
        const fiber = await Promise.resolve(record.fiber)
        await fiber?.dispose?.()
      } catch {
        // A coordinator that cannot dispose is already unreachable from the pool.
      }
      if (pool().get(record.profile) === record) pool().delete(record.profile)
    })()
  }, STOP_DELAY_MS)
  record.timer.unref?.()
}

/**
 * Start one install, keeping it single-flight.
 * @param record - the coordinator state.
 * @param version - the exact version to install.
 * @returns the job, whose `promise` settles when the Host is done.
 */
/**
 * Start one install, keeping it single-flight.
 *
 * `slot` is the reservation the route publishes before its first `await`, so a
 * second request arriving during the capability probe finds the coordinator
 * occupied instead of starting a second Host update.
 * @param record - the coordinator state.
 * @param version - the exact version to install.
 * @param slot - the reservation object, when the caller made one.
 * @returns the job, whose `promise` settles when the Host is done.
 */
function startInstall(record, version, slot) {
  const job = slot ?? {}
  job.version = version
  job.requestId = randomUUID()
  job.steps = []
  job.result = null
  job.error = null
  job.settledAt = 0
  job.promise = null
  record.active = job
  job.promise = (async () => {
    try {
      const outcome = await record.manager.updateBundle(record.packageName, version, { requestId: job.requestId })
      job.result = summarizeOutcome(outcome)
      return job.result
    } catch (error) {
      // The Host reports a refusal through the result, so a throw here is a
      // transport or contract failure and has to be surfaced as one.
      job.error = String(error?.message ?? error)
      throw error
    } finally {
      job.settledAt = Date.now()
      record.active = null
      record.last = job
      // The installed copy is a different build, so the next probe must not reuse
      // an answer a pre-update call produced.
      record.capability = null
      // Without HMR the old build keeps running and no new instance attaches, so
      // `attach()` never refreshes this. Left stale, `judgeInstall` keeps accepting
      // a version that is already on disk, the Host refuses it, and the page retries
      // forever on what looks like a fresh update.
      const application = job.result?.result?.application
      if (application === 'applied' || application === 'overridden' || application === 'restart-required') {
        const installed = job.result?.result?.version || job.result?.to
        if (typeof installed === 'string' && installed !== '') record.version = installed
      }
      if (record.refs.size === 0) scheduleStop(record)
    }
  })()
  // The route awaits this promise; a settled rejection must not also surface as
  // an unhandled one if the request was already gone by then.
  job.promise.catch(() => {})
  return job
}

/**
 * One sentence for an install the Host refused or rolled back.
 *
 * `updateBundle` reports these through `application`, not by throwing, so without
 * this the page has nothing to show and a rollback reads as a success.
 * @param application - the Host's verdict.
 * @param outcome - the summarized result.
 * @returns text the page can show as-is.
 */
export function describeFailure(application, outcome) {
  const restored = outcome?.restore?.version
  const reason = outcome?.result?.error
  const detail = reason === null || reason === undefined ? '' : ` (${reason})`
  if (application === 'cancelled') {
    return typeof restored === 'string' && restored !== ''
      ? `install cancelled; v${restored} is still installed`
      : 'install cancelled'
  }
  if (typeof restored === 'string' && restored !== '') {
    return `install failed${detail}; rolled back to v${restored}`
  }
  return `install failed${detail}`
}

/**
 * Serve the two update routes from the coordinator itself.
 *
 * They cannot live in the plugin's own route block: that block is registered on
 * the fiber the update disposes, so the response to an install would have no
 * route left to travel back through.
 * @param owner - the coordinator's context.
 * @param record - the coordinator state.
 */
function installRoutes(owner, record) {
  const webServer = service(owner, 'webServer')
  if (webServer === undefined || typeof webServer.register !== 'function') return
  const rejected = createGuard(() => service(owner, 'connection'))

  const route = (path, handler) => {
    const dispose = webServer.register({
      kind: 'exact',
      path,
      handler: async (req, res) => {
        try {
          if (rejected(req, res)) return
          await handler(req, res)
        } catch (error) {
          console.log(`solution-ledger: ${path} failed:`, String(error))
          if (!res.headersSent) reply(res, 500, { ok: false, error: String(error) })
          else res.end()
        }
      },
    })
    owner.effect(() => dispose, `solution-ledger: updater route ${path}`)
  }

  route(STATE_PATH, async (req, res) => {
    if (req.method !== 'GET') return reply(res, 405, { ok: false, error: 'method not allowed' })
    const job = record.active ?? record.last
    reply(res, 200, {
      ok: true,
      running: record.active !== null,
      job: job === null
        ? null
        : {
            version: job.version,
            requestId: job.requestId,
            steps: job.steps.slice(),
            result: job.result,
            error: job.error,
            settledAt: job.settledAt,
          },
    })
  })

  route(INSTALL_PATH, async (req, res) => {
    if (req.method !== 'POST') return reply(res, 405, { ok: false, error: 'method not allowed' })
    const body = await readJsonBody(req, 4096)
    if (body.confirmation !== CONFIRMATION) return reply(res, 400, { ok: false, error: 'confirmation required' })
    // The page hides the button when this is off, but a configuration promise has
    // to hold at the route too, or it only hides a working endpoint.
    if (record.allowDirect !== true) {
      return reply(res, 403, { ok: false, error: 'direct update is disabled by configuration' })
    }
    if (record.active !== null) return reply(res, 409, { ok: false, error: 'an update is already running' })
    if (record.manager === null) {
      // `pluginManager` arrived late or is absent: the page should fall back to
      // the Plugins page rather than retry a route that cannot work here.
      return reply(res, 503, { ok: false, error: 'package manager unavailable' })
    }

    const version = typeof body.version === 'string' ? body.version.trim() : ''
    // Reserve SYNCHRONOUSLY, before the first await. The check above only orders
    // requests that arrive one after another; two clicks in the same tick both
    // pass it while `probe()` is still resolving, and two concurrent
    // `updateBundle` calls can remove the package the other one is installing.
    const slot = {}
    record.active = slot
    try {
      const capability = await record.probe()
      const verdict = judgeInstall({
        capability,
        current: record.version === '' ? readOwnVersion() : record.version,
        version,
      })
      if (!verdict.ok) {
        record.active = null
        return reply(res, 400, { ok: false, error: verdict.reason })
      }

      const job = startInstall(record, version, slot)
      try {
        const result = await job.promise
        // A refused or rolled-back install arrives as a resolved result, not as a
        // throw. Reporting it as `ok: true` showed "updated to vX" while the Host
        // had already put the old version back.
        const application = result?.result?.application ?? 'unknown'
        if (application === 'failed' || application === 'cancelled') {
          return reply(res, 409, {
            ok: false,
            error: describeFailure(application, result),
            job: { version: job.version, steps: job.steps.slice(), result },
          })
        }
        reply(res, 200, { ok: true, job: { version: job.version, steps: job.steps.slice(), result } })
      } catch (error) {
        reply(res, 500, {
          ok: false,
          error: job.error ?? String(error),
          job: { version: job.version, steps: job.steps.slice() },
        })
      }
    } finally {
      // The probe and the pre-flight checks can end without ever starting a job.
      if (record.active === slot) record.active = null
    }
  })
}

/**
 * Create the profile's coordinator.
 * @param root - the profile root context.
 * @param profile - the profile descriptor carrying `dir`.
 * @param options - package name and the version this build reports.
 * @returns the coordinator record.
 */
function createCoordinator(root, profile, options) {
  const record = {
    profile: profile.dir,
    packageName: options.packageName,
    version: options.version ?? '',
    // Enforced by the route, not only by the page: a configuration promise that
    // only hides a button is not a promise.
    allowDirect: options.directUpdate !== false,
    refs: new Map(),
    fiber: null,
    timer: null,
    stopping: false,
    stopPromise: null,
    manager: null,
    active: null,
    last: null,
    capability: null,
  }

  /**
   * Ask the Host how this package was installed.
   *
   * Cached for the life of one build: the answer only changes across an update or
   * a manual reinstall, and both of those go through a path that clears it.
   * @returns one capability record.
   */
  record.probe = async () => {
    if (record.manager === null) return { mode: 'unavailable' }
    if (record.capability !== null) return record.capability
    try {
      const bundles = await record.manager.listBundles()
      const self = Array.isArray(bundles) ? bundles.find((item) => item?.name === record.packageName) : undefined
      record.capability = describeCapability(self)
      return record.capability
    } catch (error) {
      return { mode: 'error', reason: String(error?.message ?? error) }
    }
  }

  /** The install the page should render: the running one, else the last one. */
  record.status = () => record.active ?? record.last

  record.fiber = root.plugin({
    name: 'solution-ledger-updater',
    inject: ['pluginManager'],
    apply(owner) {
      // A dependent service changing makes the fiber dispose and apply again. That
      // dispose is not a stop, so the flag it leaves behind has to be cleared here
      // — `attach()` refuses a stopping coordinator and nothing else would ever
      // reset it, which silently disabled in-place updates for the rest of the
      // session while the routes kept serving.
      if (record.stopPromise === null) record.stopping = false
      record.manager = service(owner, 'pluginManager')
      owner.effect(() => () => {
        record.manager = null
        // A scheduled stop sets `stopPromise` before disposing, so a dispose that
        // leaves it null came from outside and must not be mistaken for one.
        if (record.stopPromise === null) record.stopping = true
        record.active = null
      })
      owner.on?.('plugin-manager/update-state', (payload) => noteProgress(record, payload))
      owner.on?.('plugin-manager/install-state', (payload) => noteProgress(record, payload))
      installRoutes(owner, record)
    },
  })

  Promise.resolve(record.fiber).catch((error) => {
    console.log('solution-ledger: updater coordinator failed:', String(error))
    record.stopping = true
    if (pool().get(record.profile) === record) pool().delete(record.profile)
  })

  return record
}

/**
 * Read the coordinator a profile owns.
 *
 * Exported for the check script and for diagnosing a stuck update: the pool is
 * keyed by profile directory, and nothing else can see into it.
 * @param profileDir - the profile directory the pool is keyed by.
 * @returns the coordinator record, or undefined when the profile has none.
 */
export function coordinatorFor(profileDir) {
  return pool().get(profileDir)
}

/**
 * Attach this plugin to its profile's update coordinator.
 *
 * Never throws and never blocks activation: every Host service is read lazily, so
 * a composition without them reports `unavailable` and the page keeps the button
 * that navigates to Plugins.
 * @param ctx - this plugin's context.
 * @param options - `packageName` to manage and this build's `version`.
 * @returns a handle with `capability()` and `status()`.
 */
export function registerUpdater(ctx, options) {
  const handle = {
    capability: async () => ({ mode: 'unavailable' }),
    status: () => null,
  }
  const packageName = typeof options?.packageName === 'string' && options.packageName !== '' ? options.packageName : ''
  if (packageName === '' || typeof ctx?.inject !== 'function') return handle

  const settings = {
    packageName,
    version: typeof options.version === 'string' ? options.version : '',
    directUpdate: options.directUpdate !== false,
  }

  ctx.inject(['profileContext', 'pluginManager'], (host) => {
    const root = host.root ?? host
    const profile = service(host, 'profileContext')
    if (profile === null || typeof profile !== 'object' || typeof profile.dir !== 'string' || profile.dir === '') return
    if (typeof root.plugin !== 'function') return
    const manager = service(host, 'pluginManager')
    if (typeof manager?.updateBundle !== 'function' || typeof manager?.listBundles !== 'function') return

    const attach = () => {
      const current = pool().get(profile.dir)
      if (current === undefined || current.stopping) return false
      // Joining refreshes the version and cancels a stop that was only waiting on
      // the delay, which is exactly the state the installed half of an update is
      // in when it loads.
      current.version = settings.version
      current.allowDirect = settings.directUpdate
      current.capability = null
      if (current.timer !== null) {
        clearTimeout(current.timer)
        current.timer = null
      }
      const ref = randomUUID()
      current.refs.set(ref, settings.packageName)
      handle.capability = () => current.probe()
      handle.status = () => current.status()
      // Bound to THIS plugin's fiber: disposal means "one fewer participant", not
      // "stop the coordinator", because an update is about to add the next one.
      host.effect(() => () => {
        current.refs.delete(ref)
        const live = pool().get(profile.dir)
        if (live !== current || current.refs.size > 0 || current.stopping) return
        scheduleStop(current)
      })
      return true
    }

    // First plugin instance in this profile: the pool is empty, so build the
    // coordinator before joining it.
    if (pool().get(profile.dir) === undefined) {
      pool().set(profile.dir, createCoordinator(root, profile, settings))
    }
    if (attach()) return

    // The outgoing coordinator is still stopping, which is the window an update
    // itself passes through. Rejoin as soon as it is gone instead of dropping the
    // capability for the rest of the session.
    const record = pool().get(profile.dir)
    const pending = record?.stopPromise
    if (pending === null || pending === undefined) {
      // Stopping with no stop in flight: the coordinator was disposed from outside
      // (a dependent service reloaded, so this fiber applied again). Nothing will
      // ever clear that flag, so replace the record instead of leaving this
      // instance without an updater — and without the routes it never registered.
      pool().delete(profile.dir)
      pool().set(profile.dir, createCoordinator(root, profile, settings))
      attach()
      return
    }
    let disposed = false
    host.effect(() => () => {
      disposed = true
    })
    void Promise.resolve(pending)
      .then(() => {
        if (disposed) return
        const next = pool().get(profile.dir)
        if (next !== undefined) {
          attach()
          return
        }
        pool().set(profile.dir, createCoordinator(root, profile, settings))
        attach()
      })
      .catch(() => {})
  })

  return handle
}
