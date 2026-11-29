/**
 * A writable scratch directory for the test scripts.
 *
 * `os.tmpdir()` is the right answer almost everywhere. Under a Windows sandbox it
 * is not: DSH redirects `TEMP` into a directory the confined process cannot create
 * subdirectories in, so every run died on `EPERM: operation not permitted,
 * mkdtemp` — an environment fault that looks exactly like a broken test.
 *
 * The same sandbox also stamps its Low integrity label on the workspace root only,
 * so a project directory that existed before provisioning cannot take new
 * subdirectories either while the root above it can. Hence the walk: `SL_TMPDIR`,
 * then the system temp directory, then `.tmp` beside the repository and in its
 * first two ancestors.
 */
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPOSITORY = dirname(dirname(fileURLToPath(import.meta.url)))

/** How far above the repository the fallback is allowed to look. */
const ANCESTOR_DEPTH = 2

/**
 * Every place worth trying, best first.
 * @returns absolute directory paths.
 */
function candidates() {
  const roots = []
  if (typeof process.env.SL_TMPDIR === 'string' && process.env.SL_TMPDIR.length > 0) {
    roots.push(process.env.SL_TMPDIR)
  }
  roots.push(tmpdir())
  let dir = REPOSITORY
  for (let depth = 0; depth <= ANCESTOR_DEPTH; depth += 1) {
    roots.push(join(dir, '.tmp'))
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return roots
}

/**
 * Create one temporary directory, falling back when the preferred root is useless.
 * @param prefix - prefix for the directory name.
 * @returns the absolute path of the new directory.
 */
export async function makeTempDir(prefix) {
  const tried = []
  let lastError
  for (const base of candidates()) {
    tried.push(base)
    try {
      await mkdir(base, { recursive: true })
      return await mkdtemp(join(base, prefix))
    } catch (error) {
      lastError = error
    }
  }
  throw new Error(
    `no writable temporary directory (tried ${tried.join(', ')}): ${lastError?.message ?? 'unknown'}`,
  )
}
