import * as fs from 'fs'
import * as path from 'path'
import { PolarTable } from './PolarTable'

export interface PolarMeta {
  id: string
  name: string
  format: 'pol' | 'expedition'
  uploadedAt: string
  twsRange: { min: number; max: number }
  twaRange: { min: number; max: number }
}

/**
 * Manages persistence and retrieval of polar files.
 * Files are stored in <dataDir>/polars/.
 */
export class PolarStore {
  private readonly polarDir: string
  private cache = new Map<string, PolarTable>()

  constructor(dataDir: string) {
    this.polarDir = path.join(dataDir, 'polars')
    fs.mkdirSync(this.polarDir, { recursive: true })
  }

  /** Save a polar file and return its assigned ID */
  save(content: string, filename: string): PolarMeta {
    const format = this.detectFormat(content)
    const id = path.basename(filename, path.extname(filename)).replace(/\s+/g, '_')
    const filePath = path.join(this.polarDir, `${id}.json`)

    const table = format === 'pol'
      ? PolarTable.fromPolFile(content, id)
      : PolarTable.fromExpeditionCsv(content, id)

    const meta: PolarMeta = {
      id,
      name: filename,
      format,
      uploadedAt: new Date().toISOString(),
      twsRange: table.twsRange,
      twaRange: table.twaRange,
    }

    // Store both raw content and metadata
    fs.writeFileSync(filePath, JSON.stringify({ meta, raw: content }, null, 2))
    this.cache.set(id, table)
    return meta
  }

  /** Load a polar by ID, with in-memory caching */
  load(id: string): PolarTable {
    if (this.cache.has(id)) return this.cache.get(id)!

    const filePath = path.join(this.polarDir, `${id}.json`)
    if (!fs.existsSync(filePath)) {
      throw new Error(`PolarStore: polar '${id}' not found`)
    }

    const stored = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
      meta: PolarMeta
      raw: string
    }

    const table =
      stored.meta.format === 'pol'
        ? PolarTable.fromPolFile(stored.raw, id)
        : PolarTable.fromExpeditionCsv(stored.raw, id)

    this.cache.set(id, table)
    return table
  }

  /** List all available polars */
  list(): PolarMeta[] {
    return fs
      .readdirSync(this.polarDir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => {
        const stored = JSON.parse(
          fs.readFileSync(path.join(this.polarDir, f), 'utf8'),
        ) as { meta: PolarMeta }
        return stored.meta
      })
  }

  /** Delete a polar by ID */
  delete(id: string): void {
    const filePath = path.join(this.polarDir, `${id}.json`)
    if (!fs.existsSync(filePath)) throw new Error(`PolarStore: polar '${id}' not found`)
    fs.unlinkSync(filePath)
    this.cache.delete(id)
  }

  private detectFormat(content: string): 'pol' | 'expedition' {
    const firstLine = content.split('\n')[0]
    return firstLine.includes(';') ? 'expedition' : 'pol'
  }
}
