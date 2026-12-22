import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type { User } from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import type { MergedTimeEntry } from './offlineQueue';
import type { Obra, UserProfile } from '../types/app';

export interface NativeBgStatus {
  supported: boolean;
  running: boolean;
  hasLocationPermission: boolean;
  hasBackgroundPermission: boolean;
  hasNotificationPermission: boolean;
  batteryOptimizationIgnored: boolean;
  autoClockIn: boolean;
  autoClockOut: boolean;
  lastEventText: string;
  lastEventAt: number;
  lastCheckAt: number;
  pendingUnsynced: number;
}

export interface NativeBgEvent {
  id: string;
  type: 'clock_in' | 'clock_out';
  entryId: string;
  obraId: string;
  obraName: string;
  clientTimeMs: number;
  synced: boolean;
}

interface ObraLocationPluginInterface {
  getStatus(): Promise<NativeBgStatus>;
  requestPermissionsAndBattery(): Promise<NativeBgStatus>;
  syncConfig(options: {
    apiKey: string;
    projectId: string;
    databaseId: string;
    uid: string;
    painterId: string;
    displayName: string;
    refreshToken?: string;
    idToken?: string;
    obras: Array<{
      id: string;
      name: string;
      lat: number;
      lng: number;
      radiusMeters: number;
      active: boolean;
    }>;
    activeEntry: {
      id: string;
      obraId: string;
      obraName: string;
      note: string;
      clockInMs: number;
    } | null;
    autoClockIn: boolean;
    autoClockOut: boolean;
  }): Promise<NativeBgStatus>;
  startMonitoring(): Promise<NativeBgStatus>;
  stopMonitoring(): Promise<NativeBgStatus>;
  getPendingEvents(): Promise<{ events: NativeBgEvent[] }>;
  clearPendingEvent(options: { id: string }): Promise<void>;
  addListener(
    eventName: 'bgEvent',
    listenerFunc: (event: { type: string; message: string }) => void
  ): Promise<PluginListenerHandle>;
}

const ObraLocation = registerPlugin<ObraLocationPluginInterface>('ObraLocation');

const AUTO_PREFS_KEY = 'aguspintura_bg_prefs_v1';

export interface AutoClockPrefs {
  autoClockIn: boolean;
  autoClockOut: boolean;
}

export function isNativeAndroidApp(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  } catch {
    return false;
  }
}

export function loadAutoClockPrefs(): AutoClockPrefs {
  try {
    const raw = localStorage.getItem(AUTO_PREFS_KEY);
    if (!raw) return { autoClockIn: false, autoClockOut: true };
    const parsed = JSON.parse(raw) as Partial<AutoClockPrefs>;
    return {
      autoClockIn: Boolean(parsed.autoClockIn),
      autoClockOut: parsed.autoClockOut !== false,
    };
  } catch {
    return { autoClockIn: false, autoClockOut: true };
  }
}

export function saveAutoClockPrefs(prefs: AutoClockPrefs): void {
  try {
    localStorage.setItem(AUTO_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage failures
  }
}

export async function getNativeBgStatus(): Promise<NativeBgStatus | null> {
  if (!isNativeAndroidApp()) return null;
  try {
    return await ObraLocation.getStatus();
  } catch {
    return null;
  }
}

export async function requestNativeBgPermissions(): Promise<NativeBgStatus | null> {
  if (!isNativeAndroidApp()) return null;
  return await ObraLocation.requestPermissionsAndBattery();
}

export async function startNativeBgMonitoring(): Promise<NativeBgStatus | null> {
  if (!isNativeAndroidApp()) return null;
  return await ObraLocation.startMonitoring();
}

export async function stopNativeBgMonitoring(): Promise<NativeBgStatus | null> {
  if (!isNativeAndroidApp()) return null;
  return await ObraLocation.stopMonitoring();
}

export async function syncNativeBgConfig(params: {
  firebaseUser: User | null;
  profile: UserProfile;
  obras: Obra[];
  activeEntry: MergedTimeEntry | null;
  prefs?: AutoClockPrefs;
}): Promise<NativeBgStatus | null> {
  if (!isNativeAndroidApp()) return null;
  const effectivePrefs = params.prefs ?? loadAutoClockPrefs();
  let idToken = '';
  try {
    if (params.firebaseUser) {
      idToken = await params.firebaseUser.getIdToken();
    }
  } catch {
    idToken = '';
  }

  try {
    return await ObraLocation.syncConfig({
      apiKey: firebaseConfig.apiKey,
      projectId: firebaseConfig.projectId,
      databaseId: firebaseConfig.firestoreDatabaseId || '(default)',
      uid: params.firebaseUser?.uid || params.profile.uid,
      painterId: params.profile.painterId,
      displayName: params.profile.displayName,
      refreshToken: params.firebaseUser?.refreshToken || '',
      idToken,
      obras: params.obras.map((o) => ({
        id: o.id,
        name: o.name,
        lat: o.lat,
        lng: o.lng,
        radiusMeters: o.radiusMeters,
        active: o.active,
      })),
      activeEntry: params.activeEntry
        ? {
            id: params.activeEntry.id,
            obraId: params.activeEntry.obraId,
            obraName: params.activeEntry.obraName,
            note: params.activeEntry.note || '',
            clockInMs: params.activeEntry.clockInAt?.toMillis() ?? Date.now(),
          }
        : null,
      autoClockIn: effectivePrefs.autoClockIn,
      autoClockOut: effectivePrefs.autoClockOut,
    });
  } catch {
    return null;
  }
}

export async function addNativeBgEventListener(
  callback: (event: { type: string; message: string }) => void
): Promise<(() => void) | null> {
  if (!isNativeAndroidApp()) return null;
  try {
    const handle = await ObraLocation.addListener('bgEvent', callback);
    return () => {
      void handle.remove();
    };
  } catch {
    return null;
  }
}
