/**
 * Solution ledger settings page.
 *
 * The store lives in a Host-side JSON file, so this page is a thin client over
 * the three routes the Host half registers: list, update, delete. Everything it
 * renders comes from those responses, and every control writes back through
 * them, which keeps one source of truth on disk.
 */
window.__ModuleLoader__.load({
  id: 'dsh-solution-ledger',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'solutionLedger'
    /** Sidebar panel id; also the `main` panel key it pairs with. */
    const PANEL_ID = 'solution-ledger'
    const LIST_URL = '/solution-ledger/list'
    const UPDATE_URL = '/solution-ledger/update'
    const DELETE_URL = '/solution-ledger/delete'
    const CHECK_URL = '/solution-ledger/update-check'
    const BACKUP_URL = '/solution-ledger/backup'
    const INSTALL_URL = '/solution-ledger/install'
    const INSTALL_STATE_URL = '/solution-ledger/install-state'
    /** Own package name: the Plugins page is asked to open exactly this bundle. */
    const PACKAGE_NAME = 'dsh-solution-ledger'

    const KINDS = ['troubleshoot', 'decision']
    const DOMAINS = ['environment', 'tooling', 'code', 'config', 'process', 'other']
    const STATUSES = ['draft', 'confirmed', 'deprecated']

    /**
     * What the page should say after an install settles.
     *
     * Kept as a plain function, outside the components, because this is where the
     * wrong answer is expensive: reporting a refused install as success is what
     * made a rolled-back update look like it worked. `scripts/check-panel.mjs`
     * lifts this source out and tests it directly.
     * @param job - the `job` the install route answered with, if any.
     * @param report - the update check that started it, if any.
     * @returns the version to show, whether a restart is required, and the phases
     * the Host reported.
     */
    function describeInstall(job, report) {
      const outcome = job !== null && typeof job === 'object' ? job.result ?? null : null
      const to = outcome?.result?.version || outcome?.to || report?.latest || ''
      return {
        to: typeof to === 'string' ? to : '',
        // A restart reason means the Host could not swap the running build, so the
        // new code is on disk but not running yet.
        restart: typeof outcome?.result?.restartReason === 'string' ? outcome.result.restartReason : '',
        phases: Array.isArray(job?.steps) ? job.steps : [],
      }
    }

    /**
     * Which explanation the update strip should print under the button.
     *
     * Three different states all mean "cannot update in place" and only one of them
     * is something the user can change, so the distinction has to survive.
     * @param direct - the capability the Host reported, if any.
     * @returns a dictionary key, or null when there is nothing to add.
     */
    function describeHintKey(direct) {
      if (direct === null || direct === undefined || typeof direct !== 'object') return null
      if (direct.mode === 'registry') return 'updateInstallHint'
      if (direct.mode === 'local') return 'updateLocalInstall'
      if (direct.mode === 'disabled') return 'updateDirectDisabled'
      return 'updateDirectUnavailable'
    }

    /**
     * Whether the update strip should be on screen at all.
     *
     * A check runs every time this panel opens, so anything it says unconditionally
     * becomes permanent furniture. Measured complaint: a grey "up to date · v0.2.17
     * · checked 22:41" line was on screen on every visit, which is a lot of
     * attention for the answer "nothing happened".
     *
     * So a background answer stays hidden unless it is an update. `reveal` is set
     * only when the user pressed the footer button, and an install in flight is
     * always shown because the user started it and needs to watch it.
     * @param state - the panel's update state.
     * @returns true when there is something the user must see.
     */
    function shouldShowUpdateStrip(state) {
      if (state === null || typeof state !== 'object') return false
      if (state.phase === 'idle' || state.phase === 'disabled') return false
      if (state.reveal === true) return true
      if (state.phase === 'installing' || state.phase === 'installed') return true
      if (state.phase === 'install-failed' || state.phase === 'backing-up') return true
      // A finished backup sits in `ready` until the install starts, so `backup` is
      // the only thing that still says an install flow is under way. Without this,
      // a check that failed while the backup ran left `report` null and the strip
      // vanished in the middle of updating.
      if (state.backup !== null && state.backup !== undefined) return true
      const report = state.report
      return report !== null && typeof report === 'object' && report.hasUpdate === true
    }

    /**
     * Whether a new check may start in this phase.
     *
     * A check writes `phase`, and a backup or install owns `phase` while it runs, so
     * the two cannot both be allowed. Firing one mid-backup turned a running install
     * back into "update available": its button then hit a Host that answers 409, and
     * the page reported a failed install for an install that was succeeding.
     * @param phase - the current update phase.
     * @returns true when a check may be started.
     */
    function canStartCheck(phase) {
      return phase !== 'checking' && phase !== 'installing' && phase !== 'backing-up'
    }

    const zh = {
      nav: '问题账本',
      back: '返回',
      created: '创建',
      updated: '更新',
      entryGone: '这条记录已经不在了——可能被删除、被取代或合并。返回列表继续。',
      intro: '跨会话积累的问题与取舍。确认过的条目才会在工具报错时自动带出。',
      search: '搜索标题、解法或标签',
      all: '全部',
      kind: '类型',
      status: '状态',
      total: '总条数',
      draftCount: '待确认',
      confirmedCount: '已确认',
      archivedCount: '已归档',
      empty: '账本还是空的。遇到问题并解决后，让我用 solution_log 记一条。',
      noMatch: '没有匹配的条目。',
      loading: '读取中…',
      loadFailed: '读取失败',
      http401: '登录状态已失效，刷新页面再试一次',
      http403: '请求被安全围栏拒绝：请用 127.0.0.1 或 localhost 的地址打开面板',
      http404: '插件已被关闭或未加载（服务端路由不存在）。刷新页面即可移除这个面板',
      http503: '插件还没拿到连接服务（多为启动时序），把插件关掉再打开即可',
      saveFailed: '保存失败',
      confirm: '确认',
      unconfirm: '退回草稿',
      deprecate: '弃用',
      restore: '恢复',
      archive: '归档',
      unarchive: '取消归档',
      remove: '删除',
      removeAsk: '确定删除这条记录？删除后无法恢复。',
      fields: {
        title: '标题',
        problem: '问题 / 症状',
        resolution: '解法 / 选择',
        rejected: '否决的方案',
        verify: '怎么验证',
        tags: '标签（逗号分隔）',
        signals: '匹配信号（每行一条）',
      },
      kindLabel: { troubleshoot: '踩坑', decision: '取舍' },
      statusLabel: { draft: '草稿', confirmed: '已确认', deprecated: '已弃用' },
      domainLabel: {
        environment: '环境',
        tooling: '工具',
        code: '代码',
        config: '配置',
        process: '流程',
        other: '其他',
      },
      hits: '命中',
      pushed: '推送',
      sortBy: '排序',
      sortUpdated: '最近更新',
      sortHits: '命中最多',
      sortPushed: '推送最多',
      sortRecent: '最近命中',
      pendingTitle: '待确认',
      othersTitle: '其他',
      supersedes: '取代了',
      supersededBy: '已被取代',
      store: '存储位置',
      updateChecking: '检查更新…',
      updateAvailable: '有新版本',
      updateCurrent: '当前',
      updateLatest: '已是最新',
      updateFailed: '更新检查失败',
      updateNow: '去更新',
      updateLater: '稍后',
      updateDismiss: '关闭',
      updateCheckRetry: '重试检查',
      updateRecheck: '重新检查',
      updateCheckNow: '检查更新',
      updateDisabledHint: '更新检查已在配置中关闭（updateCheck: false）',
      updateCheckedAt: '检查于',
      updateMirrorLag: '镜像未同步',
      updateMirrorLagHint: '官方源已发布，npmmirror 仍停在旧版。安装时请把源切到 registry.npmjs.org，否则会装不到。',
      updateDegraded: '官方源不可达，以下结果来自镜像，可能滞后',
      updatePublishing: '官方源正在发布该版本，稍后再查',
      updateHint: '在 Plugins 页对这个插件点 Update 即可，确认框里会显示目标版本。',
      updateOpenFailed: '打不开 Plugins 页，请从侧边栏手动打开。',
      updateSources: '源状态',
      updateUnavailable: '目标版本在所有源上都取不到，先确认发布是否完成',
      updateReadyForPlugins: '已备份，正在打开 Plugins 页',
      backingUp: '正在备份…',
      backupDone: '已备份旧版',
      backupFailed: '备份失败',
      backupFailedAsk: '仍要前往 Plugins 页更新吗？没有备份就无法从本地回退。',
      restoreHint: '回退命令',
      updateInstall: '立即更新',
      updateInstalling: '正在更新…',
      updateInstalled: '已更新到',
      updateInstallFailed: '更新失败',
      updateInstallHint: '原地替换插件，不重启 DSH；中途失败会自动装回旧版。',
      updateReloadHint: '界面还是旧版，按 F5 刷新即可用上新功能。',
      updateRestartNeeded: '新版本已装好，但这个环境不支持热替换，需要重启 DSH 才会生效。',
      updateLocalInstall: '这个安装是本地链接的（link/file），只能去 Plugins 页更新。',
      updateDirectUnavailable: '当前安装不支持原地更新，只能去 Plugins 页。',
      updateDirectDisabled: '配置里关掉了原地更新（directUpdate: false），只能在 Plugins 页更新。',
      unlinked: '已断开原本指向这条的取代关系：',
    }

    const en = {
      nav: 'Solution ledger',
      back: 'Back',
      created: 'created',
      updated: 'updated',
      entryGone: 'This entry no longer exists — it may have been deleted, superseded, or merged. Go back to the list.',
      intro: 'Problems and decisions accumulated across sessions. Only confirmed entries are surfaced automatically when a tool fails.',
      search: 'Search titles, resolutions, or tags',
      all: 'All',
      kind: 'Kind',
      status: 'Status',
      total: 'Total',
      draftCount: 'Awaiting',
      confirmedCount: 'Confirmed',
      archivedCount: 'Archived',
      empty: 'The ledger is empty. After solving a problem, ask me to record it with solution_log.',
      noMatch: 'No matching entries.',
      loading: 'Loading…',
      loadFailed: 'Load failed',
      http401: 'Sign-in expired; refresh the page and try again',
      http403: 'Refused by the security fence: open the panel through 127.0.0.1 or localhost',
      http404: 'The plugin is disabled or not loaded (no host route). Refresh the page to remove this panel',
      http503: 'The plugin has no connection service yet (usually a startup race); toggle it off and on',
      saveFailed: 'Save failed',
      confirm: 'Confirm',
      unconfirm: 'Back to draft',
      deprecate: 'Deprecate',
      restore: 'Restore',
      archive: 'Archive',
      unarchive: 'Unarchive',
      remove: 'Delete',
      removeAsk: 'Delete this entry? This cannot be undone.',
      fields: {
        title: 'Title',
        problem: 'Problem',
        resolution: 'Resolution',
        rejected: 'Rejected approach',
        verify: 'How to verify',
        tags: 'Tags (comma separated)',
        signals: 'Match signals (one per line)',
      },
      kindLabel: { troubleshoot: 'Troubleshoot', decision: 'Decision' },
      statusLabel: { draft: 'Draft', confirmed: 'Confirmed', deprecated: 'Deprecated' },
      domainLabel: {
        environment: 'Environment',
        tooling: 'Tooling',
        code: 'Code',
        config: 'Config',
        process: 'Process',
        other: 'Other',
      },
      hits: 'Hits',
      pushed: 'Pushed',
      sortBy: 'Sort',
      sortUpdated: 'Recently updated',
      sortHits: 'Most hits',
      sortPushed: 'Most pushed',
      sortRecent: 'Recently hit',
      pendingTitle: 'Awaiting review',
      othersTitle: 'Everything else',
      supersedes: 'Supersedes',
      supersededBy: 'Superseded by',
      store: 'Store',
      updateChecking: 'Checking for updates…',
      updateAvailable: 'New version',
      updateCurrent: 'current',
      updateLatest: 'Up to date',
      updateFailed: 'Update check failed',
      updateNow: 'Update',
      updateLater: 'Later',
      updateDismiss: 'Dismiss',
      updateCheckRetry: 'Retry check',
      updateRecheck: 'Check again',
      updateCheckNow: 'Check for updates',
      updateDisabledHint: 'Update checks are switched off in configuration (updateCheck: false)',
      updateCheckedAt: 'checked',
      updateMirrorLag: 'mirror not synced',
      updateMirrorLagHint: 'The official registry has this release but npmmirror still serves the old one. Switch the install source to registry.npmjs.org or the install will not find it.',
      updateDegraded: 'Official registry unreachable; this answer came from the mirror and may lag',
      updatePublishing: 'The registry is still finalizing this release, try again later',
      updateHint: 'Open Plugins and press Update on this plugin; the confirmation shows the target version.',
      updateOpenFailed: 'Could not open the Plugins page; open it from the sidebar.',
      updateSources: 'Sources',
      updateUnavailable: 'No source serves the target version yet; confirm the publish finished',
      updateReadyForPlugins: 'Backed up; opening the Plugins page',
      backingUp: 'Backing up…',
      backupDone: 'Previous version saved',
      backupFailed: 'Backup failed',
      backupFailedAsk: 'Open the Plugins page anyway? Without a backup there is no local way back.',
      restoreHint: 'restore with',
      updateInstall: 'Update now',
      updateInstalling: 'Updating…',
      updateInstalled: 'Updated to',
      updateInstallFailed: 'Update failed',
      updateInstallHint: 'Replaces the plugin in place without restarting DSH; a failed install puts the old version back.',
      updateReloadHint: 'This page is still the old build; press F5 to load the new one.',
      updateRestartNeeded: 'The new version is installed, but this environment cannot hot-swap it: restart DSH to load it.',
      updateLocalInstall: 'This is a local (link/file) install, so only the Plugins page can update it.',
      updateDirectUnavailable: 'This installation cannot update in place; use the Plugins page.',
      updateDirectDisabled: 'In-place update is switched off in configuration (directUpdate: false); use the Plugins page.',
      unlinked: 'cleared the supersede link from',
    }

    /**
     * Flatten nested dictionaries into dotted keys.
     *
     * `LocaleDict` is `Record<string, string>` and lookup matches a whole key — it
     * does not walk a path. A nested `{ fields: { problem: '…' } }` therefore
     * resolves nothing, and the panel renders the key itself (`fields.problem`),
     * which is exactly what users saw. Any new group added below stays nested for
     * readability and is flattened here.
     * @param dict - nested dictionary.
     * @param prefix - key prefix accumulated so far.
     * @returns flat `{ 'group.key': 'value' }`.
     */
    function flattenDict(dict, prefix) {
      const out = {}
      for (const [key, value] of Object.entries(dict ?? {})) {
        const path = prefix === undefined || prefix === '' ? key : `${prefix}.${key}`
        // A missing entry must stay missing: `String(null)` would render the word
        // "null" in the panel, which is impossible to trace back to its cause.
        if (value === null || value === undefined) continue
        if (typeof value === 'object' && !Array.isArray(value)) {
          Object.assign(out, flattenDict(value, path))
        } else {
          out[path] = String(value)
        }
      }
      return out
    }

    const CSS = [
      // A `main` panel owns its own scroll box: the frame gives it a bounded
      // height and does not scroll it. The two clearance variables keep the
      // first row out from under the frame's floating top/leading controls.
      '.dsl-page{display:flex;flex-direction:column;gap:14px;box-sizing:border-box;height:100%;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:calc(24px + var(--dsh-frame-top-clearance,0px)) 28px 28px max(28px,var(--dsh-frame-leading-clearance,0px))}',
      '.dsl-intro{color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px;margin:0}',
      '.dsl-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
      // The host ships no `--dsw-radius-*` token, so radius is literal: 8px matches
      // the sibling panels, and a `var()` without a fallback silently resolves to 0.
      '.dsl-input{box-sizing:border-box;flex:1;min-width:200px;height:34px;padding:0 11px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-family:inherit;font-size:13px;transition:border-color .12s ease}',
      '.dsl-input:hover{border-color:var(--dsw-alias-brand-primary)}',
      '.dsl-input:focus{outline:none;border-color:var(--dsw-alias-brand-primary)}',
      '.dsl-select{box-sizing:border-box;height:34px;padding:0 9px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-family:inherit;font-size:13px;cursor:pointer;transition:border-color .12s ease}',
      '.dsl-select:hover{border-color:var(--dsw-alias-brand-primary)}',
      // Counters as tiles: a row of numbers reads faster than the dot-separated
      // sentence this replaces, and gives the review queue a number worth seeing.
      '.dsl-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(104px,1fr));gap:8px}',
      '.dsl-stat{display:flex;flex-direction:column;gap:3px;padding:9px 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}',
      '.dsl-statHot{border-color:var(--dsw-alias-state-warn-primary)}',
      '.dsl-statValue{color:var(--dsw-alias-label-primary);font-size:19px;font-weight:600;line-height:1.15;font-variant-numeric:tabular-nums}',
      '.dsl-statHot .dsl-statValue{color:var(--dsw-alias-state-warn-primary)}',
      '.dsl-statLabel{color:var(--dsw-alias-label-secondary);font-size:11px;line-height:15px}',
      // Update strip. Deliberately quiet when everything is current: it must not
      // compete with the ledger it sits above.
      '.dsl-update{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:9px 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}',
      '.dsl-updateHot{border-color:var(--dsw-alias-brand-primary)}',
      '.dsl-updateDone{border-color:var(--dsw-alias-state-success-primary)}',
      '.dsl-updateStrong{color:var(--dsw-alias-label-primary);font-weight:600;font-size:13px}',
      '.dsl-updateHint{flex-basis:100%;font-size:12px;line-height:17px;color:var(--dsw-alias-label-secondary)}',
      '.dsl-updateSpacer{flex:1}',
      '.dsl-list{display:flex;flex-direction:column;gap:8px}',
      '.dsl-sectionHead{display:flex;align-items:center;gap:6px;margin:8px 0 0;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px;letter-spacing:.04em;text-transform:uppercase}',
      '.dsl-sectionHeadHot{color:var(--dsw-alias-state-warn-primary)}',
      // The 3px left edge carries state, so scanning the list answers "what still
      // needs me" without reading a single badge.
      '.dsl-item{box-sizing:border-box;overflow:hidden;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-left-width:3px;border-radius:8px;transition:border-color .12s ease}',
      '.dsl-item:hover{border-color:var(--dsw-alias-border-l2)}',
      '.dsl-itemDraft{border-left-color:var(--dsw-alias-state-warn-primary)}',
      '.dsl-itemConfirmed{border-left-color:var(--dsw-alias-brand-primary)}',
      '.dsl-itemDeprecated{border-left-color:var(--dsw-alias-state-idle-primary)}',
      '.dsl-itemArchived{opacity:.6}',
      '.dsl-itemHead{display:flex;align-items:flex-start;gap:10px;padding:11px 13px;cursor:pointer}',
      '.dsl-itemHead:hover{background:var(--dsw-alias-bg-layer-2)}',
      '.dsl-itemHead:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}',
      '.dsl-itemMain{flex:1;min-width:0}',
      '.dsl-title{color:var(--dsw-alias-label-primary);font-size:13px;font-weight:600;line-height:20px;word-break:break-word}',
      '.dsl-meta{display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-top:6px}',
      // Badges: a soft surface for classification, the brand fill only for the
      // counter that means something actually happened.
      '.dsl-badge{box-sizing:border-box;display:inline-flex;align-items:center;height:19px;padding:0 7px;border-radius:9px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:11px;line-height:1;white-space:nowrap}',
      '.dsl-badgeDraft{border-color:var(--dsw-alias-state-warn-primary);background:transparent;color:var(--dsw-alias-state-warn-primary)}',
      '.dsl-badgeDeprecated{opacity:.75}',
      '.dsl-badgeCount{border-color:transparent;background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base);font-weight:600;font-variant-numeric:tabular-nums}',
      '.dsl-tags{color:var(--dsw-alias-label-secondary);font-size:11px;line-height:18px}',
      '.dsl-chevron{flex:none;color:var(--dsw-alias-label-secondary);font-size:15px;line-height:20px;user-select:none}',
      // The expanded body sits on the base surface, which reads as a recess under
      // the raised card head.
      // List row preview: one line, ellipsised. The full text lives on the detail page.
      '.dsl-summary{margin-top:5px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      // Detail page: its own bar and heading, then the same field list the card
      // used to expand into.
      '.dsl-detailBar{display:flex;align-items:center;gap:10px;flex-wrap:wrap}',
      '.dsl-detailCrumbs{color:var(--dsw-alias-label-secondary);font-size:12px}',
      '.dsl-detailHead{display:flex;flex-direction:column;gap:6px;padding-bottom:12px;border-bottom:1px solid var(--dsw-alias-border-l1)}',
      '.dsl-metaInfo{color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px;word-break:break-all}',
      '.dsl-detail{display:flex;flex-direction:column;gap:10px}',
      // `gap` is the only source of spacing between fields. The generic
      // `.dsl-field{margin-top:10px}` would double it to 20px and add a stray
      // offset above the first field.
      '.dsl-detail .dsl-field{margin-top:0}',
      '.dsl-field{display:flex;flex-direction:column;gap:5px;margin-top:10px}',
      // Supersede links: read-only provenance, so it must not look like a field.
      '.dsl-note{margin-top:10px;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px;word-break:break-all}',
      '.dsl-noteId{font-family:ui-monospace,SFMono-Regular,Consolas,monospace}',
      '.dsl-label{color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px}',
      '.dsl-textarea{box-sizing:border-box;width:100%;min-height:34px;padding:7px 9px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-family:inherit;font-size:12px;line-height:18px;overflow:hidden;resize:none;transition:border-color .12s ease}',
      '.dsl-textarea:hover{border-color:var(--dsw-alias-border-l2)}',
      '.dsl-textarea:focus{outline:none;border-color:var(--dsw-alias-brand-primary)}',
      // The title is the same control as any other field, styled as a page heading:
      // no border until hover or focus, so it reads as text until touched.
      '.dsl-fieldHeading{gap:0}',
      '.dsl-textareaHeading{font-size:17px;font-weight:600;line-height:26px;padding:2px 5px;margin-left:-5px;border-color:transparent;background:transparent}',
      '.dsl-textareaHeading:hover{border-color:var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}',
      '.dsl-textareaHeading:focus{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-1)}',
      // Buttons copy the sibling panels: layer-2 fill over an l2 border, with the
      // accent appearing on hover or on the single primary action.
      '.dsl-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:12px}',
      '.dsl-btn{box-sizing:border-box;display:inline-flex;align-items:center;height:28px;padding:0 10px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-family:inherit;font-size:12px;line-height:18px;cursor:pointer;transition:border-color .12s ease}',
      '.dsl-btn:hover:not(:disabled){border-color:var(--dsw-alias-brand-primary)}',
      '.dsl-btn:disabled{opacity:.45;cursor:default}',
      '.dsl-btnPrimary{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}',
      '.dsl-btnDanger{color:var(--dsw-alias-state-error-primary)}',
      '.dsl-btnDanger:hover:not(:disabled){border-color:var(--dsw-alias-state-error-primary)}',
      '.dsl-empty{color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px;padding:28px 0;text-align:center}',
      '.dsl-foot{display:flex;align-items:center;gap:6px;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:18px;word-break:break-all}',
      '.dsl-footErr{color:var(--dsw-alias-state-error-primary)}',
      '.dsl-footSpacer{flex:1}',
      '.dsl-linkBtn{box-sizing:border-box;flex:none;padding:0;border:0;background:none;color:var(--dsw-alias-label-secondary);font-family:inherit;font-size:11px;line-height:18px;cursor:pointer;text-decoration:underline;text-underline-offset:2px}',
      '.dsl-linkBtn:hover:not(:disabled){color:var(--dsw-alias-brand-primary)}',
      '.dsl-linkBtn:disabled{opacity:.45;cursor:default;text-decoration:none}',
      '.dsl-panelIcon{display:block}',
    ].join('\n')

    /**
     * The sidebar entry. `sidebar.panellist` pairs each list id with the `main`
     * panel of the same id, so this component only draws the glyph: the owner
     * supplies the button, its tooltip, and the selected state.
     * @param props - `{ size, active }` from the panel row.
     * @returns the icon element.
     */
    function PanelIcon(props) {
      const size = typeof props.size === 'number' && props.size > 0 ? props.size : 20
      return h(
        'svg',
        {
          className: 'dsl-panelIcon',
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          'aria-hidden': true,
          style: { opacity: props.active ? 1 : 0.82 },
        },
        h('rect', {
          x: 3.5,
          y: 3.5,
          width: 17,
          height: 17,
          rx: 4,
          stroke: 'currentColor',
          strokeWidth: 1.6,
        }),
        h('path', {
          d: 'M7.5 9h9M7.5 12.5h6.5M7.5 16h8',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
        }),
      )
    }

    /**
     * Turn a plain-text refusal into something the reader can act on.
     *
     * The Host's trust fence answers in plain text on purpose — a refused caller
     * must not see ledger state, not even an error envelope. So an unparsable
     * body on 401/403/404/503 is expected, and reporting "not JSON" would hide the
     * only fact that matters: which of the three it was.
     * @param status - HTTP status of an answer that was not JSON.
     * @param t - the bound translator.
     * @returns the message to show.
     */
    function describeStatus(status, t) {
      if (typeof t !== 'function') return `not JSON (HTTP ${status})`
      if (status === 401) return t('http401')
      if (status === 404) return t('http404')
      if (status === 403) {
        // Report the page's own origin instead of naming a port. The listening
        // port is a per-profile setting, so any literal here would be wrong on
        // every other install; the live origin is also what the reader needs in
        // order to see why the fence refused them.
        let origin = ''
        try {
          if (typeof window !== 'undefined' && window.location) origin = String(window.location.origin)
        } catch {
          origin = ''
        }
        return origin.length > 0 ? `${t('http403')} (${origin})` : t('http403')
      }
      if (status === 503) return t('http503')
      return `not JSON (HTTP ${status})`
    }

    /**
     * Read a JSON answer without assuming the body is JSON.
     * @param response - the fetch response.
     * @param t - the bound translator, used to explain a non-JSON refusal.
     * @returns the parsed payload, or an explicit error object.
     */
    async function readAnswer(response, t) {
      const text = await response.text()
      if (text.trim().length === 0) {
        const status = response.status
        return { ok: false, error: status === 200 ? 'empty response (HTTP 200)' : describeStatus(status, t) }
      }
      try {
        return JSON.parse(text)
      } catch {
        return { ok: false, error: describeStatus(response.status, t) }
      }
    }

    /**
     * One editable text field that saves on blur when it actually changed.
     *
     * Height follows the content instead of a fixed `rows`: the whole value of an
     * entry is what the reader opened it to read, and hiding the tail behind an
     * inner scrollbar makes a long problem look like a short one.
     *
     * `heading` renders the same control as a page title: no label, larger type,
     * and a border that only appears on hover or focus. That is how the detail
     * page avoids printing the title twice.
     */
    function Field(props) {
      const heading = props.heading === true
      const [draft, setDraft] = React.useState(props.value)
      const ref = React.useRef(null)
      React.useEffect(() => setDraft(props.value), [props.value])
      React.useEffect(() => {
        const node = ref.current
        if (node === null) return undefined
        const fit = () => {
          // Reset first: the scrollHeight of an already-tall box reports the box,
          // so without this the field only ever grows and never shrinks back.
          node.style.height = 'auto'
          // scrollHeight excludes the border; add it back or the last line clips.
          node.style.height = `${node.scrollHeight + (node.offsetHeight - node.clientHeight)}px`
        }
        fit()
        if (typeof window === 'undefined') return undefined
        // The panel itself can be resized while a field is open, which moves every
        // wrap point underneath it.
        window.addEventListener('resize', fit)
        return () => window.removeEventListener('resize', fit)
      }, [draft])
      return h(
        'label',
        { className: 'dsl-field' + (heading ? ' dsl-fieldHeading' : '') },
        heading ? null : h('span', { className: 'dsl-label' }, props.label),
        h('textarea', {
          ref,
          className: 'dsl-textarea' + (heading ? ' dsl-textareaHeading' : ''),
          value: draft,
          disabled: props.disabled === true,
          onChange: (event) => setDraft(event.target.value),
          onBlur: () => {
            if (draft !== props.value) props.onCommit(draft)
          },
        }),
      )
    }

    /**
     * The ledger page.
     * @param props - slot props carrying the bound translator.
     * @returns the page tree.
     */
    function LedgerPage(props) {
      const t = props.t
      const [snapshot, setSnapshot] = React.useState({
        phase: 'loading',
        entries: [],
        stats: null,
        storePath: '',
        error: null,
      })
      const [query, setQuery] = React.useState('')
      const [kindFilter, setKindFilter] = React.useState('all')
      const [statusFilter, setStatusFilter] = React.useState('all')
      const [sortBy, setSortBy] = React.useState('updated')
      const [viewId, setViewId] = React.useState(null)
      const [notice, setNotice] = React.useState(null)
      // `idle` until the first answer lands; `ready` carries the Host report.
      // `backup` holds the last confirmed rollback copy for this version.
      // Which check is the newest one. A response that is no longer the latest is
      // dropped instead of written, so a slow background read cannot resurrect a
      // phase the user has already moved past.
      const checkSeq = React.useRef(0)
      const [updateState, setUpdateState] = React.useState({
        phase: 'idle',
        report: null,
        error: null,
        backup: null,
        job: null,
        // Set when the user pressed the footer button. A background check leaves it
        // false, so its answer stays hidden unless it is an actual update.
        reveal: false,
      })
      const [updateDismissed, setUpdateDismissed] = React.useState(false)

      const load = React.useCallback(async () => {
        try {
          const response = await fetch(LIST_URL, { headers: { Accept: 'application/json' } })
          const answer = await readAnswer(response, t)
          if (answer.ok !== true) throw new Error(answer.error ?? 'unavailable')
          setSnapshot({
            phase: 'ready',
            entries: Array.isArray(answer.entries) ? answer.entries : [],
            stats: answer.stats ?? null,
            storePath: typeof answer.storePath === 'string' ? answer.storePath : '',
            error: null,
          })
        } catch (error) {
          setSnapshot((current) => ({ ...current, phase: 'failed', error: String(error) }))
        }
      }, [])

      React.useEffect(() => {
        void load()
      }, [load])

      /**
       * Ask the Host whether a newer version exists.
       *
       * `force` bypasses the Host's short cache, which is what the page offers
       * right after a publish: the whole point is to see a version that a
       * cached answer would still deny.
       * @param force - skip the Host-side cached answer.
       * @param reveal - set when the user asked, so the answer is shown even when it
       * is "up to date" or "failed".
       */
      const checkUpdate = React.useCallback(async (force, reveal) => {
        // One sequence number for the whole read. A check that started earlier must
        // never overwrite a newer phase: the visible case is an install that starts
        // while a background check is still in flight, after which the finished
        // install was replaced by "there is an update" — offering to install what
        // had just been installed, against a Host that answers 409.
        const seq = checkSeq.current + 1
        checkSeq.current = seq
        // A fresh check answers a fresh question, so "later" has to stop applying.
        // Without this the footer button did nothing visible after a dismissal: the
        // strip was re-rendered but still suppressed by the old flag.
        if (reveal === true) setUpdateDismissed(false)
        setUpdateState((current) => ({ ...current, phase: 'checking', error: null, reveal: reveal === true }))
        const settle = (patch) => {
          setUpdateState((current) => (checkSeq.current === seq ? { ...current, ...patch } : current))
        }
        try {
          const response = await fetch(force === true ? `${CHECK_URL}?force=1` : CHECK_URL, {
            headers: { Accept: 'application/json' },
          })
          const answer = await readAnswer(response, t)
          if (answer.disabled === true) {
            settle({ phase: 'disabled', report: null, error: null })
            return
          }
          if (answer.ok !== true) throw new Error(answer.error ?? 'unreachable')
          settle({ phase: 'ready', report: answer, error: null })
        } catch (error) {
          settle({ phase: 'failed', report: null, error: String(error) })
        }
      }, [])

      React.useEffect(() => {
        void checkUpdate(false)
      }, [checkUpdate])

      /**
       * Send one patch and fold the answer back into the list.
       * @param id - target entry id.
       * @param patch - changed fields.
       */
      const update = async (id, patch) => {
        setNotice(null)
        try {
          const response = await fetch(UPDATE_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id, patch }),
          })
          const answer = await readAnswer(response, t)
          if (answer.ok !== true) throw new Error(answer.error ?? 'rejected')
          setSnapshot((current) => ({
            ...current,
            entries: current.entries.map((entry) => (entry.id === id ? answer.entry : entry)),
          }))
          // Confirming an entry that something replaced also severs that link;
          // say so, because it is a side effect the user did not literally ask for.
          if (typeof answer.unlinked === 'string' && answer.unlinked.length > 0) {
            setNotice({ text: `${t('unlinked')} ${answer.unlinked}`, failed: false })
          }
          void load()
        } catch (error) {
          setNotice({ text: `${t('saveFailed')}: ${String(error)}`, failed: true })
        }
      }

      /**
       * Delete one entry after the browser confirms.
       * @param id - target entry id.
       */
      const remove = async (id) => {
        if (typeof window !== 'undefined' && !window.confirm(t('removeAsk'))) return
        setNotice(null)
        try {
          const response = await fetch(DELETE_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ids: [id] }),
          })
          const answer = await readAnswer(response, t)
          if (answer.ok !== true) throw new Error(answer.error ?? 'rejected')
          setSnapshot((current) => ({ ...current, entries: current.entries.filter((entry) => entry.id !== id) }))
          if (viewId === id) setViewId(null)
          void load()
        } catch (error) {
          setNotice({ text: `${t('saveFailed')}: ${String(error)}`, failed: true })
        }
      }

      const needle = query.trim().toLowerCase()
      const matches = (entry) => {
        if (kindFilter !== 'all' && entry.kind !== kindFilter) return false
        if (statusFilter !== 'all' && entry.status !== statusFilter) return false
        if (needle.length === 0) return true
        const haystack = [entry.title, entry.problem, entry.resolution, entry.rejected, entry.tags.join(' ')]
          .join(' ')
          .toLowerCase()
        return haystack.includes(needle)
      }

      // Two counters, two questions. `hits` is exposure — the entry showed up in a
      // result list. `pushed` is the smaller set that was attached to an actual
      // tool failure, which is the closest thing to "this one mattered". Ordering
      // by exposure alone would float whatever the scorer happened to return.
      const comparators = {
        updated: (a, b) => b.updatedAt - a.updatedAt,
        hits: (a, b) => (b.hits ?? 0) - (a.hits ?? 0) || b.updatedAt - a.updatedAt,
        pushed: (a, b) => (b.pushed ?? 0) - (a.pushed ?? 0) || b.updatedAt - a.updatedAt,
        // `lastHitAt` is refreshed by both counters, so "recently hit" means
        // "recently surfaced or pushed" — those are the only moments the ledger
        // knows an entry was in front of someone.
        recent: (a, b) => (b.lastHitAt ?? 0) - (a.lastHitAt ?? 0) || b.updatedAt - a.updatedAt,
      }
      const filtered = snapshot.entries.filter(matches)
      const ordered = filtered.slice().sort(comparators[sortBy] ?? comparators.updated)

      // Drafts get their own block only while browsing. A search is a lookup, and
      // splitting its hits by state would push the answer under a heading the
      // reader never asked for.
      const browsing = needle.length === 0
      const isDraft = (entry) => entry.status === 'draft' && !entry.archived
      const pending = browsing ? ordered.filter(isDraft) : []
      const rest = browsing ? ordered.filter((entry) => !isDraft(entry)) : ordered

      const stats = snapshot.stats
      const tiles = []
      if (stats !== null) {
        tiles.push({ key: 'total', value: stats.total, label: t('total') })
        if (stats.draft > 0) tiles.push({ key: 'draft', value: stats.draft, label: t('draftCount'), hot: true })
        if (stats.confirmed > 0) tiles.push({ key: 'confirmed', value: stats.confirmed, label: t('confirmedCount') })
        if (stats.archived > 0) tiles.push({ key: 'archived', value: stats.archived, label: t('archivedCount') })
      }

      /**
       * Badges shared by the list row and the detail header.
       * @param entry - the wire entry.
       * @returns the badge elements.
       */
      const renderBadges = (entry) => {
        const badges = [
          h('span', { key: 'kind', className: 'dsl-badge' }, t(`kindLabel.${entry.kind}`)),
          h('span', { key: 'domain', className: 'dsl-badge' }, t(`domainLabel.${entry.domain}`)),
        ]
        // "Confirmed" is the healthy resting state of most entries, so it earns no
        // badge — only the states that ask something of the reader do. The card's
        // left edge still carries the colour, so nothing is lost visually.
        if (entry.status === 'draft') {
          badges.push(h('span', { key: 'status', className: 'dsl-badge dsl-badgeDraft' }, t('statusLabel.draft')))
        } else if (entry.status === 'deprecated') {
          badges.push(h('span', { key: 'status', className: 'dsl-badge dsl-badgeDeprecated' }, t('statusLabel.deprecated')))
        }
        if (entry.archived) badges.push(h('span', { key: 'arch', className: 'dsl-badge' }, t('archive')))
        if (entry.hits > 0) badges.push(h('span', { key: 'hits', className: 'dsl-badge' }, `${t('hits')} ${entry.hits}`))
        if (entry.pushed > 0) {
          badges.push(h('span', { key: 'pushed', className: 'dsl-badge dsl-badgeCount' }, `${t('pushed')} ${entry.pushed}`))
        }
        return badges
      }

      /**
       * One list row: title, badges, and a single-line preview. The full entry has
       * its own page — reading it inline pushed the list off screen, and every
       * save reordered the row out from under the reader.
       * @param entry - the wire entry.
       * @returns the row element.
       */
      const renderRow = (entry) => {
        const edgeClass =
          entry.status === 'confirmed'
            ? ' dsl-itemConfirmed'
            : entry.status === 'draft'
              ? ' dsl-itemDraft'
              : ' dsl-itemDeprecated'
        // Flattened to one line: a multi-line problem must still read as a row.
        const preview = entry.problem.replace(/\s+/g, ' ').trim()
        const clipped = preview.length > 110 ? `${preview.slice(0, 110)}…` : preview
        const openDetail = () => setViewId(entry.id)
        return h(
          'div',
          {
            key: entry.id,
            className: 'dsl-item' + edgeClass + (entry.archived ? ' dsl-itemArchived' : ''),
            role: 'button',
            tabIndex: 0,
            onClick: openDetail,
            onKeyDown: (event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                openDetail()
              }
            },
          },
          h(
            'div',
            { className: 'dsl-itemHead' },
            h(
              'div',
              { className: 'dsl-itemMain' },
              h('div', { className: 'dsl-title' }, entry.title),
              h('div', { className: 'dsl-meta' }, renderBadges(entry)),
              clipped.length > 0 ? h('div', { className: 'dsl-summary' }, clipped) : null,
            ),
            h('span', { className: 'dsl-chevron' }, '›'),
          ),
        )
      }

      /**
       * The editing surface for one entry: provenance, every field, then the
       * status actions. It replaces the list instead of expanding inside it.
       * @param entry - the wire entry.
       * @returns the detail element.
       */
      const renderDetail = (entry) => {
        return h(
          'div',
          { className: 'dsl-detail' },
                // Provenance first: whether this entry replaced something, or was
                // itself replaced, changes how the reader judges everything below.
                entry.supersedes != null || entry.supersededBy != null
                  ? h(
                      'div',
                      { className: 'dsl-note' },
                      entry.supersedes != null
                        ? [t('supersedes') + ' ', h('span', { key: 's', className: 'dsl-noteId' }, entry.supersedes)]
                        : null,
                      entry.supersedes != null && entry.supersededBy != null ? ' · ' : null,
                      entry.supersededBy != null
                        ? [t('supersededBy') + ' ', h('span', { key: 'b', className: 'dsl-noteId' }, entry.supersededBy)]
                        : null,
                    )
                  : null,
                h(Field, {
                  key: 'problem',
                  label: t('fields.problem'),
                  value: entry.problem,
                  onCommit: (value) => update(entry.id, { problem: value }),
                }),
                h(Field, {
                  key: 'resolution',
                  label: t('fields.resolution'),
                  value: entry.resolution,
                  onCommit: (value) => update(entry.id, { resolution: value }),
                }),
                entry.kind === 'decision' || entry.rejected.length > 0
                  ? h(Field, {
                      key: 'rejected',
                      label: t('fields.rejected'),
                      value: entry.rejected,
                      onCommit: (value) => update(entry.id, { rejected: value }),
                    })
                  : null,
                h(Field, {
                  key: 'verify',
                  label: t('fields.verify'),
                  value: entry.verify,
                  onCommit: (value) => update(entry.id, { verify: value }),
                }),
                h(Field, {
                  key: 'signals',
                  label: t('fields.signals'),
                  value: entry.signals.join('\n'),
                  onCommit: (value) =>
                    update(entry.id, {
                      // One per line, never comma-split: a signal is copied from a
                      // real error message, and those contain commas.
                      signals: value
                        .split(/\r?\n/)
                        .map((signal) => signal.trim())
                        .filter((signal) => signal.length > 0),
                    }),
                }),
                h(Field, {
                  key: 'tags',
                  label: t('fields.tags'),
                  value: entry.tags.join(', '),
                  onCommit: (value) =>
                    update(entry.id, {
                      tags: value
                        .split(',')
                        .map((tag) => tag.trim())
                        .filter((tag) => tag.length > 0),
                    }),
                }),
                h(
                  'div',
                  { className: 'dsl-actions' },
                  entry.status === 'confirmed'
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'dsl-btn',
                          onClick: () => update(entry.id, { status: 'draft' }),
                        },
                        t('unconfirm'),
                      )
                    : h(
                        'button',
                        {
                          type: 'button',
                          className: 'dsl-btn dsl-btnPrimary',
                          onClick: () => update(entry.id, { status: 'confirmed' }),
                        },
                        t('confirm'),
                      ),
                  entry.status === 'deprecated'
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'dsl-btn',
                          onClick: () => update(entry.id, { status: 'draft' }),
                        },
                        t('restore'),
                      )
                    : h(
                        'button',
                        {
                          type: 'button',
                          className: 'dsl-btn',
                          onClick: () => update(entry.id, { status: 'deprecated' }),
                        },
                        t('deprecate'),
                      ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsl-btn',
                      onClick: () => update(entry.id, { archived: !entry.archived }),
                    },
                    entry.archived ? t('unarchive') : t('archive'),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsl-btn dsl-btnDanger',
                      onClick: () => void remove(entry.id),
                    },
                    t('remove'),
                  ),
                ),
        )
      }

      /** Local clock time for a check, so a stale answer is recognizable. */
      const clock = (ms) => {
        try {
          return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        } catch {
          return ''
        }
      }

      /** Short host name for a registry URL, so a source line stays readable. */
      const hostOf = (url) => {
        try {
          return new URL(url).host
        } catch {
          return String(url)
        }
      }

      /**
       * Save the running copy before anything replaces it.
       *
       * `updateBundle` will not move backwards, so without this copy there is no
       * local way back — which is why it runs before either update path, not only
       * before the one that leaves the page.
       * @param hasBackup - true when a copy for this version already exists.
       * @returns true when a copy exists (or the user accepted the risk of not
       * having one).
       */
      const backupFirst = async (hasBackup) => {
        if (hasBackup === true) return true
        setUpdateState((current) => ({ ...current, phase: 'backing-up', error: null }))
        try {
          const response = await fetch(BACKUP_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}',
          })
          const answer = await readAnswer(response, t)
          if (answer.ok !== true) throw new Error(answer.error ?? 'backup failed')
          setUpdateState((current) => ({ ...current, phase: 'ready', backup: answer.backup }))
          return true
        } catch (error) {
          setUpdateState((current) => ({ ...current, phase: 'ready' }))
          return (
            typeof window === 'undefined' ||
            window.confirm(`${t('backupFailed')}: ${String(error)}\n\n${t('backupFailedAsk')}`)
          )
        }
      }

      /**
       * Replace the running plugin in place.
       *
       * The Host removes the installed package first, so this request is answered
       * by the coordinator the update does not dispose — not by the plugin it is
       * replacing. The page therefore keeps polling a route that stays up, and a
       * failed install comes back with the old version already restored.
       * @param report - the check that found the update, carrying `latest`.
       * @param hasBackup - true when a rollback copy already exists.
       */
      const directInstall = async (report, hasBackup) => {
        if (!(await backupFirst(hasBackup))) return
        setUpdateState((current) => ({ ...current, phase: 'installing', error: null, job: null }))
        try {
          const response = await fetch(INSTALL_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ version: report.latest, confirmation: 'update-installed-plugin' }),
          })
          const answer = await readAnswer(response, t)
          if (answer.ok !== true) {
            // Carry the job across the throw so a failed install can still show
            // which phase it reached instead of only the reason string.
            const failure = new Error(answer.error ?? 'install failed')
            failure.job = answer.job ?? null
            throw failure
          }
          setUpdateState((current) => ({ ...current, phase: 'installed', error: null, job: answer.job ?? null }))
        } catch (error) {
          setUpdateState((current) => ({
            ...current,
            phase: 'install-failed',
            error: String(error?.message ?? error),
            job: error?.job ?? null,
          }))
        }
      }

      /**
       * The update button's one entry point.
       *
       * Two paths, picked by what the Host says about this installation rather
       * than by preference: only a registry copy can be replaced by
       * `updateBundle`, so a `link:` install (the normal state while developing
       * this plugin) keeps the navigate-to-Plugins button.
       * @param report - the update-check answer.
       * @param installable - true when every source serves the target tarball.
       * @param hasBackup - true when a rollback copy already exists.
       */
      const goUpdate = async (report, installable, hasBackup) => {
        if (installable !== true) {
          setNotice({ text: t('updateUnavailable'), failed: true })
          return
        }
        if (report?.direct?.mode === 'registry') {
          await directInstall(report, hasBackup)
          return
        }
        if (!(await backupFirst(hasBackup))) return
        if (props.openPlugins?.() !== true) setNotice({ text: t('updateOpenFailed'), failed: true })
        else setNotice({ text: t('updateReadyForPlugins'), failed: false })
      }

      // Poll the coordinator while an install runs. It is the only surface that
      // stays mounted across the swap, and a phase the user can watch is the
      // difference between "hung" and "working".
      React.useEffect(() => {
        if (updateState.phase !== 'installing') return undefined
        const timer = setInterval(() => {
          void (async () => {
            try {
              const response = await fetch(INSTALL_STATE_URL, { headers: { Accept: 'application/json' } })
              const answer = await readAnswer(response, t)
              if (answer?.ok !== true) return
              setUpdateState((current) => (
                current.phase === 'installing' ? { ...current, job: answer.job ?? current.job } : current
              ))
            } catch {
              // The build is being swapped: a miss here is expected, not an error.
            }
          })()
        }, 1200)
        return () => clearInterval(timer)
      }, [updateState.phase])

      /**
       * The update strip. A background check stays out of the way entirely unless it
       * found an update; every other branch here answers a question the user asked,
       * either through the footer button or by starting an install.
       */
      const updateStrip = (() => {
        // A background check stays invisible unless it found something. See
        // `shouldShowUpdateStrip` for why that line was removed.
        if (!shouldShowUpdateStrip(updateState)) return null
        if (updateState.phase === 'checking') {
          return h('div', { className: 'dsl-update' }, h('span', null, t('updateChecking')))
        }
        if (updateState.phase === 'failed') {
          return h(
            'div',
            { className: 'dsl-update' },
            h('span', null, `${t('updateFailed')}: ${updateState.error}`),
            h('span', { className: 'dsl-updateSpacer' }),
            h('button', { type: 'button', className: 'dsl-btn', onClick: () => void checkUpdate(true, true) }, t('updateRecheck')),
          )
        }
        if (updateState.phase === 'installing') {
          const steps = updateState.job !== null && Array.isArray(updateState.job?.steps) ? updateState.job.steps : []
          const step = steps.length > 0 ? steps[steps.length - 1] : ''
          return h(
            'div',
            { className: 'dsl-update' },
            h('span', { className: 'dsl-updateStrong' }, t('updateInstalling')),
            step === '' ? null : h('span', null, ` · ${step}`),
          )
        }
        if (updateState.phase === 'install-failed') {
          return h(
            'div',
            { className: 'dsl-update' },
            h('span', null, `${t('updateInstallFailed')}: ${updateState.error}`),
            h('span', { className: 'dsl-updateSpacer' }),
            h('button', { type: 'button', className: 'dsl-btn', onClick: () => void checkUpdate(true, true) }, t('updateRecheck')),
          )
        }
        if (updateState.phase === 'installed') {
          const settled = describeInstall(updateState.job, updateState.report)
          return h(
            'div',
            { className: 'dsl-update dsl-updateDone' },
            h('span', { className: 'dsl-updateStrong' }, `${t('updateInstalled')} v${settled.to}`),
            h('span', { className: 'dsl-updateSpacer' }),
            // No "check again" here: this page is still the old build, so its own
            // `ownVersion` is stale and a fresh check reports the version just
            // installed as an available update — inviting a pointless second install.
            h(
              'div',
              { className: 'dsl-updateHint' },
              h('div', null, settled.restart === '' ? t('updateReloadHint') : t('updateRestartNeeded')),
            ),
          )
        }
        const report = updateState.report
        if (report === null) return null

        // Dismissal covers every answer the user asked for, not only an available
        // update. Without this, pressing the footer button and getting "up to date"
        // left a line on screen that could not be closed — the same complaint this
        // whole change was meant to answer, moved one step later.
        if (updateDismissed) return null

        if (report.hasUpdate !== true) {
          // Reachable only after the footer button, and it carries no "check again"
          // of its own: the footer already has one, and repeating it here made a
          // two-button bar out of a message that says nothing happened.
          return h(
            'div',
            { className: 'dsl-update' },
            h(
              'span',
              null,
              report.publishing === true
                ? t('updatePublishing')
                : `${t('updateLatest')} · v${report.current || report.latest}`,
            ),
            h('span', { className: 'dsl-updateSpacer' }),
            h('span', null, `${t('updateCheckedAt')} ${clock(report.checkedAt)}`),
            h('button', { type: 'button', className: 'dsl-btn', onClick: () => setUpdateDismissed(true) }, t('updateDismiss')),
          )
        }

        const mirror = report.mirror
        const availability = Array.isArray(report.availability) ? report.availability : []
        const installable = report.installable === true
        const backup = updateState.backup
        const busy = updateState.phase === 'backing-up' || updateState.phase === 'installing'
        // Absent on a Host that has no `pluginManager`: then the button keeps its
        // old meaning and merely navigates.
        const direct = report.direct ?? null
        const canDirect = direct !== null && direct.mode === 'registry'

        // Every line here answers "why am I allowed / not allowed to install".
        const detail = []
        if (availability.length > 0) {
          detail.push(
            `${t('updateSources')} · ${availability
              .map((entry) => `${hostOf(entry.registry)} ${entry.ok === true ? '200' : entry.status || entry.error}`)
              .join(' / ')}`,
          )
        }
        if (mirror !== null && mirror.lagging === true) {
          detail.push(`${t('updateMirrorLag')} · ${t('updateMirrorLagHint')}`)
        } else if (report.degraded === true) {
          detail.push(t('updateDegraded'))
        }
        if (installable !== true) detail.push(t('updateUnavailable'))
        if (backup !== null) {
          detail.push(`${t('backupDone')} · ${backup.path} · ${t('restoreHint')} ${backup.restoreCommand}`)
        } else if (installable === true) {
          detail.push(t('updateHint'))
        }
        // Why the primary button does what it does. `direct` is reported on every
        // check, so a mode this page cannot use is named instead of guessed at.
        // Name the actual reason: "cannot update in place" covers three very
        // different states, and only one of them is something the user can change.
        const hintKey = describeHintKey(direct)
        if (hintKey !== null) detail.push(t(hintKey))

        return h(
          'div',
          { className: 'dsl-update dsl-updateHot' },
          h('span', { className: 'dsl-updateStrong' }, `${t('updateAvailable')} v${report.latest}`),
          h('span', null, `· ${t('updateCurrent')} v${report.current}`),
          h('span', { className: 'dsl-updateSpacer' }),
          h(
            'button',
            {
              type: 'button',
              className: 'dsl-btn dsl-btnPrimary',
              disabled: busy,
              onClick: () => void goUpdate(report, installable, backup !== null),
            },
            busy ? t('backingUp') : canDirect ? t('updateInstall') : t('updateNow'),
          ),
          h('button', { type: 'button', className: 'dsl-btn', onClick: () => setUpdateDismissed(true) }, t('updateLater')),
          h(
            'div',
            { className: 'dsl-updateHint' },
            detail.map((line, index) => h('div', { key: `d${index}` }, line)),
          ),
        )
      })()

      // The list and the detail are two views of one page state. The detail reads
      // its entry out of the snapshot by id, so a save re-renders the same page
      // instead of reordering a list underneath the reader.
      const detailEntry = viewId === null ? null : (snapshot.entries.find((entry) => entry.id === viewId) ?? null)

      // The entry can disappear while its page is open: deleted in another window,
      // superseded and archived elsewhere, or removed by a tool call. Say so
      // instead of silently landing back on the list as if the click failed.
      if (viewId !== null && detailEntry === null) {
        return h(
          'div',
          { className: 'dsl-page' },
          h(
            'div',
            { className: 'dsl-detailBar' },
            h('button', { type: 'button', className: 'dsl-btn', onClick: () => setViewId(null) }, `← ${t('back')}`),
          ),
          h('div', { className: 'dsl-empty' }, t('entryGone')),
        )
      }

      if (detailEntry !== null) {
        // Provenance line: the directory it came from and when it was touched.
        // `wireEntry` already sends these, but the panel never showed them, so a
        // machine-scoped entry read as if it had no context at all.
        const stamp = (ms) => {
          if (typeof ms !== 'number' || ms <= 0) return ''
          try {
            return new Date(ms).toLocaleString([], {
              year: 'numeric',
              month: '2-digit',
              day: '2-digit',
              hour: '2-digit',
              minute: '2-digit',
            })
          } catch {
            return ''
          }
        }
        const created = stamp(detailEntry.createdAt)
        const updated = stamp(detailEntry.updatedAt)
        const metaBits = []
        if (detailEntry.cwd != null) metaBits.push(detailEntry.cwd)
        if (created.length > 0) metaBits.push(`${t('created')} ${created}`)
        if (updated.length > 0 && updated !== created) metaBits.push(`${t('updated')} ${updated}`)

        return h(
          'div',
          { className: 'dsl-page' },
          h(
            'div',
            { className: 'dsl-detailBar' },
            h('button', { type: 'button', className: 'dsl-btn', onClick: () => setViewId(null) }, `← ${t('back')}`),
            h('span', { className: 'dsl-detailCrumbs' }, t('nav')),
          ),
          // The update strip stays visible here too: an available version should not
          // require leaving the entry you are reading to notice it.
          updateStrip,
          h(
            'div',
            { className: 'dsl-detailHead' },
            // The title lives here as an editable heading, not as a separate static
            // title plus a duplicate input.
            h(Field, {
              key: 'title',
              heading: true,
              label: t('fields.title'),
              value: detailEntry.title,
              onCommit: (value) => update(detailEntry.id, { title: value }),
            }),
            h('div', { className: 'dsl-meta' }, renderBadges(detailEntry)),
            detailEntry.tags.length > 0 ? h('div', { className: 'dsl-tags' }, detailEntry.tags.join(' · ')) : null,
            metaBits.length > 0 ? h('div', { className: 'dsl-metaInfo' }, metaBits.join(' · ')) : null,
          ),
          renderDetail(detailEntry),
          notice === null ? null : h('div', { className: 'dsl-foot' + (notice.failed ? ' dsl-footErr' : '') }, notice.text),
        )
      }

      const cards = (entries) => entries.map((entry) => renderRow(entry))
      let list
      if (snapshot.phase === 'loading') list = h('div', { className: 'dsl-empty' }, t('loading'))
      else if (snapshot.phase === 'failed') {
        list = h('div', { className: 'dsl-empty' }, `${t('loadFailed')}: ${snapshot.error}`)
      } else if (snapshot.entries.length === 0) list = h('div', { className: 'dsl-empty' }, t('empty'))
      else if (filtered.length === 0) list = h('div', { className: 'dsl-empty' }, t('noMatch'))
      else if (!browsing) list = cards(rest)
      else if (pending.length === 0) list = cards(rest)
      else if (rest.length === 0) list = cards(pending)
      else {
        // Drafts on top, everything else below. The reviewer's queue must not move
        // just because the reader changed the sort order underneath it.
        list = [
          h('div', { key: 'secPending', className: 'dsl-sectionHead dsl-sectionHeadHot' }, `${t('pendingTitle')} ${pending.length}`),
          ...cards(pending),
          h('div', { key: 'secRest', className: 'dsl-sectionHead' }, t('othersTitle')),
          ...cards(rest),
        ]
      }

      return h(
        'div',
        { className: 'dsl-page' },
        h('p', { className: 'dsl-intro' }, t('intro')),
        updateStrip,
        h(
          'div',
          { className: 'dsl-bar' },
          h('input', {
            className: 'dsl-input',
            type: 'search',
            value: query,
            placeholder: t('search'),
            'aria-label': t('search'),
            onChange: (event) => setQuery(event.target.value),
          }),
          h(
            'select',
            {
              className: 'dsl-select',
              value: kindFilter,
              'aria-label': t('kind'),
              onChange: (event) => setKindFilter(event.target.value),
            },
            h('option', { value: 'all' }, `${t('kind')}: ${t('all')}`),
            KINDS.map((kind) => h('option', { key: kind, value: kind }, t(`kindLabel.${kind}`))),
          ),
          h(
            'select',
            {
              className: 'dsl-select',
              value: statusFilter,
              'aria-label': t('status'),
              onChange: (event) => setStatusFilter(event.target.value),
            },
            h('option', { value: 'all' }, `${t('status')}: ${t('all')}`),
            STATUSES.map((status) => h('option', { key: status, value: status }, t(`statusLabel.${status}`))),
          ),
          h(
            'select',
            {
              className: 'dsl-select',
              value: sortBy,
              'aria-label': t('sortBy'),
              onChange: (event) => setSortBy(event.target.value),
            },
            h('option', { value: 'updated' }, t('sortUpdated')),
            h('option', { value: 'hits' }, t('sortHits')),
            h('option', { value: 'pushed' }, t('sortPushed')),
            h('option', { value: 'recent' }, t('sortRecent')),
          ),
        ),
        tiles.length > 0
          ? h(
              'div',
              { className: 'dsl-stats' },
              tiles.map((tile) =>
                h(
                  'div',
                  { key: tile.key, className: 'dsl-stat' + (tile.hot === true ? ' dsl-statHot' : '') },
                  h('span', { className: 'dsl-statValue' }, String(tile.value)),
                  h('span', { className: 'dsl-statLabel' }, tile.label),
                ),
              ),
            )
          : null,
        h('div', { className: 'dsl-list' }, list),
        notice === null
          ? null
          : h('div', { className: 'dsl-foot' + (notice.failed ? ' dsl-footErr' : '') }, notice.text),
        // The only way to see the answer to a check that found nothing, and the way
        // back after "later" dismissed an update banner.
        h(
          'div',
          { className: 'dsl-foot' },
          snapshot.storePath.length > 0 ? h('span', null, `${t('store')}: ${snapshot.storePath}`) : null,
          h('span', { className: 'dsl-footSpacer' }),
          // A switched-off check says so, instead of offering a button that can only
          // answer "disabled" or vanishing as though the control were broken.
          updateState.phase === 'disabled'
            ? h('span', null, t('updateDisabledHint'))
            : h(
                'button',
                {
                  type: 'button',
                  className: 'dsl-linkBtn',
                  disabled: !canStartCheck(updateState.phase),
                  onClick: () => void checkUpdate(true, true),
                },
                // Progress and failure are named only when the user is watching. A
                // background check must not make the footer flicker on every visit,
                // and a background failure must not read as "nothing to update".
                updateState.phase === 'checking' && updateState.reveal === true
                  ? t('updateChecking')
                  : updateState.phase === 'failed'
                    ? t('updateCheckRetry')
                    : t('updateCheckNow'),
              ),
        ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        // Nested groups are flattened here: the locale dictionary is a flat
        // string map, so a nested object would resolve to the key name instead.
        ctx.effect(
          () => ctx.locale.register(NS, { zh: flattenDict(zh), en: flattenDict(en) }),
          'solution-ledger: dictionaries',
        )
        const t = ctx.locale.bind(NS)

        // `main` carries no translator, so the bound `t` is closed over once and
        // the wrapper identity stays stable across renders.
        function MainPanel(props) {
          return h(LedgerPage, { ...props, t, openPlugins })
        }

        /**
         * Open this bundle's page on the official Plugins panel.
         *
         * `ui-plugin-manager` publishes `pluginNavigation` through Cordis
         * reflect, and that opens the package's own detail page — the one place
         * with a Versions section, an Update confirmation, progress and a
         * rollback. Reimplementing the install here would mean replacing a
         * package this very plugin runs from, so the button only navigates.
         * @returns true when a navigation was issued.
         */
        function openPlugins() {
          try {
            const navigation = ctx.reflect?.get?.('pluginNavigation')
            if (navigation !== undefined && typeof navigation.openBundle === 'function') {
              navigation.openBundle(PACKAGE_NAME)
              return true
            }
          } catch (error) {
            console.log('solution-ledger: pluginNavigation unavailable:', String(error))
          }
          try {
            const layout = (typeof ctx.get === 'function' ? ctx.get('layout') : undefined) ?? ctx.layout
            if (layout !== undefined && typeof layout.selectPanel === 'function') {
              layout.selectPanel('plugins')
              return true
            }
          } catch (error) {
            console.log('solution-ledger: cannot open the Plugins panel:', String(error))
          }
          return false
        }

        const styleTag = document.createElement('style')
        styleTag.setAttribute('data-plugin-css', 'dsh-solution-ledger/page')
        styleTag.textContent = CSS
        document.head.appendChild(styleTag)
        ctx.effect(() => () => styleTag.remove(), 'solution-ledger: page styles')

        // The panel id doubles as the `main` key: the sidebar owns the button
        // and switches the main column to the panel registered under that id.
        //
        // `inject` returns the disposer that removes the registration, so it has
        // to reach the Context. Dropping it left the sidebar icon and the panel
        // behind after the bundle was switched off, which is how this was found.
        ctx.effect(
          () =>
            ctx.slots.inject('sidebar.panellist', () =>
              ctx.slots.register(
                {
                  name: 'sidebar.panellist',
                  id: PANEL_ID,
                  order: 30,
                  label: () => t('nav'),
                  locale: NS,
                },
                PanelIcon,
              ),
            ),
          'solution-ledger: sidebar entry',
        )

        ctx.effect(
          () => ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID }, MainPanel)),
          'solution-ledger: main panel',
        )
      },
    }
  },
})
