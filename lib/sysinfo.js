/**
 * Read-only local system metrics for dsh-corner-sysmon.
 *
 * Linux reads /proc and sysfs. Platforms without these files degrade to
 * Node's os module for CPU and memory; temperature then reports null.
 */
import { readFile, readdir } from 'node:fs/promises'
import os from 'node:os'

const PROC_STAT = '/proc/stat'
const PROC_MEMINFO = '/proc/meminfo'
const HWMON_ROOT = '/sys/class/hwmon'
const THERMAL_ROOT = '/sys/class/thermal'
const POWERCAP_ROOT = '/sys/class/powercap'

const CPU_SENSOR_HWMON = new Set([
  'coretemp',
  'k10temp',
  'zenpower',
  'cpu_thermal',
  'cpu-thermal',
  'soc_thermal',
])
const CPU_SENSOR_THERMAL = /^(x86_pkg_temp|cpu|soc|cpu-thermal|cpu_thermal|k10temp|coretemp)/i

/** Requests closer together than this reuse the previous snapshot. */
export const MIN_REFRESH_GAP_MS = 400
/** Window used to compute a CPU percentage when no previous sample exists. */
const FIRST_SAMPLE_WINDOW_MS = 120

function round1(value) {
  return Math.round(value * 10) / 10
}

function round2(value) {
  return Math.round(value * 100) / 100
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Parse /proc/stat CPU lines into cumulative counters.
 * @param {string} text
 * @returns {{ total: { id: number, idle: number, total: number } | null,
 *   cores: Array<{ id: number, idle: number, total: number }> }}
 */
export function parseProcStat(text) {
  let total = null
  const cores = []
  for (const rawLine of String(text).split('\n')) {
    const line = rawLine.trim()
    if (line === '' || !line.startsWith('cpu')) continue
    const parts = line.split(/\s+/)
    const label = parts[0]
    if (label !== 'cpu' && !/^cpu\d+$/.test(label)) continue
    const nums = parts.slice(1, 9).map(Number)
    if (nums.length < 4 || nums.some((value) => !Number.isFinite(value))) continue
    const [user = 0, nice = 0, system = 0, idle = 0, iowait = 0, irq = 0, softirq = 0, steal = 0] = nums
    const entry = {
      id: label === 'cpu' ? -1 : Number(label.slice(3)),
      idle: idle + iowait,
      total: user + nice + system + idle + iowait + irq + softirq + steal,
    }
    if (label === 'cpu') total = entry
    else cores.push(entry)
  }
  cores.sort((left, right) => left.id - right.id)
  return { total, cores }
}

/**
 * Build the same cumulative shape from os.cpus() for non-Linux platforms.
 * @param {os.CpuInfo[]} cpus
 */
export function statFromOsCpus(cpus) {
  const cores = []
  for (let index = 0; index < (cpus?.length ?? 0); index += 1) {
    const times = cpus[index]?.times ?? {}
    const total = (times.user ?? 0) + (times.nice ?? 0) + (times.sys ?? 0) + (times.idle ?? 0) + (times.irq ?? 0)
    cores.push({ id: index, idle: times.idle ?? 0, total })
  }
  if (cores.length === 0) return { total: null, cores }
  const sum = cores.reduce((acc, core) => ({ idle: acc.idle + core.idle, total: acc.total + core.total }), { idle: 0, total: 0 })
  return { total: { id: -1, ...sum }, cores }
}

/**
 * Percentage busy time between two cumulative CPU samples.
 * @returns {{ usagePct: number | null, perCore: Array<{ index: number, usagePct: number | null }> }}
 */
export function cpuDelta(previous, next) {
  const ratio = (before, after) => {
    if (!before || !after) return null
    const totalDelta = after.total - before.total
    if (!(totalDelta > 0)) return null
    const idleDelta = clamp(after.idle - before.idle, 0, totalDelta)
    return round1(clamp((1 - idleDelta / totalDelta) * 100, 0, 100))
  }
  const beforeById = new Map((previous?.cores ?? []).map((core) => [core.id, core]))
  const perCore = (next?.cores ?? []).map((core) => ({
    index: core.id,
    usagePct: ratio(beforeById.get(core.id), core),
  }))
  let usagePct = ratio(previous?.total, next?.total)
  if (usagePct === null && perCore.length > 0 && perCore.every((core) => core.usagePct !== null)) {
    usagePct = round1(perCore.reduce((sum, core) => sum + core.usagePct, 0) / perCore.length)
  }
  return { usagePct, perCore }
}

/**
 * Parse /proc/meminfo into byte counts and percentages.
 * Used and cache follow procps `free` accounting: cache = Buffers + Cached
 * + SReclaimable, used = MemTotal - MemFree - cache, so the three add up to
 * MemTotal. MemAvailable is reported separately.
 * @param {string} text
 */
export function parseMeminfo(text) {
  const values = new Map()
  for (const rawLine of String(text).split('\n')) {
    const match = /^([A-Za-z0-9_()]+):\s+(\d+)(?:\s+kB)?\s*$/.exec(rawLine.trim())
    if (match === null) continue
    values.set(match[1], Number(match[2]) * 1024)
  }
  const total = values.get('MemTotal') ?? 0
  const free = values.get('MemFree') ?? 0
  const buffers = values.get('Buffers') ?? 0
  const cached = values.get('Cached') ?? 0
  const reclaimable = values.get('SReclaimable') ?? 0
  const shared = values.get('Shmem') ?? 0
  const cache = Math.max(0, buffers + cached + reclaimable)
  const used = Math.max(0, total - free - cache)
  const available = values.get('MemAvailable') ?? Math.max(0, free + cache - shared)
  const swapTotal = values.get('SwapTotal') ?? 0
  const swapFree = values.get('SwapFree') ?? 0
  const swapUsed = Math.max(0, swapTotal - swapFree)
  return {
    totalBytes: total,
    usedBytes: used,
    freeBytes: free,
    cacheBytes: cache,
    availableBytes: available,
    buffersBytes: buffers,
    cachedBytes: cached,
    sharedBytes: shared,
    usedPct: total > 0 ? round1((used / total) * 100) : 0,
    swapTotalBytes: swapTotal,
    swapUsedBytes: swapUsed,
    swapFreeBytes: swapFree,
    swapUsedPct: swapTotal > 0 ? round1((swapUsed / swapTotal) * 100) : 0,
  }
}

/** Memory fallback for platforms without /proc/meminfo. */
export function memoryFromOs() {
  const total = os.totalmem()
  const free = os.freemem()
  const used = Math.max(0, total - free)
  return {
    totalBytes: total,
    usedBytes: used,
    freeBytes: free,
    cacheBytes: null,
    availableBytes: free,
    buffersBytes: 0,
    cachedBytes: 0,
    sharedBytes: 0,
    usedPct: total > 0 ? round1((used / total) * 100) : 0,
    swapTotalBytes: 0,
    swapUsedBytes: 0,
    swapFreeBytes: 0,
    swapUsedPct: 0,
  }
}

/**
 * Read the hottest CPU sensor from hwmon (coretemp / k10temp / etc.) or a
 * CPU-ish thermal zone. Returns null when no plausible sensor answers.
 * @returns {Promise<{ celsius: number, label: string, source: string } | null>}
 */
export async function readCpuTemperature() {
  const readings = []

  let hwmons = []
  try {
    hwmons = await readdir(HWMON_ROOT)
  } catch {
    hwmons = []
  }
  for (const entry of hwmons) {
    const base = `${HWMON_ROOT}/${entry}`
    try {
      const name = (await readFile(`${base}/name`, 'utf8')).trim()
      if (!CPU_SENSOR_HWMON.has(name)) continue
      const files = await readdir(base)
      for (const file of files) {
        const match = /^temp(\d+)_input$/.exec(file)
        if (match === null) continue
        const raw = Number((await readFile(`${base}/${file}`, 'utf8')).trim())
        if (!Number.isFinite(raw)) continue
        const celsius = raw / 1000
        if (!(celsius > -20 && celsius < 150)) continue
        let label = ''
        try {
          label = (await readFile(`${base}/temp${match[1]}_label`, 'utf8')).trim()
        } catch {
          label = ''
        }
        readings.push({ celsius, label: label || name, source: `hwmon:${name}`, priority: 3 })
      }
    } catch {
      // A sensor that disappears or rejects a read is skipped.
    }
  }

  let zones = []
  try {
    zones = await readdir(THERMAL_ROOT)
  } catch {
    zones = []
  }
  for (const entry of zones) {
    if (!/^thermal_zone\d+$/.test(entry)) continue
    const base = `${THERMAL_ROOT}/${entry}`
    try {
      const type = (await readFile(`${base}/type`, 'utf8')).trim()
      const cpuLike = CPU_SENSOR_THERMAL.test(type)
      if (!cpuLike && !/acpi/i.test(type)) continue
      const raw = Number((await readFile(`${base}/temp`, 'utf8')).trim())
      if (!Number.isFinite(raw)) continue
      const celsius = raw / 1000
      if (!(celsius > -20 && celsius < 150)) continue
      readings.push({ celsius, label: type, source: `thermal:${entry}`, priority: cpuLike ? 2 : 1 })
    } catch {
      // A zone that disappears or rejects a read is skipped.
    }
  }

  if (readings.length === 0) return null
  readings.sort((left, right) => right.priority - left.priority || right.celsius - left.celsius)
  const top = readings[0]
  return { celsius: round1(top.celsius), label: top.label, source: top.source }
}

/**
 * Read top-level Intel RAPL package energy counters. Returns an empty array
 * when powercap or package domains are absent; throws EACCES/EPERM when the
 * energy files exist but are not readable by this user.
 * @returns {Promise<Array<{ id: string, name: string, energyUj: number, maxRangeUj: number }>>}
 */
export async function readPowercapZones() {
  let entries = []
  try {
    entries = await readdir(POWERCAP_ROOT)
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return []
    throw error
  }
  const zones = []
  for (const entry of entries) {
    if (!/^intel-rapl:\d+$/.test(entry)) continue
    const base = `${POWERCAP_ROOT}/${entry}`
    try {
      const name = (await readFile(`${base}/name`, 'utf8')).trim()
      if (!/^package/i.test(name)) continue
      const energyUj = Number((await readFile(`${base}/energy_uj`, 'utf8')).trim())
      if (!Number.isFinite(energyUj)) continue
      let maxRangeUj = 0
      try {
        maxRangeUj = Number((await readFile(`${base}/max_energy_range_uj`, 'utf8')).trim())
      } catch {
        maxRangeUj = 0
      }
      zones.push({ id: entry, name, energyUj, maxRangeUj: Number.isFinite(maxRangeUj) ? maxRangeUj : 0 })
    } catch (error) {
      if (error && (error.code === 'EACCES' || error.code === 'EPERM')) throw error
      // A zone that disappears or is malformed is skipped.
    }
  }
  zones.sort((left, right) => left.id.localeCompare(right.id))
  return zones
}

/**
 * Total package power from two RAPL energy readings, handling counter wrap.
 * @param {{ zones: Array<{ id: string, name: string, energyUj: number, maxRangeUj: number }>, atNs: number } | null} before
 * @param {{ zones: Array<{ id: string, name: string, energyUj: number, maxRangeUj: number }>, atNs: number } | null} after
 * @returns {{ watts: number, packages: string[] } | null}
 */
export function packagePowerBetween(before, after) {
  if (!before || !after) return null
  const elapsedSeconds = (after.atNs - before.atNs) / 1e9
  if (!(elapsedSeconds > 0) || after.zones.length === 0) return null
  const beforeById = new Map(before.zones.map((zone) => [zone.id, zone]))
  let joules = 0
  let counted = 0
  const packages = []
  for (const zone of after.zones) {
    const previous = beforeById.get(zone.id)
    if (!previous) continue
    let microJoules = zone.energyUj - previous.energyUj
    if (microJoules < 0) {
      const range = zone.maxRangeUj > 0 ? zone.maxRangeUj : previous.maxRangeUj
      if (range > 0) microJoules += range
    }
    if (!(microJoules >= 0)) continue
    joules += microJoules / 1e6
    counted += 1
    packages.push(zone.name)
  }
  if (counted === 0) return null
  return { watts: round2(joules / elapsedSeconds), packages }
}

/**
 * Create an on-demand snapshot collector. Each call returns CPU usage since
 * the previous call, current memory, and the hottest CPU sensor reading.
 * Concurrent calls share one in-flight snapshot; very close calls reuse the
 * cached snapshot.
 * @param {object} [options]
 */
export function createCollector(options = {}) {
  const now = options.now ?? Date.now
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  const readStatText = options.readStatText ?? (() => readFile(PROC_STAT, 'utf8'))
  const readMemText = options.readMemText ?? (() => readFile(PROC_MEMINFO, 'utf8'))
  const readTemperature = options.readTemperature ?? readCpuTemperature
  const readPowerZones = options.readPowerZones ?? readPowercapZones
  const monotonicNow = options.monotonicNow ?? (() => Number(process.hrtime.bigint()))
  const minGap = options.minRefreshGapMs ?? MIN_REFRESH_GAP_MS
  const firstWindow = options.firstSampleWindowMs ?? FIRST_SAMPLE_WINDOW_MS
  const useOsFallback = options.osFallback !== false

  let previous = null
  let previousPower = null
  let lastResult = null
  let lastAt = 0
  let inflight = null

  async function readStat() {
    try {
      const parsed = parseProcStat(await readStatText())
      if (parsed.total === null && parsed.cores.length === 0) throw new Error('no cpu lines in /proc/stat')
      return parsed
    } catch (error) {
      if (!useOsFallback) throw error
      return statFromOsCpus(os.cpus())
    }
  }

  async function collect() {
    const errors = []
    const memoryPromise = readMemText()
      .then((text) => parseMeminfo(text))
      .catch((error) => {
        errors.push(`memory: ${errorText(error)}`)
        return memoryFromOs()
      })
    const temperaturePromise = readTemperature().catch((error) => {
      errors.push(`temperature: ${errorText(error)}`)
      return null
    })

    let powerBaseline = null
    if (previousPower === null) {
      try {
        const atNs = monotonicNow()
        powerBaseline = { zones: await readPowerZones(), atNs }
      } catch {
        powerBaseline = null
      }
    }

    let cpu = { usagePct: null, perCore: [] }
    try {
      const first = await readStat()
      let baseline = previous
      let current = first
      if (baseline === null) {
        await sleep(firstWindow)
        current = await readStat()
        baseline = first
      }
      previous = current
      cpu = cpuDelta(baseline, current)
    } catch (error) {
      errors.push(`cpu: ${errorText(error)}`)
    }

    const powerPromise = readPowerZones()
      .then((zones) => ({ zones, atNs: monotonicNow(), error: null }))
      .catch((error) => ({ zones: null, atNs: monotonicNow(), error }))
    const [memory, temperature, powerNow] = await Promise.all([memoryPromise, temperaturePromise, powerPromise])

    const power = { watts: null, source: null, packages: [], reason: null }
    if (powerNow.error !== null) {
      const code = powerNow.error?.code
      power.reason = code === 'EACCES' || code === 'EPERM' ? 'permission' : 'error'
    } else if (powerNow.zones.length === 0) {
      power.reason = 'unsupported'
    } else {
      const baseline = previousPower ?? powerBaseline
      const computed = packagePowerBetween(baseline, powerNow)
      if (computed !== null) {
        power.watts = computed.watts
        power.source = 'intel-rapl'
        power.packages = computed.packages
      }
      previousPower = { zones: powerNow.zones, atNs: powerNow.atNs }
    }

    const cores = cpu.perCore.length > 0 ? cpu.perCore.length : os.cpus().length
    const result = {
      ts: now(),
      cpu: {
        usagePct: cpu.usagePct,
        perCore: cpu.perCore,
        cores,
        temperatureC: temperature?.celsius ?? null,
        temperatureLabel: temperature?.label ?? null,
        temperatureSource: temperature?.source ?? null,
        powerWatts: power.watts,
        powerSource: power.source,
        powerPackages: power.packages,
        powerReason: power.reason,
      },
      memory,
      errors: errors.slice(0, 4),
    }
    lastResult = result
    lastAt = now()
    return result
  }

  return {
    /**
     * @param {{ force?: boolean }} [options]
     */
    snapshot({ force = false } = {}) {
      const timestamp = now()
      if (!force && lastResult !== null && timestamp - lastAt < minGap) return Promise.resolve(lastResult)
      if (inflight !== null) return inflight
      const pending = collect().finally(() => {
        if (inflight === pending) inflight = null
      })
      inflight = pending
      return inflight
    },
    reset() {
      previous = null
      previousPower = null
      lastResult = null
      lastAt = 0
      inflight = null
    },
  }
}
