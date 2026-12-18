/**
 * dsh-corner-sysmon — client half.
 *
 * Adds a compact CPU / memory readout at the right end of the conversation
 * status row (`conversation.composer.dock`, placed after the built-in context
 * meter with flex order). Clicking CPU opens a panel with CPU temperature and
 * per-core usage; clicking memory opens a panel with used, cache, free and
 * swap. Both panels are portaled to document.body because the sticky composer
 * is a containing block for fixed descendants.
 *
 * The host snapshot RPC runs through the authenticated Connection channel.
 * The polling interval (default 5 s, 1–60 s) is stored per browser and edited
 * on the plugin's own Settings → System monitor page.
 */
window.__ModuleLoader__.load({
  id: 'dsh-corner-sysmon',
  factory(require) {
    const React = require('react')
    const ReactDOM = require('react-dom')
    const h = React.createElement
    const { useCallback, useEffect, useLayoutEffect, useRef, useState } = React

    const NS = 'dsh-corner-sysmon'
    const RPC_NAMESPACE = 'dsh-corner-sysmon'
    const STORAGE_KEY = 'dsh-corner-sysmon:interval-ms:v1'
    const INTERVAL_EVENT = 'dsh-corner-sysmon:interval-change'
    const DEFAULT_INTERVAL_MS = 5000
    const MIN_INTERVAL_MS = 1000
    const MAX_INTERVAL_MS = 60000

    const zh = {
      'cpu.aria': 'CPU {percent}，点击查看功率、温度与每核占用',
      'mem.label': '内存',
      'mem.aria': '内存 {percent}，点击查看已用、缓存、空闲与交换',
      'panel.cpu': 'CPU',
      'panel.memory': '内存',
      'panel.cores': '{count} 个逻辑核心',
      'panel.temperature': '温度',
      'panel.temperatureUnavailable': '没有可用的温度传感器',
      'panel.power': '功率',
      'panel.powerUnavailable': '没有可用的功率传感器',
      'panel.powerNoPermission': '无权限读取功率传感器（Intel RAPL energy_uj）',
      'panel.powerError': '读取功率失败',
      'panel.powerSampling': '正在采样功率…',
      'panel.perCore': '每核占用',
      'panel.core': '核心 {index}',
      'panel.noData': '暂无数据',
      'panel.loading': '正在读取系统指标…',
      'panel.loadFailed': '读取系统指标失败',
      'dock.error': '数据刷新失败：{message}',
      'dock.stale': '数据刷新失败：{message}；当前显示的是上次结果',
      'panel.updated': '更新于 {time} · 每 {seconds} 秒刷新',
      'panel.error': '数据刷新失败：{message}',
      'panel.used': '已用',
      'panel.cache': '缓存',
      'panel.free': '空闲',
      'panel.available': '可用',
      'panel.swap': '交换空间',
      'panel.swapOff': '未启用',
      'panel.memoryLine': '{used} / 共 {total}',
      'settings.nav': '系统监控',
      'settings.title': '系统监控',
      'settings.intro': '底部状态栏里 CPU / 内存小组件的刷新间隔。修改后立即对已打开的页面生效。',
      'settings.cardTitle': '同步设置',
      'settings.intervalLabel': '同步间隔',
      'settings.seconds': '秒',
      'settings.hint': '范围 1–60 秒，默认 5 秒。数值越小越实时，但读取系统指标的频率也越高。',
      'settings.save': '保存',
      'settings.reset': '恢复默认（5 秒）',
      'settings.saved': '已保存，立即生效。',
      'settings.invalid': '请输入 1 到 60 之间的整数秒。',
      'settings.storageError': '无法保存：浏览器禁用了本地存储。',
      'settings.current': '当前生效：每 {seconds} 秒刷新',
    }

    const en = {
      'cpu.aria': 'CPU {percent}. Click for power, temperature and per-core usage',
      'mem.label': 'Memory',
      'mem.aria': 'Memory {percent}. Click for used, cache, free and swap',
      'panel.cpu': 'CPU',
      'panel.memory': 'Memory',
      'panel.cores': '{count} logical cores',
      'panel.temperature': 'Temperature',
      'panel.temperatureUnavailable': 'No temperature sensor available',
      'panel.power': 'Power',
      'panel.powerUnavailable': 'No power sensor available',
      'panel.powerNoPermission': 'No permission to read the power sensor (Intel RAPL energy_uj)',
      'panel.powerError': 'Could not read power',
      'panel.powerSampling': 'Sampling power…',
      'panel.perCore': 'Per-core usage',
      'panel.core': 'Core {index}',
      'panel.noData': 'No data yet',
      'panel.loading': 'Reading system metrics…',
      'panel.loadFailed': 'Could not read system metrics',
      'dock.error': 'Refresh failed: {message}',
      'dock.stale': 'Refresh failed: {message}; showing the last result',
      'panel.updated': 'Updated {time} · every {seconds} s',
      'panel.error': 'Refresh failed: {message}',
      'panel.used': 'Used',
      'panel.cache': 'Cache',
      'panel.free': 'Free',
      'panel.available': 'Available',
      'panel.swap': 'Swap',
      'panel.swapOff': 'Not configured',
      'panel.memoryLine': '{used} / {total} total',
      'settings.nav': 'System monitor',
      'settings.title': 'System monitor',
      'settings.intro': 'Refresh interval for the CPU and memory widget in the bottom status bar. Changes apply immediately to open pages.',
      'settings.cardTitle': 'Sync settings',
      'settings.intervalLabel': 'Refresh interval',
      'settings.seconds': 'seconds',
      'settings.hint': '1–60 seconds; 5 seconds by default. Smaller values feel more live and read system files more often.',
      'settings.save': 'Save',
      'settings.reset': 'Restore default (5 s)',
      'settings.saved': 'Saved. It takes effect immediately.',
      'settings.invalid': 'Enter a whole number of seconds between 1 and 60.',
      'settings.storageError': 'Could not save: local storage is unavailable in this browser.',
      'settings.current': 'Active: refreshes every {seconds} seconds',
    }

    const CSS_TEXT = [
      '.dscs-root{order:2;display:inline-flex;align-items:center;gap:2px;min-width:0;flex:none}',
      '.dscs-btn{height:calc(22px + var(--dsh-content-font-delta-secondary,0px));border-radius:var(--dsw-radius-sm,6px);color:var(--dsw-alias-label-tertiary,#7a7f87);font-family:inherit;font-size:var(--dsh-content-font-size-secondary,13px);font-variant-numeric:tabular-nums;line-height:calc(20px + var(--dsh-content-font-delta-secondary,0px));white-space:nowrap;cursor:pointer;background:0 0;border:none;display:inline-flex;align-items:center;gap:5px;padding:1px 7px}',
      '.dscs-btn:hover,.dscs-btn[aria-expanded="true"]{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.12));color:var(--dsw-alias-label-secondary,#555)}',
      '.dscs-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4d6bfe);outline-offset:1px}',
      '.dscs-key{color:var(--dsw-alias-label-caption,#8a8f98);font-size:calc(var(--dsh-content-font-size-secondary,13px) - 2px);letter-spacing:.02em}',
      '.dscs-val{color:inherit}',
      '.dscs-root[data-stale="true"] .dscs-val{opacity:.55}',
      '.dscs-staleDot{flex:none;width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-state-error-primary,#d33);margin-right:2px}',
      '.dscs-panel{position:fixed;z-index:1100;box-sizing:border-box;width:min(320px,calc(100vw - 16px));max-height:min(70vh,460px);overflow:auto;padding:13px 14px 11px;border:0;border-radius:var(--dsw-radius-lg,12px);background:var(--dsw-specific-menu,rgba(255,255,255,.94));backdrop-filter:var(--dsw-menu-backdrop-filter,blur(20px));-webkit-backdrop-filter:var(--dsw-menu-backdrop-filter,blur(20px));--dsw-elevation-stroke-color:var(--dsw-alias-border-l1,rgba(0,0,0,.06));box-shadow:var(--dsw-elevation-prominent,0 8px 24px rgba(0,0,0,.16));color:var(--dsw-alias-label-secondary,#555);font-size:12px;line-height:18px;cursor:default}',
      '.dscs-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px}',
      '.dscs-title{color:var(--dsw-alias-label-primary,#111);font-size:13px;font-weight:600}',
      '.dscs-big{color:var(--dsw-alias-label-primary,#111);font-size:15px;font-weight:600;font-variant-numeric:tabular-nums}',
      '.dscs-sub{margin-top:2px;color:var(--dsw-alias-label-tertiary,#777);font-size:11px;line-height:16px}',
      '.dscs-sep{border-top:.5px solid var(--dsw-alias-border-l2,rgba(128,128,128,.2));margin:9px 0}',
      '.dscs-row{display:flex;align-items:baseline;justify-content:space-between;gap:16px;padding:2px 0}',
      '.dscs-rowLabel{color:var(--dsw-alias-label-secondary,#555)}',
      '.dscs-rowValue{color:var(--dsw-alias-label-primary,#111);font-variant-numeric:tabular-nums;text-align:right}',
      '.dscs-hint{margin:1px 0 2px;color:var(--dsw-alias-label-tertiary,#888);font-size:11px;line-height:16px;overflow-wrap:anywhere}',
      '.dscs-sectionTitle{margin:8px 0 6px;color:var(--dsw-alias-label-tertiary,#777);font-size:11px;letter-spacing:.03em}',
      '.dscs-cores{display:flex;flex-direction:column;gap:5px;max-height:230px;overflow:auto}',
      '.dscs-core{display:flex;align-items:center;gap:8px;min-width:0}',
      '.dscs-coreLabel{flex:none;width:52px;color:var(--dsw-alias-label-tertiary,#777);font-size:11px;white-space:nowrap}',
      '.dscs-bar{flex:1;height:4px;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.14));overflow:hidden}',
      '.dscs-fill{display:block;height:100%;border-radius:999px;background:var(--dsw-alias-state-business-primary,#4d6bfe);transition:width .25s ease}',
      '.dscs-coreVal{flex:none;width:40px;text-align:right;color:var(--dsw-alias-label-secondary,#555);font-size:11px;font-variant-numeric:tabular-nums}',
      '.dscs-empty{padding:10px 0;color:var(--dsw-alias-label-tertiary,#888)}',
      '.dscs-foot{margin-top:10px;padding-top:8px;border-top:.5px solid var(--dsw-alias-border-l2,rgba(128,128,128,.2));color:var(--dsw-alias-label-tertiary,#888);font-size:11px;line-height:16px}',
      '.dscs-error{color:var(--dsw-alias-state-error-primary,#d33);overflow-wrap:anywhere}',
      '.dscs-memBar{height:5px;margin:9px 0 10px;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.14));overflow:hidden}',
      '.dscs-memFill{display:block;height:100%;border-radius:999px;background:var(--dsw-alias-state-business-primary,#4d6bfe);transition:width .25s ease}',
      '.dscs-page{box-sizing:border-box;max-width:720px;padding:2px 0 8px;display:flex;flex-direction:column;gap:14px}',
      '.dscs-pageTitle{margin:0;color:var(--dsw-alias-label-primary,#111);font-size:18px;font-weight:650;line-height:26px}',
      '.dscs-pageIntro{margin:0;color:var(--dsw-alias-label-tertiary,#777);font-size:12.5px;line-height:1.65}',
      '.dscs-card{display:flex;flex-direction:column;gap:12px;padding:16px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.2));border-radius:12px;background:var(--dsw-alias-bg-layer-2,#fff)}',
      '.dscs-cardTitle{margin:0;color:var(--dsw-alias-label-primary,#111);font-size:13px;font-weight:600}',
      '.dscs-field{display:flex;flex-direction:column;gap:6px}',
      '.dscs-label{color:var(--dsw-alias-label-secondary,#555);font-size:12px;font-weight:500}',
      '.dscs-inputRow{display:flex;align-items:center;gap:8px}',
      '.dscs-input{box-sizing:border-box;width:96px;padding:7px 10px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.25));border-radius:8px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#111);font:inherit;font-size:13px;outline:none}',
      '.dscs-input:focus{border-color:var(--dsw-alias-brand-primary,#4d6bfe)}',
      '.dscs-unit{color:var(--dsw-alias-label-tertiary,#777);font-size:12px}',
      '.dscs-inlineHint{color:var(--dsw-alias-label-tertiary,#777);font-size:11px;line-height:1.55}',
      '.dscs-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}',
      '.dscs-action{font:inherit;font-size:12.5px;padding:6px 14px;border-radius:8px;cursor:pointer;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.25));background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#111)}',
      '.dscs-action:hover:not(:disabled){border-color:var(--dsw-alias-brand-primary,#4d6bfe)}',
      '.dscs-action:disabled{opacity:.55;cursor:default}',
      '.dscs-actionPrimary{background:var(--dsw-alias-brand-primary,#4d6bfe);border-color:var(--dsw-alias-brand-primary,#4d6bfe);color:#fff}',
      '.dscs-actionQuiet{border-color:transparent;background:transparent;color:var(--dsw-alias-label-tertiary,#777)}',
      '.dscs-status{min-height:18px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary,#777)}',
      '.dscs-status[data-kind="ok"]{color:var(--dsw-alias-state-success-primary,#1a9d55)}',
      '.dscs-status[data-kind="error"]{color:var(--dsw-alias-state-error-primary,#d33)}',
      '@media (max-width:520px){.dscs-btn{padding:1px 4px;gap:3px}}',
    ].join('\n')

    function clampInterval(value) {
      const number = Number(value)
      if (!Number.isFinite(number)) return DEFAULT_INTERVAL_MS
      return Math.min(MAX_INTERVAL_MS, Math.max(MIN_INTERVAL_MS, Math.round(number)))
    }

    function readIntervalMs() {
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY)
        if (raw === null) return DEFAULT_INTERVAL_MS
        const value = Number(raw)
        if (!Number.isFinite(value)) return DEFAULT_INTERVAL_MS
        return clampInterval(value)
      } catch {
        return DEFAULT_INTERVAL_MS
      }
    }

    function writeIntervalMs(value) {
      const next = clampInterval(value)
      try {
        window.localStorage.setItem(STORAGE_KEY, String(next))
      } catch {
        return null
      }
      try {
        window.dispatchEvent(new CustomEvent(INTERVAL_EVENT, { detail: next }))
      } catch {
        // A browser without CustomEvent still refreshes through the next render.
      }
      return next
    }

    function subscribeInterval(listener) {
      const onStorage = (event) => {
        if (event.key === STORAGE_KEY || event.key === null) listener(readIntervalMs())
      }
      const onCustom = () => listener(readIntervalMs())
      window.addEventListener('storage', onStorage)
      window.addEventListener(INTERVAL_EVENT, onCustom)
      return () => {
        window.removeEventListener('storage', onStorage)
        window.removeEventListener(INTERVAL_EVENT, onCustom)
      }
    }

    function useIntervalMs() {
      const [intervalMs, setIntervalMs] = useState(readIntervalMs)
      useEffect(() => subscribeInterval(setIntervalMs), [])
      return intervalMs
    }

    function formatBytes(value) {
      const number = Number(value)
      if (value === null || value === undefined || !Number.isFinite(number)) return '—'
      const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
      let scaled = number
      let index = 0
      while (scaled >= 1024 && index < units.length - 1) {
        scaled /= 1024
        index += 1
      }
      const digits = index === 0 || Math.abs(scaled) >= 100 ? 0 : 1
      return `${scaled.toFixed(digits)} ${units[index]}`
    }

    function formatPercent(value) {
      const number = Number(value)
      if (value === null || value === undefined || !Number.isFinite(number)) return '—'
      return `${Math.round(number)}%`
    }

    function formatTemperature(value) {
      const number = Number(value)
      if (value === null || value === undefined || !Number.isFinite(number)) return '—'
      return `${number.toFixed(1)} °C`
    }

    function formatWatts(value) {
      const number = Number(value)
      if (value === null || value === undefined || !Number.isFinite(number)) return '—'
      return `${number.toFixed(number >= 100 ? 0 : 1)} W`
    }

    function formatClock(timestamp) {
      try {
        return new Date(timestamp).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })
      } catch {
        return ''
      }
    }

    function createRpc(connection) {
      return function rpc(method, payload) {
        if (!connection || !connection.rpc || typeof connection.rpc.call !== 'function') {
          return Promise.reject(new Error('connection service unavailable'))
        }
        return Promise.resolve(connection.rpc.call('/api', `${RPC_NAMESPACE}/${method}`, payload || {})).then((result) => {
          if (!result || result.ok !== true) {
            const message = result && result.error && result.error.message ? result.error.message : 'request failed'
            throw new Error(message)
          }
          return result.value
        })
      }
    }

    function useDismiss(open, rootRef, panelRef, onClose) {
      useEffect(() => {
        if (!open) return undefined
        const onPointerDown = (event) => {
          const target = event.target
          if (target instanceof Node) {
            if (rootRef.current && rootRef.current.contains(target)) return
            if (panelRef.current && panelRef.current.contains(target)) return
          }
          onClose()
        }
        const onKeyDown = (event) => {
          if (event.key === 'Escape') onClose()
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        document.addEventListener('keydown', onKeyDown)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true)
          document.removeEventListener('keydown', onKeyDown)
        }
      }, [open, rootRef, panelRef, onClose])
    }

    function useAnchoredPosition(open, anchorRef, panelRef, contentKey) {
      const [position, setPosition] = useState(null)
      useLayoutEffect(() => {
        if (!open) {
          setPosition(null)
          return undefined
        }
        const place = () => {
          const anchor = anchorRef.current
          const panel = panelRef.current
          if (!anchor || !panel) return
          const rect = anchor.getBoundingClientRect()
          const width = panel.offsetWidth
          const height = panel.offsetHeight
          const margin = 8
          let left = rect.right - width
          left = Math.max(margin, Math.min(left, window.innerWidth - width - margin))
          let top = rect.top - height - 8
          if (top < margin) top = Math.min(window.innerHeight - height - margin, rect.bottom + 8)
          if (top < margin) top = margin
          const nextLeft = Math.round(left)
          const nextTop = Math.round(top)
          setPosition((previous) => (
            previous && previous.left === nextLeft && previous.top === nextTop
              ? previous
              : { left: nextLeft, top: nextTop }
          ))
        }
        place()
        window.addEventListener('resize', place)
        window.addEventListener('scroll', place, true)
        let observer = null
        if (typeof ResizeObserver === 'function' && panelRef.current) {
          observer = new ResizeObserver(place)
          observer.observe(panelRef.current)
        }
        return () => {
          window.removeEventListener('resize', place)
          window.removeEventListener('scroll', place, true)
          if (observer) observer.disconnect()
        }
      }, [open, anchorRef, panelRef, contentKey])
      return position
    }

    function Row(props) {
      return h('div', { className: 'dscs-row' },
        h('span', { className: 'dscs-rowLabel' }, props.label),
        h('span', { className: 'dscs-rowValue' }, props.value),
      )
    }

    function Footer(props) {
      const { snapshot, error, intervalMs, t } = props
      const items = []
      if (snapshot && snapshot.ts !== undefined && snapshot.ts !== null) {
        items.push(h('div', { key: 'updated' }, t('panel.updated', {
          time: formatClock(snapshot.ts),
          seconds: Math.max(1, Math.round(intervalMs / 1000)),
        })))
      }
      if (error) {
        items.push(h('div', { key: 'error', className: 'dscs-error' }, t('panel.error', { message: error })))
      }
      if (items.length === 0) return null
      return h('div', { className: 'dscs-foot' }, items)
    }

    function CpuPanel(props) {
      const { snapshot, error, intervalMs, t } = props
      const cpu = snapshot && snapshot.cpu ? snapshot.cpu : null
      const usage = cpu && Number.isFinite(cpu.usagePct) ? formatPercent(cpu.usagePct) : '—'
      const temperature = cpu && Number.isFinite(cpu.temperatureC) ? formatTemperature(cpu.temperatureC) : '—'
      const cores = cpu && Array.isArray(cpu.perCore) ? cpu.perCore : []
      const coreCount = cpu && Number.isFinite(cpu.cores) ? cpu.cores : 0
      const sensorNote = cpu && temperature !== '—'
        ? [cpu.temperatureLabel, cpu.temperatureSource].filter(Boolean).join(' · ')
        : ''
      const power = cpu && Number.isFinite(cpu.powerWatts) ? formatWatts(cpu.powerWatts) : '—'
      const packages = cpu && Array.isArray(cpu.powerPackages) ? cpu.powerPackages.filter(Boolean) : []
      const powerNote = power !== '—'
        ? [packages.join(' + '), cpu.powerSource].filter(Boolean).join(' · ')
        : (snapshot
          ? (cpu && cpu.powerReason === 'permission'
            ? t('panel.powerNoPermission')
            : cpu && cpu.powerReason === 'error'
              ? t('panel.powerError')
              : cpu && cpu.powerReason === 'unsupported'
                ? t('panel.powerUnavailable')
                : t('panel.powerSampling'))
          : '')
      const coreRows = cores.map((core, position) => {
        const index = core && Number.isFinite(core.index) ? core.index : position
        const pct = core && Number.isFinite(core.usagePct) ? core.usagePct : null
        const width = pct === null ? 0 : Math.max(0, Math.min(100, pct))
        return h('div', { className: 'dscs-core', key: index },
          h('span', { className: 'dscs-coreLabel' }, t('panel.core', { index })),
          h('span', { className: 'dscs-bar' }, h('span', { className: 'dscs-fill', style: { width: `${width}%` } })),
          h('span', { className: 'dscs-coreVal' }, pct === null ? '—' : formatPercent(pct)),
        )
      })

      return h(React.Fragment, null,
        h('div', { className: 'dscs-head' },
          h('span', { className: 'dscs-title' }, t('panel.cpu')),
          h('span', { className: 'dscs-big' }, usage),
        ),
        h('div', { className: 'dscs-sub' }, snapshot
          ? t('panel.cores', { count: coreCount > 0 ? coreCount : '—' })
          : (error ? t('panel.loadFailed') : t('panel.loading'))),
        h('div', { className: 'dscs-sep' }),
        h(Row, { label: t('panel.temperature'), value: temperature }),
        temperature === '—'
          ? (snapshot ? h('div', { className: 'dscs-hint' }, t('panel.temperatureUnavailable')) : null)
          : (sensorNote ? h('div', { className: 'dscs-hint' }, sensorNote) : null),
        h('div', { className: 'dscs-sep' }),
        h(Row, { label: t('panel.power'), value: power }),
        snapshot && powerNote ? h('div', { className: 'dscs-hint' }, powerNote) : null,
        h('div', { className: 'dscs-sep' }),
        h('div', { className: 'dscs-sectionTitle' }, t('panel.perCore')),
        coreRows.length === 0
          ? h('div', { className: 'dscs-empty' }, snapshot ? t('panel.noData') : (error ? t('panel.loadFailed') : t('panel.loading')))
          : h('div', { className: 'dscs-cores' }, coreRows),
        h(Footer, { snapshot, error, intervalMs, t }),
      )
    }

    function MemoryPanel(props) {
      const { snapshot, error, intervalMs, t } = props
      const memory = snapshot && snapshot.memory ? snapshot.memory : null
      const usedPct = memory && Number.isFinite(memory.usedPct) ? memory.usedPct : null
      const fillWidth = usedPct === null ? 0 : Math.max(0, Math.min(100, usedPct))
      const rows = []
      if (memory) {
        rows.push(h(Row, { key: 'used', label: t('panel.used'), value: `${formatBytes(memory.usedBytes)} · ${formatPercent(memory.usedPct)}` }))
        rows.push(h(Row, { key: 'cache', label: t('panel.cache'), value: formatBytes(memory.cacheBytes) }))
        rows.push(h(Row, { key: 'free', label: t('panel.free'), value: formatBytes(memory.freeBytes) }))
        rows.push(h(Row, { key: 'available', label: t('panel.available'), value: formatBytes(memory.availableBytes) }))
        rows.push(h(Row, {
          key: 'swap',
          label: t('panel.swap'),
          value: memory.swapTotalBytes > 0
            ? `${formatBytes(memory.swapUsedBytes)} / ${formatBytes(memory.swapTotalBytes)} · ${formatPercent(memory.swapUsedPct)}`
            : t('panel.swapOff'),
        }))
      }

      return h(React.Fragment, null,
        h('div', { className: 'dscs-head' },
          h('span', { className: 'dscs-title' }, t('panel.memory')),
          h('span', { className: 'dscs-big' }, usedPct === null ? '—' : formatPercent(usedPct)),
        ),
        h('div', { className: 'dscs-sub' }, memory
          ? t('panel.memoryLine', { used: formatBytes(memory.usedBytes), total: formatBytes(memory.totalBytes) })
          : (error ? t('panel.loadFailed') : t('panel.loading'))),
        h('div', { className: 'dscs-memBar' }, h('span', { className: 'dscs-memFill', style: { width: `${fillWidth}%` } })),
        rows.length === 0
          ? h('div', { className: 'dscs-empty' }, snapshot ? t('panel.noData') : (error ? t('panel.loadFailed') : t('panel.loading')))
          : h('div', { className: 'dscs-rows' }, rows),
        h(Footer, { snapshot, error, intervalMs, t }),
      )
    }

    function SysmonDock(props) {
      const t = typeof props.t === 'function' ? props.t : (key) => key
      const rpc = props.rpc
      const intervalMs = useIntervalMs()
      const [snapshot, setSnapshot] = useState(null)
      const [error, setError] = useState(null)
      const [open, setOpen] = useState(null)
      const [refreshSeq, setRefreshSeq] = useState(0)
      const rootRef = useRef(null)
      const panelRef = useRef(null)
      const close = useCallback(() => setOpen(null), [])

      useEffect(() => {
        let cancelled = false
        let timer = null
        let running = false
        const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'
        const schedule = () => {
          if (cancelled || hidden()) return
          if (timer !== null) window.clearTimeout(timer)
          timer = window.setTimeout(() => {
            timer = null
            void tick()
          }, intervalMs)
        }
        const tick = async () => {
          if (cancelled || running) return
          running = true
          try {
            const value = await rpc('snapshot', {})
            if (!cancelled) {
              setSnapshot(value)
              setError(null)
            }
          } catch (err) {
            if (!cancelled) setError(err && err.message ? err.message : String(err))
          } finally {
            running = false
            schedule()
          }
        }
        const onVisibility = () => {
          if (hidden()) {
            if (timer !== null) {
              window.clearTimeout(timer)
              timer = null
            }
          } else {
            if (timer !== null) {
              window.clearTimeout(timer)
              timer = null
            }
            if (!running) void tick()
          }
        }
        void tick()
        document.addEventListener('visibilitychange', onVisibility)
        return () => {
          cancelled = true
          if (timer !== null) window.clearTimeout(timer)
          document.removeEventListener('visibilitychange', onVisibility)
        }
      }, [intervalMs, rpc, refreshSeq])

      const cpu = snapshot && snapshot.cpu ? snapshot.cpu : null
      const memory = snapshot && snapshot.memory ? snapshot.memory : null
      const cpuText = cpu && Number.isFinite(cpu.usagePct) ? formatPercent(cpu.usagePct) : '—'
      const memText = memory && Number.isFinite(memory.usedPct) ? formatPercent(memory.usedPct) : '—'
      const stale = Boolean(error && snapshot)
      const errorLabel = error ? t(snapshot ? 'dock.stale' : 'dock.error', { message: error }) : null
      const togglePanel = (metric) => {
        if (open === metric) {
          setOpen(null)
          return
        }
        if (open === null) setRefreshSeq((value) => value + 1)
        setOpen(metric)
      }

      useDismiss(open !== null, rootRef, panelRef, close)
      const position = useAnchoredPosition(open !== null, rootRef, panelRef, `${open === null ? '' : open}|${snapshot ? snapshot.ts : 0}|${error || ''}`)

      const cpuLabel = t('cpu.aria', { percent: cpuText })
      const memLabel = t('mem.aria', { percent: memText })
      const trigger = h('span', {
        className: 'dscs-root',
        ref: rootRef,
        'data-dsh-corner-sysmon': '',
        'data-stale': stale ? 'true' : 'false',
      },
        error ? h('span', {
          className: 'dscs-staleDot',
          role: 'img',
          title: errorLabel,
          'aria-label': errorLabel,
        }) : null,
        h('button', {
          type: 'button',
          className: 'dscs-btn',
          'data-metric': 'cpu',
          'aria-haspopup': 'dialog',
          'aria-expanded': open === 'cpu',
          'aria-label': cpuLabel,
          title: cpuLabel,
          onClick: () => togglePanel('cpu'),
        },
        h('span', { className: 'dscs-key' }, 'CPU'),
        h('span', { className: 'dscs-val' }, cpuText)),
        h('button', {
          type: 'button',
          className: 'dscs-btn',
          'data-metric': 'memory',
          'aria-haspopup': 'dialog',
          'aria-expanded': open === 'memory',
          'aria-label': memLabel,
          title: memLabel,
          onClick: () => togglePanel('memory'),
        },
        h('span', { className: 'dscs-key' }, t('mem.label')),
        h('span', { className: 'dscs-val' }, memText)),
      )

      let panel = null
      if (open !== null && typeof document !== 'undefined' && document.body) {
        const body = open === 'cpu'
          ? h(CpuPanel, { snapshot, error, intervalMs, t })
          : h(MemoryPanel, { snapshot, error, intervalMs, t })
        panel = ReactDOM.createPortal(
          h('div', {
            ref: panelRef,
            className: 'dscs-panel',
            role: 'dialog',
            'data-dsh-corner-sysmon-panel': open,
            'aria-label': open === 'cpu' ? t('panel.cpu') : t('panel.memory'),
            style: {
              left: position === null ? -9999 : position.left,
              top: position === null ? -9999 : position.top,
              visibility: position === null ? 'hidden' : 'visible',
            },
          }, body),
          document.body,
        )
      }

      return h(React.Fragment, null, trigger, panel)
    }

    function SettingsPage(props) {
      const t = typeof props.t === 'function' ? props.t : (key) => key
      const intervalMs = useIntervalMs()
      const currentSeconds = Math.max(1, Math.round(intervalMs / 1000))
      const [input, setInput] = useState(() => String(currentSeconds))
      const [status, setStatus] = useState(null)

      useEffect(() => {
        setInput(String(currentSeconds))
      }, [currentSeconds])

      useEffect(() => {
        if (!status || status.kind !== 'ok') return undefined
        const timer = window.setTimeout(() => setStatus(null), 4000)
        return () => window.clearTimeout(timer)
      }, [status])

      const parsed = Number(input)
      const valid = Number.isInteger(parsed) && parsed >= MIN_INTERVAL_MS / 1000 && parsed <= MAX_INTERVAL_MS / 1000

      const save = () => {
        if (!valid) {
          setStatus({ kind: 'error', key: 'settings.invalid' })
          return
        }
        const next = writeIntervalMs(parsed * 1000)
        if (next === null) {
          setStatus({ kind: 'error', key: 'settings.storageError' })
          return
        }
        setInput(String(parsed))
        setStatus({ kind: 'ok', key: 'settings.saved' })
      }

      const reset = () => {
        const next = writeIntervalMs(DEFAULT_INTERVAL_MS)
        if (next === null) {
          setStatus({ kind: 'error', key: 'settings.storageError' })
          return
        }
        setStatus({ kind: 'ok', key: 'settings.saved' })
      }

      return h('div', { className: 'dscs-page' },
        h('h2', { className: 'dscs-pageTitle' }, t('settings.title')),
        h('p', { className: 'dscs-pageIntro' }, t('settings.intro')),
        h('div', { className: 'dscs-card' },
          h('h3', { className: 'dscs-cardTitle' }, t('settings.cardTitle')),
          h('div', { className: 'dscs-field' },
            h('label', { className: 'dscs-label', htmlFor: 'dscs-interval' }, t('settings.intervalLabel')),
            h('div', { className: 'dscs-inputRow' },
              h('input', {
                id: 'dscs-interval',
                className: 'dscs-input',
                type: 'number',
                min: 1,
                max: 60,
                step: 1,
                inputMode: 'numeric',
                value: input,
                'aria-describedby': 'dscs-interval-hint',
                onChange: (event) => {
                  setInput(event.target.value)
                  if (status) setStatus(null)
                },
                onKeyDown: (event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    save()
                  }
                },
              }),
              h('span', { className: 'dscs-unit' }, t('settings.seconds')),
            ),
            h('div', { className: 'dscs-inlineHint', id: 'dscs-interval-hint' }, t('settings.hint')),
          ),
          h('div', { className: 'dscs-actions' },
            h('button', { type: 'button', className: 'dscs-action dscs-actionPrimary', onClick: save }, t('settings.save')),
            h('button', {
              type: 'button',
              className: 'dscs-action dscs-actionQuiet',
              onClick: reset,
              disabled: currentSeconds === DEFAULT_INTERVAL_MS / 1000,
            }, t('settings.reset')),
          ),
          h('div', {
            className: 'dscs-status',
            'aria-live': 'polite',
            'data-kind': status ? status.kind : 'idle',
          }, status ? t(status.key) : t('settings.current', { seconds: currentSeconds })),
        ),
      )
    }

    const inject = ['slots', 'locale', 'connection']

    function apply(ctx) {
      const locale = ctx.locale ?? (typeof ctx.get === 'function' ? ctx.get('locale') : undefined)
      const connection = ctx.connection ?? (typeof ctx.get === 'function' ? ctx.get('connection') : undefined)
      if (!locale || typeof locale.register !== 'function') return
      const t = locale.bind(NS)

      ctx.effect(() => locale.register(NS, { zh, en }), NS + ': locale')

      ctx.effect(() => {
        if (typeof document === 'undefined') return undefined
        const tag = document.createElement('style')
        tag.setAttribute('data-dsh-plugin', NS)
        tag.textContent = CSS_TEXT
        document.head.appendChild(tag)
        return () => { tag.remove() }
      }, NS + ': styles')

      const rpc = createRpc(connection)

      ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
        name: 'conversation.composer.dock',
        id: 'dsh-corner-sysmon',
        order: 1000,
        locale: NS,
        inject: () => ({ t, rpc }),
      }, SysmonDock))

      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'dsh-corner-sysmon',
        order: 46,
        label: () => t('settings.nav'),
        locale: NS,
        inject: () => ({ t }),
      }, SettingsPage))
    }

    return { inject, apply }
  },
})
