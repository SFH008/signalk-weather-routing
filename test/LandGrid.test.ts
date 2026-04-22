import { LandGrid } from '../src/engine/LandGrid'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'

// ── Helpers ────────────────────────────────────────────────────────────────────

function writeTestMask(features: object[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'landgrid-test-'))
  const filePath = path.join(dir, 'test-mask.geojson')
  fs.writeFileSync(filePath, JSON.stringify({
    type: 'FeatureCollection',
    features,
  }))
  return filePath
}

/** A simple 10°×10° square polygon centred on 0°N, 0°E */
const SQUARE_POLYGON = {
  type: 'Feature',
  geometry: {
    type: 'Polygon',
    coordinates: [[
      [-5, -5], [5, -5], [5, 5], [-5, 5], [-5, -5],
    ]],
  },
}

/** Scandinavia-ish polygon (very rough) — land from ~55°N to 72°N, 4°E to 32°E */
const SCANDINAVIA_ROUGH = {
  type: 'Feature',
  geometry: {
    type: 'Polygon',
    coordinates: [[
      [4, 55], [32, 55], [32, 72], [4, 72], [4, 55],
    ]],
  },
}

// ── Tests ──────────────────────────────────────────────────────────────────────

describe('LandGrid', () => {

  describe('disabled mode (no mask file)', () => {
    it('never returns true for isOnLand when disabled', () => {
      const grid = new LandGrid(undefined, false)
      expect(grid.isOnLand({ lat: 0, lon: 0 })).toBe(false)
      expect(grid.isOnLand({ lat: 59, lon: 10 })).toBe(false)
    })

    it('isEnabled returns false', () => {
      const grid = new LandGrid(undefined, false)
      expect(grid.isEnabled).toBe(false)
    })

    it('silently disables if mask file does not exist', () => {
      const grid = new LandGrid('/nonexistent/path/mask.geojson', true)
      expect(grid.isEnabled).toBe(false)
      expect(grid.isOnLand({ lat: 0, lon: 0 })).toBe(false)
    })
  })

  describe('point-in-polygon with simple square mask', () => {
    let grid: LandGrid

    beforeEach(() => {
      const maskPath = writeTestMask([SQUARE_POLYGON])
      grid = new LandGrid(maskPath, true)
    })

    it('returns true for a point clearly inside the polygon', () => {
      expect(grid.isOnLand({ lat: 0, lon: 0 })).toBe(true)
    })

    it('returns true for a point near the centre', () => {
      expect(grid.isOnLand({ lat: 1, lon: 1 })).toBe(true)
    })

    it('returns false for a point clearly outside', () => {
      expect(grid.isOnLand({ lat: 50, lon: 50 })).toBe(false)
    })

    it('returns false for a point well outside', () => {
      expect(grid.isOnLand({ lat: -60, lon: -60 })).toBe(false)
    })

    it('polygonCount matches the number of polygons loaded', () => {
      expect(grid.polygonCount).toBe(1)
    })
  })

  describe('MultiPolygon support', () => {
    it('handles MultiPolygon features', () => {
      const multiPoly = {
        type: 'Feature',
        geometry: {
          type: 'MultiPolygon',
          coordinates: [
            // First polygon: square around 0,0
            [[[-5, -5], [5, -5], [5, 5], [-5, 5], [-5, -5]]],
            // Second polygon: square around 50,50
            [[[45, 45], [55, 45], [55, 55], [45, 55], [45, 45]]],
          ],
        },
      }
      const maskPath = writeTestMask([multiPoly])
      const grid = new LandGrid(maskPath, true)

      expect(grid.isOnLand({ lat: 0, lon: 0 })).toBe(true)
      expect(grid.isOnLand({ lat: 50, lon: 50 })).toBe(true)
      expect(grid.isOnLand({ lat: 25, lon: 25 })).toBe(false)
      expect(grid.polygonCount).toBe(2)
    })
  })

  describe('polygon with hole', () => {
    it('correctly identifies points inside holes as not on land', () => {
      const donut = {
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: [
            // Outer ring: large square
            [[-10, -10], [10, -10], [10, 10], [-10, 10], [-10, -10]],
            // Inner ring (hole): small square — an inland lake
            [[-2, -2], [2, -2], [2, 2], [-2, 2], [-2, -2]],
          ],
        },
      }
      const maskPath = writeTestMask([donut])
      const grid = new LandGrid(maskPath, true)

      // Inside outer ring but outside hole → land
      expect(grid.isOnLand({ lat: 5, lon: 5 })).toBe(true)
      // Inside the hole → not land (it's water)
      expect(grid.isOnLand({ lat: 0, lon: 0 })).toBe(false)
      // Outside everything → not land
      expect(grid.isOnLand({ lat: 50, lon: 50 })).toBe(false)
    })
  })

  describe('real-world sanity checks', () => {
    it('open ocean positions are not land (when mask is disabled)', () => {
      const grid = new LandGrid(undefined, false)
      // North Sea open water
      expect(grid.isOnLand({ lat: 56.5, lon: 3.0 })).toBe(false)
      // Mid-Atlantic
      expect(grid.isOnLand({ lat: 40.0, lon: -30.0 })).toBe(false)
    })

    it('uses the rough Scandinavia polygon to correctly classify positions', () => {
      const maskPath = writeTestMask([SCANDINAVIA_ROUGH])
      const grid = new LandGrid(maskPath, true)

      // Oslo-ish — should be land
      expect(grid.isOnLand({ lat: 59.9, lon: 10.7 })).toBe(true)
      // North Sea — should be water (outside polygon)
      expect(grid.isOnLand({ lat: 56.5, lon: 3.0 })).toBe(false)
      // Mediterranean — outside
      expect(grid.isOnLand({ lat: 40.0, lon: 15.0 })).toBe(false)
    })
  })
})
