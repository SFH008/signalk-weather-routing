/**
 * Integration test: OpenMeteoAdapter → IsochroneEngine → route
 *
 * This test makes REAL HTTP calls to api.open-meteo.com.
 * It is skipped in CI (no network) and run locally with:
 *   npm run test:integration
 *
 * It verifies the full pipeline:
 *   1. OpenMeteoAdapter prefetches wind for a North Sea bounding box
 *   2. IsochroneEngine computes a route using the J53 polar
 *   3. The result is a valid route with correct structure
 *
 * Reference passage: Copenhagen (Øresund) → Aalborg (Limfjord entrance)
 *   ~142 nm, typical 24–36 hour passage for a J53 in 10–15 kts
 */

// Skip in CI unless explicitly enabled
const RUN_INTEGRATION = process.env.RUN_INTEGRATION === '1'
const maybeDescribe = RUN_INTEGRATION ? describe : describe.skip

import * as fs from 'fs'
import * as path from 'path'
import { OpenMeteoAdapter } from '../src/weather/OpenMeteoAdapter'
import { IsochroneEngine } from '../src/engine/IsochroneEngine'
import { PolarTable } from '../src/polar/PolarTable'

const polContent = fs.readFileSync(path.join(__dirname, 'fixtures/j53.pol'), 'utf8')

maybeDescribe('Integration: OpenMeteoAdapter + IsochroneEngine (live API)', () => {
  // Allow up to 2 minutes for live API + computation
  jest.setTimeout(120_000)

  it('computes a route from Copenhagen to Aalborg using live wind data', async () => {
    const polar = PolarTable.fromPolFile(polContent, 'j53')
    const weather = new OpenMeteoAdapter()
    const engine = new IsochroneEngine()

    const start = { lat: 55.683, lon: 12.571 } // Øresund, north of Copenhagen
    const end   = { lat: 56.976, lon:  9.861 } // Limfjord entrance, Hals

    // Use a near-future departure so the forecast is fresh
    const now = new Date()
    now.setMinutes(0, 0, 0) // round to current hour
    now.setHours(now.getHours() + 1) // depart next hour

    console.log(`Departure: ${now.toISOString()}`)
    console.log(`Route: ${start.lat}°N ${start.lon}°E → ${end.lat}°N ${end.lon}°E`)

    const result = await engine.compute(start, end, now, weather, polar, {
      timeStepMinutes: 60,
      maxDays: 5,
      bearingStepDeg: 5,
      avoidLand: false, // land avoidance disabled until LandGrid is wired in
    })

    console.log(`ETA: ${result.etaUtc.toISOString()}`)
    console.log(`Distance: ${result.distanceNm.toFixed(1)} nm`)
    console.log(`Path points: ${result.path.length}`)
    console.log(`Isochrone rings: ${result.isochrones.length}`)

    // ── Structural assertions ─────────────────────────────────────────────────

    expect(result.path.length).toBeGreaterThanOrEqual(2)
    expect(result.distanceNm).toBeGreaterThan(50)   // at least 50 nm computed
    expect(result.distanceNm).toBeLessThan(400)     // sanity cap
    expect(result.isochrones.length).toBeGreaterThan(0)

    // ETA must be in the future
    expect(result.etaUtc.getTime()).toBeGreaterThan(now.getTime())

    // Path starts at departure
    expect(result.path[0].position.lat).toBeCloseTo(start.lat, 2)
    expect(result.path[0].position.lon).toBeCloseTo(start.lon, 2)

    // Timestamps strictly ascending
    for (let i = 1; i < result.path.length; i++) {
      expect(result.path[i].time.getTime()).toBeGreaterThan(
        result.path[i - 1].time.getTime(),
      )
    }

    // All path points have valid wind and speed data
    for (const pt of result.path.slice(0, -1)) { // last point is destination stub
      expect(pt.tws).toBeGreaterThanOrEqual(0)
      expect(pt.twd).toBeGreaterThanOrEqual(0)
      expect(pt.twd).toBeLessThan(360)
      expect(pt.boatSpeed).toBeGreaterThanOrEqual(0)
      expect(pt.boatSpeed).toBeLessThan(30) // a J53 won't do 30 kts
    }

    // Passage time is plausible: 50–200 hours for 142 nm
    const passageHours =
      (result.etaUtc.getTime() - now.getTime()) / 3_600_000
    console.log(`Passage time: ${passageHours.toFixed(1)} hours`)
    expect(passageHours).toBeGreaterThan(5)
    expect(passageHours).toBeLessThan(200)
  })
})

// ── Always-run sanity test (no network) ──────────────────────────────────────

describe('Integration: OpenMeteoAdapter (no network — structure only)', () => {
  it('adapter has the correct WeatherAdapter shape', () => {
    const adapter = new OpenMeteoAdapter()
    expect(typeof adapter.prefetch).toBe('function')
    expect(typeof adapter.getWind).toBe('function')
    expect(typeof adapter.sourceName).toBe('string')
  })
})
