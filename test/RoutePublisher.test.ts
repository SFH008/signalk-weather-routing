import { RoutePublisher } from '../src/resources/RoutePublisher'
import { RoutePoint } from '../src/types'

// ─── Mock SK app objects ──────────────────────────────────────────────────────

function makeV2App() {
  return {
    handleMessage: jest.fn(),
    debug: jest.fn(),
    error: jest.fn(),
    resourcesApi: {
      setResource: jest.fn().mockResolvedValue(undefined),
    },
  }
}

function makeV1App() {
  return {
    handleMessage: jest.fn(),
    debug: jest.fn(),
    error: jest.fn(),
    // No resourcesApi — simulates SK server < v2
  }
}

// ─── Fixtures ─────────────────────────────────────────────────────────────────

function makePath(n: number): RoutePoint[] {
  return Array.from({ length: n }, (_, i) => ({
    position: { lat: 55 + i * 0.1, lon: 10 + i * 0.1 },
    time: new Date(Date.now() + i * 3_600_000),
    bearing: 45,
    boatSpeed: 6.5,
    tws: 12,
    twd: 225,
    twa: -60,
  }))
}

const END = { lat: 57.0, lon: 11.0 }
const ETA = new Date('2025-04-22T14:00:00Z')
const DIST = 142.3

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('RoutePublisher', () => {

  // ── SK v2 ──────────────────────────────────────────────────────────────────

  describe('SK v2 (app.resourcesApi present)', () => {
    it('calls app.resourcesApi.setResource with type "routes"', async () => {
      const app = makeV2App()
      const publisher = new RoutePublisher(app)
      await publisher.publish(makePath(5), END, ETA, DIST)
      expect(app.resourcesApi.setResource).toHaveBeenCalledTimes(1)
      expect(app.resourcesApi.setResource.mock.calls[0][0]).toBe('routes')
    })

    it('returns a UUID string', async () => {
      const app = makeV2App()
      const publisher = new RoutePublisher(app)
      const id = await publisher.publish(makePath(5), END, ETA, DIST)
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
    })

    it('the routeId passed to setResource matches the returned id', async () => {
      const app = makeV2App()
      const publisher = new RoutePublisher(app)
      const id = await publisher.publish(makePath(5), END, ETA, DIST)
      expect(app.resourcesApi.setResource.mock.calls[0][1]).toBe(id)
    })

    it('also emits a handleMessage delta', async () => {
      const app = makeV2App()
      const publisher = new RoutePublisher(app)
      await publisher.publish(makePath(5), END, ETA, DIST)
      expect(app.handleMessage).toHaveBeenCalledTimes(1)
    })

    it('uses the provided routeName in the resource', async () => {
      const app = makeV2App()
      const publisher = new RoutePublisher(app)
      await publisher.publish(makePath(5), END, ETA, DIST, 'My Test Route')
      const resource = app.resourcesApi.setResource.mock.calls[0][2] as { name: string }
      expect(resource.name).toBe('My Test Route')
    })

    it('uses a default name when routeName is not provided', async () => {
      const app = makeV2App()
      const publisher = new RoutePublisher(app)
      await publisher.publish(makePath(5), END, ETA, DIST)
      const resource = app.resourcesApi.setResource.mock.calls[0][2] as { name: string }
      expect(resource.name).toMatch(/Weather Route/)
    })

    it('does not log a warning about missing resourcesApi', async () => {
      const app = makeV2App()
      new RoutePublisher(app) // constructor
      expect(app.debug).not.toHaveBeenCalledWith(expect.stringContaining('falling back'))
    })
  })

  // ── SK v1 fallback ─────────────────────────────────────────────────────────

  describe('SK v1 fallback (no app.resourcesApi)', () => {
    it('does not throw when resourcesApi is absent', async () => {
      const app = makeV1App()
      const publisher = new RoutePublisher(app)
      await expect(publisher.publish(makePath(5), END, ETA, DIST)).resolves.toBeDefined()
    })

    it('still emits a handleMessage delta', async () => {
      const app = makeV1App()
      const publisher = new RoutePublisher(app)
      await publisher.publish(makePath(5), END, ETA, DIST)
      expect(app.handleMessage).toHaveBeenCalledTimes(1)
    })

    it('logs a debug warning about the fallback', () => {
      const app = makeV1App()
      new RoutePublisher(app)
      expect(app.debug).toHaveBeenCalledWith(expect.stringContaining('falling back'))
    })

    it('returns a UUID even without resourcesApi', async () => {
      const app = makeV1App()
      const publisher = new RoutePublisher(app)
      const id = await publisher.publish(makePath(5), END, ETA, DIST)
      expect(id).toMatch(/^[0-9a-f-]{36}$/i)
    })
  })

  // ── GeoJSON structure ──────────────────────────────────────────────────────

  describe('GeoJSON route structure', () => {
    it('produces a valid GeoJSON LineString feature', async () => {
      const app = makeV2App()
      const publisher = new RoutePublisher(app)
      await publisher.publish(makePath(4), END, ETA, DIST)
      const resource = app.resourcesApi.setResource.mock.calls[0][2] as {
        feature: { type: string; geometry: { type: string; coordinates: number[][] } }
      }
      expect(resource.feature.type).toBe('Feature')
      expect(resource.feature.geometry.type).toBe('LineString')
      expect(Array.isArray(resource.feature.geometry.coordinates)).toBe(true)
    })

    it('coordinates are [lon, lat] pairs', async () => {
      const app = makeV2App()
      const publisher = new RoutePublisher(app)
      const path = makePath(3)
      await publisher.publish(path, END, ETA, DIST)
      const resource = app.resourcesApi.setResource.mock.calls[0][2] as {
        feature: { geometry: { coordinates: number[][] } }
      }
      const coords = resource.feature.geometry.coordinates
      // First coordinate: [lon, lat]
      expect(coords[0][0]).toBeCloseTo(path[0].position.lon, 4)
      expect(coords[0][1]).toBeCloseTo(path[0].position.lat, 4)
    })

    it('appends the destination as the final coordinate', async () => {
      const app = makeV2App()
      const publisher = new RoutePublisher(app)
      await publisher.publish(makePath(3), END, ETA, DIST)
      const resource = app.resourcesApi.setResource.mock.calls[0][2] as {
        feature: { geometry: { coordinates: number[][] } }
      }
      const coords = resource.feature.geometry.coordinates
      const last = coords[coords.length - 1]
      expect(last[0]).toBeCloseTo(END.lon, 4)
      expect(last[1]).toBeCloseTo(END.lat, 4)
    })

    it('properties include etaUtc and distanceNm', async () => {
      const app = makeV2App()
      const publisher = new RoutePublisher(app)
      await publisher.publish(makePath(3), END, ETA, DIST)
      const resource = app.resourcesApi.setResource.mock.calls[0][2] as {
        feature: { properties: { etaUtc: string; distanceNm: number; generatedBy: string } }
      }
      expect(resource.feature.properties.etaUtc).toBe(ETA.toISOString())
      expect(resource.feature.properties.distanceNm).toBeCloseTo(DIST, 1)
      expect(resource.feature.properties.generatedBy).toBe('signalk-weather-routing')
    })

    it('properties include wind data arrays of correct length', async () => {
      const app = makeV2App()
      const publisher = new RoutePublisher(app)
      const path = makePath(5)
      await publisher.publish(path, END, ETA, DIST)
      const resource = app.resourcesApi.setResource.mock.calls[0][2] as {
        feature: { properties: { tws: number[]; twd: number[]; twa: number[]; boatSpeed: number[] } }
      }
      expect(resource.feature.properties.tws).toHaveLength(path.length)
      expect(resource.feature.properties.twd).toHaveLength(path.length)
      expect(resource.feature.properties.twa).toHaveLength(path.length)
      expect(resource.feature.properties.boatSpeed).toHaveLength(path.length)
    })
  })

  // ── Delta format ───────────────────────────────────────────────────────────

  describe('handleMessage delta format', () => {
    it('delta path contains the route UUID', async () => {
      const app = makeV2App()
      const publisher = new RoutePublisher(app)
      const id = await publisher.publish(makePath(3), END, ETA, DIST)
      const delta = app.handleMessage.mock.calls[0][1] as {
        updates: Array<{ values: Array<{ path: string }> }>
      }
      expect(delta.updates[0].values[0].path).toBe(`resources.routes.${id}`)
    })

    it('delta version is 2', async () => {
      const app = makeV2App()
      const publisher = new RoutePublisher(app)
      await publisher.publish(makePath(3), END, ETA, DIST)
      expect(app.handleMessage.mock.calls[0][2]).toBe(2)
    })

    it('plugin id in delta is signalk-weather-routing', async () => {
      const app = makeV2App()
      const publisher = new RoutePublisher(app)
      await publisher.publish(makePath(3), END, ETA, DIST)
      expect(app.handleMessage.mock.calls[0][0]).toBe('signalk-weather-routing')
    })
  })
})
