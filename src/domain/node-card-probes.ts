import type { CfsmExtendedProbeTarget, ProbeTarget, ProbeValue } from '@/types/cfsm'
import type { GlassHistorySummary, GlassLatencyMetric, GlassLatencySample } from '@/types/glassmorphism'
import { probeSeriesFor, windowAverage, type ProbeSeriesMap } from '@/domain/probe-window'
import { formatLatency, formatProbePercent, normalizeTimestampMilliseconds } from '@/utils/format'

export type CarrierTone = 'unicom' | 'telecom' | 'mobile' | 'bgp' | 'other-1' | 'other-2' | 'other-3' | 'other-4'
export type ProbeProtocolFilter = 'tcp' | 'icmp'
export type ProbeIpFamilyFilter = 'ipv4' | 'ipv6'
export type ProbeValueMode = 'avg' | 'latest'

export interface NodeCardProbeEntry {
  target: string
  label: string
  latency: ProbeValue
  packetLoss: ProbeValue
}

export type FlexibleProbeSeriesMap = Partial<Record<string, GlassLatencySample[]>>

export interface ProbeBarSegment {
  key: string
  className: string
  title?: string
}

export interface NodeCardCarrierRow {
  target: string
  label: string
  fullLabel: string
  tone: CarrierTone
  latencyText: string
  lossText: string
  latencyTitle?: string
  lossTitle?: string
  latencyBars: ProbeBarSegment[]
  lossBars: ProbeBarSegment[]
}

export interface ProbeFilterCapabilities {
  hasProtocolFilter: boolean
  hasIpFamilyFilter: boolean
}

const EMPTY_PING_BAR_COUNT = 20

const CARRIER_DOT_BY_TARGET: Record<string, CarrierTone> = {
  cu: 'unicom',
  ct: 'telecom',
  cm: 'mobile',
  bd: 'bgp',
  node_1: 'other-1',
  node_2: 'other-2',
  node_3: 'other-3',
  node_4: 'other-4',
}

const CARRIER_PRIORITY_BY_TONE: Record<CarrierTone, number> = {
  telecom: 0,
  mobile: 1,
  unicom: 2,
  bgp: 3,
  'other-1': 4,
  'other-2': 5,
  'other-3': 6,
  'other-4': 7,
}

export function classifyCarrierTone(target: string, label: string): CarrierTone {
  const lower = label.toLowerCase()
  if (lower.includes('联通') || lower.includes('unicom') || lower.includes('-cu')) return 'unicom'
  if (lower.includes('电信') || lower.includes('telecom') || lower.includes('-ct')) return 'telecom'
  if (lower.includes('移动') || lower.includes('mobile') || lower.includes('-cm')) return 'mobile'
  if (lower.includes('bgp') || lower.includes('教育') || lower.includes('cernet')) return 'bgp'
  return CARRIER_DOT_BY_TARGET[target] ?? 'other-1'
}

export function detectProtocolTag(label: string): ProbeProtocolFilter | null {
  const lower = label.toLowerCase()
  const hasTcp = /(?:^|[^a-z])tcp(?:ing|v?[46])?(?=$|[^a-z])/i.test(lower)
  const hasIcmp = /(?:^|[^a-z])(?:icmp|ping)(?:v?[46])?(?=$|[^a-z])/i.test(lower)
  if (hasTcp && !hasIcmp) return 'tcp'
  if (hasIcmp && !hasTcp) return 'icmp'
  return null
}

export function detectIpFamilyTag(label: string): ProbeIpFamilyFilter | null {
  const lower = label.toLowerCase()
  const hasV6 = /(?:ipv6|(?<![a-z])v6(?![0-9])|(?:tcp|icmp|ping)v?6(?![0-9])|[\s\-_/]6$)/i.test(lower)
  const hasV4 = /(?:ipv4|(?<![a-z])v4(?![0-9])|(?:tcp|icmp|ping)v?4(?![0-9])|[\s\-_/]4$)/i.test(lower)
  if (hasV6 && !hasV4) return 'ipv6'
  if (hasV4 && !hasV6) return 'ipv4'
  return null
}

export function detectFilterCapabilities(entries: readonly NodeCardProbeEntry[]): ProbeFilterCapabilities {
  const protocols = new Set<ProbeProtocolFilter>()
  const families = new Set<ProbeIpFamilyFilter>()
  for (const entry of entries) {
    const protocol = detectProtocolTag(entry.label)
    if (protocol) protocols.add(protocol)
    const family = detectIpFamilyTag(entry.label)
    if (family) families.add(family)
  }
  return {
    hasProtocolFilter: protocols.size >= 2,
    hasIpFamilyFilter: families.size >= 2,
  }
}

export function filterProbeEntries<T extends NodeCardProbeEntry>(
  entries: readonly T[],
  options: {
    protocol?: ProbeProtocolFilter | null
    ipFamily?: ProbeIpFamilyFilter | null
  },
): T[] {
  return entries.filter((entry) => {
    if (options.protocol) {
      const tag = detectProtocolTag(entry.label) ?? 'tcp'
      if (tag !== options.protocol) return false
    }
    if (options.ipFamily) {
      const tag = detectIpFamilyTag(entry.label) ?? 'ipv4'
      if (tag !== options.ipFamily) return false
    }
    return true
  })
}

/**
 * 优先读取 lite-plus-next 透传的完整 `latency_targets`（不限 8 槽位，支持四组三网共 12+ 个目标及完整 20 格历史），
 * 老版本后端或标准 CFSM 自动回落到 8 槽位 `server.latency` + `server.history`。
 */
export function resolveServerProbeInputs(server: {
  latency: readonly GlassLatencyMetric[]
  extendedProbes?: readonly CfsmExtendedProbeTarget[]
  history: GlassHistorySummary
}): {
  entries: NodeCardProbeEntry[]
  latencySeries: FlexibleProbeSeriesMap
  packetLossSeries: FlexibleProbeSeriesMap
} {
  if (server.extendedProbes && server.extendedProbes.length > 0) {
    const entries: NodeCardProbeEntry[] = []
    const latencySeries: FlexibleProbeSeriesMap = {}
    const packetLossSeries: FlexibleProbeSeriesMap = {}
    for (const target of server.extendedProbes) {
      entries.push({
        target: target.id,
        label: target.label,
        latency: target.latency,
        packetLoss: target.packetLoss,
      })
      if (target.history.length > 0) {
        latencySeries[target.id] = target.history.map((pt) => ({
          timestamp: pt.timestamp,
          value: pt.latency,
        }))
        packetLossSeries[target.id] = target.history.map((pt) => ({
          timestamp: pt.timestamp,
          value: pt.packetLoss,
        }))
      }
    }
    return { entries, latencySeries, packetLossSeries }
  }
  return {
    entries: [...server.latency],
    latencySeries: server.history.latencySeries,
    packetLossSeries: server.history.packetLossSeries,
  }
}

/**
 * 如果多个探测目标共享相同地区前缀（例如「北京电信」「北京联通」「北京移动」或「上海-电信」「上海-联通」），
 * 抽出地区前缀作为面板副标题，并把行内名称简化为运营商短名，还原 probes.boyang.hu 的「Beijing · Carriers」+「Unicom / Telecom / Mobile」层级。
 */
export function resolveProbeGroupHeading(entries: readonly NodeCardProbeEntry[]): {
  subtitle: string
  stripPrefix: string
} {
  if (entries.length === 0) {
    return { subtitle: '', stripPrefix: '' }
  }
  const carrierSuffixes = ['联通', '电信', '移动', 'Unicom', 'Telecom', 'Mobile', 'BGP']
  const prefixes: string[] = []
  for (const entry of entries) {
    const trimmed = entry.label.trim()
    let matchedPrefix = ''
    for (const suffix of carrierSuffixes) {
      const idx = trimmed.toLowerCase().indexOf(suffix.toLowerCase())
      if (idx > 0) {
        matchedPrefix = trimmed.slice(0, idx).replace(/[\s·\-_/|]+$/g, '').trim()
        break
      }
    }
    if (matchedPrefix) prefixes.push(matchedPrefix)
  }

  if (prefixes.length >= 2 && prefixes.every((prefix) => prefix === prefixes[0])) {
    return {
      subtitle: `${prefixes[0]} · 三网`,
      stripPrefix: prefixes[0] ?? '',
    }
  }

  const tones = new Set(entries.map((entry) => classifyCarrierTone(entry.target, entry.label)))
  const carrierCount = ['unicom', 'telecom', 'mobile'].filter((tone) => tones.has(tone as CarrierTone)).length
  if (carrierCount >= 2) {
    return { subtitle: '三网 · 探测', stripPrefix: '' }
  }
  if (entries.length === 1) {
    return { subtitle: entries[0]?.label ?? '', stripPrefix: '' }
  }
  return { subtitle: '多线探测', stripPrefix: '' }
}

function cleanRowLabel(fullLabel: string, stripPrefix: string): string {
  let text = fullLabel.trim()
  if (stripPrefix && text.startsWith(stripPrefix)) {
    const rest = text.slice(stripPrefix.length).replace(/^[\s·\-_/|]+/g, '').trim()
    if (rest) text = rest
  }
  // 去掉已经由顶部筛选药丸表达的协议/IPv4/IPv6后缀，避免行内过长被截断
  const cleaned = text
    .replace(/[\s\-_/()]*(?:tcping|tcp|icmp|ping)(?:v?[46])?(?=$|[^a-z])/gi, '')
    .replace(/[\s\-_/()]*(?:ipv[46]|v[46])(?=$|[^0-9])/gi, '')
    .replace(/[\s\-_/()]+$/g, '')
    .trim()
  return cleaned || text
}

export function latencyToneClass(latency: number): string {
  if (latency <= 60) return 'is-signal-1'
  if (latency <= 100) return 'is-signal-2'
  if (latency <= 160) return 'is-signal-3 ping-signal-pattern-2'
  if (latency <= 200) return 'is-signal-4 ping-signal-pattern-3'
  return 'is-signal-5 ping-signal-pattern-4'
}

export function lossToneClass(loss: number): string {
  if (loss <= 1) return 'is-signal-1'
  if (loss <= 3) return 'is-signal-2'
  if (loss <= 6) return 'is-signal-3 ping-signal-pattern-2'
  if (loss <= 9) return 'is-signal-4 ping-signal-pattern-3'
  return 'is-signal-5 ping-signal-pattern-4'
}

function formatShortTime(timestamp: number): string {
  const ms = normalizeTimestampMilliseconds(timestamp)
  if (ms === null) return ''
  const date = new Date(ms)
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

function emptyBars(prefix: string): ProbeBarSegment[] {
  return Array.from({ length: EMPTY_PING_BAR_COUNT }, (_, index) => ({
    key: `${prefix}-empty-${index}`,
    className: 'is-empty',
  }))
}

function buildTargetBars(
  prefix: string,
  label: string,
  points: readonly GlassLatencySample[],
  tone: (value: number) => string,
  formatValue: (value: number) => string,
): ProbeBarSegment[] {
  if (points.length === 0) return emptyBars(prefix)
  return points.map((point, index) => {
    const time = formatShortTime(point.timestamp)
    if (typeof point.value === 'number' && Number.isFinite(point.value)) {
      const formatted = formatValue(point.value)
      return {
        key: `${prefix}-${point.timestamp}-${index}`,
        className: tone(point.value),
        title: time ? `${label} ${time} · ${formatted}` : `${label} · ${formatted}`,
      }
    }
    return {
      key: `${prefix}-${point.timestamp}-${index}`,
      className: 'is-gap',
      title: time ? `${label} ${time} · 无采样` : `${label} · 无采样`,
    }
  })
}

const DEFAULT_PLACEHOLDER_ENTRIES: readonly GlassLatencyMetric[] = [
  { target: 'ct', label: '电信', latency: false, packetLoss: false },
  { target: 'cm', label: '移动', latency: false, packetLoss: false },
  { target: 'cu', label: '联通', latency: false, packetLoss: false },
]

function formatCardLatency(value: GlassLatencyMetric['latency']): string {
  const formatted = formatLatency(value)
  return formatted === '-' ? '- ms' : formatted
}

function formatCardLoss(value: GlassLatencyMetric['packetLoss']): string {
  const formatted = formatProbePercent(value)
  return formatted === '-' ? '-%' : formatted
}

/**
 * 构建节点卡片底部「延迟 / 丢包」双面板的多运营商行模型。
 *
 * 排序为 电信 → 移动 → 联通 → BGP → 其余节点；
 * 当当前筛选（如 ICMP / IPv6）下没有匹配数据时，保留运营商骨架并以 20 格空色块及 `- ms` / `-%` 占位。
 */
export function buildNodeCardCarrierRows(options: {
  entries: readonly NodeCardProbeEntry[]
  placeholderEntries?: readonly NodeCardProbeEntry[]
  latencySeries: FlexibleProbeSeriesMap
  packetLossSeries: FlexibleProbeSeriesMap
  valueMode: ProbeValueMode
  maxRows: number
}): {
  subtitle: string
  rows: NodeCardCarrierRow[]
} {
  const dedupeKeyFor = (entry: NodeCardProbeEntry): string => {
    const tone = classifyCarrierTone(entry.target, entry.label)
    return tone.startsWith('other-') ? cleanRowLabel(entry.label, '') : tone
  }

  const dedupeEntries = (list: readonly NodeCardProbeEntry[]): NodeCardProbeEntry[] => {
    const seen = new Set<string>()
    const out: NodeCardProbeEntry[] = []
    for (const entry of list) {
      const key = dedupeKeyFor(entry)
      if (seen.has(key)) continue
      seen.add(key)
      out.push(entry)
    }
    return out
  }

  const matchedEntries = dedupeEntries(options.entries)
  const matchedKeys = new Set(matchedEntries.map(dedupeKeyFor))
  const placeholderBase = options.placeholderEntries && options.placeholderEntries.length > 0
    ? dedupeEntries(options.placeholderEntries)
    : (matchedEntries.length === 0 ? [...DEFAULT_PLACEHOLDER_ENTRIES] : [])

  const combined: Array<{ entry: NodeCardProbeEntry, isPlaceholder: boolean }> = [
    ...matchedEntries.map((entry) => ({ entry, isPlaceholder: false })),
    ...placeholderBase
      .filter((entry) => !matchedKeys.has(dedupeKeyFor(entry)))
      .map((entry) => ({ entry, isPlaceholder: true })),
  ]

  const sorted = combined.sort((a, b) => {
    const toneA = classifyCarrierTone(a.entry.target, a.entry.label)
    const toneB = classifyCarrierTone(b.entry.target, b.entry.label)
    return CARRIER_PRIORITY_BY_TONE[toneA] - CARRIER_PRIORITY_BY_TONE[toneB]
  })
  const visible = sorted.slice(0, Math.max(1, options.maxRows))
  const { subtitle, stripPrefix } = resolveProbeGroupHeading(visible.map((item) => item.entry))

  const rows: NodeCardCarrierRow[] = visible.map(({ entry, isPlaceholder }) => {
    const tone = classifyCarrierTone(entry.target, entry.label)
    const rowLabel = cleanRowLabel(entry.label, stripPrefix)

    if (isPlaceholder) {
      return {
        target: entry.target,
        label: rowLabel,
        fullLabel: entry.label,
        tone,
        latencyText: '- ms',
        lossText: '-%',
        latencyTitle: `${entry.label} 暂无数据`,
        lossTitle: `${entry.label} 暂无数据`,
        latencyBars: emptyBars(`lat-${entry.target}`),
        lossBars: emptyBars(`loss-${entry.target}`),
      }
    }

    const targetKey = entry.target as ProbeTarget
    const latWindow = windowAverage(options.latencySeries as ProbeSeriesMap, targetKey)
    const losWindow = windowAverage(options.packetLossSeries as ProbeSeriesMap, targetKey)
    const useLatest = options.valueMode === 'latest'

    const latencyText = useLatest || latWindow.value === null
      ? formatCardLatency(entry.latency)
      : formatCardLatency(latWindow.value)
    const lossText = useLatest || losWindow.value === null
      ? formatCardLoss(entry.packetLoss)
      : formatCardLoss(losWindow.value)

    const latencyTitle = useLatest || latWindow.samples === 0
      ? `${entry.label} 最近一次上报：${latencyText}`
      : `${entry.label} 平均延迟：按窗口内 ${latWindow.samples} 个真实采样计算`
    const lossTitle = useLatest || losWindow.samples === 0
      ? `${entry.label} 最近一次上报：${lossText}`
      : `${entry.label} 平均丢包：按窗口内 ${losWindow.samples} 个真实采样计算`

    const latPoints = probeSeriesFor(options.latencySeries as ProbeSeriesMap, targetKey)
    const losPoints = probeSeriesFor(options.packetLossSeries as ProbeSeriesMap, targetKey)

    return {
      target: entry.target,
      label: rowLabel,
      fullLabel: entry.label,
      tone,
      latencyText,
      lossText,
      latencyTitle,
      lossTitle,
      latencyBars: buildTargetBars(`lat-${entry.target}`, entry.label, latPoints, latencyToneClass, formatLatency),
      lossBars: buildTargetBars(`loss-${entry.target}`, entry.label, losPoints, lossToneClass, formatProbePercent),
    }
  })

  return { subtitle, rows }
}

export interface NodeCardReturnRoute {
  key: string
  label: string
  route: string
  ok: boolean
  tone: CarrierTone
}

function classifyRouteTone(isp: string): CarrierTone {
  const lower = isp.toLowerCase()
  if (lower.includes('电信') || lower.includes('telecom') || lower.includes('ct')) return 'telecom'
  if (lower.includes('移动') || lower.includes('mobile') || lower.includes('cm')) return 'mobile'
  if (lower.includes('联通') || lower.includes('unicom') || lower.includes('cu')) return 'unicom'
  if (lower.includes('bgp') || lower.includes('教育') || lower.includes('cernet')) return 'bgp'
  return 'other-1'
}

/**
 * 将 lite-plus-next 上报的实时回程线路按当前 IPv4/IPv6 标签筛选，并按 电信 → 移动 → 联通 排序。
 */
export function buildNodeCardReturnRoutes(
  routes: readonly import('@/types/cfsm').CfsmReturnRoute[] | undefined,
  ipFamily: ProbeIpFamilyFilter,
): NodeCardReturnRoute[] {
  if (!routes || routes.length === 0) return []
  const matched = routes.filter((item) => {
    const isV6 = /(?:^|[\s\-_])(?:ipv6|v6)$/i.test(item.isp.trim())
    return ipFamily === 'ipv6' ? isV6 : !isV6
  })
  return matched
    .map((item, index) => {
      const label = item.isp.replace(/[\s\-_]*(?:ipv6|v6|ipv4|v4)$/i, '').trim() || item.isp
      const tone = classifyRouteTone(label)
      return {
        key: `${item.isp}-${index}`,
        label,
        route: item.route,
        ok: item.ok,
        tone,
      }
    })
    .sort((a, b) => CARRIER_PRIORITY_BY_TONE[a.tone] - CARRIER_PRIORITY_BY_TONE[b.tone])
}
