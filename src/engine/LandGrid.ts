import * as fs from 'fs'
import * as path from 'path'
import { Position } from '../types'

interface GeoJSONPolygon {
  type: 'Polygon'
  coordinates: number[][][]
}

interface GeoJSONMultiPolygon {
  type: 'MultiPolygon'
  coordinates: number[][][][]
}

interface GeoJSONFeature {
  type: 'Feature'
  geometry: GeoJSONPolygon | GeoJSONMultiPolygon
}

interface GeoJSONFeatureCollection {
  type: 'FeatureCollection'
  features: GeoJSONFeature[]
}

/**
 * LandGrid — fast point-in-polygon land avoidance.
 *
 * Loads a GeoJSON FeatureCollection of land polygons (GSHHS-derived)
 * and provides isOnLand() for routing collision checks.
 *
 * Algorithm: ray-casting point-in-polygon, O(n) per polygon.
 * At bundled low resolution (~1 MB, ~500 polygons) this is fast enough
 * for routing — called once per candidate point per isochrone step.
 *
 * The bundled land mask at data/land-simplified.geojson is a placeholder.
 * Replace with a proper GSHHS-derived GeoJSON for production use.
 */
export class LandGrid {
  private polygons: number[][][][] = []
  private readonly enabled: boolean

  constructor(maskPath?: string, enabled = true) {
    this.enabled = enabled
    if (!enabled) return

    const defaultPath = path.join(__dirname, '../../data/land-simplified.geojson')
    const filePath = maskPath ?? defaultPath

    if (!fs.existsSync(filePath)) {
      // Bundled mask not yet present — land avoidance silently disabled
      // until data/land-simplified.geojson is added to the repo
      this.enabled = false
      return
    }

    const geojson = JSON.parse(
      fs.readFileSync(filePath, 'utf8'),
    ) as GeoJSONFeatureCollection

    for (const feature of geojson.features) {
      if (feature.geometry.type === 'Polygon') {
        this.polygons.push(feature.geometry.coordinates)
      } else if (feature.geometry.type === 'MultiPolygon') {
        for (const poly of feature.geometry.coordinates) {
          this.polygons.push(poly)
        }
      }
    }
  }

  /**
   * Returns true if the position is on land (inside any land polygon).
   * Returns false if land avoidance is disabled or the mask is not loaded.
   */
  isOnLand(position: Position): boolean {
    if (!this.enabled || this.polygons.length === 0) return false

    for (const rings of this.polygons) {
      // rings[0] is outer ring; rings[1..] are holes
      if (this.pointInRing(position, rings[0])) {
        // Check holes — if inside a hole, the point is NOT in the polygon
        let inHole = false
        for (let h = 1; h < rings.length; h++) {
          if (this.pointInRing(position, rings[h])) {
            inHole = true
            break
          }
        }
        if (!inHole) return true
      }
    }

    return false
  }

  /** Ray-casting algorithm — O(n) where n = ring vertex count */
  private pointInRing(pos: Position, ring: number[][]): boolean {
    const { lat, lon } = pos
    let inside = false

    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1]
      const xj = ring[j][0], yj = ring[j][1]

      const intersect =
        yi > lat !== yj > lat &&
        lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi

      if (intersect) inside = !inside
    }

    return inside
  }

  get isEnabled(): boolean {
    return this.enabled
  }

  get polygonCount(): number {
    return this.polygons.length
  }
}
