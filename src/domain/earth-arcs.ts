export interface GeoArcCluster {
  id: string
  coord: [number, number]
  servers: number
  onlineServers: number
}

export interface GeoFlowArc {
  id: string
  startLat: number
  startLng: number
  endLat: number
  endLng: number
  online: boolean
  initialGap: number
  animateTime: number
}

const CHINA_HUB_COORD: [number, number] = [35.8617, 104.1954]
const MAX_ARCS = 18

function sameCoord(a: [number, number], b: [number, number]): boolean {
  return Math.abs(a[0] - b[0]) < 0.05 && Math.abs(a[1] - b[1]) < 0.05
}

/**
 * 为地球仪 / 世界地图上的节点聚类生成确定性的流光弧线拓扑：
 * - 多节点时以在线节点最多的聚类为枢纽向其它地区放射，并补充相邻聚类间的骨干连线；
 * - 单节点时从默认中心点连向该节点，保证流光线始终可见；
 * - 总数封顶 18 条，错开初相位与动画周期，兼顾观感与帧率。
 */
export function buildGeoFlowArcs(clusters: readonly GeoArcCluster[]): GeoFlowArc[] {
  if (clusters.length === 0) return []

  if (clusters.length === 1) {
    const only = clusters[0]!
    if (sameCoord(CHINA_HUB_COORD, only.coord)) return []
    return [{
      id: `hub->${only.id}`,
      startLat: CHINA_HUB_COORD[0],
      startLng: CHINA_HUB_COORD[1],
      endLat: only.coord[0],
      endLng: only.coord[1],
      online: only.onlineServers > 0,
      initialGap: 0.15,
      animateTime: 2600,
    }]
  }

  const sorted = [...clusters].sort((a, b) => (
    (b.onlineServers - a.onlineServers) || (b.servers - a.servers) || a.id.localeCompare(b.id)
  ))
  const hub = sorted[0]!
  const seen = new Set<string>()
  const arcs: GeoFlowArc[] = []

  const pushArc = (from: GeoArcCluster, to: GeoArcCluster) => {
    if (arcs.length >= MAX_ARCS) return
    if (from.id === to.id || sameCoord(from.coord, to.coord)) return
    const key = from.id < to.id ? `${from.id}|${to.id}` : `${to.id}|${from.id}`
    if (seen.has(key)) return
    seen.add(key)
    const index = arcs.length
    arcs.push({
      id: `${from.id}->${to.id}`,
      startLat: from.coord[0],
      startLng: from.coord[1],
      endLat: to.coord[0],
      endLng: to.coord[1],
      online: from.onlineServers > 0 && to.onlineServers > 0,
      initialGap: Number(((index * 0.23) % 1).toFixed(2)),
      animateTime: 2200 + (index % 5) * 300,
    })
  }

  for (let i = 1; i < sorted.length; i += 1) {
    pushArc(hub, sorted[i]!)
  }
  for (let i = 1; i < sorted.length - 1; i += 1) {
    pushArc(sorted[i]!, sorted[i + 1]!)
  }

  return arcs
}
