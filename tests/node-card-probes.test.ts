import { describe, expect, it } from 'vitest'
import {
  buildNodeCardCarrierRows,
  buildNodeCardReturnRoutes,
  classifyCarrierTone,
  detectFilterCapabilities,
  filterProbeEntries,
  resolveProbeGroupHeading,
  resolveServerProbeInputs,
} from '@/domain/node-card-probes'
import type { GlassLatencyMetric } from '@/types/glassmorphism'

function entry(overrides: Partial<GlassLatencyMetric> & Pick<GlassLatencyMetric, 'target' | 'label'>): GlassLatencyMetric {
  return {
    latency: 50,
    packetLoss: 0,
    ...overrides,
  }
}

describe('node-card-probes (probes.boyang.hu 风格多运营商面板)', () => {
  it('按 电信 → 移动 → 联通 → BGP 顺序排序并分配对应色点', () => {
    const entries: GlassLatencyMetric[] = [
      entry({ target: 'ct', label: '电信', latency: 199, packetLoss: 0.3 }),
      entry({ target: 'cm', label: '移动', latency: 181, packetLoss: 0 }),
      entry({ target: 'cu', label: '联通', latency: 175, packetLoss: 0.3 }),
      entry({ target: 'bd', label: 'BGP', latency: 160, packetLoss: 0 }),
    ]

    const result = buildNodeCardCarrierRows({
      entries,
      latencySeries: {},
      packetLossSeries: {},
      valueMode: 'avg',
      maxRows: 4,
    })

    expect(result.rows.map((row) => [row.target, row.tone, row.label])).toEqual([
      ['ct', 'telecom', '电信'],
      ['cm', 'mobile', '移动'],
      ['cu', 'unicom', '联通'],
      ['bd', 'bgp', 'BGP'],
    ])
    expect(result.subtitle).toBe('三网 · 探测')
  })

  it('多个探测点共享城市前缀时自动提取副标题并精简行内运营商名称', () => {
    const entries: GlassLatencyMetric[] = [
      entry({ target: 'ct', label: '北京电信', latency: 199, packetLoss: 0.3 }),
      entry({ target: 'cu', label: '北京联通', latency: 175, packetLoss: 0.3 }),
      entry({ target: 'cm', label: '北京移动', latency: 181, packetLoss: 0 }),
    ]

    const heading = resolveProbeGroupHeading(entries)
    expect(heading).toEqual({ subtitle: '北京 · 三网', stripPrefix: '北京' })

    const result = buildNodeCardCarrierRows({
      entries,
      latencySeries: {},
      packetLossSeries: {},
      valueMode: 'latest',
      maxRows: 3,
    })

    expect(result.subtitle).toBe('北京 · 三网')
    expect(result.rows.map((row) => row.label)).toEqual(['电信', '移动', '联通'])
  })

  it('支持窗口均值与最新上报值切换，并原位保留空洞时间桶', () => {
    const entries: GlassLatencyMetric[] = [
      entry({ target: 'cu', label: '联通', latency: 120, packetLoss: 2.5 }),
    ]
    const latencySeries = {
      cu: [
        { timestamp: 1_700_000_000_000, value: 40 },
        { timestamp: 1_700_000_360_000, value: null },
        { timestamp: 1_700_000_720_000, value: 80 },
      ],
    }
    const packetLossSeries = {
      cu: [
        { timestamp: 1_700_000_000_000, value: 0 },
        { timestamp: 1_700_000_360_000, value: null },
        { timestamp: 1_700_000_720_000, value: 1 },
      ],
    }

    const avgView = buildNodeCardCarrierRows({
      entries,
      latencySeries,
      packetLossSeries,
      valueMode: 'avg',
      maxRows: 3,
    })
    expect(avgView.rows[0]?.latencyText).toBe('60.0 ms')
    expect(avgView.rows[0]?.lossText).toBe('0.5%')
    expect(avgView.rows[0]?.latencyBars.map((bar) => bar.className)).toEqual([
      'is-signal-1',
      'is-gap',
      'is-signal-2',
    ])

    const latestView = buildNodeCardCarrierRows({
      entries,
      latencySeries,
      packetLossSeries,
      valueMode: 'latest',
      maxRows: 3,
    })
    expect(latestView.rows[0]?.latencyText).toBe('120 ms')
    expect(latestView.rows[0]?.lossText).toBe('2.5%')
  })

  it('按标签识别 TCP/ICMP 与 IPv4/IPv6 筛选能力并正确过滤', () => {
    const entries: GlassLatencyMetric[] = [
      entry({ target: 'ct', label: '北京电信 TCP IPv4', latency: 150 }),
      entry({ target: 'cu', label: '北京联通 ICMP IPv6', latency: 165 }),
    ]

    expect(detectFilterCapabilities(entries)).toEqual({
      hasProtocolFilter: true,
      hasIpFamilyFilter: true,
    })
    expect(filterProbeEntries(entries, { protocol: 'tcp' }).map((e) => e.target)).toEqual(['ct'])
    expect(filterProbeEntries(entries, { ipFamily: 'ipv6' }).map((e) => e.target)).toEqual(['cu'])
    expect(classifyCarrierTone('node_1', '上海联通')).toBe('unicom')

    const untagged: GlassLatencyMetric[] = [
      entry({ target: 'cu', label: '北京联通', latency: 175 }),
      entry({ target: 'ct', label: '北京电信', latency: 199 }),
    ]
    expect(filterProbeEntries(untagged, { protocol: 'tcp', ipFamily: 'ipv4' })).toHaveLength(2)
    expect(filterProbeEntries(untagged, { protocol: 'icmp', ipFamily: 'ipv4' })).toEqual([])
    expect(filterProbeEntries(untagged, { protocol: 'tcp', ipFamily: 'ipv6' })).toEqual([])

    const emptyView = buildNodeCardCarrierRows({
      entries: [],
      placeholderEntries: [
        entry({ target: 'ct', label: '电信 TCP', latency: 150 }),
        entry({ target: 'node_1', label: '电信 ICMP', latency: 155 }),
        entry({ target: 'cm', label: '移动 TCP', latency: 170 }),
        entry({ target: 'node_2', label: '移动 ICMP', latency: 175 }),
        entry({ target: 'cu', label: '联通 TCP', latency: 160 }),
      ],
      latencySeries: {},
      packetLossSeries: {},
      valueMode: 'avg',
      maxRows: 4,
    })
    expect(emptyView.rows.map((row) => [row.label, row.latencyText, row.lossText])).toEqual([
      ['电信', '- ms', '-%'],
      ['移动', '- ms', '-%'],
      ['联通', '- ms', '-%'],
    ])
    expect(emptyView.rows[0]?.latencyBars).toHaveLength(20)
    expect(emptyView.rows[0]?.latencyBars.every((bar) => bar.className === 'is-empty')).toBe(true)
    expect(emptyView.rows[0]?.lossBars.every((bar) => bar.className === 'is-empty')).toBe(true)
  })

  it('实时线路按 IPv4/IPv6 筛选并按 电信 → 移动 → 联通 排序', () => {
    const routes = [
      { isp: '联通', route: 'AS9929', ok: true },
      { isp: '电信', route: 'CN2 GIA', ok: true },
      { isp: '移动', route: 'CMIN2', ok: false },
      { isp: '电信-v6', route: '163', ok: true },
    ]
    expect(buildNodeCardReturnRoutes(routes, 'ipv4').map((r) => [r.label, r.route, r.ok])).toEqual([
      ['电信', 'CN2 GIA', true],
      ['移动', 'CMIN2', false],
      ['联通', 'AS9929', true],
    ])
    expect(buildNodeCardReturnRoutes(routes, 'ipv6').map((r) => [r.label, r.route, r.ok])).toEqual([
      ['电信', '163', true],
    ])
  })

  it('严格隔离四组数据（TCP v4 / ICMP v4 / TCP v6 / ICMP v6），兼容粘连与下划线命名', () => {
    const allTargets: GlassLatencyMetric[] = [
      entry({ target: 'ct', label: '电信TCPv4', latency: 35, packetLoss: 0 }),
      entry({ target: 'cm', label: '移动TCPv4', latency: 45, packetLoss: 0 }),
      entry({ target: 'cu', label: '联通TCPv4', latency: 40, packetLoss: 0 }),
      entry({ target: 'node_1', label: '电信_ICMP_v4', latency: 32, packetLoss: 0.5 }),
      entry({ target: 'node_2', label: '移动ICMPv4', latency: 42, packetLoss: 0 }),
      entry({ target: 'node_3', label: '电信TCPv6', latency: 55, packetLoss: 0 }),
      entry({ target: 'node_4', label: '移动_icmp_v6', latency: 65, packetLoss: 1.0 }),
    ]

    const tcpV4 = filterProbeEntries(allTargets, { protocol: 'tcp', ipFamily: 'ipv4' })
    const icmpV4 = filterProbeEntries(allTargets, { protocol: 'icmp', ipFamily: 'ipv4' })
    const tcpV6 = filterProbeEntries(allTargets, { protocol: 'tcp', ipFamily: 'ipv6' })
    const icmpV6 = filterProbeEntries(allTargets, { protocol: 'icmp', ipFamily: 'ipv6' })

    expect(tcpV4.map((e) => e.label)).toEqual(['电信TCPv4', '移动TCPv4', '联通TCPv4'])
    expect(icmpV4.map((e) => e.label)).toEqual(['电信_ICMP_v4', '移动ICMPv4'])
    expect(tcpV6.map((e) => e.label)).toEqual(['电信TCPv6'])
    expect(icmpV6.map((e) => e.label)).toEqual(['移动_icmp_v6'])

    // TCP v6 只有电信有数据，移动与联通自动补空色块占位，不出现重复行
    const tcpV6View = buildNodeCardCarrierRows({
      entries: tcpV6,
      placeholderEntries: allTargets,
      latencySeries: {},
      packetLossSeries: {},
      valueMode: 'avg',
      maxRows: 4,
    })
    expect(tcpV6View.rows.map((r) => [r.label, r.latencyText, r.lossText])).toEqual([
      ['电信', '55.0 ms', '0.0%'],
      ['移动', '- ms', '-%'],
      ['联通', '- ms', '-%'],
    ])
  })

  it('支持 lite-plus-next 完整 12 目标（四组三网）与各自历史柱状图，不受 8 槽位限制', () => {
    const groups = [
      { suffix: 'TCP v4', base: 30 },
      { suffix: 'ICMP v4', base: 40 },
      { suffix: 'TCP v6', base: 50 },
      { suffix: 'ICMP v6', base: 60 },
    ]
    const carriers = ['电信', '移动', '联通']
    const extendedProbes = groups.flatMap((g, gi) => carriers.map((c, ci) => ({
      id: `t-${gi}-${ci}`,
      label: `${c} ${g.suffix}`,
      latency: g.base + ci * 5,
      packetLoss: 0,
      history: [
        { timestamp: 1_700_000_000_000, latency: g.base + ci * 5, packetLoss: 0 },
        { timestamp: 1_700_000_360_000, latency: g.base + ci * 5 + 2, packetLoss: 0 },
      ],
    })))

    const inputs = resolveServerProbeInputs({
      latency: [],
      extendedProbes,
      history: { latencySeries: {}, packetLossSeries: {} },
    })
    expect(inputs.entries).toHaveLength(12)

    const icmpV6 = filterProbeEntries(inputs.entries, { protocol: 'icmp', ipFamily: 'ipv6' })
    const icmpV6View = buildNodeCardCarrierRows({
      entries: icmpV6,
      placeholderEntries: inputs.entries,
      latencySeries: inputs.latencySeries,
      packetLossSeries: inputs.packetLossSeries,
      valueMode: 'avg',
      maxRows: 4,
    })
    expect(icmpV6View.rows.map((r) => [r.label, r.latencyText, r.latencyBars.length])).toEqual([
      ['电信', '61.0 ms', 2],
      ['移动', '66.0 ms', 2],
      ['联通', '71.0 ms', 2],
    ])
  })
})
