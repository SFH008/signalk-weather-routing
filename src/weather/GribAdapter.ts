import * as fs from 'fs'
import { BoundingBox, WindVector } from '../types'
import { WeatherAdapter } from './WeatherAdapter'

// eslint-disable-next-line @typescript-eslint/no-var-requires
const grib2 = require('grib2-simple') as (buf: Buffer) => Grib2Record[]

interface Grib2Record {
  referenceTimestamp: number
  forecastTimestamp: number
  getValue(lon: number, lat: number): number
  sections: {
    section4: {
      data: {
        productDefinitionTemplate: {
          parameterCategory: number
          parameterNumber: number
        }
      }
    }
  }
}

// GFS GRIB2 discipline 0, category 2 (momentum):
//   parameterNumber 2 = U-component of wind (m/s, east-positive)
//   parameterNumber 3 = V-component of wind (m/s, north-positive)
const PARAM_CAT_MOMENTUM = 2
const PARAM_U_WIND = 2
const PARAM_V_WIND = 3
const MS_TO_KNOTS = 1.94384

interface TimeStep {
  forecastTimestamp: number
  uRecord: Grib2Record
  vRecord: Grib2Record
}

/**
 * GribAdapter — reads wind from a locally stored GFS GRIB2 file.
 *
 * Uses grib2-simple (pure JS, no Java/native deps).
 * Supports GFS GRIB2 with U and V 10m wind components.
 *
 * Workflow:
 *   const adapter = new GribAdapter()
 *   await adapter.loadFile('/path/to/gfs.grib2')
 *   const wind = await adapter.getWind(lat, lon, time)
 */
export class GribAdapter implements WeatherAdapter {
  readonly sourceName = 'GRIB2 (local file)'

  private timeSteps: TimeStep[] = []
  private filePath: string | null = null

  /** Load and parse a GRIB2 file. Throws if no U/V wind records found. */
  async loadFile(filePath: string): Promise<void> {
    if (!fs.existsSync(filePath)) {
      throw new Error(`GribAdapter: file not found: ${filePath}`)
    }

    const buffer = fs.readFileSync(filePath)
    const records = grib2(buffer)

    if (!records || records.length === 0) {
      throw new Error(`GribAdapter: no records found in ${filePath}`)
    }

    const uByTime = new Map<number, Grib2Record>()
    const vByTime = new Map<number, Grib2Record>()

    for (const record of records) {
      const tmpl = record.sections.section4.data.productDefinitionTemplate
      if (tmpl.parameterCategory !== PARAM_CAT_MOMENTUM) continue
      if (tmpl.parameterNumber === PARAM_U_WIND) uByTime.set(record.forecastTimestamp, record)
      else if (tmpl.parameterNumber === PARAM_V_WIND) vByTime.set(record.forecastTimestamp, record)
    }

    if (uByTime.size === 0 || vByTime.size === 0) {
      throw new Error(
        `GribAdapter: ${filePath} has no U/V wind records. ` +
        `Ensure it includes 10m wind components (discipline 0, category 2, param 2+3).`,
      )
    }

    this.timeSteps = []
    for (const [ts, uRecord] of uByTime) {
      const vRecord = vByTime.get(ts)
      if (vRecord) this.timeSteps.push({ forecastTimestamp: ts, uRecord, vRecord })
    }

    if (this.timeSteps.length === 0) {
      throw new Error(`GribAdapter: no paired U+V time steps found in ${filePath}`)
    }

    this.timeSteps.sort((a, b) => a.forecastTimestamp - b.forecastTimestamp)
    this.filePath = filePath
  }

  /**
   * prefetch() validates time coverage — data is already loaded via loadFile().
   * No network calls or additional parsing needed.
   */
  async prefetch(_bounds: BoundingBox, startTime: Date, durationHours: number): Promise<void> {
    if (this.timeSteps.length === 0) {
      throw new Error('GribAdapter: no file loaded — call loadFile() first')
    }
    const endTime = new Date(startTime.getTime() + durationHours * 3_600_000)
    const first = new Date(this.timeSteps[0].forecastTimestamp)
    const last = new Date(this.timeSteps[this.timeSteps.length - 1].forecastTimestamp)

    if (startTime < first || endTime > last) {
      console.warn(
        `GribAdapter: time window [${startTime.toISOString()} → ${endTime.toISOString()}] ` +
        `extends beyond GRIB coverage [${first.toISOString()} → ${last.toISOString()}]. ` +
        `Wind will be clamped at edges.`,
      )
    }
  }

  /** Wind at position and time. Linearly interpolates between time steps. */
  async getWind(lat: number, lon: number, time: Date): Promise<WindVector> {
    if (this.timeSteps.length === 0) {
      throw new Error('GribAdapter: no GRIB file loaded — call loadFile() first')
    }

    const ts = time.getTime()
    const [lo, hi] = this.bracketTimeSteps(ts)

    if (lo === hi) {
      return this.uvToWind(this.timeSteps[lo].uRecord, this.timeSteps[lo].vRecord, lon, lat)
    }

    const stepLo = this.timeSteps[lo]
    const stepHi = this.timeSteps[hi]
    const frac = (ts - stepLo.forecastTimestamp) / (stepHi.forecastTimestamp - stepLo.forecastTimestamp)

    // Interpolate via U/V components — avoids 0°/360° direction wrap issues
    const uLo = stepLo.uRecord.getValue(lon, lat)
    const vLo = stepLo.vRecord.getValue(lon, lat)
    const uHi = stepHi.uRecord.getValue(lon, lat)
    const vHi = stepHi.vRecord.getValue(lon, lat)

    const u = uLo + frac * (uHi - uLo)
    const v = vLo + frac * (vHi - vLo)

    return this.uvComponentsToWind(u, v)
  }

  // ─── Accessors ──────────────────────────────────────────────────────────────

  get isLoaded(): boolean { return this.timeSteps.length > 0 }
  get timeStepCount(): number { return this.timeSteps.length }
  get loadedFile(): string | null { return this.filePath }

  get forecastRange(): { start: Date; end: Date } | null {
    if (this.timeSteps.length === 0) return null
    return {
      start: new Date(this.timeSteps[0].forecastTimestamp),
      end: new Date(this.timeSteps[this.timeSteps.length - 1].forecastTimestamp),
    }
  }

  // ─── Private helpers ────────────────────────────────────────────────────────

  private uvToWind(uRec: Grib2Record, vRec: Grib2Record, lon: number, lat: number): WindVector {
    return this.uvComponentsToWind(uRec.getValue(lon, lat), vRec.getValue(lon, lat))
  }

  private uvComponentsToWind(u: number, v: number): WindVector {
    const speedKnots = Math.sqrt(u * u + v * v) * MS_TO_KNOTS
    const directionDeg = ((Math.atan2(-u, -v) * 180) / Math.PI + 360) % 360
    return { speedKnots, directionDeg }
  }

  private bracketTimeSteps(ts: number): [number, number] {
    const n = this.timeSteps.length
    if (ts <= this.timeSteps[0].forecastTimestamp) return [0, 0]
    if (ts >= this.timeSteps[n - 1].forecastTimestamp) return [n - 1, n - 1]
    let lo = 0, hi = n - 1
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2)
      if (this.timeSteps[mid].forecastTimestamp <= ts) lo = mid; else hi = mid
    }
    return [lo, hi]
  }
}
