import axios from 'axios'
import MockAdapter from 'axios-mock-adapter'
import { OpenMeteoAdapter } from '../src/weather/OpenMeteoAdapter'
import { BoundingBox } from '../src/types'

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Build a minimal valid Open-Meteo hourly response for a given lat/lon */
function makeResponse(opts: {
  speeds?: number[]
  directions?: number[]
  hours?: number
  baseTime?: string
}) {
  const hours = opts.hours ?? 48
  const baseTime = opts.baseTime ?? '2025-04-20T00:00'
  const base = new Date(baseTime + ':00Z')

  const time = Array.from({ length: hours }, (_, i) => {
    const d = new Date(base.getTime() + i * 3600_000)
    return d.toISOString().slice(0, 16) // "2025-04-20T01:00"
  })

  const speeds = opts.speeds ?? Array(hours).fill(10)      // 10 kts constant
  const directions = opts.directions ?? Array(hours).fill(225) // SW constant

  return {
    hourly: {
      time,
      wind_speed_10m: speeds,
      wind_direction_10m: directions,
    },
  }
}

/** Tiny bounding box — 1 grid cell at 0.25° spacing produces just 4 grid points */
const SMALL_BOX: BoundingBox = {
  minLat: 55.00,
  maxLat: 55.25,
  minLon: 10.00,
  maxLon: 10.25,
}

const DEPARTURE = new Date('2025-04-20T06:00:00Z')

// ─── Test suite ───────────────────────────────────────────────────────────────

describe('OpenMeteoAdapter', () => {
  let mock: MockAdapter
  let adapter: OpenMeteoAdapter

  beforeEach(() => {
    mock = new MockAdapter(axios)
    adapter = new OpenMeteoAdapter()
    // Default: all requests return 10 kts from 225° (SW)
    mock.onGet(/api\.open-meteo\.com/).reply(200, makeResponse({}))
  })

  afterEach(() => {
    mock.restore()
  })

  // ── prefetch ──────────────────────────────────────────────────────────────

  describe('prefetch()', () => {
    it('makes at least one HTTP request per grid point', async () => {
      await adapter.prefetch(SMALL_BOX, DEPARTURE, 24)
      // SMALL_BOX at 0.25° spacing → corner grid points ≥ 4 requests
      expect(mock.history.get.length).toBeGreaterThanOrEqual(4)
    })

    it('all requests go to api.open-meteo.com', async () => {
      await adapter.prefetch(SMALL_BOX, DEPARTURE, 24)
      for (const req of mock.history.get) {
        expect(req.url).toContain('api.open-meteo.com')
      }
    })

    it('requests wind_speed_10m and wind_direction_10m', async () => {
      await adapter.prefetch(SMALL_BOX, DEPARTURE, 24)
      const url = mock.history.get[0].url ?? ''
      expect(url).toContain('wind_speed_10m')
      expect(url).toContain('wind_direction_10m')
    })

    it('requests speeds in knots', async () => {
      await adapter.prefetch(SMALL_BOX, DEPARTURE, 24)
      const url = mock.history.get[0].url ?? ''
      expect(url).toContain('wind_speed_unit=kn')
    })

    it('does not make duplicate requests for the same grid point', async () => {
      await adapter.prefetch(SMALL_BOX, DEPARTURE, 24)
      const firstCount = mock.history.get.length
      await adapter.prefetch(SMALL_BOX, DEPARTURE, 24)
      // Second prefetch clears cache and re-fetches, so count doubles
      // But within a single prefetch there should be no duplicates
      // Verify by checking unique URLs in the first prefetch
      const urls = mock.history.get.slice(0, firstCount).map((r) => r.url)
      const unique = new Set(urls)
      expect(unique.size).toBe(firstCount)
    })

    it('handles a larger bounding box with more grid points', async () => {
      const bigBox: BoundingBox = {
        minLat: 55.0, maxLat: 57.0,  // 2°
        minLon: 10.0, maxLon: 12.0,  // 2°
      }
      await adapter.prefetch(bigBox, DEPARTURE, 24)
      // At 0.25° spacing, 2° → 9 lat points × 9 lon points = 81 grid points
      expect(mock.history.get.length).toBeGreaterThanOrEqual(64)
    })
  })

  // ── getWind ────────────────────────────────────────────────────────────────

  describe('getWind() — after prefetch', () => {
    beforeEach(async () => {
      await adapter.prefetch(SMALL_BOX, DEPARTURE, 48)
    })

    it('returns a WindVector with speedKnots and directionDeg', async () => {
      const wind = await adapter.getWind(55.1, 10.1, DEPARTURE)
      expect(wind).toHaveProperty('speedKnots')
      expect(wind).toHaveProperty('directionDeg')
    })

    it('speedKnots is non-negative', async () => {
      const wind = await adapter.getWind(55.1, 10.1, DEPARTURE)
      expect(wind.speedKnots).toBeGreaterThanOrEqual(0)
    })

    it('directionDeg is in [0, 360)', async () => {
      const wind = await adapter.getWind(55.1, 10.1, DEPARTURE)
      expect(wind.directionDeg).toBeGreaterThanOrEqual(0)
      expect(wind.directionDeg).toBeLessThan(360)
    })

    it('returns approximately the mocked speed for a constant wind field', async () => {
      const wind = await adapter.getWind(55.1, 10.1, DEPARTURE)
      expect(wind.speedKnots).toBeCloseTo(10, 0) // within 1 kt
    })

    it('returns approximately the mocked direction for a constant wind field', async () => {
      const wind = await adapter.getWind(55.1, 10.1, DEPARTURE)
      expect(wind.directionDeg).toBeCloseTo(225, 5) // within 5°
    })

    it('result is consistent across small position offsets (smooth interpolation)', async () => {
      const w1 = await adapter.getWind(55.10, 10.10, DEPARTURE)
      const w2 = await adapter.getWind(55.12, 10.12, DEPARTURE)
      // Both interpolated from the same constant-wind grid — should be nearly identical
      expect(Math.abs(w1.speedKnots - w2.speedKnots)).toBeLessThan(0.5)
      expect(Math.abs(w1.directionDeg - w2.directionDeg)).toBeLessThan(5)
    })
  })

  // ── temporal interpolation ─────────────────────────────────────────────────

  describe('getWind() — temporal interpolation', () => {
    it('interpolates speed linearly between two hourly steps', async () => {
      // Hour 0 = 8 kts, hour 1 = 12 kts. At T+30min should be ~10 kts.
      const speeds = Array(48).fill(8)
      speeds[1] = 12
      mock.reset()
      mock.onGet(/api\.open-meteo\.com/).reply(200, makeResponse({ speeds }))

      await adapter.prefetch(SMALL_BOX, DEPARTURE, 24)

      const t0 = new Date('2025-04-20T00:00:00Z')
      const tHalf = new Date('2025-04-20T00:30:00Z')

      const w0 = await adapter.getWind(55.1, 10.1, t0)
      const wH = await adapter.getWind(55.1, 10.1, tHalf)

      expect(w0.speedKnots).toBeCloseTo(8, 0)
      expect(wH.speedKnots).toBeCloseTo(10, 0)
    })

    it('clamps to first hour when time is before forecast start', async () => {
      await adapter.prefetch(SMALL_BOX, DEPARTURE, 24)
      const tBefore = new Date('2025-01-01T00:00:00Z') // well before mock data
      const wind = await adapter.getWind(55.1, 10.1, tBefore)
      expect(wind.speedKnots).toBeCloseTo(10, 0)
    })

    it('clamps to last hour when time is after forecast end', async () => {
      await adapter.prefetch(SMALL_BOX, DEPARTURE, 24)
      const tAfter = new Date('2099-01-01T00:00:00Z')
      const wind = await adapter.getWind(55.1, 10.1, tAfter)
      expect(wind.speedKnots).toBeCloseTo(10, 0)
    })
  })

  // ── direction wrap-around ──────────────────────────────────────────────────

  describe('getWind() — direction wrap-around (0°/360° boundary)', () => {
    it('correctly interpolates directions across the 0°/360° wrap', async () => {
      // Interpolating between 350° and 10° should give ~0° (not ~180°)
      const dirs = Array(48).fill(350)
      dirs[1] = 10
      mock.reset()
      mock.onGet(/api\.open-meteo\.com/).reply(200, makeResponse({ directions: dirs }))

      await adapter.prefetch(SMALL_BOX, DEPARTURE, 24)

      const tHalf = new Date('2025-04-20T00:30:00Z')
      const wind = await adapter.getWind(55.1, 10.1, tHalf)

      // Result should be near 0° (either ~350–360 or ~0–10), not ~180°
      const nearZero = wind.directionDeg > 340 || wind.directionDeg < 20
      expect(nearZero).toBe(true)
    })
  })

  // ── error handling ─────────────────────────────────────────────────────────

  describe('error handling', () => {
    it('throws when the API returns a non-200 status', async () => {
      mock.reset()
      mock.onGet(/api\.open-meteo\.com/).reply(429, { reason: 'rate limited' })

      await expect(adapter.prefetch(SMALL_BOX, DEPARTURE, 24)).rejects.toThrow()
    })

    it('throws on network timeout', async () => {
      mock.reset()
      mock.onGet(/api\.open-meteo\.com/).timeout()

      await expect(adapter.prefetch(SMALL_BOX, DEPARTURE, 24)).rejects.toThrow()
    })

    it('fetches missing grid points on-demand in getWind() without prior prefetch', async () => {
      // No prefetch — getWind should auto-fetch the needed grid points
      const wind = await adapter.getWind(55.1, 10.1, DEPARTURE)
      expect(wind.speedKnots).toBeCloseTo(10, 0)
      expect(mock.history.get.length).toBeGreaterThan(0)
    })
  })

  // ── sourceName ────────────────────────────────────────────────────────────

  describe('sourceName', () => {
    it('is a non-empty string', () => {
      expect(typeof adapter.sourceName).toBe('string')
      expect(adapter.sourceName.length).toBeGreaterThan(0)
    })
  })
})
