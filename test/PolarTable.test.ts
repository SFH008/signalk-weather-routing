import * as fs from 'fs'
import * as path from 'path'
import { PolarTable } from '../src/polar/PolarTable'

const polContent = fs.readFileSync(path.join(__dirname, 'fixtures/j53.pol'), 'utf8')
const csvContent = fs.readFileSync(path.join(__dirname, 'fixtures/j53_expedition.csv'), 'utf8')

// ─── Parsing ──────────────────────────────────────────────────────────────────

describe('PolarTable.fromPolFile', () => {
  it('parses without throwing', () => {
    expect(() => PolarTable.fromPolFile(polContent)).not.toThrow()
  })

  it('sets the name from the argument', () => {
    const t = PolarTable.fromPolFile(polContent, 'my-polar')
    expect(t.name).toBe('my-polar')
  })

  it('exposes correct TWS range', () => {
    const t = PolarTable.fromPolFile(polContent)
    expect(t.twsRange.min).toBe(6)
    expect(t.twsRange.max).toBe(20)
  })

  it('exposes correct TWA range', () => {
    const t = PolarTable.fromPolFile(polContent)
    expect(t.twaRange.min).toBe(52)
    expect(t.twaRange.max).toBe(170)
  })

  it('throws on empty content', () => {
    expect(() => PolarTable.fromPolFile('')).toThrow()
  })

  it('throws on header-only content', () => {
    expect(() => PolarTable.fromPolFile('twa/tws\t6\t8\t10')).toThrow()
  })

  it('throws on non-monotonic TWA', () => {
    const bad = 'twa/tws\t6\t8\n90\t5.0\t6.0\n75\t5.5\t6.5'
    expect(() => PolarTable.fromPolFile(bad)).toThrow(/ascending/)
  })

  it('ignores comment lines starting with #', () => {
    const withComments = '# comment\ntwa/tws\t6\t8\n52\t4.9\t5.6\n60\t5.3\t6.0'
    expect(() => PolarTable.fromPolFile(withComments)).not.toThrow()
  })
})

describe('PolarTable.fromExpeditionCsv', () => {
  it('parses without throwing', () => {
    expect(() => PolarTable.fromExpeditionCsv(csvContent)).not.toThrow()
  })

  it('produces the same speeds as the .pol parser for identical data', () => {
    const pol = PolarTable.fromPolFile(polContent)
    const csv = PolarTable.fromExpeditionCsv(csvContent)
    // Spot-check several grid points
    expect(pol.getBoatSpeed(90, 10)).toBeCloseTo(csv.getBoatSpeed(90, 10), 3)
    expect(pol.getBoatSpeed(60, 16)).toBeCloseTo(csv.getBoatSpeed(60, 16), 3)
    expect(pol.getBoatSpeed(135, 8)).toBeCloseTo(csv.getBoatSpeed(135, 8), 3)
  })
})

// ─── Exact grid lookups ───────────────────────────────────────────────────────

describe('PolarTable.getBoatSpeed — exact grid values', () => {
  let polar: PolarTable

  beforeEach(() => {
    polar = PolarTable.fromPolFile(polContent)
  })

  it('returns exact value at TWA=90, TWS=10', () => {
    expect(polar.getBoatSpeed(90, 10)).toBeCloseTo(7.35, 3)
  })

  it('returns exact value at TWA=52, TWS=6', () => {
    expect(polar.getBoatSpeed(52, 6)).toBeCloseTo(4.90, 3)
  })

  it('returns exact value at TWA=170, TWS=20', () => {
    expect(polar.getBoatSpeed(170, 20)).toBeCloseTo(5.40, 3)
  })

  it('returns exact value at TWA=75, TWS=14', () => {
    expect(polar.getBoatSpeed(75, 14)).toBeCloseTo(7.35, 3)
  })
})

// ─── Interpolation ────────────────────────────────────────────────────────────

describe('PolarTable.getBoatSpeed — interpolation', () => {
  let polar: PolarTable

  beforeEach(() => {
    polar = PolarTable.fromPolFile(polContent)
  })

  it('interpolates linearly between TWA grid points at mid-point', () => {
    // 82.5° is the midpoint between 75° and 90°
    const lo = polar.getBoatSpeed(75, 10)
    const hi = polar.getBoatSpeed(90, 10)
    const mid = polar.getBoatSpeed(82.5, 10)
    expect(mid).toBeCloseTo((lo + hi) / 2, 3)
  })

  it('interpolates linearly between TWS grid points at mid-point', () => {
    // 9 knots is midpoint between 8 and 10
    const lo = polar.getBoatSpeed(90, 8)
    const hi = polar.getBoatSpeed(90, 10)
    const mid = polar.getBoatSpeed(90, 9)
    expect(mid).toBeCloseTo((lo + hi) / 2, 3)
  })

  it('bilinear interpolation at interior point', () => {
    // Quarter-point: TWA=82.5, TWS=9  (midpoints in both axes)
    const q11 = polar.getBoatSpeed(75, 8)
    const q12 = polar.getBoatSpeed(75, 10)
    const q21 = polar.getBoatSpeed(90, 8)
    const q22 = polar.getBoatSpeed(90, 10)
    const expected = (q11 + q12 + q21 + q22) / 4
    expect(polar.getBoatSpeed(82.5, 9)).toBeCloseTo(expected, 3)
  })

  it('interpolates correctly near the low end of TWS range', () => {
    // 7 knots — between 6 and 8
    const lo = polar.getBoatSpeed(90, 6)
    const hi = polar.getBoatSpeed(90, 8)
    const mid = polar.getBoatSpeed(90, 7)
    expect(mid).toBeCloseTo((lo + hi) / 2, 3)
  })
})

// ─── Clamping / edge cases ────────────────────────────────────────────────────

describe('PolarTable.getBoatSpeed — clamping and symmetry', () => {
  let polar: PolarTable

  beforeEach(() => {
    polar = PolarTable.fromPolFile(polContent)
  })

  it('port tack (negative TWA) returns same value as starboard tack', () => {
    expect(polar.getBoatSpeed(-90, 10)).toBeCloseTo(polar.getBoatSpeed(90, 10), 4)
    expect(polar.getBoatSpeed(-135, 16)).toBeCloseTo(polar.getBoatSpeed(135, 16), 4)
    expect(polar.getBoatSpeed(-52, 8)).toBeCloseTo(polar.getBoatSpeed(52, 8), 4)
  })

  it('TWA > 180 is normalised correctly', () => {
    // 270° is equivalent to -90° which is 90°
    expect(polar.getBoatSpeed(270, 10)).toBeCloseTo(polar.getBoatSpeed(90, 10), 4)
  })

  it('TWS above polar maximum clamps to max TWS value', () => {
    expect(polar.getBoatSpeed(90, 50)).toBeCloseTo(polar.getBoatSpeed(90, 20), 2)
  })

  it('TWS below polar minimum clamps to min TWS value', () => {
    expect(polar.getBoatSpeed(90, 0)).toBeCloseTo(polar.getBoatSpeed(90, 6), 2)
  })

  it('TWA above polar maximum clamps to max TWA value', () => {
    expect(polar.getBoatSpeed(180, 10)).toBeCloseTo(polar.getBoatSpeed(170, 10), 2)
  })

  it('TWA below polar minimum clamps to min TWA value', () => {
    expect(polar.getBoatSpeed(10, 10)).toBeCloseTo(polar.getBoatSpeed(52, 10), 2)
  })

  it('returns non-negative speed in all cases', () => {
    const angles = [0, 30, 52, 90, 135, 170, 180, -45, 270]
    const speeds = [0, 3, 6, 10, 14, 20, 30]
    for (const twa of angles) {
      for (const tws of speeds) {
        expect(polar.getBoatSpeed(twa, tws)).toBeGreaterThanOrEqual(0)
      }
    }
  })
})

// ─── VMG ─────────────────────────────────────────────────────────────────────

describe('PolarTable.getBestVMG', () => {
  let polar: PolarTable

  beforeEach(() => {
    polar = PolarTable.fromPolFile(polContent)
  })

  it('returns a positive upwind VMG', () => {
    const result = polar.getBestVMG(10, true)
    expect(result.vmg).toBeGreaterThan(0)
  })

  it('upwind best VMG angle is between 30° and 80°', () => {
    const result = polar.getBestVMG(10, true)
    expect(result.twa).toBeGreaterThan(30)
    expect(result.twa).toBeLessThan(80)
  })

  it('returns a positive downwind VMG', () => {
    const result = polar.getBestVMG(10, false)
    expect(result.vmg).toBeGreaterThan(0)
  })

  it('downwind best VMG angle is between 120° and 175°', () => {
    const result = polar.getBestVMG(10, false)
    expect(result.twa).toBeGreaterThan(120)
    expect(result.twa).toBeLessThan(175)
  })

  it('boatSpeed is consistent with getBoatSpeed at the returned TWA', () => {
    const result = polar.getBestVMG(10, true)
    expect(result.boatSpeed).toBeCloseTo(polar.getBoatSpeed(result.twa, 10), 2)
  })

  it('VMG is <= boatSpeed (VMG is the component, not the full speed)', () => {
    const result = polar.getBestVMG(10, true)
    expect(result.vmg).toBeLessThanOrEqual(result.boatSpeed + 0.001)
  })

  it('higher TWS generally produces higher VMG', () => {
    const low = polar.getBestVMG(8, true)
    const high = polar.getBestVMG(14, true)
    expect(high.vmg).toBeGreaterThan(low.vmg)
  })
})

// ─── Accessors ────────────────────────────────────────────────────────────────

describe('PolarTable accessors', () => {
  it('twsRange min is less than max', () => {
    const t = PolarTable.fromPolFile(polContent)
    expect(t.twsRange.min).toBeLessThan(t.twsRange.max)
  })

  it('twaRange min is less than max', () => {
    const t = PolarTable.fromPolFile(polContent)
    expect(t.twaRange.min).toBeLessThan(t.twaRange.max)
  })
})
