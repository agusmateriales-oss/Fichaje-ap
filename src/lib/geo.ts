import type { GeoPosition, Obra, ObraWithDistance } from '../types/app';

export function calculateDistanceMeters(
  latA: number,
  lngA: number,
  latB: number,
  lngB: number
): number {
  const radPerDeg = Math.PI / 180;
  const phiA = latA * radPerDeg;
  const phiB = latB * radPerDeg;
  const deltaPhi = (latB - latA) * radPerDeg;
  const deltaLambda = (lngB - lngA) * radPerDeg;

  const sinHalfPhi = Math.sin(deltaPhi * 0.5);
  const sinHalfLambda = Math.sin(deltaLambda * 0.5);
  const chord =
    sinHalfPhi * sinHalfPhi +
    Math.cos(phiA) * Math.cos(phiB) * sinHalfLambda * sinHalfLambda;
  const angularDist = 2 * Math.atan2(Math.sqrt(chord), Math.sqrt(Math.max(0, 1 - chord)));
  return Math.round(6371000 * angularDist);
}

export function rankObrasByDistance(
  obras: Obra[],
  pos: GeoPosition | null
): ObraWithDistance[] {
  const activeObras = obras.filter((item) => item.active);
  if (!pos) {
    return activeObras.map((item) => ({
      ...item,
      distanceMeters: -1,
      withinGeofence: false,
    }));
  }
  return activeObras
    .map((item) => {
      const distanceMeters = calculateDistanceMeters(pos.lat, pos.lng, item.lat, item.lng);
      return {
        ...item,
        distanceMeters,
        withinGeofence: distanceMeters <= item.radiusMeters,
      };
    })
    .sort((a, b) => a.distanceMeters - b.distanceMeters);
}

export function formatDistance(meters: number): string {
  if (meters < 0) return 'Sin referencia';
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(1).replace('.', ',')} km`;
}

export function formatDurationMs(ms: number): string {
  const clamped = Math.max(0, ms);
  const totalSec = Math.floor(clamped / 1000);
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatShortDurationMs(ms: number): string {
  const clamped = Math.max(0, ms);
  const totalMins = Math.floor(clamped / 60000);
  const hrs = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hrs === 0) return `${mins} min`;
  return `${hrs} h ${String(mins).padStart(2, '0')} m`;
}

const LAST_GEO_KEY = 'aguspintura_last_geo';

function saveLastGeo(pos: GeoPosition): void {
  try {
    localStorage.setItem(LAST_GEO_KEY, JSON.stringify(pos));
  } catch {
    // Ignore storage quota errors
  }
}

export function getLastCachedPosition(): GeoPosition | null {
  try {
    const raw = localStorage.getItem(LAST_GEO_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as GeoPosition;
    if (typeof parsed.lat === 'number' && typeof parsed.lng === 'number') {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function requestPositionOnce(
  options: PositionOptions
): Promise<GeoPosition> {
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const pos: GeoPosition = {
          lat: Number(position.coords.latitude.toFixed(6)),
          lng: Number(position.coords.longitude.toFixed(6)),
          accuracy: Math.round(position.coords.accuracy || 0),
          capturedAt: Date.now(),
        };
        saveLastGeo(pos);
        resolve(pos);
      },
      (err) => reject(err),
      options
    );
  });
}

export async function getCurrentPosition(forceFresh = false): Promise<GeoPosition> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    throw new Error('Tu dispositivo o navegador no soporta geolocalización.');
  }

  try {
    // Stage 1: Direct GPS satellites (works without mobile data)
    return await requestPositionOnce({
      enableHighAccuracy: true,
      timeout: 12000,
      maximumAge: forceFresh ? 0 : 10000,
    });
  } catch (firstErr) {
    const code = (firstErr as GeolocationPositionError)?.code;
    if (code === 1) {
      throw new Error(
        'Permiso de ubicación denegado. Activá el GPS en tu navegador para fichar en obra.'
      );
    }

    try {
      // Stage 2: Fallback to cached/OS-level position when indoors without data
      return await requestPositionOnce({
        enableHighAccuracy: false,
        timeout: 8000,
        maximumAge: 300000,
      });
    } catch (secondErr) {
      const secondCode = (secondErr as GeolocationPositionError)?.code;
      if (secondCode === 1) {
        throw new Error(
          'Permiso de ubicación denegado. Activá el GPS en tu navegador para fichar en obra.'
        );
      }
      if (secondCode === 2) {
        throw new Error(
          'No pudimos detectar tu ubicación actual. Verificá que el GPS del teléfono esté encendido.'
        );
      }
      if (secondCode === 3) {
        throw new Error(
          'La señal GPS tardó demasiado. Salí un segundo al exterior o usá la última ubicación.'
        );
      }
      throw new Error('No se pudo obtener tu ubicación automática.');
    }
  }
}

export async function getFreshHighAccuracyPosition(): Promise<GeoPosition | null> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    return null;
  }
  try {
    return await requestPositionOnce({
      enableHighAccuracy: true,
      timeout: 12000,
      maximumAge: 0,
    });
  } catch {
    return null;
  }
}

export function parseCoordsFromText(input: string): { lat: number; lng: number } | null {
  const bangMatch = input.match(/!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/);
  const commaMatch = input.match(/(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/);
  const match = bangMatch || commaMatch;
  if (!match) return null;
  const lat = Number(match[1]);
  const lng = Number(match[2]);
  if (
    Number.isNaN(lat) ||
    Number.isNaN(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180
  ) {
    return null;
  }
  return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
}

export interface GeocodedPlace {
  displayName: string;
  lat: number;
  lng: number;
}

export async function geocodeAddress(queryText: string): Promise<GeocodedPlace[]> {
  const clean = queryText.trim();
  if (clean.length < 3) {
    throw new Error('Escribí una dirección más completa para buscarla.');
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error('Necesitás conexión a internet para buscar direcciones nuevas.');
  }

  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&addressdetails=1&accept-language=es&q=${encodeURIComponent(clean)}`;
  const res = await fetch(url, {
    headers: {
      Accept: 'application/json',
    },
  });
  if (!res.ok) {
    throw new Error('No se pudo consultar el mapa en este momento.');
  }
  const data = (await res.json()) as Array<{
    display_name?: string;
    lat?: string;
    lon?: string;
  }>;

  return data
    .map((item) => {
      const lat = Number(item.lat);
      const lng = Number(item.lon);
      if (Number.isNaN(lat) || Number.isNaN(lng)) return null;
      return {
        displayName: item.display_name || clean,
        lat: Number(lat.toFixed(6)),
        lng: Number(lng.toFixed(6)),
      };
    })
    .filter((item): item is GeocodedPlace => item !== null);
}
