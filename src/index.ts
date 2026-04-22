import { Router, Request, Response } from 'express'
import multer from 'multer'
import * as crypto from 'crypto'

import { RoutingOptions, JobState, RoutingRequest, RoutePoint } from './types'
import { PolarStore } from './polar/PolarStore'
import { OpenMeteoAdapter } from './weather/OpenMeteoAdapter'
import { GribAdapter } from './weather/GribAdapter'
import { IsochroneEngine, EngineResult } from './engine/IsochroneEngine'
import { RoutePublisher } from './resources/RoutePublisher'

// ── Type shim for the SK app object ──────────────────────────────────────────
interface SkApp {
  getDataDirPath(): string
  getSelfPath(path?: string): string
  debug(msg: string): void
  error(msg: string): void
  handleMessage(pluginId: string, delta: unknown, version: number): void
  resourcesApi: {
    setResource(type: string, id: string, value: unknown): Promise<void>
  }
}

// ─────────────────────────────────────────────────────────────────────────────

module.exports = (app: SkApp) => {
  const dataDir = app.getDataDirPath()

  const upload = multer({ storage: multer.memoryStorage() })
  const polarStore = new PolarStore(dataDir)
  const engine = new IsochroneEngine()
  const publisher = new RoutePublisher(app)

  const jobs = new Map<string, JobState>()
  const isochroneCache = new Map<string, object>()

  const plugin = {
    id: 'signalk-weather-routing',
    name: 'Weather Routing',
    description:
      'Isochrone-based passage routing using Open-Meteo or GRIB2 wind data. ' +
      'Computes the fastest sailing route and publishes it as a Signal K route resource.',

    schema: {
      type: 'object',
      required: [],
      properties: {
        weatherSource: {
          type: 'string',
          title: 'Default Weather Data Source',
          description: 'Open-Meteo requires internet. GRIB requires a pre-uploaded file.',
          enum: ['openmeteo', 'grib'],
          default: 'openmeteo',
        },
        defaultPolarId: {
          type: 'string',
          title: 'Default Polar File ID',
          description: 'Pre-selected polar for new routing jobs (optional).',
          default: '',
        },
        landMaskPrecision: {
          type: 'string',
          title: 'Land Mask Precision',
          description: 'Low = bundled GSHHS L1. High = full GSHHS (accurate for coastal routing).',
          enum: ['low', 'high'],
          default: 'low',
        },
        signalKPolarPlugin: {
          type: 'boolean',
          title: 'Use signalk-polar plugin as an additional polar source',
          default: false,
        },
      },
    },

    start(_config: Record<string, unknown>) {
      app.debug('signalk-weather-routing started')
    },

    stop() {
      engine.abort()
    },

    registerWithRouter(router: Router) {
      // ── GRIB file endpoints ─────────────────────────────────────────────────

      router.post('/grib', upload.single('file'), (req: Request, res: Response) => {
        if (!req.file) {
          res.status(400).json({ error: 'No file uploaded. Use multipart/form-data with field "file".' })
          return
        }
        try {
          const gribDir = require('path').join(dataDir, 'gribs')
          require('fs').mkdirSync(gribDir, { recursive: true })
          const gribId = req.file.originalname.replace(/\s+/g, '_')
          const gribPath = require('path').join(gribDir, gribId)
          require('fs').writeFileSync(gribPath, req.file.buffer)
          const stats = require('fs').statSync(gribPath)
          res.status(201).json({
            gribId,
            filename: req.file.originalname,
            sizeBytes: stats.size,
            uploadedAt: new Date().toISOString(),
          })
        } catch (err) {
          res.status(400).json({ error: (err as Error).message })
        }
      })

      router.get('/gribs', (_req: Request, res: Response) => {
        try {
          const gribDir = require('path').join(dataDir, 'gribs')
          if (!require('fs').existsSync(gribDir)) { res.json([]); return }
          const files = require('fs').readdirSync(gribDir) as string[]
          const list = files.map((f: string) => {
            const stats = require('fs').statSync(require('path').join(gribDir, f))
            return { gribId: f, sizeBytes: stats.size, uploadedAt: stats.mtime }
          })
          res.json(list)
        } catch (err) {
          res.status(500).json({ error: (err as Error).message })
        }
      })

      router.delete('/grib/:id', (req: Request, res: Response) => {
        try {
          const gribPath = require('path').join(dataDir, 'gribs', String(req.params.id))
          if (!require('fs').existsSync(gribPath)) {
            res.status(404).json({ error: `GRIB file '${String(req.params.id)}' not found` }); return
          }
          require('fs').unlinkSync(gribPath)
          res.status(204).send()
        } catch (err) {
          res.status(500).json({ error: (err as Error).message })
        }
      })

      // ── Polar endpoints ─────────────────────────────────────────────────────

      router.post('/polar', upload.single('file'), (req: Request, res: Response) => {
        if (!req.file) {
          res.status(400).json({ error: 'No file uploaded. Use multipart/form-data with field "file".' })
          return
        }
        try {
          const content = req.file.buffer.toString('utf8')
          const meta = polarStore.save(content, req.file.originalname)
          res.status(201).json(meta)
        } catch (err) {
          res.status(400).json({ error: (err as Error).message })
        }
      })

      router.get('/polars', (_req: Request, res: Response) => {
        res.json(polarStore.list())
      })

      router.delete('/polar/:id', (req: Request, res: Response) => {
        try {
          polarStore.delete(String(String(req.params.id)))
          res.status(204).send()
        } catch (err) {
          res.status(404).json({ error: (err as Error).message })
        }
      })

      // ── Routing endpoints ───────────────────────────────────────────────────

      router.post('/compute', (req: Request, res: Response) => {
        const body = req.body as RoutingRequest
        if (!body.polarId) { res.status(400).json({ error: 'polarId is required' }); return }
        if (!body.start?.lat || !body.start?.lon || !body.start?.time) {
          res.status(400).json({ error: 'start.lat, start.lon, start.time are required' }); return
        }
        if (!body.end?.lat || !body.end?.lon) {
          res.status(400).json({ error: 'end.lat and end.lon are required' }); return
        }

        const jobId = crypto.randomBytes(4).toString('hex')
        const job: JobState = { jobId, status: 'pending', request: body, createdAt: new Date(), progress: 0 }
        jobs.set(jobId, job)
        void runJob(job)

        res.status(202).json({
          jobId, status: 'pending',
          message: `Job queued. Poll GET /plugins/signalk-weather-routing/status/${jobId}`,
        })
      })

      router.get('/status/:jobId', (req: Request, res: Response) => {
        const job = jobs.get(String(String(req.params.jobId)))
        if (!job) { res.status(404).json({ error: `Job '${String(req.params.jobId)}' not found` }); return }
        res.json(sanitiseJob(job))
      })

      router.delete('/compute/:jobId', (req: Request, res: Response) => {
        const job = jobs.get(String(String(req.params.jobId)))
        if (!job) { res.status(404).json({ error: `Job '${String(req.params.jobId)}' not found` }); return }
        if (job.status === 'running') engine.abort()
        job.status = 'aborted'
        res.json({ jobId: job.jobId, status: 'aborted' })
      })

      router.get('/jobs', (_req: Request, res: Response) => {
        const sorted = [...jobs.values()]
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          .map(sanitiseJob)
        res.json(sorted)
      })

      // ── Isochrones endpoint ─────────────────────────────────────────────────

      router.get('/isochrones/:jobId', (req: Request, res: Response) => {
        const job = jobs.get(String(String(req.params.jobId)))
        if (!job) { res.status(404).json({ error: `Job '${String(req.params.jobId)}' not found` }); return }
        if (job.status !== 'complete') {
          res.status(409).json({ error: `Job is ${job.status} — isochrones only available after completion` })
          return
        }
        const geojson = isochroneCache.get(String(String(req.params.jobId)))
        if (!geojson) { res.status(404).json({ error: 'Isochrone data not available' }); return }
        res.json(geojson)
      })
    },

    getOpenApi() { return openApiSpec },
  }

  // ── Job runner ───────────────────────────────────────────────────────────────

  async function runJob(job: JobState): Promise<void> {
    job.status = 'running'
    job.startedAt = new Date()

    try {
      const req = job.request
      const polar = polarStore.load(req.polarId)
      const weather = req.weatherSource === 'grib' ? new GribAdapter() : new OpenMeteoAdapter()

      // If GRIB source selected, load the file before routing
      if (req.weatherSource === 'grib') {
        if (!req.gribId) throw new Error('gribId is required when weatherSource is "grib"')
        const gribPath = require('path').join(dataDir, 'gribs', req.gribId)
        await (weather as GribAdapter).loadFile(gribPath)
      }

      const options: Partial<RoutingOptions> = req.options ?? {}

      const result: EngineResult = await engine.compute(
        req.start, req.end, new Date(req.start.time), weather, polar, options,
      )

      const routeId = await publisher.publish(
        result.path, req.end, result.etaUtc, result.distanceNm, options.routeName,
      )

      isochroneCache.set(job.jobId, buildIsochroneGeoJSON(result.isochrones))

      job.status = 'complete'
      job.completedAt = new Date()
      job.routeId = routeId
      job.etaUtc = result.etaUtc.toISOString()
      job.distanceNm = result.distanceNm
      job.progress = 100

      app.debug(
        `signalk-weather-routing: job ${job.jobId} complete — ` +
        `${result.distanceNm.toFixed(1)} nm, ETA ${result.etaUtc.toISOString()}`,
      )
    } catch (err) {
      job.status = 'failed'
      job.completedAt = new Date()
      job.error = (err as Error).message
      app.error(`signalk-weather-routing: job ${job.jobId} failed — ${job.error}`)
    }
  }

  function buildIsochroneGeoJSON(isochrones: RoutePoint[][]): object {
    const features = isochrones
      .map((ring, stepIndex) => {
        if (ring.length === 0) return null
        const coords = ring.map((p) => [p.position.lon, p.position.lat])
        coords.push(coords[0]) // close polygon
        return {
          type: 'Feature',
          geometry: { type: 'Polygon', coordinates: [coords] },
          properties: {
            stepIndex,
            totalSteps: isochrones.length,
            timeUtc: ring[0]?.time.toISOString() ?? null,
          },
        }
      })
      .filter(Boolean)

    return { type: 'FeatureCollection', features }
  }

  function sanitiseJob(job: JobState) {
    return {
      jobId: job.jobId, status: job.status,
      createdAt: job.createdAt, startedAt: job.startedAt, completedAt: job.completedAt,
      progress: job.progress, routeId: job.routeId,
      etaUtc: job.etaUtc, distanceNm: job.distanceNm, error: job.error,
      request: {
        polarId: job.request.polarId, weatherSource: job.request.weatherSource,
        start: job.request.start, end: job.request.end, options: job.request.options,
      },
    }
  }

  return plugin
}

// ── OpenAPI spec (kept separate so it doesn't clutter the plugin logic) ───────

const openApiSpec = {
  openapi: '3.0.0',
  info: { title: 'signalk-weather-routing', version: '0.1.0',
    description: 'Isochrone weather routing for Signal K' },
  paths: {
    '/plugins/signalk-weather-routing/polar': {
      post: { summary: 'Upload a polar file (.pol or Expedition CSV)',
        requestBody: { required: true, content: { 'multipart/form-data': { schema: {
          type: 'object', properties: { file: { type: 'string', format: 'binary' }}}}}},
        responses: { '201': { description: 'Polar saved' }, '400': { description: 'Parse error' }}},
      get: { summary: 'List available polars',
        responses: { '200': { description: 'Array of PolarMeta' }}},
    },
    '/plugins/signalk-weather-routing/polar/{id}': {
      delete: { summary: 'Delete a polar', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' }}],
        responses: { '204': { description: 'Deleted' }, '404': { description: 'Not found' }}},
    },
    '/plugins/signalk-weather-routing/compute': {
      post: { summary: 'Submit a routing job (async, returns jobId immediately)',
        requestBody: { required: true, content: { 'application/json': { schema: { '$ref': '#/components/schemas/RoutingRequest' }}}},
        responses: { '202': { description: 'Accepted' }, '400': { description: 'Validation error' }}},
    },
    '/plugins/signalk-weather-routing/status/{jobId}': {
      get: { summary: 'Poll job status', parameters: [{ name: 'jobId', in: 'path', required: true, schema: { type: 'string' }}],
        responses: { '200': { description: 'JobState' }, '404': { description: 'Not found' }}},
      delete: { summary: 'Abort a running job', parameters: [{ name: 'jobId', in: 'path', required: true, schema: { type: 'string' }}],
        responses: { '200': { description: 'Aborted' }, '404': { description: 'Not found' }}},
    },
    '/plugins/signalk-weather-routing/isochrones/{jobId}': {
      get: { summary: 'GeoJSON FeatureCollection of isochrone rings (complete jobs only)',
        parameters: [{ name: 'jobId', in: 'path', required: true, schema: { type: 'string' }}],
        responses: { '200': { description: 'GeoJSON FeatureCollection' }, '404': { description: 'Not found' }, '409': { description: 'Job not complete' }}},
    },
    '/plugins/signalk-weather-routing/jobs': {
      get: { summary: 'List all jobs, most recent first',
        responses: { '200': { description: 'Array of JobState' }}},
    },
  },
  components: {
    schemas: {
      RoutingRequest: {
        type: 'object', required: ['polarId', 'start', 'end'],
        properties: {
          polarId: { type: 'string', example: 'jeanneau53' },
          weatherSource: { type: 'string', enum: ['openmeteo', 'grib'], default: 'openmeteo' },
          gribId: { type: 'string' },
          start: { type: 'object', required: ['lat', 'lon', 'time'],
            properties: { lat: { type: 'number' }, lon: { type: 'number' }, time: { type: 'string', format: 'date-time' }}},
          end: { type: 'object', required: ['lat', 'lon'],
            properties: { lat: { type: 'number' }, lon: { type: 'number' }}},
          options: { type: 'object', properties: {
            timeStepMinutes: { type: 'integer', default: 60 },
            maxDays: { type: 'integer', default: 7 },
            bearingStepDeg: { type: 'integer', default: 5 },
            routeName: { type: 'string' },
            avoidLand: { type: 'boolean', default: true },
          }},
        },
      },
    },
  },
}
