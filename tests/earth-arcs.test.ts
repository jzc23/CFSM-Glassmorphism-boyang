import { describe, expect, it } from 'vitest'
import { buildGeoFlowArcs } from '@/domain/earth-arcs'

describe('earth-arcs (地球仪节点流光线拓扑)', () => {
  it('空节点不生成流光线', () => {
    expect(buildGeoFlowArcs([])).toEqual([])
  })

  it('单节点地区从默认中心连向该节点', () => {
    const arcs = buildGeoFlowArcs([
      { id: 'US', coord: [37.09, -95.71], servers: 2, onlineServers: 2 },
    ])
    expect(arcs).toHaveLength(1)
    expect(arcs[0]).toMatchObject({
      id: 'hub->US',
      endLat: 37.09,
      endLng: -95.71,
      online: true,
    })
  })

  it('多节点地区以在线最多的聚类为枢纽放射并补充骨干连线，总数不超过 18', () => {
    const clusters = [
      { id: 'HK', coord: [22.32, 114.17] as [number, number], servers: 5, onlineServers: 5 },
      { id: 'JP', coord: [35.68, 139.69] as [number, number], servers: 3, onlineServers: 3 },
      { id: 'US', coord: [37.09, -95.71] as [number, number], servers: 2, onlineServers: 2 },
      { id: 'SG', coord: [1.35, 103.82] as [number, number], servers: 1, onlineServers: 0 },
    ]
    const arcs = buildGeoFlowArcs(clusters)
    expect(arcs.length).toBe(5)
    expect(arcs[0]?.id).toBe('HK->JP')
    expect(arcs.find((a) => a.id === 'HK->SG')?.online).toBe(false)
    expect(arcs.every((a) => a.animateTime >= 2200 && a.initialGap >= 0 && a.initialGap < 1)).toBe(true)
  })
})
