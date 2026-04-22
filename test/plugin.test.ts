/**
 * Plugin endpoint tests.
 *
 * Tests the Express router registered by the SK plugin via registerWithRouter().
 * Uses supertest to make HTTP requests against a minimal Express app,
 * with a mock SK app object — no real SK server required.
 */

import express from 'express'
import request from 'supertest'
import * as path from 'path'
import * as fs from 'fs'
import * as os from 'os'

// ── Mock SK app object ────────────────────────────────────────────────────────

function makeMockApp(dataDir: string) {
  return {
    getDataDirPath: () => dataDir,
    getSelfPath: (_p?: string) => 'vessels.test',
    debug: (_msg: string) => { /* no-op */ },
    error: (_msg: string) => { /* no-op */ },
    handleMessage: (_id: string, _delta: unknown, _v: number) => { /* no-op */ },
    resourcesApi: {
      setResource: async (_type: string, _id: string, _value: unknown) => { /* no-op */ },
    },
  }
}

// ── Test setup ────────────────────────────────────────────────────────────────

const polContent = fs.readFileSync(
  path.join(__dirname, 'fixtures/j53.pol'), 'utf8',
)

function buildApp() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-routing-test-'))
  const mockSkApp = makeMockApp(dataDir)

  // Load the plugin factory
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const pluginFactory = require('../src/index') as (app: typeof mockSkApp) => {
    registerWithRouter: (router: express.Router) => void
    getOpenApi: () => object
    start: (config: Record<string, unknown>) => void
    stop: () => void
  }
  const plugin = pluginFactory(mockSkApp)
  plugin.start({})

  const app = express()
  app.use(express.json())

  const router = express.Router()
  plugin.registerWithRouter(router)
  app.use('/plugins/signalk-weather-routing', router)

  return { app, plugin, dataDir }
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('Plugin endpoints', () => {
  let app: express.Express
  let plugin: ReturnType<ReturnType<typeof buildApp>['plugin']['start']> | undefined
  let dataDir: string
  let uploadedPolarId: string

  beforeAll(() => {
    const built = buildApp()
    app = built.app
    dataDir = built.dataDir
  })

  afterAll(() => {
    fs.rmSync(dataDir, { recursive: true, force: true })
  })

  // ── Polar endpoints ─────────────────────────────────────────────────────────

  describe('POST /polar', () => {
    it('returns 400 when no file is attached', async () => {
      const res = await request(app).post('/plugins/signalk-weather-routing/polar')
      expect(res.status).toBe(400)
      expect(res.body.error).toMatch(/No file/)
    })

    it('uploads a .pol file and returns 201 with metadata', async () => {
      const res = await request(app)
        .post('/plugins/signalk-weather-routing/polar')
        .attach('file', Buffer.from(polContent), 'j53.pol')

      expect(res.status).toBe(201)
      expect(res.body.id).toBeDefined()
      expect(res.body.format).toBe('pol')
      expect(res.body.twsRange.min).toBe(6)
      expect(res.body.twsRange.max).toBe(20)
      expect(res.body.twaRange.min).toBe(52)

      uploadedPolarId = res.body.id as string
    })

    it('returns 400 for a malformed polar file', async () => {
      const res = await request(app)
        .post('/plugins/signalk-weather-routing/polar')
        .attach('file', Buffer.from('not a polar file at all !!!'), 'bad.pol')

      expect(res.status).toBe(400)
      expect(res.body.error).toBeDefined()
    })
  })

  describe('GET /polars', () => {
    it('returns 200 with an array', async () => {
      const res = await request(app).get('/plugins/signalk-weather-routing/polars')
      expect(res.status).toBe(200)
      expect(Array.isArray(res.body)).toBe(true)
    })

    it('includes the previously uploaded polar', async () => {
      const res = await request(app).get('/plugins/signalk-weather-routing/polars')
      const ids = (res.body as Array<{ id: string }>).map((p) => p.id)
      expect(ids).toContain(uploadedPolarId)
    })
  })

  // ── Compute endpoints ───────────────────────────────────────────────────────

  describe('POST /compute — validation', () => {
    it('returns 400 when polarId is missing', async () => {
      const res = await request(app)
        .post('/plugins/signalk-weather-routing/compute')
        .send({ start: { lat: 55, lon: 10, time: '2025-04-20T06:00:00Z' }, end: { lat: 56, lon: 10 } })
      expect(res.status).toBe(400)
      expect(res.body.error).toMatch(/polarId/)
    })

    it('returns 400 when start is incomplete', async () => {
      const res = await request(app)
        .post('/plugins/signalk-weather-routing/compute')
        .send({ polarId: 'j53', start: { lat: 55 }, end: { lat: 56, lon: 10 } })
      expect(res.status).toBe(400)
    })

    it('returns 400 when end is missing', async () => {
      const res = await request(app)
        .post('/plugins/signalk-weather-routing/compute')
        .send({ polarId: 'j53', start: { lat: 55, lon: 10, time: '2025-04-20T06:00:00Z' } })
      expect(res.status).toBe(400)
    })

    it('returns 202 with jobId for a valid request', async () => {
      const res = await request(app)
        .post('/plugins/signalk-weather-routing/compute')
        .send({
          polarId: uploadedPolarId,
          weatherSource: 'openmeteo',
          start: { lat: 55.68, lon: 12.57, time: '2025-04-20T06:00:00Z' },
          end: { lat: 57.01, lon: 9.86 },
          options: { timeStepMinutes: 60 },
        })

      expect(res.status).toBe(202)
      expect(res.body.jobId).toBeDefined()
      expect(res.body.status).toBe('pending')
      expect(res.body.message).toContain(res.body.jobId as string)
    })
  })

  describe('GET /status/:jobId', () => {
    let jobId: string

    beforeAll(async () => {
      const res = await request(app)
        .post('/plugins/signalk-weather-routing/compute')
        .send({
          polarId: uploadedPolarId,
          weatherSource: 'openmeteo',
          start: { lat: 55.68, lon: 12.57, time: '2025-04-20T06:00:00Z' },
          end: { lat: 57.01, lon: 9.86 },
        })
      jobId = res.body.jobId as string
    })

    it('returns the job state', async () => {
      const res = await request(app)
        .get(`/plugins/signalk-weather-routing/status/${jobId}`)
      expect(res.status).toBe(200)
      expect(res.body.jobId).toBe(jobId)
      expect(['pending', 'running', 'complete', 'failed']).toContain(res.body.status)
    })

    it('returns 404 for an unknown jobId', async () => {
      const res = await request(app)
        .get('/plugins/signalk-weather-routing/status/nonexistent')
      expect(res.status).toBe(404)
    })
  })

  describe('GET /jobs', () => {
    it('returns 200 with an array', async () => {
      const res = await request(app).get('/plugins/signalk-weather-routing/jobs')
      expect(res.status).toBe(200)
      expect(Array.isArray(res.body)).toBe(true)
    })

    it('most recent job is first', async () => {
      const res = await request(app).get('/plugins/signalk-weather-routing/jobs')
      const jobs = res.body as Array<{ createdAt: string }>
      if (jobs.length >= 2) {
        expect(new Date(jobs[0].createdAt).getTime())
          .toBeGreaterThanOrEqual(new Date(jobs[1].createdAt).getTime())
      }
    })
  })

  describe('GET /isochrones/:jobId', () => {
    it('returns 409 when job is still pending/running', async () => {
      // Submit a new job but do not wait for it
      const submitRes = await request(app)
        .post('/plugins/signalk-weather-routing/compute')
        .send({
          polarId: uploadedPolarId,
          weatherSource: 'openmeteo',
          start: { lat: 55.68, lon: 12.57, time: '2025-04-20T06:00:00Z' },
          end: { lat: 57.01, lon: 9.86 },
        })
      const { jobId } = submitRes.body as { jobId: string }

      // Immediately fetch isochrones — job is likely still pending/running
      const res = await request(app)
        .get(`/plugins/signalk-weather-routing/isochrones/${jobId}`)

      // Either 409 (not complete) or 200 (if it completed very fast) — both valid
      expect([200, 409]).toContain(res.status)
    })

    it('returns 404 for unknown jobId', async () => {
      const res = await request(app)
        .get('/plugins/signalk-weather-routing/isochrones/doesnotexist')
      expect(res.status).toBe(404)
    })
  })

  // ── GRIB file endpoints ─────────────────────────────────────────────────────

  describe('POST /grib', () => {
    it('returns 400 when no file is attached', async () => {
      const res = await request(app).post('/plugins/signalk-weather-routing/grib')
      expect(res.status).toBe(400)
      expect(res.body.error).toMatch(/No file/)
    })

    it('accepts a file upload and returns 201 with metadata', async () => {
      const fakeGrib = Buffer.from('GRIB fake binary content for testing')
      const res = await request(app)
        .post('/plugins/signalk-weather-routing/grib')
        .attach('file', fakeGrib, 'gfs_2025041900.grib2')

      expect(res.status).toBe(201)
      expect(res.body.gribId).toBe('gfs_2025041900.grib2')
      expect(res.body.sizeBytes).toBe(fakeGrib.length)
      expect(res.body.uploadedAt).toBeDefined()
    })
  })

  describe('GET /gribs', () => {
    it('returns 200 with an array', async () => {
      const res = await request(app).get('/plugins/signalk-weather-routing/gribs')
      expect(res.status).toBe(200)
      expect(Array.isArray(res.body)).toBe(true)
    })

    it('includes the previously uploaded GRIB file', async () => {
      const res = await request(app).get('/plugins/signalk-weather-routing/gribs')
      const ids = (res.body as Array<{ gribId: string }>).map((g) => g.gribId)
      expect(ids).toContain('gfs_2025041900.grib2')
    })
  })

  describe('DELETE /grib/:id', () => {
    it('deletes an uploaded GRIB file and returns 204', async () => {
      // Upload a temp GRIB
      await request(app)
        .post('/plugins/signalk-weather-routing/grib')
        .attach('file', Buffer.from('temp'), 'temp_delete.grib2')

      const res = await request(app)
        .delete('/plugins/signalk-weather-routing/grib/temp_delete.grib2')
      expect(res.status).toBe(204)
    })

    it('returns 404 for a GRIB file that does not exist', async () => {
      const res = await request(app)
        .delete('/plugins/signalk-weather-routing/grib/doesnotexist.grib2')
      expect(res.status).toBe(404)
    })
  })

  describe('DELETE /polar/:id', () => {
    it('returns 204 after deleting an existing polar', async () => {
      // Upload a temporary polar to delete
      const uploadRes = await request(app)
        .post('/plugins/signalk-weather-routing/polar')
        .attach('file', Buffer.from(polContent), 'temp_delete_me.pol')
      const tempId = uploadRes.body.id as string

      const res = await request(app)
        .delete(`/plugins/signalk-weather-routing/polar/${tempId}`)
      expect(res.status).toBe(204)
    })

    it('returns 404 for a polar that does not exist', async () => {
      const res = await request(app)
        .delete('/plugins/signalk-weather-routing/polar/does_not_exist')
      expect(res.status).toBe(404)
    })
  })

  describe('DELETE /compute/:jobId', () => {
    it('returns 404 for unknown jobId', async () => {
      const res = await request(app)
        .delete('/plugins/signalk-weather-routing/compute/doesnotexist')
      expect(res.status).toBe(404)
    })
  })
})
