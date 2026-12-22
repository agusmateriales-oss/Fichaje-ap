import type { Timestamp } from 'firebase/firestore';
import type { GeoPosition, Obra, TimeEntry, UserProfile, UserRole } from '../types/app';

const PROFILE_KEY_PREFIX = 'aguspintura_profile_';
const DEVICE_SESSION_KEY = 'aguspintura_device_session';
const OBRAS_KEY = 'aguspintura_obras_cache';
const ENTRIES_KEY_PREFIX = 'aguspintura_entries_';
const QUEUE_KEY_PREFIX = 'aguspintura_queue_';

export interface OfflineClockInOp {
  id: string;
  type: 'clock_in';
  entryId: string;
  uid: string;
  painterId: string;
  userName: string;
  obraId: string;
  obraName: string;
  geo: GeoPosition;
  distanceMeters: number;
  withinGeofence: boolean;
  note: string;
  clientTimeMs: number;
}

export interface OfflineClockOutOp {
  id: string;
  type: 'clock_out';
  entryId: string;
  geo: GeoPosition;
  distanceMeters: number;
  note: string;
  clientTimeMs: number;
}

export type OfflinePendingOp = OfflineClockInOp | OfflineClockOutOp;

interface SerializedEntry {
  id: string;
  userId: string;
  painterId: string;
  userName: string;
  obraId: string;
  obraName: string;
  status: 'active' | 'completed';
  clockInAtMs: number | null;
  clockInLat: number;
  clockInLng: number;
  clockInAccuracy: number;
  clockInDistanceMeters: number;
  clockInWithinGeofence: boolean;
  clockOutAtMs: number | null;
  clockOutLat: number | null;
  clockOutLng: number | null;
  clockOutAccuracy: number | null;
  clockOutDistanceMeters: number | null;
  note: string;
  updatedAtMs: number | null;
}

interface SerializedObra {
  id: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  radiusMeters: number;
  active: boolean;
  createdBy: string;
}

interface SerializedProfile {
  uid: string;
  painterId: string;
  displayName: string;
  email: string;
  role: UserRole;
  active: boolean;
  isPinSession?: boolean;
  accessKey?: string;
}

function makeFakeTimestamp(ms: number | null): Timestamp | null {
  if (ms === null) return null;
  return {
    toMillis: () => ms,
    toDate: () => new Date(ms),
    seconds: Math.floor(ms / 1000),
    nanoseconds: (ms % 1000) * 1000000,
    isEqual: () => false,
    toJSON: () => ({ seconds: Math.floor(ms / 1000), nanoseconds: 0, type: 'timestamp' }),
    valueOf: () => String(ms),
  } as unknown as Timestamp;
}

export function saveCachedProfile(profile: UserProfile): void {
  try {
    const data: SerializedProfile = {
      uid: profile.uid,
      painterId: profile.painterId,
      displayName: profile.displayName,
      email: profile.email,
      role: profile.role,
      active: profile.active,
      isPinSession: profile.isPinSession,
      accessKey: profile.accessKey,
    };
    localStorage.setItem(`${PROFILE_KEY_PREFIX}${profile.uid}`, JSON.stringify(data));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadCachedProfile(uid: string): UserProfile | null {
  try {
    const raw = localStorage.getItem(`${PROFILE_KEY_PREFIX}${uid}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SerializedProfile;
    return {
      ...parsed,
      painterId: parsed.painterId || parsed.uid,
      createdAt: null,
      updatedAt: null,
    };
  } catch {
    return null;
  }
}

export function clearCachedProfile(uid: string): void {
  try {
    localStorage.removeItem(`${PROFILE_KEY_PREFIX}${uid}`);
  } catch {
    // Ignore
  }
}

export function saveDevicePinSession(profile: UserProfile): void {
  if (!profile.isPinSession || !profile.accessKey) return;
  try {
    const data: SerializedProfile = {
      uid: profile.uid,
      painterId: profile.painterId,
      displayName: profile.displayName,
      email: '',
      role: profile.role,
      active: profile.active,
      isPinSession: true,
      accessKey: profile.accessKey,
    };
    localStorage.setItem(DEVICE_SESSION_KEY, JSON.stringify(data));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadDevicePinSession(): UserProfile | null {
  try {
    const raw = localStorage.getItem(DEVICE_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SerializedProfile;
    if (!parsed.accessKey || !parsed.painterId) return null;
    return {
      ...parsed,
      isPinSession: true,
      createdAt: null,
      updatedAt: null,
    };
  } catch {
    return null;
  }
}

export function clearDevicePinSession(): void {
  try {
    localStorage.removeItem(DEVICE_SESSION_KEY);
  } catch {
    // Ignore
  }
}

export function saveCachedObras(obras: Obra[]): void {
  try {
    const data: SerializedObra[] = obras.map((o) => ({
      id: o.id,
      name: o.name,
      address: o.address,
      lat: o.lat,
      lng: o.lng,
      radiusMeters: o.radiusMeters,
      active: o.active,
      createdBy: o.createdBy,
    }));
    localStorage.setItem(OBRAS_KEY, JSON.stringify(data));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadCachedObras(): Obra[] {
  try {
    const raw = localStorage.getItem(OBRAS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as SerializedObra[];
    return parsed.map((o) => ({
      ...o,
      createdAt: null,
      updatedAt: null,
    }));
  } catch {
    return [];
  }
}

export function saveCachedEntries(scopeId: string, entries: TimeEntry[]): void {
  try {
    const data: SerializedEntry[] = entries.slice(0, 100).map((e) => ({
      id: e.id,
      userId: e.userId,
      painterId: e.painterId || e.userId,
      userName: e.userName,
      obraId: e.obraId,
      obraName: e.obraName,
      status: e.status,
      clockInAtMs: e.clockInAt ? e.clockInAt.toMillis() : null,
      clockInLat: e.clockInLat,
      clockInLng: e.clockInLng,
      clockInAccuracy: e.clockInAccuracy,
      clockInDistanceMeters: e.clockInDistanceMeters,
      clockInWithinGeofence: e.clockInWithinGeofence,
      clockOutAtMs: e.clockOutAt ? e.clockOutAt.toMillis() : null,
      clockOutLat: e.clockOutLat,
      clockOutLng: e.clockOutLng,
      clockOutAccuracy: e.clockOutAccuracy,
      clockOutDistanceMeters: e.clockOutDistanceMeters,
      note: e.note,
      updatedAtMs: e.updatedAt ? e.updatedAt.toMillis() : null,
    }));
    localStorage.setItem(`${ENTRIES_KEY_PREFIX}${scopeId}`, JSON.stringify(data));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadCachedEntries(scopeId: string): TimeEntry[] {
  try {
    const raw = localStorage.getItem(`${ENTRIES_KEY_PREFIX}${scopeId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as SerializedEntry[];
    return parsed.map((e) => ({
      id: e.id,
      userId: e.userId,
      painterId: e.painterId || e.userId,
      userName: e.userName,
      obraId: e.obraId,
      obraName: e.obraName,
      status: e.status,
      clockInAt: makeFakeTimestamp(e.clockInAtMs),
      clockInLat: e.clockInLat,
      clockInLng: e.clockInLng,
      clockInAccuracy: e.clockInAccuracy,
      clockInDistanceMeters: e.clockInDistanceMeters,
      clockInWithinGeofence: e.clockInWithinGeofence,
      clockOutAt: makeFakeTimestamp(e.clockOutAtMs),
      clockOutLat: e.clockOutLat,
      clockOutLng: e.clockOutLng,
      clockOutAccuracy: e.clockOutAccuracy,
      clockOutDistanceMeters: e.clockOutDistanceMeters,
      note: e.note,
      updatedAt: makeFakeTimestamp(e.updatedAtMs),
    }));
  } catch {
    return [];
  }
}

export function loadPendingQueue(scopeId: string): OfflinePendingOp[] {
  try {
    const raw = localStorage.getItem(`${QUEUE_KEY_PREFIX}${scopeId}`);
    if (!raw) return [];
    return JSON.parse(raw) as OfflinePendingOp[];
  } catch {
    return [];
  }
}

export function savePendingQueue(scopeId: string, ops: OfflinePendingOp[]): void {
  try {
    localStorage.setItem(`${QUEUE_KEY_PREFIX}${scopeId}`, JSON.stringify(ops));
  } catch {
    // Ignore storage quota errors
  }
}

export function enqueuePendingOp(scopeId: string, op: OfflinePendingOp): OfflinePendingOp[] {
  const existing = loadPendingQueue(scopeId);
  const next = [...existing, op];
  savePendingQueue(scopeId, next);
  return next;
}

export function removePendingOp(scopeId: string, opId: string): OfflinePendingOp[] {
  const existing = loadPendingQueue(scopeId);
  const next = existing.filter((item) => item.id !== opId);
  savePendingQueue(scopeId, next);
  return next;
}

export interface MergedTimeEntry extends TimeEntry {
  pendingSync?: boolean;
}

export function mergeEntriesWithPending(
  baseEntries: TimeEntry[],
  pendingOps: OfflinePendingOp[]
): MergedTimeEntry[] {
  const map = new Map<string, MergedTimeEntry>();
  for (const entry of baseEntries) {
    map.set(entry.id, { ...entry, pendingSync: false });
  }

  for (const op of pendingOps) {
    if (op.type === 'clock_in') {
      if (!map.has(op.entryId)) {
        map.set(op.entryId, {
          id: op.entryId,
          userId: op.uid,
          painterId: op.painterId,
          userName: op.userName,
          obraId: op.obraId,
          obraName: op.obraName,
          status: 'active',
          clockInAt: makeFakeTimestamp(op.clientTimeMs),
          clockInLat: op.geo.lat,
          clockInLng: op.geo.lng,
          clockInAccuracy: op.geo.accuracy,
          clockInDistanceMeters: op.distanceMeters,
          clockInWithinGeofence: op.withinGeofence,
          clockOutAt: null,
          clockOutLat: null,
          clockOutLng: null,
          clockOutAccuracy: null,
          clockOutDistanceMeters: null,
          note: op.note,
          updatedAt: makeFakeTimestamp(op.clientTimeMs),
          pendingSync: true,
        });
      }
    } else if (op.type === 'clock_out') {
      const target = map.get(op.entryId);
      if (target) {
        map.set(op.entryId, {
          ...target,
          status: 'completed',
          clockOutAt: makeFakeTimestamp(op.clientTimeMs),
          clockOutLat: op.geo.lat,
          clockOutLng: op.geo.lng,
          clockOutAccuracy: op.geo.accuracy,
          clockOutDistanceMeters: op.distanceMeters,
          note: op.note || target.note,
          updatedAt: makeFakeTimestamp(op.clientTimeMs),
          pendingSync: true,
        });
      }
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    const tA = a.clockInAt?.toMillis() ?? Date.now();
    const tB = b.clockInAt?.toMillis() ?? Date.now();
    return tB - tA;
  });
}
