import type { Timestamp } from 'firebase/firestore';

export type UserRole = 'painter' | 'admin';
export type EntryStatus = 'active' | 'completed';

export const BLUEPRINT_LIMITS = {
  ID_REGEX: /^[a-zA-Z0-9_-]+$/,
  MAX_ID: 128,
  MAX_DISPLAY_NAME: 80,
  MAX_EMAIL: 120,
  MAX_OBRA_NAME: 100,
  MAX_OBRA_ADDRESS: 160,
  MIN_RADIUS_METERS: 20,
  MAX_RADIUS_METERS: 5000,
  MAX_ENTRY_OBRA_NAME: 120,
  MAX_NOTE: 240,
} as const;

export const BOOTSTRAP_ADMIN_EMAIL = 'agusmateriales@gmail.com';

export interface UserProfile {
  uid: string;
  painterId: string;
  displayName: string;
  email: string;
  role: UserRole;
  active: boolean;
  isPinSession?: boolean;
  accessKey?: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface PainterAccess {
  accessKey: string;
  painterId: string;
  displayName: string;
  role: UserRole;
  active: boolean;
  nameKey?: string;
  createdBy: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface PainterNameRecord {
  nameKey: string;
  painterId: string;
  displayName: string;
  accessKey: string;
  hasPin: boolean;
  role: UserRole;
  active: boolean;
  createdBy: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface PainterSecret {
  painterId: string;
  pin: string;
  accessKey: string;
  displayName: string;
  updatedAt: Timestamp | null;
}

export interface AdminPainterItem {
  painterId: string;
  displayName: string;
  role: UserRole;
  active: boolean;
  accessKey: string;
  nameKey: string;
  hasPin: boolean;
  pin: string | null;
}

export interface Obra {
  id: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  radiusMeters: number;
  active: boolean;
  createdBy: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface TimeEntry {
  id: string;
  userId: string;
  painterId: string;
  userName: string;
  obraId: string;
  obraName: string;
  status: EntryStatus;
  clockInAt: Timestamp | null;
  clockInLat: number;
  clockInLng: number;
  clockInAccuracy: number;
  clockInDistanceMeters: number;
  clockInWithinGeofence: boolean;
  clockOutAt: Timestamp | null;
  clockOutLat: number | null;
  clockOutLng: number | null;
  clockOutAccuracy: number | null;
  clockOutDistanceMeters: number | null;
  note: string;
  updatedAt: Timestamp | null;
}

export interface GeoPosition {
  lat: number;
  lng: number;
  accuracy: number;
  capturedAt: number;
}

export interface ObraWithDistance extends Obra {
  distanceMeters: number;
  withinGeofence: boolean;
}

export type AppTab = 'clock' | 'history' | 'team' | 'obras';
