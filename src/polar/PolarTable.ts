/**
 * PolarTable — parses and queries boat polar diagrams.
 *
 * Supports:
 *   - OpenCPN .pol format (tab-separated, TWA rows × TWS columns)
 *   - Expedition CSV format (semicolon-separated)
 *
 * Lookups use bilinear interpolation across TWA and TWS.
 * Port and starboard tacks are treated as symmetric.
 */

export interface VMGResult {
  /** True wind angle giving best VMG, degrees (always positive) */
  twa: number
  /** Velocity made good, knots */
  vmg: number
  /** Boat speed at this angle, knots */
  boatSpeed: number
}

export class PolarTable {
  /** TWA grid points in degrees (ascending, 0–180) */
  private readonly twaAngles: number[]
  /** TWS grid points in knots (ascending) */
  private readonly twsSpeeds: number[]
  /** grid[twaIdx][twsIdx] = boat speed in knots */
  private readonly grid: number[][]
  /** Human-readable identifier — filename or user label */
  readonly name: string

  private constructor(
    twaAngles: number[],
    twsSpeeds: number[],
    grid: number[][],
    name: string,
  ) {
    this.twaAngles = twaAngles
    this.twsSpeeds = twsSpeeds
    this.grid = grid
    this.name = name
  }

  // ─── Parsers ────────────────────────────────────────────────────────────────

  /**
   * Parse an OpenCPN .pol file.
   *
   * Format:
   *   twa/tws   6     8    10    12    ...
   *      52   5.20  5.80  6.15  6.40  ...
   *      60   5.60  6.20  6.60  6.85  ...
   */
  static fromPolFile(content: string, name = 'polar'): PolarTable {
    const lines = content
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('#'))

    if (lines.length < 2) {
      throw new Error('PolarTable: .pol file has no data rows')
    }

    // Header row: "twa/tws  6  8  10  ..."
    const headerParts = lines[0].split(/\s+/)
    // First token is the label, rest are TWS values
    const twsSpeeds = headerParts.slice(1).map(Number)
    if (twsSpeeds.some(isNaN)) {
      throw new Error(`PolarTable: invalid TWS values in header: ${lines[0]}`)
    }

    const twaAngles: number[] = []
    const grid: number[][] = []

    for (let i = 1; i < lines.length; i++) {
      const parts = lines[i].split(/\s+/)
      const twa = Number(parts[0])
      if (isNaN(twa)) continue

      const speeds = parts.slice(1).map(Number)
      if (speeds.length !== twsSpeeds.length) {
        throw new Error(
          `PolarTable: row ${i} has ${speeds.length} values, expected ${twsSpeeds.length}`,
        )
      }
      if (speeds.some(isNaN)) {
        throw new Error(`PolarTable: non-numeric speed value in row ${i}: ${lines[i]}`)
      }

      twaAngles.push(twa)
      grid.push(speeds)
    }

    if (twaAngles.length === 0) {
      throw new Error('PolarTable: no valid data rows found')
    }

    PolarTable.validateMonotonic(twaAngles, 'TWA')
    PolarTable.validateMonotonic(twsSpeeds, 'TWS')

    return new PolarTable(twaAngles, twsSpeeds, grid, name)
  }

  /**
   * Parse an Expedition CSV polar file.
   *
   * Format (semicolons, first column is TWA):
   *   twa;6;8;10;12;...
   *   52;5.20;5.80;6.15;6.40;...
   */
  static fromExpeditionCsv(content: string, name = 'polar'): PolarTable {
    const normalised = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    const lines = normalised
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('#'))

    if (lines.length < 2) {
      throw new Error('PolarTable: Expedition CSV has no data rows')
    }

    const headerParts = lines[0].split(';')
    const twsSpeeds = headerParts.slice(1).map((v) => Number(v.replace(',', '.')))
    if (twsSpeeds.some(isNaN)) {
      throw new Error(`PolarTable: invalid TWS values in Expedition header`)
    }

    const twaAngles: number[] = []
    const grid: number[][] = []

    for (let i = 1; i < lines.length; i++) {
      const parts = lines[i].split(';')
      const twa = Number(parts[0].replace(',', '.'))
      if (isNaN(twa)) continue

      const speeds = parts.slice(1).map((v) => Number(v.replace(',', '.')))
      if (speeds.some(isNaN)) continue

      twaAngles.push(twa)
      grid.push(speeds)
    }

    if (twaAngles.length === 0) {
      throw new Error('PolarTable: no valid data rows in Expedition CSV')
    }

    PolarTable.validateMonotonic(twaAngles, 'TWA')
    PolarTable.validateMonotonic(twsSpeeds, 'TWS')

    return new PolarTable(twaAngles, twsSpeeds, grid, name)
  }

  // ─── Queries ─────────────────────────────────────────────────────────────────

  /**
   * Get boat speed in knots for given TWA and TWS.
   *
   * @param twa  True wind angle in degrees. Negative = port tack (treated symmetrically).
   * @param tws  True wind speed in knots.
   * @returns    Boat speed in knots (bilinearly interpolated, clamped at polar edges).
   */
  getBoatSpeed(twa: number, tws: number): number {
    const absTwa = this.normaliseTwa(twa)
    const clampedTws = Math.max(0, tws)

    const [twaLo, twaHi] = this.bracket(this.twaAngles, absTwa)
    const [twsLo, twsHi] = this.bracket(this.twsSpeeds, clampedTws)

    const q11 = this.grid[twaLo][twsLo]
    const q12 = this.grid[twaLo][twsHi]
    const q21 = this.grid[twaHi][twsLo]
    const q22 = this.grid[twaHi][twsHi]

    const twaRange = this.twaAngles[twaHi] - this.twaAngles[twaLo]
    const twsRange = this.twsSpeeds[twsHi] - this.twsSpeeds[twsLo]

    const twaFrac = twaRange === 0 ? 0 : (absTwa - this.twaAngles[twaLo]) / twaRange
    const twsFrac = twsRange === 0 ? 0 : (clampedTws - this.twsSpeeds[twsLo]) / twsRange

    const r1 = q11 * (1 - twsFrac) + q12 * twsFrac
    const r2 = q21 * (1 - twsFrac) + q22 * twsFrac
    return Math.max(0, r1 * (1 - twaFrac) + r2 * twaFrac)
  }

  /**
   * Find the TWA giving the best Velocity Made Good for a given TWS.
   *
   * VMG = boatSpeed × cos(TWA)   (upwind)
   * VMG = boatSpeed × cos(180° − TWA)  (downwind)
   *
   * @param tws     True wind speed in knots.
   * @param upwind  true = best upwind VMG, false = best downwind VMG.
   */
  getBestVMG(tws: number, upwind: boolean): VMGResult {
    let bestVmg = -Infinity
    let bestTwa = upwind ? this.twaAngles[0] : this.twaAngles[this.twaAngles.length - 1]
    let bestSpeed = 0

    const twaMin = upwind ? this.twaAngles[0] : 90
    const twaMax = upwind ? 90 : this.twaAngles[this.twaAngles.length - 1]

    // Scan at 1° resolution across the relevant half of the polar
    for (let twa = twaMin; twa <= twaMax; twa += 1) {
      const speed = this.getBoatSpeed(twa, tws)
      const vmg = upwind
        ? speed * Math.cos((twa * Math.PI) / 180)
        : speed * Math.cos(((180 - twa) * Math.PI) / 180)

      if (vmg > bestVmg) {
        bestVmg = vmg
        bestTwa = twa
        bestSpeed = speed
      }
    }

    return { twa: bestTwa, vmg: Math.max(0, bestVmg), boatSpeed: bestSpeed }
  }

  // ─── Accessors ────────────────────────────────────────────────────────────────

  /** TWS range covered by this polar, knots */
  get twsRange(): { min: number; max: number } {
    return {
      min: this.twsSpeeds[0],
      max: this.twsSpeeds[this.twsSpeeds.length - 1],
    }
  }

  /** TWA range covered by this polar, degrees */
  get twaRange(): { min: number; max: number } {
    return {
      min: this.twaAngles[0],
      max: this.twaAngles[this.twaAngles.length - 1],
    }
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────────

  /**
   * Normalise TWA to 0–180° range (symmetric, both tacks).
   */
  private normaliseTwa(twa: number): number {
    const abs = Math.abs(twa) % 360
    return abs > 180 ? 360 - abs : abs
  }

  /**
   * Find [lo, hi] index pair that brackets `value` in a sorted ascending array.
   * Clamps to valid index range — at edges, lo === hi so interpolation fraction is 0.
   */
  private bracket(arr: number[], value: number): [number, number] {
    if (value <= arr[0]) return [0, 0]
    if (value >= arr[arr.length - 1]) return [arr.length - 1, arr.length - 1]

    let lo = 0
    let hi = arr.length - 1

    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2)
      if (arr[mid] <= value) {
        lo = mid
      } else {
        hi = mid
      }
    }

    return [lo, hi]
  }

  private static validateMonotonic(arr: number[], label: string): void {
    for (let i = 1; i < arr.length; i++) {
      if (arr[i] <= arr[i - 1]) {
        throw new Error(
          `PolarTable: ${label} values must be strictly ascending. ` +
            `Got ${arr[i - 1]} then ${arr[i]} at index ${i}.`,
        )
      }
    }
  }
}
