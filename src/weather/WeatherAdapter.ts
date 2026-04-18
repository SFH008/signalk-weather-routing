import { BoundingBox, WindVector } from '../types'

/**
 * Strategy interface for weather data providers.
 * The isochrone engine depends only on this interface —
 * swap OpenMeteoAdapter for GribAdapter with zero engine changes.
 */
export interface WeatherAdapter {
  /**
   * Pre-warm the cache for a given area and time window.
   * Called once before routing computation begins.
   * Implementations should batch-fetch all required data here.
   */
  prefetch(bounds: BoundingBox, startTime: Date, durationHours: number): Promise<void>

  /**
   * Get wind at a specific position and UTC time.
   * After prefetch(), this must be synchronous-fast (cache hit).
   */
  getWind(lat: number, lon: number, time: Date): Promise<WindVector>

  /** Human-readable description of the data source, for logging */
  readonly sourceName: string
}
