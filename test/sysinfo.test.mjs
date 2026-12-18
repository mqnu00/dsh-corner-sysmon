import test from 'node:test'
import assert from 'node:assert/strict'
import { parseProcStat, parseMeminfo, cpuDelta, createCollector, statFromOsCpus, packagePowerBetween } from '../lib/sysinfo.js'

test('parseProcStat reads aggregate and per-core counters', () => {
  const text = [
    'cpu  100 0 100 800 0 0 0 0 0 0',
    'cpu0 50 0 50 400 0 0 0 0 0 0',
    'cpu1 50 0 50 400 0 0 0 0 0 0',
    'intr 123',
  ].join('\n')
  const stat = parseProcStat(text)
  assert.equal(stat.total.total, 1000)
  assert.equal(stat.total.idle, 800)
  assert.equal(stat.cores.length, 2)
  assert.deepEqual(stat.cores.map((core) => core.id), [0, 1])
})

test('cpuDelta computes aggregate and per-core busy percentages', () => {
  const before = {
    total: { id: -1, idle: 800, total: 1000 },
    cores: [
      { id: 0, idle: 400, total: 500 },
      { id: 1, idle: 400, total: 500 },
    ],
  }
  const after = {
    total: { id: -1, idle: 900, total: 1200 },
    cores: [
      { id: 0, idle: 450, total: 600 },
      { id: 1, idle: 450, total: 600 },
    ],
  }
  const delta = cpuDelta(before, after)
  assert.equal(delta.usagePct, 50)
  assert.deepEqual(delta.perCore, [
    { index: 0, usagePct: 50 },
    { index: 1, usagePct: 50 },
  ])
})

test('cpuDelta returns null before a usable baseline exists', () => {
  const delta = cpuDelta(null, { total: { id: -1, idle: 1, total: 2 }, cores: [] })
  assert.equal(delta.usagePct, null)
  assert.deepEqual(delta.perCore, [])
})

test('statFromOsCpus builds the cumulative shape', () => {
  const stat = statFromOsCpus([
    { times: { user: 10, nice: 0, sys: 10, idle: 80, irq: 0 } },
    { times: { user: 5, nice: 0, sys: 5, idle: 90, irq: 0 } },
  ])
  assert.equal(stat.total.total, 200)
  assert.equal(stat.total.idle, 170)
  assert.equal(stat.cores.length, 2)
})

test('parseMeminfo mirrors free accounting and swap', () => {
  const text = [
    'MemTotal:        1000 kB',
    'MemFree:          100 kB',
    'MemAvailable:     400 kB',
    'Buffers:           50 kB',
    'Cached:           300 kB',
    'SReclaimable:      50 kB',
    'Shmem:             20 kB',
    'SwapTotal:        500 kB',
    'SwapFree:         300 kB',
  ].join('\n')
  const memory = parseMeminfo(text)
  assert.equal(memory.totalBytes, 1000 * 1024)
  assert.equal(memory.freeBytes, 100 * 1024)
  assert.equal(memory.cacheBytes, 400 * 1024)
  assert.equal(memory.usedBytes, 500 * 1024)
  assert.equal(memory.usedPct, 50)
  assert.equal(memory.availableBytes, 400 * 1024)
  assert.equal(memory.swapTotalBytes, 500 * 1024)
  assert.equal(memory.swapUsedBytes, 200 * 1024)
  assert.equal(memory.swapUsedPct, 40)
})

test('collector produces a first snapshot with a short CPU window', async () => {
  const stat = [
    'cpu  100 0 100 800 0 0 0 0 0 0',
    'cpu0 50 0 50 400 0 0 0 0 0 0',
    'cpu1 50 0 50 400 0 0 0 0 0 0',
  ].join('\n')
  const next = [
    'cpu  150 0 150 900 0 0 0 0 0 0',
    'cpu0 75 0 75 450 0 0 0 0 0 0',
    'cpu1 75 0 75 450 0 0 0 0 0 0',
  ].join('\n')
  let statReads = 0
  let clock = 1000
  let mono = 0
  let powerReads = 0
  const collector = createCollector({
    readStatText: async () => (statReads++ === 0 ? stat : next),
    readMemText: async () => 'MemTotal: 1000 kB\nMemFree: 100 kB\nBuffers: 50 kB\nCached: 300 kB\nSReclaimable: 50 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n',
    readTemperature: async () => ({ celsius: 42.5, label: 'Package id 0', source: 'hwmon:coretemp' }),
    readPowerZones: async () => {
      powerReads += 1
      return [{ id: 'intel-rapl:0', name: 'package-0', energyUj: 1_000_000_000 + (powerReads > 1 ? 120_000 : 0), maxRangeUj: 137_438_953_440 }]
    },
    monotonicNow: () => mono,
    sleep: async () => { clock += 120; mono += 120_000_000 },
    now: () => clock,
    osFallback: false,
  })
  const snapshot = await collector.snapshot()
  assert.equal(snapshot.cpu.usagePct, 50)
  assert.equal(snapshot.cpu.perCore.length, 2)
  assert.equal(snapshot.cpu.temperatureC, 42.5)
  assert.equal(snapshot.cpu.temperatureLabel, 'Package id 0')
  assert.equal(snapshot.cpu.powerWatts, 1)
  assert.equal(snapshot.cpu.powerSource, 'intel-rapl')
  assert.deepEqual(snapshot.cpu.powerPackages, ['package-0'])
  assert.equal(snapshot.cpu.powerReason, null)
  assert.equal(snapshot.memory.usedPct, 50)
  assert.deepEqual(snapshot.errors, [])
})

test('packagePowerBetween sums packages and handles counter wrap', () => {
  const plainBefore = { zones: [{ id: 'intel-rapl:0', name: 'package-0', energyUj: 1_000_000, maxRangeUj: 136_000_000_000 }], atNs: 0 }
  const plainAfter = { zones: [{ id: 'intel-rapl:0', name: 'package-0', energyUj: 2_000_000, maxRangeUj: 136_000_000_000 }], atNs: 1_000_000_000 }
  assert.deepEqual(packagePowerBetween(plainBefore, plainAfter), { watts: 1, packages: ['package-0'] })

  const wrapBefore = { zones: [{ id: 'intel-rapl:0', name: 'package-0', energyUj: 135_999_500_000, maxRangeUj: 136_000_000_000 }], atNs: 0 }
  const wrapAfter = { zones: [{ id: 'intel-rapl:0', name: 'package-0', energyUj: 65_000_000, maxRangeUj: 136_000_000_000 }], atNs: 2_000_000_000 }
  assert.equal(packagePowerBetween(wrapBefore, wrapAfter).watts, 32.75)

  const dualBefore = {
    zones: [
      { id: 'intel-rapl:0', name: 'package-0', energyUj: 0, maxRangeUj: 100_000_000 },
      { id: 'intel-rapl:1', name: 'package-1', energyUj: 0, maxRangeUj: 100_000_000 },
    ],
    atNs: 0,
  }
  const dualAfter = {
    zones: [
      { id: 'intel-rapl:0', name: 'package-0', energyUj: 10_000_000, maxRangeUj: 100_000_000 },
      { id: 'intel-rapl:1', name: 'package-1', energyUj: 20_000_000, maxRangeUj: 100_000_000 },
    ],
    atNs: 1_500_000_000,
  }
  const dual = packagePowerBetween(dualBefore, dualAfter)
  assert.equal(dual.watts, 20)
  assert.deepEqual(dual.packages, ['package-0', 'package-1'])
})

test('collector surfaces power permission and absence without failing the snapshot', async () => {
  const baseOptions = {
    readStatText: async () => 'cpu  0 0 0 1 0 0 0 0\ncpu0 0 0 0 1 0 0 0 0\n',
    readMemText: async () => 'MemTotal: 1000 kB\nMemFree: 1000 kB\n',
    readTemperature: async () => null,
    sleep: async () => {},
    now: () => 1000,
    monotonicNow: () => 0,
    osFallback: false,
  }
  const denied = createCollector({
    ...baseOptions,
    readPowerZones: async () => {
      const error = new Error('permission denied')
      error.code = 'EACCES'
      throw error
    },
  })
  const deniedSnapshot = await denied.snapshot()
  assert.equal(deniedSnapshot.cpu.powerWatts, null)
  assert.equal(deniedSnapshot.cpu.powerReason, 'permission')

  const absent = createCollector({ ...baseOptions, readPowerZones: async () => [] })
  const absentSnapshot = await absent.snapshot()
  assert.equal(absentSnapshot.cpu.powerWatts, null)
  assert.equal(absentSnapshot.cpu.powerReason, 'unsupported')
})

test('collector reads the live machine and returns coherent real values', async () => {
  const collector = createCollector()
  const snapshot = await collector.snapshot()
  assert.equal(snapshot.cpu.cores > 0, true)
  assert.equal(snapshot.memory.totalBytes > 0, true)
  const memory = snapshot.memory
  assert.equal(memory.usedBytes + memory.cacheBytes + memory.freeBytes, memory.totalBytes)
  assert.ok(snapshot.cpu.usagePct === null || (snapshot.cpu.usagePct >= 0 && snapshot.cpu.usagePct <= 100))
  assert.ok(snapshot.cpu.temperatureC === null || (snapshot.cpu.temperatureC > -20 && snapshot.cpu.temperatureC < 150))
  const second = await collector.snapshot({ force: true })
  assert.ok(second.ts >= snapshot.ts)
  assert.ok(Array.isArray(second.cpu.perCore))
})
