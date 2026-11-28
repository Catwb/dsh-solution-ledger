/**
 * Relevance scoring over the ledger. There is no index and no embedding model:
 * a few hundred entries are scanned in memory, so the scorer is the whole
 * retrieval strategy and its weights are the design.
 *
 * The ordering of weights matters more than their exact values: a machine-
 * matchable `signal` (an error code, a command name) beats a tag, a tag beats
 * the verbatim `problem` text, and `problem` beats the title. `resolution` and
 * `rejected` describe the fix rather than the failure, so they score last.
 *
 * The scale has to stay in step with `pushMinScore`. A floor that the achievable
 * scores cannot reach turns automatic push off silently: `problem` once shared
 * the body bucket (cap 4), which pinned an entry that quoted the error verbatim
 * at 6, and a single accurate `signal` at 11 — both under the old floor of 12.
 */

/** Bound on how many surface tokens one query may contribute. */
const MAX_QUERY_TOKENS = 64

/**
 * Split text into comparable tokens: Latin/digit runs stay whole, and CJK
 * runs become character bigrams because there are no spaces to split on.
 * @param text - any text.
 * @returns the token set, possibly empty.
 */
/**
 * The last segment of a path, padded with spaces so it cannot fuse with whatever
 * surrounded it.
 * @param match - the whole path text.
 * @returns the basename as a standalone token.
 */
function pathBasename(match) {
  const parts = match.split(/[\\/]/).filter((part) => part.length > 0)
  const last = parts.length === 0 ? '' : parts[parts.length - 1]
  return last.length === 0 ? ' ' : ` ${last} `
}

/**
 * Split text into comparable tokens: Latin/digit runs stay whole, and CJK
 * runs become character bigrams because there are no spaces to split on.
 * @param text - any text.
 * @returns the token set, possibly empty.
 */
export function tokenize(text) {
  const tokens = new Set()
  const raw = String(text ?? '').toLowerCase()
  if (raw.length === 0) return tokens
  // A path repeats the same words on every machine and in unrelated entries
  // ("文档", "工作", "src", "node_modules"), so a shared directory name looked like
  // shared subject matter: a plain "old_string was not found in D:\文档\1工作站\..."
  // error once matched a Windows ACL entry purely because both texts contained
  // the same Chinese folder names.
  //
  // Each path is replaced by its BASENAME rather than removed. The directory part
  // carries no information (every entry on the machine shares it), while the last
  // segment does: `client.js` still says which file, and a Chinese sentence glued
  // to a path (`D:\文档\我的项目不存在`) keeps its predicate instead of being eaten
  // whole. `signals` still match paths verbatim; only token evidence changes.
  const source = raw
    // Windows drive letter and UNC share.
    .replace(/(?<![a-z0-9])(?:[a-z]:[\\/]|\\\\)[^\s"'`]+/g, pathBasename)
    // POSIX absolute path. The boundary excludes `:` and `/` so a URL keeps its
    // host (both the `:` before `//` and the second slash), and requires at least
    // one inner separator so `A/B` and `and/or` stay untouched.
    .replace(/(?<![a-z0-9_:\/])\/(?:[^\s"'`/]+\/)+[^\s"'`/]+/g, pathBasename)
  for (const match of source.matchAll(/[a-z0-9][a-z0-9_.\-\\/]{1,}/g)) {
    const word = match[0]
    tokens.add(word)
    // A compound such as `sandbox-local` must also match a plain `sandbox`:
    // keeping only the joined form misses the prefix a user actually types, and
    // that showed up as a valid query returning nothing.
    if (/[_.\-\\/]/.test(word)) {
      for (const part of word.split(/[_.\-\\/]+/)) {
        if (part.length >= 2) tokens.add(part)
      }
    }
    if (tokens.size >= MAX_QUERY_TOKENS) return tokens
  }
  const cjk = source.replace(/[^\u4e00-\u9fff]+/g, ' ')
  for (const segment of cjk.split(/\s+/)) {
    for (let i = 0; i + 2 <= segment.length; i += 1) {
      tokens.add(segment.slice(i, i + 2))
      if (tokens.size >= MAX_QUERY_TOKENS) return tokens
    }
  }
  return tokens
}

/**
 * Score one entry against one query. Weights are documented inline because
 * tuning them is the expected maintenance task here.
 *
 * The return separates two things a single number conflates: `matched` records
 * whether the entry matched anything the query actually asked for, while
 * `score` also folds in ranking adjustments (status, platform, scope). Without
 * that split, a confirmed entry on the same platform scores +4 against any
 * query whatsoever and would be returned as a "result".
 * @param entry - a normalized ledger entry.
 * @param query - the normalized query (see `searchEntries`).
 * @returns `{ score, matched }`; `score` can be negative for penalized entries.
 *
 * Batch retrieval should go through `searchEntries`, which computes the token
 * grouping once per query. Called on its own, this recomputes it per entry.
 */
/**
 * Map every query token to the concept it belongs to.
 *
 * `tokenize` emits `sandbox-local` together with `sandbox` and `local` so that
 * typing one fragment still matches, but it returns a flat set — the membership
 * has to be recovered here. All three name one concept and must count once.
 * @param queryTokens - tokens of the query.
 * @returns map from token to its group key: the compound it is a fragment of, or itself.
 *
 * A fragment can belong to only one concept, so a token shared by two compounds is
 * attributed to the longest one. That under-counts in the narrow case where a query
 * holds two different compounds sharing a fragment and the entry contains only that
 * fragment — deliberately so: over-counting is what once let a single word look like
 * four pieces of evidence and pull an unrelated entry over the push threshold.
 */
function groupQueryTokens(queryTokens) {
  const compounds = []
  for (const token of queryTokens) {
    if (/[_.\-\\/]/.test(token)) compounds.push(token)
  }
  const groups = new Map()
  for (const token of queryTokens) {
    let group = token
    let longest = 0
    for (const compound of compounds) {
      if (compound === token || compound.length <= longest) continue
      if (compound.split(/[_.\-\\/]+/).includes(token)) {
        group = compound
        longest = compound.length
      }
    }
    groups.set(token, group)
  }
  return groups
}

/**
 * How many distinct concepts one field shares with the query.
 *
 * Counting tokens instead of concepts inflated one word into several pieces of
 * evidence: `danger-full-access` plus its three fragments used to fill the entire
 * title bucket and carry an unrelated entry over the push threshold on its own.
 * The same happens when two differently named compounds share a fragment, such as
 * `sandbox-local` against `sandbox-local-store` — that pair has to count once.
 * @param queryTokens - tokens of the query.
 * @param haystack - tokens of one field of the entry.
 * @param groups - `groupQueryTokens` result for this query.
 * @returns the number of matching concepts.
 */
function distinctHits(queryTokens, haystack, groups) {
  const hit = new Set()
  for (const token of queryTokens) {
    if (haystack.has(token)) hit.add(groups.get(token))
  }
  return hit.size
}

export function scoreEntry(entry, query) {
  let score = 0
  let matched = false
  const haystack = String(query.text ?? '').toLowerCase()

  // Machine-matchable fingerprints dominate: an error string that appears
  // verbatim in the failure text is the strongest evidence we can get.
  if (haystack.length > 0) {
    let signalScore = 0
    for (const signal of entry.signals) {
      const needle = String(signal ?? '').toLowerCase()
      if (needle.length >= 2 && haystack.includes(needle)) {
        signalScore += 5
        matched = true
      }
    }
    score += Math.min(signalScore, 15)
  }

  if (query.tags !== undefined && query.tags.length > 0) {
    const owned = new Set(entry.tags.map((tag) => tag.toLowerCase()))
    let tagScore = 0
    for (const tag of query.tags) {
      if (owned.has(String(tag).toLowerCase())) {
        tagScore += 3
        matched = true
      }
    }
    score += Math.min(tagScore, 9)
  }

  if (query.domain !== undefined && entry.domain === query.domain) {
    score += 3
    matched = true
  }
  if (query.kind !== undefined && entry.kind === query.kind) {
    score += 2
    matched = true
  }

  const queryTokens = query.tokens ?? tokenize(query.text)
  if (queryTokens.size > 0) {
    const groups = query.groups ?? groupQueryTokens(queryTokens)

    const titleHits = distinctHits(queryTokens, tokenize(entry.title), groups)
    if (titleHits > 0) matched = true
    score += Math.min(titleHits * 2, 8)

    // `problem` gets its own bucket, above the generic body. The tool description
    // asks for "the symptom as it appeared in an error", so this is the field
    // most likely to hold the failure text verbatim — and folding it into the
    // body bucket (cap 4) made the most error-like field the weakest signal: a
    // verbatim copy of the error still scored only 4, below one signal token.
    // Measured before this split: Chinese title + verbatim problem = 6, which no
    // threshold above 6 can ever surface.
    const problemHits = distinctHits(queryTokens, tokenize(entry.problem), groups)
    if (problemHits > 0) matched = true
    score += Math.min(problemHits * 2, 8)

    // Resolution and rejected stay the weakest text signal: they describe the fix,
    // not the symptom, so they say less about whether this is the same failure.
    const bodyHits = distinctHits(queryTokens, tokenize(`${entry.resolution} ${entry.rejected}`), groups)
    if (bodyHits > 0) matched = true
    score += Math.min(bodyHits * 1, 4)
  }

  // Below here: ranking adjustments only. They never make an entry a result.

  // A platform-specific entry is a guess that can be actively wrong elsewhere.
  if (entry.platform !== undefined && query.platform !== undefined) {
    score += entry.platform === query.platform ? 2 : -3
  }

  // Machine-scoped knowledge (this box's paths, this box's ACLs) travels poorly.
  const entryCwd = entry.source?.cwd
  if (entry.scope === 'machine' && typeof query.cwd === 'string' && query.cwd.length > 0) {
    if (typeof entryCwd === 'string' && entryCwd.length > 0 && entryCwd !== query.cwd) score -= 2
  }

  if (entry.status === 'confirmed') score += 2
  else if (entry.status === 'draft') score -= 1
  else if (entry.status === 'deprecated') score -= 5

  return { score, matched }
}

/**
 * Filter and rank entries for one query.
 * @param entries - every live entry.
 * @param query - `{ text, tags, kind, domain, scope, status, platform, cwd, includeArchived }`.
 * @param limit - maximum results.
 * @returns ranked `{ entry, score }` pairs.
 */
export function searchEntries(entries, query, limit) {
  const normalized = {
    text: String(query.text ?? ''),
    tags: Array.isArray(query.tags) ? query.tags : [],
    kind: query.kind,
    domain: query.domain,
    scope: query.scope,
    status: query.status,
    platform: query.platform,
    cwd: query.cwd,
    includeArchived: query.includeArchived === true,
  }
  normalized.tokens = tokenize(normalized.text)
  // Computed once per query: every entry scores against the same token grouping.
  normalized.groups = groupQueryTokens(normalized.tokens)

  const filtered = []
  for (const entry of entries) {
    if (normalized.includeArchived !== true && entry.archived === true) continue
    if (normalized.status !== undefined && entry.status !== normalized.status) continue
    if (normalized.kind !== undefined && entry.kind !== normalized.kind) continue
    if (normalized.domain !== undefined && entry.domain !== normalized.domain) continue
    if (normalized.scope !== undefined && entry.scope !== normalized.scope) continue
    filtered.push(entry)
  }

  // Without search text or tags there is nothing to score against, so this is
  // a filtered browse (respecting kind/domain/scope/status) ordered by recency.
  // Scoring it instead would rank every survivor on status alone and then drop
  // the drafts below MIN_RELEVANCE, which is not what a filter means.
  const browsing = normalized.text.trim().length === 0 && normalized.tags.length === 0
  if (browsing) {
    return filtered
      .slice()
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, limit)
      .map((entry) => ({ entry, score: 0 }))
  }

  const ranked = []
  for (const entry of filtered) {
    const { score, matched } = scoreEntry(entry, normalized)
    // `matched` is the real gate: an entry that shares nothing with the query
    // must not be returned just because its status and platform score well.
    if (matched && score > 0) ranked.push({ entry, score })
  }
  ranked.sort((a, b) => b.score - a.score || recency(b.entry) - recency(a.entry))
  return ranked.slice(0, limit)
}

/**
 * Last-use timestamp, falling back to creation for entries never surfaced.
 * @param entry - a normalized ledger entry.
 * @returns a comparable millisecond timestamp.
 */
function recency(entry) {
  return entry.lastHitAt > 0 ? entry.lastHitAt : entry.createdAt
}
