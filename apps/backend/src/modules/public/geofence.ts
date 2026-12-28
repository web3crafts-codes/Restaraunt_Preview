import { ForbiddenException } from '@nestjs/common';

export interface GeofenceConfig {
  geofenceEnabled: boolean;
  geofenceLatitude: number | null;
  geofenceLongitude: number | null;
  geofenceRadiusMeters: number;
}

export interface CoordinatesInput {
  lat?: string | number;
  lng?: string | number;
}

const EARTH_RADIUS_METERS = 6_371_000;

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * Computes the great-circle distance in meters between two WGS84 coordinates
 * using the Haversine formula.
 */
export function haversineDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  return 2 * EARTH_RADIUS_METERS * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function parseCoordinate(value: string | number | undefined): number | null {
  if (value === undefined || value === null || value === '') return null;
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) ? num : null;
}

/**
 * Enforces the branch's geofence when enabled and configured. Throws a
 * ForbiddenException with a machine-readable `code` so the frontend can
 * prompt for geolocation or display the out-of-range block screen.
 */
export function assertWithinGeofence(
  branch: GeofenceConfig,
  coords?: CoordinatesInput,
): void {
  if (!branch.geofenceEnabled) return;
  if (branch.geofenceLatitude === null || branch.geofenceLongitude === null) {
    return;
  }

  const lat = parseCoordinate(coords?.lat);
  const lng = parseCoordinate(coords?.lng);
  if (
    lat === null ||
    lng === null ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180
  ) {
    throw new ForbiddenException({
      code: 'GEOFENCE_LOCATION_REQUIRED',
      message: `Location access is required to order within ${branch.geofenceRadiusMeters}m of this restaurant.`,
      radiusMeters: branch.geofenceRadiusMeters,
    });
  }

  const distanceMeters = Math.round(
    haversineDistanceMeters(
      branch.geofenceLatitude,
      branch.geofenceLongitude,
      lat,
      lng,
    ),
  );

  if (distanceMeters > branch.geofenceRadiusMeters) {
    throw new ForbiddenException({
      code: 'GEOFENCE_OUT_OF_RANGE',
      message: `You are ${distanceMeters}m away. Ordering is only available within ${branch.geofenceRadiusMeters}m of the restaurant.`,
      distanceMeters,
      radiusMeters: branch.geofenceRadiusMeters,
    });
  }
}
