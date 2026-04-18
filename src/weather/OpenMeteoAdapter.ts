import axios from 'axios'
import { BoundingBox, WindVector } from '../types'
import { WeatherAdapter } from './WeatherAdapter'

const OPEN_METEO_BASE = 'https://api.open-meteo.com/v1/forecast'
/** Grid spacing for prefetch. Open-Meteo native GFS resolution is ~0.25° */
const GRID_SPACING_DEG = 0.25

interface HourlyWindData {
  time: string[]
  wind_speed_10m: number[]
  wind_direction_10m: number[]
}

/** Cached time-series for a single grid point */
interface GridPointCache {
  times: Date[]
  speeds: number[] // knots
  directions: number[] // degrees true
}

/**
 * Fetches wind data from the Open-Meteo free API.
 *
 * Strategy:
 *   1. prefetch() generates a regular lat/lon grid over the routing area.
 *   2. One API call per grid point retrieves the full hourly time-series.
 *   3. getWind() bilinearly interpolates from the 4 surrounding grid points,
 *      then linearly interpolates between the two bracketing hourly steps.
 *
 * Rate limit: 10,000 calls/day on the free tier.
 * A typical North Sea passage prefetch (~64 grid points) = 64 calls.
 */
export class OpenMeteoAdapter implements WeatherAdapter {
  readonly sourceName = 'Open-Meteo (GFS/ICON)'

  /** cache key: "lat,lon" → GridPointCache */
  private cache = new Map<string, GridPointCache>()
  private prefetchedBounds: BoundingBox | null = null

  async prefetch(bounds: BoundingBox, startTime: Date, durationHours: number): Promise<void> {
    this.cache.clear()
    this.prefetchedBounds = bounds

    const gridPoints = this.generateGrid(bounds)
    const forecastDays = Math.min(16, Math.ceil(durationHours / 24) + 1)

    // Fetch all grid points in parallel, with a concurrency cap to be polite
    const BATCH_SIZE = 10
    for (let i = 0; i < gridPoints.length; i += BATCH_SIZE) {
      const batch = gridPoints.slice(i, i + BATCH_SIZE)
      await Promise.all(batch.map((p) => this.fetchPoint(p.lat, p.lon, forecastDays)))
    }
  }

  async getWind(lat: number, lon: number, time: Date): Promise<WindVector> {
    // Find 4 surrounding grid points
    const latLo = Math.floor(lat / GRID_SPACING_DEG) * GRID_SPACING_DEG
    const latHi = latLo + GRID_SPACING_DEG
    const lonLo = Math.floor(lon / GRID_SPACING_DEG) * GRID_SPACING_DEG
    const lonHi = lonLo + GRID_SPACING_DEG

    const corners = [
      { lat: latLo, lon: lonLo },
      { lat: latLo, lon: lonHi },
      { lat: latHi, lon: lonLo },
      { lat: latHi, lon: lonHi },
    ]

    // Fetch any missing corners (may happen at bounding box edges)
    await Promise.all(
      corners
        .filter((c) => !this.cache.has(this.cacheKey(c.lat, c.lon)))
        .map((c) => this.fetchPoint(c.lat, c.lon, 7)),
    )

    // Bilinear interpolation weights
    const latFrac =
      latHi === latLo ? 0 : (lat - latLo) / (latHi - latLo)
    const lonFrac =
      lonHi === lonLo ? 0 : (lon - lonLo) / (lonHi - lonLo)

    const [w00, w01, w10, w11] = [
      (1 - latFrac) * (1 - lonFrac),
      (1 - latFrac) * lonFrac,
      latFrac * (1 - lonFrac),
      latFrac * lonFrac,
    ]

    const winds = await Promise.all(corners.map((c) => this.interpolateTime(c.lat, c.lon, time)))

    // Weighted average of U and V components (not direction directly — avoids 359°/1° wrap issues)
    const us = winds.map((w) => w.u)
    const vs = winds.map((w) => w.v)
    const u = us[0] * w00 + us[1] * w01 + us[2] * w10 + us[3] * w11
    const v = vs[0] * w00 + vs[1] * w01 + vs[2] * w10 + vs[3] * w11

    const speedKnots = Math.sqrt(u * u + v * v)
    // atan2 gives direction wind is blowing TO; meteorological convention is FROM
    const directionDeg = (Math.atan2(-u, -v) * 180) / Math.PI
    const normalised = (directionDeg + 360) % 360

    return { speedKnots, directionDeg: normalised }
  }

  // ─── Private helpers ─────────────────────────────────────────────────────────

  private async fetchPoint(lat: number, lon: number, forecastDays: number): Promise<void> {
    const key = this.cacheKey(lat, lon)
    if (this.cache.has(key)) return

    const url =
      `${OPEN_METEO_BASE}?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
      `&hourly=wind_speed_10m,wind_direction_10m` +
      `&wind_speed_unit=kn` +
      `&forecast_days=${forecastDays}` +
      `&format=json`

    const response = await axios.get<{ hourly: HourlyWindData }>(url, { timeout: 10_000 })
    const { time, wind_speed_10m, wind_direction_10m } = response.data.hourly

    this.cache.set(key, {
      times: time.map((t) => new Date(t)),
      speeds: wind_speed_10m,
      directions: wind_direction_10m,
    })
  }

  /** Interpolate between the two hourly brackets at a single grid point, returning U/V */
  private async interpolateTime(
    lat: number,
    lon: number,
    time: Date,
  ): Promise<{ u: number; v: number }> {
    const key = this.cacheKey(lat, lon)
    const data = this.cache.get(key)
    if (!data) {
      // Fallback fetch if somehow missing
      await this.fetchPoint(lat, lon, 7)
      return this.interpolateTime(lat, lon, time)
    }

    const ts = time.getTime()
    const times = data.times.map((t) => t.getTime())

    let lo = 0
    let hi = times.length - 1

    if (ts <= times[0]) {
      lo = 0; hi = 0
    } else if (ts >= times[hi]) {
      lo = hi; hi = hi
    } else {
      while (hi - lo > 1) {
        const mid = Math.floor((lo + hi) / 2)
        if (times[mid] <= ts) lo = mid; else hi = mid
      }
    }

    const frac = times[hi] === times[lo] ? 0 : (ts - times[lo]) / (times[hi] - times[lo])

    const speed = data.speeds[lo] * (1 - frac) + data.speeds[hi] * frac
    const dir = this.lerpAngle(data.directions[lo], data.directions[hi], frac)

    // Convert speed + meteorological direction → U (east) / V (north)
    const rad = (dir * Math.PI) / 180
    return { u: -speed * Math.sin(rad), v: -speed * Math.cos(rad) }
  }

  /** Angle interpolation that handles the 0°/360° wrap correctly */
  private lerpAngle(a: number, b: number, t: number): number {
    let diff = b - a
    if (diff > 180) diff -= 360
    if (diff < -180) diff += 360
    return (a + diff * t + 360) % 360
  }

  private generateGrid(bounds: BoundingBox): Array<{ lat: number; lon: number }> {
    const points: Array<{ lat: number; lon: number }> = []
    const latStart = Math.floor(bounds.minLat / GRID_SPACING_DEG) * GRID_SPACING_DEG
    const lonStart = Math.floor(bounds.minLon / GRID_SPACING_DEG) * GRID_SPACING_DEG

    for (let lat = latStart; lat <= bounds.maxLat + GRID_SPACING_DEG; lat += GRID_SPACING_DEG) {
      for (let lon = lonStart; lon <= bounds.maxLon + GRID_SPACING_DEG; lon += GRID_SPACING_DEG) {
        points.push({ lat: +lat.toFixed(4), lon: +lon.toFixed(4) })
      }
    }
    return points
  }

  private cacheKey(lat: number, lon: number): string {
    return `${lat.toFixed(4)},${lon.toFixed(4)}`
  }
}
