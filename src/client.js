/**
 * Browser half of `@natgurlain/dsh-token-usage`: a **Usage** page in Settings.
 *
 * Period chips (today, 7, 30 and 90 days, all time), headline tiles, a
 * stacked daily bar chart (cache read, uncached input, output) with a hover
 * tooltip, and a breakdown table by model, workspace or session. The data
 * comes from `POST api/token-usage.report` (snapshot.ts) on dsh's
 * authenticated `/api` channel, like every other call of this page.
 *
 * Hand-written for dsh's module loader (no build step), like
 * dsh-browser-agent's client: `npm run build` copies it to lib/client.js.
 */
window.__ModuleLoader__.load({
  id: '@natgurlain/dsh-token-usage',
  factory: (require) => {
    const module = { exports: {} }
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState } = React

    const API_ROUTE = 'api/token-usage.report'
    const NS = 'token-usage'
    const SECTION_ID = 'token-usage'
    const STYLE_ID = '@natgurlain/dsh-token-usage/UsageSection'
    const REFRESH_MS = 60_000
    /** While the host is still reading changed logs. */
    const UPDATING_MS = 1_500
    const inject = ['slots', 'locale']

    const dictionaries = {
      en: {
        nav: 'Usage',
        title: 'Token usage',
        subtitle: 'Every DSH session, counted from its logs',
        updated: 'Updated {0}',
        refresh: 'Refresh',
        'period.today': 'Today',
        'period.week': '7 days',
        'period.month': '30 days',
        'period.90': '90 days',
        'period.all': 'All time',
        'tile.total': 'Total tokens',
        'tile.totalSub': '{0} calls · {1} sessions',
        'tile.input': 'Input',
        'tile.inputSub': 'cache write {0}',
        'tile.cache': 'Cache read',
        'tile.cacheSub': '{0} of prompt',
        'tile.output': 'Output',
        'tile.outputSub': 'reasoning {0}',
        'tile.share': '{0} of total',
        'tile.cost': 'Est. cost',
        'tile.costSub': 'from configured prices',
        'tile.costPartial': '{0} calls unpriced',
        'tile.costOpenRouter': '≈ OpenRouter prices',
        'price.openRouter': 'Priced at OpenRouter list prices (fetched {0}): {1}. These are what the same models would cost on OpenRouter, not a bill.',
        'price.via': 'OpenRouter price of {0}',
        'chart.title': 'Tokens per day',
        'chart.empty': 'No model calls in this period.',
        'series.cache': 'Cache read',
        'series.input': 'Input',
        'series.output': 'Output',
        'tip.total': 'Total',
        'tip.calls': 'Calls',
        'tip.none': 'No model calls',
        'tab.models': 'Models',
        'tab.workspaces': 'Workspaces',
        'tab.sessions': 'Sessions',
        'col.name': 'Name',
        'col.share': 'Share',
        'col.total': 'Total',
        'col.input': 'Input',
        'col.cache': 'Cache read',
        'col.output': 'Output',
        'col.calls': 'Calls',
        'col.cost': 'Cost',
        noFolder: '(no folder)',
        loading: 'Reading session logs…',
        failed: 'Usage could not be read. {0}',
        unavailable: 'The token-usage plugin is not running on this host. Restart DSH after installing it.',
        overview: 'Today {0} · 7 days {1} · 30 days {2} · all time {3}',
        footnote: 'Replies, failed or retried calls, compaction and dsh-dreaming\'s dreams (when it is installed), as each provider reported them. Title generation is not logged by DSH. /usage shows the same numbers in a conversation.',
        'limits.title': 'Spending limits',
        'limits.daily': 'Today',
        'limits.monthly': 'This month',
        'limits.note': 'At the costs above, from the limits in the plugin\'s settings. Each threshold is reported once per day or month. Nothing is blocked.',
        'alert.line': '{0}: {1} passed {2}% of the {3} limit ({4}).',
        'notice.title': 'Spending alert',
        'notice.titleSubagent': 'Spending alert from a subagent',
        'notice.text': '{0}',
      },
      zh: {
        nav: '用量',
        title: 'Token 用量',
        subtitle: '统计所有 DSH 会话日志',
        updated: '更新于 {0}',
        refresh: '刷新',
        'period.today': '今天',
        'period.week': '7 天',
        'period.month': '30 天',
        'period.90': '90 天',
        'period.all': '全部',
        'tile.total': 'Token 总量',
        'tile.totalSub': '{0} 次调用 · {1} 个会话',
        'tile.input': '输入',
        'tile.inputSub': '缓存写入 {0}',
        'tile.cache': '缓存读取',
        'tile.cacheSub': '占提示 Token 的 {0}',
        'tile.output': '输出',
        'tile.outputSub': '推理 {0}',
        'tile.share': '占全部 Token 的 {0}',
        'tile.cost': '估算费用',
        'tile.costSub': '按配置的价格计算',
        'tile.costPartial': '{0} 次调用无价格',
        'tile.costOpenRouter': '≈ OpenRouter 价格',
        'price.openRouter': '按 OpenRouter 标价估算（获取于 {0}）：{1}。这是相同模型在 OpenRouter 上的费用，并非实际账单。',
        'price.via': '{0} 在 OpenRouter 的价格',
        'chart.title': '每日 Token',
        'chart.empty': '这段时间没有模型调用。',
        'series.cache': '缓存读取',
        'series.input': '输入',
        'series.output': '输出',
        'tip.total': '合计',
        'tip.calls': '调用',
        'tip.none': '没有模型调用',
        'tab.models': '模型',
        'tab.workspaces': '工作区',
        'tab.sessions': '会话',
        'col.name': '名称',
        'col.share': '占比',
        'col.total': '合计',
        'col.input': '输入',
        'col.cache': '缓存读取',
        'col.output': '输出',
        'col.calls': '调用',
        'col.cost': '费用',
        noFolder: '（无文件夹）',
        loading: '正在读取会话日志…',
        failed: '无法读取用量。{0}',
        unavailable: '此主机上没有运行 token-usage 插件。安装后请重启 DSH。',
        overview: '今天 {0} · 7 天 {1} · 30 天 {2} · 全部 {3}',
        footnote: '包括回复、失败或重试的调用、压缩以及 dsh-dreaming 的“做梦”（如已安装），数值为各服务商报告的用量。DSH 不记录标题生成的用量。在对话中输入 /usage 可查看相同数据。',
        'limits.title': '花费限额',
        'limits.daily': '今天',
        'limits.monthly': '本月',
        'limits.note': '按上面的费用计算，限额在插件设置中配置。每个阈值每天或每月只提醒一次。不会阻止任何请求。',
        'alert.line': '{0}：{1}，超过 {3} 限额的 {2}%（{4}）。',
        'notice.title': '花费提醒',
        'notice.titleSubagent': '子代理的花费提醒',
        'notice.text': '{5}花费约 {1}，已达到 {3} 限额的 {2}%。',
      },
    }

    const PERIODS = [
      { id: 'today', key: 'period.today' },
      { id: 'week', key: 'period.week' },
      { id: 'month', key: 'period.month' },
      { id: '90', key: 'period.90' },
      { id: 'all', key: 'period.all' },
    ]
    // Stacked bottom to top; colours follow the entity (validated light/dark set).
    const SERIES = [
      { id: 'cache', key: 'series.cache', value: (d) => d.cacheRead },
      { id: 'input', key: 'series.input', value: (d) => d.input + d.cacheWrite },
      { id: 'output', key: 'series.output', value: (d) => d.output },
    ]
    const TABS = [
      { id: 'models', key: 'tab.models', rows: (s) => s.models },
      { id: 'workspaces', key: 'tab.workspaces', rows: (s) => s.workspaces },
      { id: 'sessions', key: 'tab.sessions', rows: (s) => s.sessionRows },
    ]

    function fill(template, ...values) {
      return values.reduce((text, value, i) => text.replace(`{${i}}`, String(value)), template)
    }

    /** A slot may render without a translator: fall back to English. */
    function translator(t) {
      return typeof t === 'function' ? t : (key) => dictionaries.en[key] ?? key
    }

    function compact(n) {
      if (!Number.isFinite(n)) return '–'
      if (n < 1000) return String(Math.round(n))
      const units = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'k']]
      for (const [size, unit] of units) {
        if (n >= size) {
          const v = n / size
          return `${v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)}${unit}`
        }
      }
      return String(n)
    }

    function exact(n) {
      return Math.round(n).toLocaleString()
    }

    function usd(n) {
      if (n === undefined) return '–'
      return n >= 100 ? `$${n.toFixed(0)}` : n >= 1 ? `$${n.toFixed(2)}` : `$${n.toFixed(3)}`
    }

    function percent(part, whole) {
      return whole > 0 ? `${Math.round(part / whole * 100)}%` : '–'
    }

    function shortDay(day) {
      const date = new Date(`${day}T12:00:00Z`)
      return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })
    }

    function longDay(day) {
      const date = new Date(`${day}T12:00:00Z`)
      return date.toLocaleDateString(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' })
    }

    /** A round axis maximum: 1, 2 or 5 times a power of ten. */
    function niceMax(value) {
      if (value <= 0) return 1
      const power = 10 ** Math.floor(Math.log10(value))
      for (const step of [1, 2, 5, 10]) if (step * power >= value) return step * power
      return 10 * power
    }

    async function requestReport(period) {
      const transport = window.__DSH_TRANSPORT__
      const send = typeof transport?.fetch === 'function' ? transport.fetch : (input, init) => fetch(input, init)
      const response = await send(API_ROUTE, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ period }),
        signal: AbortSignal.timeout(120_000),
      })
      let body = null
      try { body = await response.json() } catch { /* not JSON: a routing or auth page */ }
      if (response.status === 404) return { unavailable: true }
      if (body === null || body.ok !== true) throw new Error(body?.message ?? body?.error ?? `HTTP ${response.status}`)
      return { snapshot: body }
    }

    function installStyle() {
      if (typeof document === 'undefined') return () => {}
      if (document.querySelector(`style[data-plugin-css=${JSON.stringify(STYLE_ID)}]`) !== null) return () => {}
      const style = document.createElement('style')
      style.dataset.plugin = '@natgurlain/dsh-token-usage'
      style.dataset.pluginCss = STYLE_ID
      style.textContent = [
        '.dshTU{container-type:inline-size;--tu-cache:#f47230;--tu-input:#257de0;--tu-output:#00b894;--tu-share:#257de0;display:flex;flex-direction:column;gap:16px;padding:8px 0 24px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px}',
        'body[data-ds-dark-theme] .dshTU{--tu-cache:#e76624;--tu-input:#338ced;--tu-output:#00a888;--tu-share:#338ced}',
        '.dshTUHead{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap}',
        '.dshTUTitle{margin:0;font-size:16px;font-weight:600;line-height:24px}',
        '.dshTUSub{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}',
        '.dshTUControls{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
        '.dshTUChips{display:inline-flex;padding:2px;gap:2px;border-radius:10px;background:var(--dsw-alias-bg-module-platform)}',
        '.dshTUChip{height:28px;padding:0 10px;border:none;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer}',
        '.dshTUChip:hover{color:var(--dsw-alias-label-primary)}',
        '.dshTUChip[aria-pressed=true]{background:var(--dsw-alias-bg-base,Canvas);color:var(--dsw-alias-label-primary);box-shadow:0 1px 2px rgba(0,0,0,.12)}',
        '.dshTUButton{height:32px;padding:0 12px;border:none;border-radius:16px;background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer}',
        '.dshTUButton:hover{background:var(--dsw-alias-interactive-bg-hover)}',
        '.dshTUButton:disabled{cursor:default;opacity:.6}',
        '.dshTUTiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(92px,1fr));gap:8px}',
        '.dshTUTile{padding:10px 12px}',
        '@container (max-width:680px){.dshTUTiles{grid-template-columns:repeat(6,1fr)}.dshTUTiles>*{grid-column:span 3}.dshTUTiles[data-count="5"]>:nth-child(-n+3){grid-column:span 2}}',
        '@container (max-width:400px){.dshTUTiles>*,.dshTUTiles[data-count="5"]>:nth-child(-n+3){grid-column:span 3}.dshTUTiles>:first-child{grid-column:1/-1}}',
        '.dshTUCard{padding:12px 16px;border:.5px solid var(--dsw-alias-settings-card-stroke,var(--dsw-alias-border-l2));border-radius:var(--dsw-radius-xl,14px);background:var(--dsw-alias-settings-card-fill,transparent);min-width:0}',
        '.dshTUTileLabel{display:flex;white-space:nowrap;overflow:hidden;align-items:center;gap:6px;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}',
        '.dshTUSwatch{flex:none;width:8px;height:8px;border-radius:2px}',
        '.dshTUTileValue{margin-top:2px;font-size:20px;white-space:nowrap;font-weight:600;line-height:30px;font-variant-numeric:tabular-nums}',
        '.dshTUTileSub{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:16px;overflow-wrap:anywhere}',
        '.dshTUCardHead{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:12px}',
        '.dshTUCardTitle{margin:0;font-size:14px;font-weight:600;line-height:22px}',
        '.dshTULegend{display:flex;gap:14px;flex-wrap:wrap;color:var(--dsw-alias-label-secondary);font-size:12px}',
        '.dshTULegendItem{display:inline-flex;align-items:center;gap:6px}',
        '.dshTUPlot{--tu-axis:44px;position:relative;display:grid;grid-template-columns:36px 1fr;gap:0 8px}',
        '.dshTUAxis{position:relative;height:180px;width:36px;color:var(--dsw-alias-label-tertiary);font-size:11px;font-variant-numeric:tabular-nums;text-align:right}',
        '.dshTUAxis span{position:absolute;right:0;transform:translateY(50%)}',
        '.dshTUBars{position:relative;display:flex;align-items:flex-end;gap:2px;height:180px;border-bottom:1px solid var(--dsw-alias-border-l2)}',
        '.dshTUGrid{position:absolute;left:0;right:0;border-top:1px dashed var(--dsw-alias-border-l1,var(--dsw-alias-border-l2));pointer-events:none}',
        '.dshTUBar{position:relative;flex:1 1 0;min-width:0;height:100%;display:flex;flex-direction:column-reverse;align-items:center;justify-content:flex-start;cursor:default}',
        '.dshTUBar:hover,.dshTUBar[data-active=true]{background:var(--dsw-alias-interactive-bg-hover);border-radius:4px 4px 0 0}',
        '.dshTUBar[data-empty=true]:hover,.dshTUBar[data-empty=true][data-active=true]{background:none;box-shadow:inset 0 -2px 0 var(--dsw-alias-label-tertiary)}',
        '.dshTUStack{display:flex;flex-direction:column-reverse;gap:2px;width:100%;max-width:40px}',
        '.dshTUBar[data-out=true] .dshTUStack{opacity:.35}',
        '.dshTUSeg{width:100%;min-height:0}',
        '.dshTUSeg:last-child{border-radius:4px 4px 0 0}',
        '.dshTUX{grid-column:2;display:flex;justify-content:space-between;margin-top:4px;color:var(--dsw-alias-label-tertiary);font-size:11px}',
        '.dshTUTip{position:absolute;z-index:3;top:0;min-width:150px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-base,Canvas);box-shadow:0 6px 20px rgba(0,0,0,.16);font-size:12px;line-height:18px;pointer-events:none}',
        '.dshTUTipHead{margin-bottom:4px;font-weight:600}',
        '.dshTUTipRow{display:flex;align-items:center;justify-content:space-between;gap:12px;font-variant-numeric:tabular-nums}',
        '.dshTUTipRow span:first-child{display:inline-flex;align-items:center;gap:6px;color:var(--dsw-alias-label-secondary)}',
        '.dshTUTabs{display:inline-flex;gap:4px}',
        '.dshTUTab{height:28px;padding:0 10px;border:none;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer}',
        '.dshTUTab[aria-selected=true]{background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-primary)}',
        '.dshTUTableWrap{overflow-x:auto}',
        '.dshTUTable{width:100%;border-collapse:collapse;font-size:12px;line-height:18px;font-variant-numeric:tabular-nums}',
        '.dshTUTable th{padding:6px 8px;border-bottom:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-tertiary);font-weight:400;text-align:right;white-space:nowrap}',
        '.dshTUTable td{padding:6px 8px;border-bottom:1px solid var(--dsw-alias-border-l1,var(--dsw-alias-border-l2));text-align:right;white-space:nowrap}',
        '.dshTUTable th:first-child,.dshTUTable td:first-child{text-align:left;white-space:normal;min-width:150px;max-width:320px;overflow-wrap:break-word}',
        '@container (max-width:640px){.dshTUTable .dshTUWide{display:none}.dshTUShare{min-width:72px}.dshTUTable th,.dshTUTable td{padding:6px 6px}}',
        '.dshTUTable tr:hover td{background:var(--dsw-alias-interactive-bg-hover)}',
        '.dshTUShare{display:flex;align-items:center;gap:6px;min-width:96px}',
        '.dshTUShareTrack{flex:1;height:6px;border-radius:3px;background:var(--dsw-alias-bg-module-platform);overflow:hidden}',
        '.dshTUShareFill{height:100%;border-radius:3px;background:var(--tu-share)}',
        '.dshTUShareText{width:34px;color:var(--dsw-alias-label-tertiary);text-align:right}',
        '.dshTUNote{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}',
        '.dshTUEmpty{padding:24px 0;color:var(--dsw-alias-label-tertiary);text-align:center}',
        '.dshTUError{color:var(--dsw-alias-state-error-primary)}',
        '.dshTUBusy{opacity:.6;transition:opacity .15s}',
        '.dshTULimits{display:flex;flex-direction:column;gap:8px}',
        '.dshTULimit{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(60px,2fr) auto;align-items:center;gap:10px;font-size:12px;font-variant-numeric:tabular-nums}',
        '.dshTULimitLabel{overflow-wrap:anywhere;color:var(--dsw-alias-label-secondary)}',
        '.dshTULimitText{white-space:nowrap;text-align:right}',
        '.dshTULimit[data-level=near] .dshTULimitFill{background:#d97706}',
        '.dshTULimit[data-level=over] .dshTULimitFill{background:var(--dsw-alias-state-error-primary,#dc2626)}',
        '.dshTUAlerts{margin:10px 0 0;padding:0 0 0 18px;color:var(--dsw-alias-label-primary);font-size:12px;line-height:18px}',
        '.dshNoticeTU{display:grid;grid-template-columns:8px minmax(0,1fr);gap:8px;padding:2px 0;color:var(--dsw-alias-label-secondary);font-size:var(--dsh-content-font-size-secondary,13px);line-height:20px;overflow-wrap:anywhere}',
        '.dshNoticeTU strong{color:var(--dsw-alias-label-primary);font-weight:600}',
        '.dshNoticeTUDot{width:8px;height:8px;margin-top:6px;border-radius:50%;background:#d97706}',
        '.dshNoticeTU[data-over=true] .dshNoticeTUDot{background:var(--dsw-alias-state-error-primary,#dc2626)}',
      ].join('\n')
      document.head.appendChild(style)
      return () => { style.remove() }
    }

    function Tile({ label, value, sub, swatch, title }) {
      return h('div', { className: 'dshTUCard dshTUTile', title },
        h('div', { className: 'dshTUTileLabel', title: label },
          swatch === undefined ? null : h('span', { className: 'dshTUSwatch', style: { background: swatch }, 'aria-hidden': true }),
          label),
        h('div', { className: 'dshTUTileValue' }, value),
        sub === undefined ? null : h('div', { className: 'dshTUTileSub', title: sub }, sub),
      )
    }

    function Chart({ snapshot, tr }) {
      const [hover, setHover] = useState({ index: -1, left: 0, width: 0, plot: 0 })
      const active = hover.index
      const setActive = (index, element) => {
        if (index < 0 || element === undefined) { setHover({ index: -1, left: 0, width: 0, plot: 0 }); return }
        setHover({ index, left: element.offsetLeft, width: element.offsetWidth, plot: element.parentElement?.clientWidth ?? 0 })
      }
      const days = snapshot.days
      const max = useMemo(() => niceMax(Math.max(0, ...days.map((d) => SERIES.reduce((sum, s) => sum + s.value(d), 0)))), [days])
      const hasData = days.some((d) => d.total > 0)
      const legend = h('div', { className: 'dshTULegend' }, SERIES.slice().reverse().map((s) =>
        h('span', { key: s.id, className: 'dshTULegendItem' },
          h('span', { className: 'dshTUSwatch', style: { background: `var(--tu-${s.id})` }, 'aria-hidden': true }),
          tr(s.key))))
      const head = h('div', { className: 'dshTUCardHead' }, h('h3', { className: 'dshTUCardTitle' }, tr('chart.title')), legend)
      if (!hasData) return h('div', { className: 'dshTUCard' }, head, h('div', { className: 'dshTUEmpty' }, tr('chart.empty')))

      const point = active >= 0 ? days[active] : undefined
      // Beside the hovered bar, on whichever side has room; the plot starts after the axis column.
      const TIP = 170
      const right = hover.left + hover.width + 8
      const tipLeft = right + TIP <= hover.plot ? right : Math.max(0, hover.left - TIP - 8)
      const ticks = [0, 0.5, 1]
      return h('div', { className: 'dshTUCard' },
        head,
        h('div', { className: 'dshTUPlot' },
          h('div', { className: 'dshTUAxis', 'aria-hidden': true }, ticks.map((f) => h('span', { key: f, style: { bottom: `${f * 100}%` } }, compact(max * f)))),
          h('div', {
            className: 'dshTUBars',
            role: 'img',
            'aria-label': `${tr('chart.title')}: ${days.map((d) => `${d.day} ${compact(d.total)}`).join(', ')}`,
            onMouseLeave: () => { setActive(-1) },
            onBlur: () => { setActive(-1) },
          },
          [0.5, 1].map((f) => h('div', { key: f, className: 'dshTUGrid', style: { bottom: `${f * 100}%` } })),
          days.map((d, i) => h('div', {
            key: d.day,
            className: 'dshTUBar',
            'data-active': i === active ? 'true' : undefined,
            'data-out': d.inPeriod === false ? 'true' : undefined,
            'data-empty': d.total === 0 ? 'true' : undefined,
            onMouseEnter: (event) => { setActive(i, event.currentTarget) },
            onFocus: (event) => { setActive(i, event.currentTarget) },
            tabIndex: 0,
            'aria-label': `${longDay(d.day)}: ${exact(d.total)}`,
          }, h('div', { className: 'dshTUStack' }, SERIES.filter((s) => s.value(d) > 0).map((s) =>
            h('div', { key: s.id, className: 'dshTUSeg', style: { height: `${s.value(d) / max * 180}px`, background: `var(--tu-${s.id})` } })))))),
          point === undefined ? null : h('div', { className: 'dshTUTip', style: { left: `calc(${tipLeft}px + var(--tu-axis, 44px))` }, role: 'status' },
            h('div', { className: 'dshTUTipHead' }, longDay(point.day)),
            point.total === 0 ? h('div', { className: 'dshTUTipRow' }, h('span', null, tr('tip.none'))) : null,
            point.total === 0 ? null : SERIES.slice().reverse().map((s) => h('div', { key: s.id, className: 'dshTUTipRow' },
              h('span', null, h('span', { className: 'dshTUSwatch', style: { background: `var(--tu-${s.id})` } }), tr(s.key)),
              h('span', null, exact(s.value(point))))),
            point.total === 0 ? null : h('div', { className: 'dshTUTipRow' }, h('span', null, tr('tip.total')), h('strong', null, exact(point.total))),
            point.total === 0 ? null : h('div', { className: 'dshTUTipRow' }, h('span', null, tr('tip.calls')), h('span', null, exact(point.calls))),
            point.total > 0 && snapshot.priced && point.cost !== undefined ? h('div', { className: 'dshTUTipRow' }, h('span', null, tr('col.cost')), h('span', null, usd(point.cost))) : null,
          ),
          h('div', { className: 'dshTUX', 'aria-hidden': true },
            h('span', null, shortDay(days[0].day)),
            days.length > 2 ? h('span', null, shortDay(days[Math.floor((days.length - 1) / 2)].day)) : null,
            h('span', null, shortDay(days[days.length - 1].day))),
        ),
      )
    }

    const WIDE = new Set(['col.input', 'col.cache', 'col.output'])
    // Lets long model ids wrap after a slash rather than mid-word.
    const breakable = (text) => String(text).replace(/\//g, '/\u200b')

    function Breakdown({ snapshot, tr }) {
      const [tab, setTab] = useState('models')
      const current = TABS.find((x) => x.id === tab) ?? TABS[0]
      const rows = current.rows(snapshot)
      const whole = snapshot.totals.total
      const columns = ['col.name', 'col.share', 'col.total', 'col.input', 'col.cache', 'col.output', 'col.calls', ...(snapshot.priced ? ['col.cost'] : [])]
      return h('div', { className: 'dshTUCard' },
        h('div', { className: 'dshTUCardHead' },
          h('div', { className: 'dshTUTabs', role: 'tablist' }, TABS.map((x) => h('button', {
            key: x.id, type: 'button', role: 'tab', className: 'dshTUTab', 'aria-selected': x.id === tab ? 'true' : 'false', onClick: () => { setTab(x.id) },
          }, tr(x.key))))),
        rows.length === 0 ? h('div', { className: 'dshTUEmpty' }, tr('chart.empty')) : h('div', { className: 'dshTUTableWrap' },
          h('table', { className: 'dshTUTable' },
            h('thead', null, h('tr', null, columns.map((c) => h('th', { key: c, scope: 'col', className: WIDE.has(c) ? 'dshTUWide' : undefined }, tr(c))))),
            h('tbody', null, rows.map((row) => h('tr', { key: row.key },
              h('td', { title: `${row.key}\n${tr('col.input')} ${exact(row.input + row.cacheWrite)} · ${tr('col.cache')} ${exact(row.cacheRead)} · ${tr('col.output')} ${exact(row.output)}` }, row.key === '' ? tr('noFolder') : breakable(row.label)),
              h('td', null, h('div', { className: 'dshTUShare' },
                h('div', { className: 'dshTUShareTrack' }, h('div', { className: 'dshTUShareFill', style: { width: whole > 0 ? `${Math.max(1, row.total / whole * 100)}%` : '0%' } })),
                h('span', { className: 'dshTUShareText' }, percent(row.total, whole)))),
              h('td', { title: exact(row.total) }, compact(row.total)),
              h('td', { className: 'dshTUWide', title: exact(row.input + row.cacheWrite) }, compact(row.input + row.cacheWrite)),
              h('td', { className: 'dshTUWide', title: exact(row.cacheRead) }, compact(row.cacheRead)),
              h('td', { className: 'dshTUWide', title: exact(row.output) }, compact(row.output)),
              h('td', null, exact(row.calls)),
              snapshot.priced ? h('td', { title: tab === 'models' && snapshot.priceSources?.[row.key] !== undefined ? fill(tr('price.via'), snapshot.priceSources[row.key]) : undefined },
                row.cost === undefined ? '–' : `${tab === 'models' && snapshot.priceSources?.[row.key] !== undefined ? '≈' : ''}${usd(row.cost)}${row.unpriced > 0 ? '*' : ''}`) : null,
            ))))),
      )
    }

    const limitLabel = (tr, item) => `${tr(`limits.${item.period}`)}${item.target === undefined ? '' : ` · ${item.target}`}`

    function Limits({ limits, tr }) {
      if (limits === undefined || limits.limits.length === 0) return null
      return h('div', { className: 'dshTUCard' },
        h('div', { className: 'dshTUCardHead' }, h('h3', { className: 'dshTUCardTitle' }, tr('limits.title'))),
        h('div', { className: 'dshTULimits' }, limits.limits.map((item) => h('div', { key: item.id, className: 'dshTULimit', 'data-level': item.percent >= 100 ? 'over' : item.percent >= 80 ? 'near' : undefined },
          h('span', { className: 'dshTULimitLabel', title: item.target ?? undefined }, breakable(limitLabel(tr, item))),
          h('div', { className: 'dshTUShareTrack' }, h('div', { className: 'dshTUShareFill dshTULimitFill', style: { width: `${Math.min(100, Math.max(item.spent > 0 ? 1 : 0, item.percent))}%` } })),
          h('span', { className: 'dshTULimitText' }, `${usd(item.spent)} / ${usd(item.amount)} · ${Math.floor(item.percent)}%`)))),
        limits.alerts.length === 0 ? null : h('ul', { className: 'dshTUAlerts', role: 'status' }, limits.alerts.map((alert) => h('li', { key: alert.key },
          fill(tr('alert.line'), limitLabel(tr, alert), usd(alert.spent), alert.threshold, usd(alert.amount), new Date(alert.time).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }))))),
        h('p', { className: 'dshTUNote', style: { marginTop: '8px' } }, tr('limits.note')))
    }

    function UsageSection({ t }) {
      const tr = translator(t)
      const [period, setPeriod] = useState('month')
      const [state, setState] = useState({ snapshot: null, error: null, unavailable: false, busy: true })
      const generation = useRef(0)

      const load = useCallback(async (which) => {
        const mine = ++generation.current
        setState((s) => ({ ...s, busy: true }))
        try {
          const result = await requestReport(which)
          if (mine !== generation.current) return
          setState({ snapshot: result.snapshot ?? null, error: null, unavailable: result.unavailable === true, busy: false })
        } catch (error) {
          if (mine !== generation.current) return
          setState((s) => ({ ...s, error: error instanceof Error ? error.message : String(error), busy: false }))
        }
      }, [])

      useEffect(() => {
        void load(period)
        const timer = setInterval(() => { if (document.visibilityState === 'visible') void load(period) }, REFRESH_MS)
        return () => { clearInterval(timer) }
      }, [period, load])

      const { snapshot, error, unavailable, busy } = state

      useEffect(() => {
        if (busy || snapshot?.updating !== true) return undefined
        const timer = setTimeout(() => { void load(period) }, UPDATING_MS)
        return () => { clearTimeout(timer) }
      }, [busy, snapshot, period, load])

      const header = h('div', { className: 'dshTUHead' },
        h('div', null,
          h('h2', { className: 'dshTUTitle' }, tr('title')),
          h('p', { className: 'dshTUSub' }, snapshot === null
            ? tr('subtitle')
            : snapshot.updating === true ? `${tr('subtitle')} · ${tr('loading')}` : `${tr('subtitle')} · ${fill(tr('updated'), new Date(snapshot.generatedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }))}`)),
        h('div', { className: 'dshTUControls' },
          h('div', { className: 'dshTUChips', role: 'group' }, PERIODS.map((p) => h('button', {
            key: p.id, type: 'button', className: 'dshTUChip', 'aria-pressed': p.id === period ? 'true' : 'false', onClick: () => { setPeriod(p.id) },
          }, tr(p.key)))),
          h('button', { type: 'button', className: 'dshTUButton', disabled: busy, onClick: () => { void load(period) } }, tr('refresh'))),
      )

      let body
      if (unavailable) body = h('p', { className: 'dshTUNote' }, tr('unavailable'))
      else if (snapshot === null) body = h('p', { className: error === null ? 'dshTUNote' : 'dshTUNote dshTUError', role: 'status' }, error === null ? tr('loading') : fill(tr('failed'), error))
      else {
        const totals = snapshot.totals
        const prompt = totals.input + totals.cacheRead + totals.cacheWrite
        const o = snapshot.overview
        body = h('div', { className: busy ? 'dshTUBusy' : undefined, style: { display: 'flex', flexDirection: 'column', gap: '16px' } },
          error === null ? null : h('p', { className: 'dshTUNote dshTUError', role: 'status' }, fill(tr('failed'), error)),
          h('p', { className: 'dshTUNote' }, fill(tr('overview'), compact(o.today), compact(o.week), compact(o.month), compact(o.all))),
          h(Limits, { limits: snapshot.limits, tr }),
          h('div', { className: 'dshTUTiles', 'data-count': snapshot.priced ? '5' : '4' },
            h(Tile, { label: tr('tile.total'), value: compact(totals.total), title: exact(totals.total), sub: fill(tr('tile.totalSub'), exact(totals.calls), exact(snapshot.sessions)) }),
            h(Tile, { label: tr('tile.input'), swatch: 'var(--tu-input)', value: compact(totals.input), title: exact(totals.input), sub: totals.cacheWrite > 0 ? fill(tr('tile.inputSub'), compact(totals.cacheWrite)) : fill(tr('tile.share'), percent(totals.input, totals.total)) }),
            h(Tile, { label: tr('tile.cache'), swatch: 'var(--tu-cache)', value: compact(totals.cacheRead), title: exact(totals.cacheRead), sub: fill(tr('tile.cacheSub'), percent(totals.cacheRead, prompt)) }),
            h(Tile, { label: tr('tile.output'), swatch: 'var(--tu-output)', value: compact(totals.output), title: exact(totals.output), sub: totals.reasoning > 0 ? fill(tr('tile.outputSub'), compact(totals.reasoning)) : fill(tr('tile.share'), percent(totals.output, totals.total)) }),
            snapshot.priced ? h(Tile, { label: tr('tile.cost'), value: usd(totals.cost), sub: totals.unpriced > 0 ? fill(tr('tile.costPartial'), exact(totals.unpriced)) : Object.keys(snapshot.priceSources ?? {}).length > 0 ? tr('tile.costOpenRouter') : tr('tile.costSub') }) : null,
          ),
          h(Chart, { snapshot, tr }),
          h(Breakdown, { snapshot, tr }),
          Object.keys(snapshot.priceSources ?? {}).length === 0 ? null : h('p', { className: 'dshTUNote' }, fill(tr('price.openRouter'),
            snapshot.pricesAsOf === undefined ? '–' : new Date(snapshot.pricesAsOf).toLocaleDateString(),
            Object.entries(snapshot.priceSources).map(([route, id]) => `${snapshot.models.find((row) => row.key === route)?.label ?? route} → ${id}`).join(', '))),
          h('p', { className: 'dshTUNote' }, tr('footnote')),
        )
      }
      return h('section', { className: 'dshTU', 'aria-label': tr('title') }, header, body)
    }

    function UsageIcon({ size }) {
      const s = typeof size === 'number' ? size : 16
      return h('svg', { width: s, height: s, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('path', { d: 'M2.5 13.5h11', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
        h('rect', { x: 3, y: 8, width: 2.2, height: 4, rx: 0.8, fill: 'currentColor' }),
        h('rect', { x: 6.9, y: 4.5, width: 2.2, height: 7.5, rx: 0.8, fill: 'currentColor' }),
        h('rect', { x: 10.8, y: 6.5, width: 2.2, height: 5.5, rx: 0.8, fill: 'currentColor' }))
    }

    /** The spending notice in a chat, drawn from the host's `plugin:dsh-token-usage/alert` record (notices.ts). */
    const NOTICE_KIND = 'token-usage-alert'
    const ALERT_RECORD = 'plugin:dsh-token-usage/alert'
    const noticeDefinition = {
      kind: NOTICE_KIND,
      target: 'chat',
      match: {
        [ALERT_RECORD]: (event) => typeof event.data?.amount === 'number' && typeof event.data.spent === 'number' ? { id: String(event.seq), role: 'start' } : null,
      },
      start: (_context, match) => ({ seq: match.event.seq, record: match.event.data }),
      update: (context) => context.state,
      buildViewNode: (context) => context.state === undefined ? null : {
        key: context.key,
        kind: NOTICE_KIND,
        id: context.id,
        target: 'chat',
        anchorSeq: context.state.seq,
        location: context.start?.location ?? context.matches[0]?.location ?? { kind: 'unresolved' },
        visibility: 'visible',
        groupTree: 'turn',
        data: context.state.record,
      },
    }

    function Notice({ node, t }) {
      const tr = translator(t)
      const record = node.data
      const where = record.target === undefined ? '' : ` · ${record.target}`
      const text = fill(tr('notice.text'), typeof record.text === 'string' ? record.text : '', usd(record.spent), record.threshold, usd(record.amount), '', `${tr(`limits.${record.period === 'monthly' ? 'monthly' : 'daily'}`)}${where} `)
      return h('div', { className: 'dshNoticeTU', role: 'note', 'data-over': record.spent >= record.amount ? 'true' : undefined },
        h('span', { className: 'dshNoticeTUDot', 'aria-hidden': true }),
        h('div', null, h('strong', null, tr(record.subagent === true ? 'notice.titleSubagent' : 'notice.title')), ' ', text))
    }

    function apply(ctx) {
      ctx.effect(() => installStyle(), 'token-usage: page styles')
      ctx.effect(() => ctx.locale.register(NS, dictionaries), 'token-usage: dictionaries')
      const t = ctx.locale.bind(NS)
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: SECTION_ID,
        order: 60,
        label: () => t('nav'),
        locale: NS,
      }, UsageSection))
      ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
        name: 'settings.section.icon',
        id: SECTION_ID,
      }, UsageIcon))
      // Spending notices in chats, where this DSH has the conversation view; the page works without it.
      const mountNotices = (inner) => {
        inner.slots.inject('conversation.chat.node', () => inner.slots.register({ name: 'conversation.chat.node', key: NOTICE_KIND, locale: NS }, Notice))
        inner.uiConversation.events.register(noticeDefinition)
      }
      if (typeof ctx.inject === 'function') ctx.inject(['uiConversation'], (inner) => { try { mountNotices(inner) } catch { /* an older conversation view */ } })
      else if (ctx.uiConversation?.events?.register !== undefined) mountNotices(ctx)
    }

    module.exports.apply = apply
    module.exports.inject = inject
    return module.exports
  },
})
