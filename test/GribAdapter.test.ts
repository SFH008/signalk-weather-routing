/**
 * GribAdapter tests.
 *
 * grib2-simple is mocked at the module level — no real GRIB2 file needed.
 * We construct synthetic records that look exactly like grib2-simple output
 * and verify that GribAdapter correctly:
 *   - identifies U/V wind records by parameterCategory/parameterNumber
 *   - pairs them by forecastTimestamp
 *   - converts m/s → knots
 *   - converts U/V components → meteorological direction (wind FROM)
 *   - linearly interpolates between time steps
 *   - clamps at forecast edges
 *   - rejects files with no wind records
 */

import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { GribAdapter } from '../src/weather/GribAdapter'

// ─── Mock grib2-simple ───────────────────────────────────────────────────────
// jest.mock() is hoisted before variable declarations, so we can't reference
// a const defined below. Instead, expose the mock via module.__mocks__ pattern.

jest.mock('grib2-simple')

// After mocking, retrieve the auto-mocked function so we can configure it per test
// eslint-disable-next-line @typescript-eslint/no-var-requires
const mockGrib2Parser = require('grib2-simple') as jest.Mock

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Build a synthetic grib2-simple record */
function makeRecord(opts: {
  forecastTimestamp: number
  parameterCategory: number
  parameterNumber: number
  /** Constant value returned by getValue() */
  value: number
}) {
  return {
    referenceTimestamp: opts.forecastTimestamp - 3600_000,
    forecastTimestamp: opts.forecastTimestamp,
    getValue: jest.fn().mockReturnValue(opts.value),
    sections: {
      section4: {
        data: {
          productDefinitionTemplate: {
            parameterCategory: opts.parameterCategory,
            parameterNumber: opts.parameterNumber,
          },
        },
      },
    },
  }
}

/** Build a matched pair of U+V records at the same timestamp */
function makeWindPair(ts: number, u: number, v: number) {
  return [
    makeRecord({ forecastTimestamp: ts, parameterCategory: 2, parameterNumber: 2, value: u }),
    makeRecord({ forecastTimestamp: ts, parameterCategory: 2, parameterNumber: 3, value: v }),
  ]
}

/** Write a dummy file so fs.existsSync() / fs.readFileSync() passes */
function writeDummyGrib(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grib-test-'))
  const filePath = path.join(dir, 'test.grib2')
  fs.writeFileSync(filePath, Buffer.alloc(16, 0x47)) // 'G' repeated — fake GRIB header
  return filePath
}

// m/s → knots conversion factor
const MS_TO_KNOTS = 1.94384

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('GribAdapter', () => {
  let filePath: string

  beforeEach(() => {
    filePath = writeDummyGrib()
    mockGrib2Parser.mockReset()
  })

  // ── loadFile() ──────────────────────────────────────────────────────────────

  describe('loadFile()', () => {
    it('throws if file does not exist', async () => {
      const adapter = new GribAdapter()
      await expect(adapter.loadFile('/nonexistent/path.grib2')).rejects.toThrow(/not found/)
    })

    it('throws if parser returns empty array', async () => {
      mockGrib2Parser.mockReturnValue([])
      const adapter = new GribAdapter()
      await expect(adapter.loadFile(filePath)).rejects.toThrow(/no records/)
    })

    it('throws if no U wind records found', async () => {
      // Only V records, no U
      mockGrib2Parser.mockReturnValue([
        makeRecord({ forecastTimestamp: 1000, parameterCategory: 2, parameterNumber: 3, value: 5 }),
      ])
      const adapter = new GribAdapter()
      await expect(adapter.loadFile(filePath)).rejects.toThrow(/no U\/V wind records/)
    })

    it('throws if no V wind records found', async () => {
      // Only U records, no V
      mockGrib2Parser.mockReturnValue([
        makeRecord({ forecastTimestamp: 1000, parameterCategory: 2, parameterNumber: 2, value: 5 }),
      ])
      const adapter = new GribAdapter()
      await expect(adapter.loadFile(filePath)).rejects.toThrow(/no U\/V wind records/)
    })

    it('throws if U and V records have no matching timestamps', async () => {
      mockGrib2Parser.mockReturnValue([
        makeRecord({ forecastTimestamp: 1000, parameterCategory: 2, parameterNumber: 2, value: 5 }),
        makeRecord({ forecastTimestamp: 2000, parameterCategory: 2, parameterNumber: 3, value: 5 }),
      ])
      const adapter = new GribAdapter()
      await expect(adapter.loadFile(filePath)).rejects.toThrow(/no paired/)
    })

    it('ignores records with unrecognised parameterCategory', async () => {
      // Category 0 = temperature — should be ignored
      // But we do include valid wind records
      const [u, v] = makeWindPair(1000, 5, 0)
      mockGrib2Parser.mockReturnValue([
        makeRecord({ forecastTimestamp: 1000, parameterCategory: 0, parameterNumber: 0, value: 20 }),
        u, v,
      ])
      const adapter = new GribAdapter()
      await expect(adapter.loadFile(filePath)).resolves.toBeUndefined()
      expect(adapter.timeStepCount).toBe(1)
    })

    it('loads multiple time steps and sorts them ascending', async () => {
      const t1 = 1_000_000, t2 = 2_000_000, t3 = 3_000_000
      const [u1, v1] = makeWindPair(t1, 5, 0)
      const [u3, v3] = makeWindPair(t3, 3, 0)
      const [u2, v2] = makeWindPair(t2, 4, 0)
      // Deliberately out of order
      mockGrib2Parser.mockReturnValue([u3, v3, u1, v1, u2, v2])
      const adapter = new GribAdapter()
      await adapter.loadFile(filePath)
      expect(adapter.timeStepCount).toBe(3)
      // forecastRange should be sorted
      expect(adapter.forecastRange?.start.getTime()).toBe(t1)
      expect(adapter.forecastRange?.end.getTime()).toBe(t3)
    })

    it('sets isLoaded to true after successful load', async () => {
      const [u, v] = makeWindPair(1000, 5, 0)
      mockGrib2Parser.mockReturnValue([u, v])
      const adapter = new GribAdapter()
      expect(adapter.isLoaded).toBe(false)
      await adapter.loadFile(filePath)
      expect(adapter.isLoaded).toBe(true)
    })

    it('sets loadedFile to the file path', async () => {
      const [u, v] = makeWindPair(1000, 5, 0)
      mockGrib2Parser.mockReturnValue([u, v])
      const adapter = new GribAdapter()
      await adapter.loadFile(filePath)
      expect(adapter.loadedFile).toBe(filePath)
    })
  })

  // ── getWind() — unit conversion ─────────────────────────────────────────────

  describe('getWind() — unit conversion', () => {
    it('converts m/s to knots correctly', async () => {
      // Pure easterly wind: U=10 m/s, V=0 → speed = 10 m/s = 19.44 kts
      const [u, v] = makeWindPair(1000, 10, 0)
      mockGrib2Parser.mockReturnValue([u, v])
      const adapter = new GribAdapter()
      await adapter.loadFile(filePath)
      const wind = await adapter.getWind(55, 10, new Date(1000))
      expect(wind.speedKnots).toBeCloseTo(10 * MS_TO_KNOTS, 3)
    })

    it('returns zero speed for calm conditions', async () => {
      const [u, v] = makeWindPair(1000, 0, 0)
      mockGrib2Parser.mockReturnValue([u, v])
      const adapter = new GribAdapter()
      await adapter.loadFile(filePath)
      const wind = await adapter.getWind(55, 10, new Date(1000))
      expect(wind.speedKnots).toBeCloseTo(0, 4)
    })

    it('computes speed correctly from combined U and V', async () => {
      // U=3, V=4 → speed = 5 m/s (Pythagorean)
      const [u, v] = makeWindPair(1000, 3, 4)
      mockGrib2Parser.mockReturnValue([u, v])
      const adapter = new GribAdapter()
      await adapter.loadFile(filePath)
      const wind = await adapter.getWind(55, 10, new Date(1000))
      expect(wind.speedKnots).toBeCloseTo(5 * MS_TO_KNOTS, 3)
    })
  })

  // ── getWind() — direction convention ────────────────────────────────────────

  describe('getWind() — meteorological direction (wind FROM)', () => {
    it('pure easterly (U>0, V=0) → wind FROM west = 270°', async () => {
      // Wind blowing east means it is coming FROM the west
      const [u, v] = makeWindPair(1000, 10, 0)
      mockGrib2Parser.mockReturnValue([u, v])
      const adapter = new GribAdapter()
      await adapter.loadFile(filePath)
      const wind = await adapter.getWind(55, 10, new Date(1000))
      expect(wind.directionDeg).toBeCloseTo(270, 1)
    })

    it('pure northerly (U=0, V<0) → wind FROM north = 0°', async () => {
      // V negative = blowing south = coming FROM north
      const [u, v] = makeWindPair(1000, 0, -10)
      mockGrib2Parser.mockReturnValue([u, v])
      const adapter = new GribAdapter()
      await adapter.loadFile(filePath)
      const wind = await adapter.getWind(55, 10, new Date(1000))
      expect(wind.directionDeg).toBeCloseTo(0, 1)
    })

    it('pure southerly (U=0, V>0) → wind FROM south = 180°', async () => {
      const [u, v] = makeWindPair(1000, 0, 10)
      mockGrib2Parser.mockReturnValue([u, v])
      const adapter = new GribAdapter()
      await adapter.loadFile(filePath)
      const wind = await adapter.getWind(55, 10, new Date(1000))
      expect(wind.directionDeg).toBeCloseTo(180, 1)
    })

    it('pure westerly (U<0, V=0) → wind FROM east = 90°', async () => {
      const [u, v] = makeWindPair(1000, -10, 0)
      mockGrib2Parser.mockReturnValue([u, v])
      const adapter = new GribAdapter()
      await adapter.loadFile(filePath)
      const wind = await adapter.getWind(55, 10, new Date(1000))
      expect(wind.directionDeg).toBeCloseTo(90, 1)
    })

    it('direction is always in [0, 360)', async () => {
      for (const [u, v] of [[-5, -5], [5, -5], [5, 5], [-5, 5]]) {
        const [uRec, vRec] = makeWindPair(1000, u, v)
        mockGrib2Parser.mockReturnValue([uRec, vRec])
        const adapter = new GribAdapter()
        await adapter.loadFile(filePath)
        const wind = await adapter.getWind(55, 10, new Date(1000))
        expect(wind.directionDeg).toBeGreaterThanOrEqual(0)
        expect(wind.directionDeg).toBeLessThan(360)
      }
    })
  })

  // ── getWind() — time interpolation ──────────────────────────────────────────

  describe('getWind() — temporal interpolation', () => {
    const t0 = 0
    const t1 = 3_600_000 // +1 hour

    it('returns exact value at first time step', async () => {
      const [u0, v0] = makeWindPair(t0, 10, 0)
      const [u1, v1] = makeWindPair(t1, 20, 0)
      mockGrib2Parser.mockReturnValue([u0, v0, u1, v1])
      const adapter = new GribAdapter()
      await adapter.loadFile(filePath)
      const wind = await adapter.getWind(55, 10, new Date(t0))
      expect(wind.speedKnots).toBeCloseTo(10 * MS_TO_KNOTS, 2)
    })

    it('returns exact value at second time step', async () => {
      const [u0, v0] = makeWindPair(t0, 10, 0)
      const [u1, v1] = makeWindPair(t1, 20, 0)
      mockGrib2Parser.mockReturnValue([u0, v0, u1, v1])
      const adapter = new GribAdapter()
      await adapter.loadFile(filePath)
      const wind = await adapter.getWind(55, 10, new Date(t1))
      expect(wind.speedKnots).toBeCloseTo(20 * MS_TO_KNOTS, 2)
    })

    it('interpolates to midpoint at t=t0+30min', async () => {
      const [u0, v0] = makeWindPair(t0, 10, 0)
      const [u1, v1] = makeWindPair(t1, 20, 0)
      mockGrib2Parser.mockReturnValue([u0, v0, u1, v1])
      const adapter = new GribAdapter()
      await adapter.loadFile(filePath)
      const tMid = new Date(t0 + (t1 - t0) / 2)
      const wind = await adapter.getWind(55, 10, tMid)
      expect(wind.speedKnots).toBeCloseTo(15 * MS_TO_KNOTS, 1)
    })

    it('clamps to first step when time is before forecast start', async () => {
      const [u, v] = makeWindPair(t0, 10, 0)
      mockGrib2Parser.mockReturnValue([u, v])
      const adapter = new GribAdapter()
      await adapter.loadFile(filePath)
      const wind = await adapter.getWind(55, 10, new Date(t0 - 999_999))
      expect(wind.speedKnots).toBeCloseTo(10 * MS_TO_KNOTS, 2)
    })

    it('clamps to last step when time is after forecast end', async () => {
      const [u, v] = makeWindPair(t0, 10, 0)
      mockGrib2Parser.mockReturnValue([u, v])
      const adapter = new GribAdapter()
      await adapter.loadFile(filePath)
      const wind = await adapter.getWind(55, 10, new Date(t0 + 999_999_999))
      expect(wind.speedKnots).toBeCloseTo(10 * MS_TO_KNOTS, 2)
    })

    it('passes lon and lat correctly to getValue()', async () => {
      const [u, v] = makeWindPair(t0, 5, 0)
      mockGrib2Parser.mockReturnValue([u, v])
      const adapter = new GribAdapter()
      await adapter.loadFile(filePath)
      await adapter.getWind(55.5, 12.3, new Date(t0))
      // getValue(lon, lat) — note: grib2-simple takes lon first, lat second
      expect(u.getValue).toHaveBeenCalledWith(12.3, 55.5)
      expect(v.getValue).toHaveBeenCalledWith(12.3, 55.5)
    })
  })

  // ── prefetch() ──────────────────────────────────────────────────────────────

  describe('prefetch()', () => {
    it('throws if called before loadFile()', async () => {
      const adapter = new GribAdapter()
      const bounds = { minLat: 55, maxLat: 57, minLon: 10, maxLon: 12 }
      await expect(
        adapter.prefetch(bounds, new Date(), 24),
      ).rejects.toThrow(/no file loaded/)
    })

    it('resolves without error when time window fits within GRIB coverage', async () => {
      const tMs = Date.now()
      const [u, v] = makeWindPair(tMs, 5, 0)
      const [u2, v2] = makeWindPair(tMs + 86_400_000, 5, 0) // +24h
      mockGrib2Parser.mockReturnValue([u, v, u2, v2])
      const adapter = new GribAdapter()
      await adapter.loadFile(filePath)
      const bounds = { minLat: 55, maxLat: 57, minLon: 10, maxLon: 12 }
      await expect(
        adapter.prefetch(bounds, new Date(tMs), 12),
      ).resolves.toBeUndefined()
    })
  })

  // ── sourceName ───────────────────────────────────────────────────────────────

  describe('sourceName', () => {
    it('is a non-empty string', () => {
      const adapter = new GribAdapter()
      expect(typeof adapter.sourceName).toBe('string')
      expect(adapter.sourceName.length).toBeGreaterThan(0)
    })
  })

  // ── getWind() before loadFile() ───────────────────────────────────────────

  describe('getWind() before loadFile()', () => {
    it('throws a clear error', async () => {
      const adapter = new GribAdapter()
      await expect(adapter.getWind(55, 10, new Date())).rejects.toThrow(/no GRIB file loaded/)
    })
  })
})
