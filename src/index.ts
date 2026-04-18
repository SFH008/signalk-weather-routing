import { RoutingOptions, JobState, JobStatus, RoutingRequest } from './types'
import { PolarStore } from './polar/PolarStore'
import { OpenMeteoAdapter } from './weather/OpenMeteoAdapter'
import { GribAdapter } from './weather/GribAdapter'
import { IsochroneEngine } from './engine/IsochroneEngine'
import { RoutePublisher } from './resources/RoutePublisher'
import * as crypto from 'crypto'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
module.exports = (app: any) => {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
  const dataDir: string = app.getDataDirPath()

  const polarStore = new PolarStore(dataDir)
  const engine = new IsochroneEngine()
  const publisher = new RoutePublisher(app)

  // In-memory job queue — survives plugin stop/start cycles if needed via disk later
  const jobs = new Map<string, JobState>()

  const plugin = {
    id: 'signalk-weather-routing',
    name: 'Weather Routing',
    description: 'Isochrone-based passage routing using Open-Meteo or GRIB2 wind data',

    schema: {
      type: 'object',
      properties: {
        weatherSource: {
          type: 'string',
          title: 'Default Weather Data Source',
          enum: ['openmeteo', 'grib'],
          default: 'openmeteo',
        },
        defaultPolarId: {
          type: 'string',
          title: 'Default Polar File ID (optional)',
          default: '',
        },
        landMaskPrecision: {
          type: 'string',
          title: 'Land Mask Precision',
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

    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    start(_config: Record<string, unknown>) {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
      app.debug('signalk-weather-routing started')
    },

    stop() {
      engine.abort()
    },

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    registerWithRouter(router: any) {
      // Multipart body parsing for file uploads
      // eslint-disable-next-line @typescript-eslint/no-var-requires, @typescript-eslint/no-unsafe-assignment
      const multer = require('multer')
      // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call
      const upload = multer({ storage: multer.memoryStorage() })

      // ── Polar endpoints ─────────────────────────────────────────────────────

      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
      router.post('/polar', upload.single('file'), (req: any, res: any) => {
        try {
          // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
          const content = (req.file.buffer as Buffer).toString('utf8')
          // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
          const meta = polarStore.save(content, req.file.originalname as string)
          // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
          res.status(201).json(meta)
        } catch (err) {
          // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
          res.status(400).json({ error: (err as Error).message })
        }
      })

      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
      router.get('/polars', (_req: any, res: any) => {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
        res.json(polarStore.list())
      })

      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
      router.delete('/polar/:id', (req: any, res: any) => {
        try {
          // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
          polarStore.delete(req.params.id as string)
          // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
          res.status(204).send()
        } catch (err) {
          // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
          res.status(404).json({ error: (err as Error).message })
        }
      })

      // ── Compute endpoints ───────────────────────────────────────────────────

      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
      router.post('/compute', (req: any, res: any) => {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
        const body = req.body as RoutingRequest

        const jobId = crypto.randomBytes(4).toString('hex')
        const job: JobState = {
          jobId,
          status: 'pending',
          request: body,
          createdAt: new Date(),
        }
        jobs.set(jobId, job)

        // Run async — do not await
        void runJob(job)

        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
        res.status(202).json({
          jobId,
          status: 'pending',
          message: `Job queued. Poll GET /plugins/signalk-weather-routing/status/${jobId}`,
        })
      })

      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
      router.get('/status/:jobId', (req: any, res: any) => {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        const job = jobs.get(req.params.jobId as string)
        if (!job) {
          // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
          res.status(404).json({ error: 'Job not found' })
          return
        }
        // Strip parent references before serialising (circular)
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
        res.json(sanitiseJob(job))
      })

      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
      router.delete('/compute/:jobId', (req: any, res: any) => {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        const job = jobs.get(req.params.jobId as string)
        if (!job) {
          // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
          res.status(404).json({ error: 'Job not found' })
          return
        }
        if (job.status === 'running') engine.abort()
        job.status = 'aborted'
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
        res.status(200).json({ jobId: job.jobId, status: 'aborted' })
      })

      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
      router.get('/jobs', (_req: any, res: any) => {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
        res.json([...jobs.values()].map(sanitiseJob))
      })
    },
  }

  // ── Job runner ────────────────────────────────────────────────────────────────

  async function runJob(job: JobState): Promise<void> {
    job.status = 'running'
    job.startedAt = new Date()

    try {
      const req = job.request
      const polar = polarStore.load(req.polarId)

      const weatherSource = req.weatherSource ?? 'openmeteo'
      const weather = weatherSource === 'grib' ? new GribAdapter() : new OpenMeteoAdapter()

      const options: Partial<RoutingOptions> = req.options ?? {}

      const result = await engine.compute(
        req.start,
        req.end,
        new Date(req.start.time),
        weather,
        polar,
        options,
      )

      const routeId = await publisher.publish(
        result.path,
        req.end,
        result.etaUtc,
        result.distanceNm,
        options.routeName,
      )

      job.status = 'complete'
      job.completedAt = new Date()
      job.routeId = routeId
      job.etaUtc = result.etaUtc.toISOString()
      job.distanceNm = result.distanceNm
    } catch (err) {
      job.status = 'failed'
      job.completedAt = new Date()
      job.error = (err as Error).message
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
      app.error(`signalk-weather-routing job ${job.jobId} failed: ${job.error}`)
    }
  }

  function sanitiseJob(job: JobState): Omit<JobState, 'request'> & { request: unknown } {
    // Shallow copy without circular route point parents
    return {
      ...job,
      request: {
        polarId: job.request.polarId,
        weatherSource: job.request.weatherSource,
        start: job.request.start,
        end: job.request.end,
      },
    }
  }

  return plugin
}
