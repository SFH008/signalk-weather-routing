import * as fs from 'fs'
import * as path from 'path'
import { PolarTable } from '../src/polar/PolarTable'
import { IsochroneEngine } from '../src/engine/IsochroneEngine'
import { WeatherAdapter } from '../src/weather/WeatherAdapter'
import { BoundingBox, WindVector } from '../src/types'

// ─── Mock weather adapter ─────────────────────────────────────────────────────

/** Constant wind from 225° (SW) at a given speed — simplest deterministic test case */
function constantWindAdapter(speedKnots: number, directionDeg: number): WeatherAdapter {
  return {
    sourceName: 'MockConstantWind',
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    async prefetch(_bounds: BoundingBox, _start: Date, _hours: number): Promise<void> {
      // no-op — no prefetch needed for constant wind
    },
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    async getWind(_lat: number, _lon: number, _time: Date): Promise<WindVector> {
      return { speedKnots, directionDeg }
    },
  }
}

// ─── Fixtures ─────────────────────────────────────────────────────────────────

const polContent = fs.readFileSync(path.join(__dirname, 'fixtures/j53.pol'), 'utf8')

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('IsochroneEngine.compute', () => {
  let polar: PolarTable
  let engine: IsochroneEngine

  beforeEach(() => {
    polar = PolarTable.fromPolFile(polContent)
    engine = new IsochroneEngine()
  })

  it('reaches a destination 30 nm directly downwind within time limit', async () => {
    // Wind from North (0°), boat heads South — destination 30 nm south
    const start = { lat: 55.0, lon: 10.0 }
    const end = { lat: 54.5, lon: 10.0 } // ~33 nm south
    const departure = new Date('2025-04-20T06:00:00Z')
    const weather = constantWindAdapter(12, 0) // 12 kts from north

    const result = await engine.compute(start, end, departure, weather, polar, {
      timeStepMinutes: 60,
      maxDays: 3,
      bearingStepDeg: 10,
      avoidLand: false,
    })

    expect(result.path.length).toBeGreaterThan(1)
    expect(result.distanceNm).toBeGreaterThan(0)
    expect(result.etaUtc.getTime()).toBeGreaterThan(departure.getTime())
  }, 30_000) // allow 30s for computation

  it('first path point is at the start position', async () => {
    const start = { lat: 55.0, lon: 10.0 }
    const end = { lat: 54.5, lon: 10.0 }
    const departure = new Date('2025-04-20T06:00:00Z')
    const weather = constantWindAdapter(12, 0)

    const result = await engine.compute(start, end, departure, weather, polar, {
      timeStepMinutes: 60,
      maxDays: 3,
      bearingStepDeg: 10,
      avoidLand: false,
    })

    expect(result.path[0].position.lat).toBeCloseTo(start.lat, 3)
    expect(result.path[0].position.lon).toBeCloseTo(start.lon, 3)
  }, 30_000)

  it('path timestamps are strictly ascending', async () => {
    const start = { lat: 55.0, lon: 10.0 }
    const end = { lat: 54.5, lon: 10.0 }
    const departure = new Date('2025-04-20T06:00:00Z')
    const weather = constantWindAdapter(12, 0)

    const result = await engine.compute(start, end, departure, weather, polar, {
      timeStepMinutes: 60,
      maxDays: 3,
      bearingStepDeg: 10,
      avoidLand: false,
    })

    for (let i = 1; i < result.path.length; i++) {
      expect(result.path[i].time.getTime()).toBeGreaterThan(result.path[i - 1].time.getTime())
    }
  }, 30_000)

  it('ETA matches the time of the last path point', async () => {
    const start = { lat: 55.0, lon: 10.0 }
    const end = { lat: 54.5, lon: 10.0 }
    const departure = new Date('2025-04-20T06:00:00Z')
    const weather = constantWindAdapter(12, 0)

    const result = await engine.compute(start, end, departure, weather, polar, {
      timeStepMinutes: 60,
      maxDays: 3,
      bearingStepDeg: 10,
      avoidLand: false,
    })

    const lastPoint = result.path[result.path.length - 1]
    // ETA should match arrival ring time (within one step)
    expect(Math.abs(result.etaUtc.getTime() - lastPoint.time.getTime())).toBeLessThan(
      2 * 60 * 60 * 1000, // within 2 hours
    )
  }, 30_000)

  it('abort() causes compute to throw', async () => {
    const start = { lat: 55.0, lon: 10.0 }
    const end = { lat: 50.0, lon: 10.0 } // far away — won't complete before abort
    const departure = new Date('2025-04-20T06:00:00Z')

    // Weather that returns very slowly — simulated by aborting immediately
    const slowWeather: WeatherAdapter = {
      sourceName: 'SlowMock',
      async prefetch() { /* no-op */ },
      async getWind() {
        return { speedKnots: 10, directionDeg: 0 }
      },
    }

    const computePromise = engine.compute(start, end, departure, slowWeather, polar, {
      timeStepMinutes: 60,
      maxDays: 1,
      bearingStepDeg: 30,
      avoidLand: false,
    })

    // Abort immediately after kicking off
    engine.abort()

    await expect(computePromise).rejects.toThrow(/aborted/)
  }, 10_000)

  it('throws when destination unreachable within maxDays', async () => {
    const start = { lat: 55.0, lon: 10.0 }
    const end = { lat: 54.5, lon: 10.0 }
    const departure = new Date('2025-04-20T06:00:00Z')

    // Calm conditions — very low boat speed everywhere
    const calmWeather = constantWindAdapter(1, 0) // 1 kt TWS → minimal boatspeed

    await expect(
      engine.compute(start, end, departure, calmWeather, polar, {
        timeStepMinutes: 60,
        maxDays: 0.1, // only ~2.4 hours allowed
        bearingStepDeg: 30,
        avoidLand: false,
      }),
    ).rejects.toThrow()
  }, 15_000)
})
