import { v4 as uuidv4 } from 'uuid'
import { RoutePoint, Position } from '../types'

/**
 * Formats and publishes a computed route to the Signal K Resources API.
 * Uses app.resourcesApi.setResource() — available in SK server v2+.
 */
export class RoutePublisher {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(private readonly app: any) {}

  async publish(
    path: RoutePoint[],
    end: Position,
    etaUtc: Date,
    distanceNm: number,
    routeName?: string,
  ): Promise<string> {
    const routeId = uuidv4()
    const name = routeName ?? `Weather Route ${new Date().toISOString().slice(0, 10)}`

    const coordinates = path.map((p) => [p.position.lon, p.position.lat])
    // Ensure destination is the final coordinate
    if (
      coordinates[coordinates.length - 1][0] !== end.lon ||
      coordinates[coordinates.length - 1][1] !== end.lat
    ) {
      coordinates.push([end.lon, end.lat])
    }

    const routeResource = {
      name,
      description:
        `ETA: ${etaUtc.toISOString()}  ·  ` +
        `${distanceNm.toFixed(1)} nm  ·  ` +
        `Computed by signalk-weather-routing`,
      feature: {
        type: 'Feature',
        geometry: {
          type: 'LineString',
          coordinates,
        },
        properties: {
          // Arrival times at each waypoint — useful for future display
          times: path.map((p) => p.time.toISOString()),
          // Wind data along the route
          tws: path.map((p) => +p.tws.toFixed(1)),
          twd: path.map((p) => +p.twd.toFixed(0)),
          twa: path.map((p) => +p.twa.toFixed(0)),
          boatSpeed: path.map((p) => +p.boatSpeed.toFixed(2)),
          // Metadata
          generatedBy: 'signalk-weather-routing',
          generatedAt: new Date().toISOString(),
          etaUtc: etaUtc.toISOString(),
          distanceNm: +distanceNm.toFixed(1),
        },
      },
    }

    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
    await this.app.resourcesApi.setResource('routes', routeId, routeResource)

    // Emit delta so connected clients (freeboard-sk) receive it immediately via WebSocket
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
    this.app.handleMessage(
      'signalk-weather-routing',
      {
        updates: [
          {
            values: [
              {
                path: `resources.routes.${routeId}`,
                value: routeResource,
              },
            ],
          },
        ],
      },
      2, // SK v2 — resources must not enter full model cache
    )

    return routeId
  }

  /**
   * Publish isochrone rings as SK region resources.
   * Each ring becomes a polygon region, allowing freeboard-sk to display them
   * as overlays via the Regions resource type.
   *
   * Phase 3 implementation — stub for now.
   */
  async publishIsochrones(
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    _isochrones: RoutePoint[][],
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    _routeId: string,
  ): Promise<void> {
    // TODO Phase 3: publish each isochrone ring as a GeoJSON Polygon region
    // Each ring at time T becomes a region named "Isochrone T+Nh"
    // Registered under /signalk/v2/api/resources/regions/<uuid>
  }
}
