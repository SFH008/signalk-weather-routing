import { BoundingBox, WindVector } from '../types'
import { WeatherAdapter } from './WeatherAdapter'

/**
 * GribAdapter — reads wind data from a parsed GRIB2 file.
 *
 * Phase 1 stub. Full implementation in Phase 2.
 *
 * Will use grib2-simple (pure JS, no Java dependency) to parse GFS GRIB2 files
 * and expose the same WeatherAdapter interface as OpenMeteoAdapter.
 */
export class GribAdapter implements WeatherAdapter {
  readonly sourceName = 'GRIB2 (local file)'

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async prefetch(_bounds: BoundingBox, _startTime: Date, _durationHours: number): Promise<void> {
    throw new Error('GribAdapter: not yet implemented — use OpenMeteoAdapter for now')
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async getWind(_lat: number, _lon: number, _time: Date): Promise<WindVector> {
    throw new Error('GribAdapter: not yet implemented')
  }
}
