/**
 * Core types for signalk-weather-routing.
 * All geographic coordinates are decimal degrees WGS84.
 * All speeds are knots. All bearings/angles are degrees true.
 */

export interface Position {
  lat: number
  lon: number
}

export interface BoundingBox {
  minLat: number
  maxLat: number
  minLon: number
  maxLon: number
}

export interface WindVector {
  /** True wind speed in knots */
  speedKnots: number
  /** Direction wind is coming FROM, degrees true (meteorological convention) */
  directionDeg: number
}

/** A single point on a computed route, with full sailing state at that moment */
export interface RoutePoint {
  position: Position
  /** UTC time at this point */
  time: Date
  /** Course over ground, degrees true */
  bearing: number
  /** Boat speed through water, knots */
  boatSpeed: number
  /** True wind speed at this point, knots */
  tws: number
  /** True wind direction at this point, degrees true */
  twd: number
  /** True wind angle (positive = starboard tack), degrees */
  twa: number
  /** Reference to the parent point in the isochrone tree — used for path reconstruction */
  parent?: RoutePoint
}

/** One wavefront in the isochrone expansion: all reachable positions at a given time */
export type IsochroneRing = RoutePoint[]

export interface RoutingRequest {
  /** ID of a previously uploaded or registered polar file */
  polarId: string
  /** Which weather data source to use */
  weatherSource: 'openmeteo' | 'grib'
  /** GRIB file ID — required when weatherSource === 'grib' */
  gribId?: string
  start: Position & { time: string } // ISO 8601 UTC
  end: Position
  options?: Partial<RoutingOptions>
}

export interface RoutingOptions {
  /** Time step between isochrone rings, minutes. Default: 60 */
  timeStepMinutes: number
  /** Maximum number of days before computation is abandoned. Default: 7 */
  maxDays: number
  /** Maximum bearing deviation per step, degrees. Default: 120 */
  maxDivDeg: number
  /** Angular resolution of bearing search, degrees. Default: 5 */
  bearingStepDeg: number
  /** Name to give the published SK route resource */
  routeName?: string
  /** Check land mask during computation. Default: true */
  avoidLand: boolean
}

export const DEFAULT_OPTIONS: RoutingOptions = {
  timeStepMinutes: 60,
  maxDays: 7,
  maxDivDeg: 120,
  bearingStepDeg: 5,
  avoidLand: true,
}

export type JobStatus = 'pending' | 'running' | 'complete' | 'failed' | 'aborted'

export interface JobState {
  jobId: string
  status: JobStatus
  request: RoutingRequest
  createdAt: Date
  startedAt?: Date
  completedAt?: Date
  routeId?: string
  etaUtc?: string
  distanceNm?: number
  error?: string
  /** Progress: 0–100 */
  progress?: number
}
