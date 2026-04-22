import { Position, RoutePoint, IsochroneRing, RoutingOptions, DEFAULT_OPTIONS, BoundingBox } from '../types'
import { WeatherAdapter } from '../weather/WeatherAdapter'
import { PolarTable } from '../polar/PolarTable'
import { LandGrid } from './LandGrid'

const DEG_TO_RAD = Math.PI / 180
const RAD_TO_DEG = 180 / Math.PI
/** Nautical miles per degree of latitude */
const NM_PER_DEG_LAT = 60

export interface EngineResult {
  path: RoutePoint[]
  isochrones: IsochroneRing[]
  etaUtc: Date
  distanceNm: number
}

/**
 * Isochrone-based weather routing engine.
 *
 * Algorithm:
 *   1. Start with a single-point isochrone at the departure position/time.
 *   2. For each bearing in the search space, compute the position reachable
 *      after one time step, given the wind at that point and the boat's polar.
 *   3. Prune points that are on land or dominated by others.
 *   4. Repeat until the destination is enclosed or the time limit is reached.
 *   5. Backtrack from the closest point to the destination to reconstruct the route.
 */
export class IsochroneEngine {
  private aborted = false
  private landGrid: LandGrid

  constructor(landMaskPath?: string) {
    // LandGrid silently disables itself if the mask file is not present
    this.landGrid = new LandGrid(landMaskPath)
  }

  async compute(
    start: Position,
    end: Position,
    departureTime: Date,
    weather: WeatherAdapter,
    polar: PolarTable,
    options: Partial<RoutingOptions> = {},
  ): Promise<EngineResult> {
    this.aborted = false
    const opts = { ...DEFAULT_OPTIONS, ...options }
    const stepMs = opts.timeStepMinutes * 60 * 1000
    const maxMs = opts.maxDays * 24 * 60 * 60 * 1000

    // Pre-warm weather cache for the bounding box of start→end
    const bounds = this.expandedBounds(start, end, 2) // 2° padding
    const durationHours = opts.maxDays * 24
    await weather.prefetch(bounds, departureTime, durationHours)

    // Seed: single-point isochrone at departure
    const seed: RoutePoint = {
      position: start,
      time: departureTime,
      bearing: 0,
      boatSpeed: 0,
      tws: 0,
      twd: 0,
      twa: 0,
    }

    let currentRing: IsochroneRing = [seed]
    const allIsochrones: IsochroneRing[] = [currentRing]
    let bestArrival: RoutePoint | null = null

    const elapsed = () => currentRing[0].time.getTime() - departureTime.getTime()

    while (elapsed() < maxMs && !this.aborted) {
      const nextRing: IsochroneRing = []

      for (const point of currentRing) {
        const candidates = await this.expand(point, weather, polar, opts)
        nextRing.push(...candidates)
      }

      if (nextRing.length === 0) break

      // Check if any candidate reached the destination
      for (const candidate of nextRing) {
        if (this.distanceNm(candidate.position, end) < 1.0) {
          if (!bestArrival || candidate.time < bestArrival.time) {
            bestArrival = candidate
          }
        }
      }

      if (bestArrival) break

      currentRing = this.pruneRing(nextRing, end, opts)
      allIsochrones.push(currentRing)
    }

    if (this.aborted) throw new Error('IsochroneEngine: computation aborted')
    if (!bestArrival) throw new Error('IsochroneEngine: destination not reached within time limit')

    const path = this.reconstructPath(bestArrival, end)
    const distanceNm = this.pathDistanceNm(path)

    return {
      path,
      isochrones: allIsochrones,
      etaUtc: bestArrival.time,
      distanceNm,
    }
  }

  abort(): void {
    this.aborted = true
  }

  // ─── Private methods ─────────────────────────────────────────────────────────

  private async expand(
    point: RoutePoint,
    weather: WeatherAdapter,
    polar: PolarTable,
    opts: RoutingOptions,
  ): Promise<RoutePoint[]> {
    const candidates: RoutePoint[] = []
    const stepHours = opts.timeStepMinutes / 60
    const stepMs = opts.timeStepMinutes * 60 * 1000
    const nextTime = new Date(point.time.getTime() + stepMs)

    for (let bearing = 0; bearing < 360; bearing += opts.bearingStepDeg) {
      const wind = await weather.getWind(point.position.lat, point.position.lon, point.time)
      const twa = this.calcTwa(bearing, wind.directionDeg)
      const boatSpeed = polar.getBoatSpeed(twa, wind.speedKnots)

      if (boatSpeed < 0.1) continue // effectively becalmed on this heading

      const distNm = boatSpeed * stepHours
      const nextPos = this.projectPosition(point.position, bearing, distNm)

      // Skip positions on land when avoidLand is enabled
      if (opts.avoidLand && this.landGrid.isOnLand(nextPos)) continue

      candidates.push({
        position: nextPos,
        time: nextTime,
        bearing,
        boatSpeed,
        tws: wind.speedKnots,
        twd: wind.directionDeg,
        twa,
        parent: point,
      })
    }

    return candidates
  }

  /**
   * Prune dominated candidates from a ring.
   * A point is dominated if another point in the ring can reach the destination
   * faster — i.e., is closer to the destination having used the same time.
   *
   * Simple implementation: divide the compass into sectors and keep only the
   * fastest (closest to destination) point per sector.
   */
  private pruneRing(ring: IsochroneRing, end: Position, opts: RoutingOptions): IsochroneRing {
    const sectors = Math.ceil(360 / opts.bearingStepDeg)
    const best = new Array<RoutePoint | null>(sectors).fill(null)

    for (const point of ring) {
      const bearing = this.bearingTo(point.position, end)
      const sector = Math.floor(((bearing + 360) % 360) / opts.bearingStepDeg) % sectors
      const existing = best[sector]
      if (!existing || this.distanceNm(point.position, end) < this.distanceNm(existing.position, end)) {
        best[sector] = point
      }
    }

    return best.filter((p): p is RoutePoint => p !== null)
  }

  /** Walk parent pointers back from the arrival point to reconstruct the path */
  private reconstructPath(arrival: RoutePoint, end: Position): RoutePoint[] {
    const path: RoutePoint[] = []
    let current: RoutePoint | undefined = arrival

    while (current) {
      path.unshift(current)
      current = current.parent
    }

    // Append the actual destination coordinates as the terminal waypoint,
    // giving it a time 1 step beyond the arrival ring so timestamps stay ascending.
    const last = path[path.length - 1]
    const terminalTime = new Date(last.time.getTime() + 1)
    path.push({ ...last, position: end, time: terminalTime, parent: last })

    return path
  }

  // ─── Geo helpers ─────────────────────────────────────────────────────────────

  /** Project a position by bearing and distance (rhumb line, adequate for routing steps) */
  private projectPosition(from: Position, bearingDeg: number, distNm: number): Position {
    const d = distNm / NM_PER_DEG_LAT // degrees of latitude equivalent
    const lat = from.lat + d * Math.cos(bearingDeg * DEG_TO_RAD)
    // Longitude degrees per nautical mile varies with latitude
    const lonDeg = distNm / (NM_PER_DEG_LAT * Math.cos(from.lat * DEG_TO_RAD))
    const lon = from.lon + lonDeg * Math.sin(bearingDeg * DEG_TO_RAD)
    return { lat, lon }
  }

  private distanceNm(a: Position, b: Position): number {
    const dlat = (b.lat - a.lat) * NM_PER_DEG_LAT
    const dlon = (b.lon - a.lon) * NM_PER_DEG_LAT * Math.cos(((a.lat + b.lat) / 2) * DEG_TO_RAD)
    return Math.sqrt(dlat * dlat + dlon * dlon)
  }

  private bearingTo(from: Position, to: Position): number {
    const dLon = (to.lon - from.lon) * DEG_TO_RAD
    const lat1 = from.lat * DEG_TO_RAD
    const lat2 = to.lat * DEG_TO_RAD
    const y = Math.sin(dLon) * Math.cos(lat2)
    const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon)
    return ((Math.atan2(y, x) * RAD_TO_DEG) + 360) % 360
  }

  /** True wind angle: positive = starboard tack, negative = port tack */
  private calcTwa(courseDeg: number, twdDeg: number): number {
    let twa = twdDeg - courseDeg
    if (twa > 180) twa -= 360
    if (twa < -180) twa += 360
    return twa
  }

  private pathDistanceNm(path: RoutePoint[]): number {
    let total = 0
    for (let i = 1; i < path.length; i++) {
      total += this.distanceNm(path[i - 1].position, path[i].position)
    }
    return total
  }

  private expandedBounds(start: Position, end: Position, paddingDeg: number): BoundingBox {
    return {
      minLat: Math.min(start.lat, end.lat) - paddingDeg,
      maxLat: Math.max(start.lat, end.lat) + paddingDeg,
      minLon: Math.min(start.lon, end.lon) - paddingDeg,
      maxLon: Math.max(start.lon, end.lon) + paddingDeg,
    }
  }
}
