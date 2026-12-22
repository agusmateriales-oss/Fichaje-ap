import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { signInAnonymously, signOut, type User } from 'firebase/auth';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import { computeAccessKey, computeNameKey, isValidPin } from './pinAuth';
import {
  clearCachedProfile,
  clearDevicePinSession,
  enqueuePendingOp,
  loadCachedProfile,
  loadDevicePinSession,
  loadPendingQueue,
  removePendingOp,
  saveCachedEntries,
  saveCachedObras,
  saveCachedProfile,
  saveDevicePinSession,
  type OfflineClockInOp,
  type OfflineClockOutOp,
} from './offlineQueue';
import {
  BLUEPRINT_LIMITS,
  BOOTSTRAP_ADMIN_EMAIL,
  type AdminPainterItem,
  type GeoPosition,
  type Obra,
  type PainterAccess,
  type PainterNameRecord,
  type PainterSecret,
  type TimeEntry,
  type UserProfile,
  type UserRole,
} from '../types/app';

function cleanString(value: string, maxLen: number): string {
  return value.trim().slice(0, maxLen);
}

function generateValidId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now()}_${rand}`.slice(0, BLUEPRINT_LIMITS.MAX_ID);
}

function formatHourMin(ms: number): string {
  return new Intl.DateTimeFormat('es-AR', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(ms);
}

function isNetworkOrOfflineError(error: unknown): boolean {
  const msg =
    error instanceof Error
      ? error.message.toLowerCase()
      : String(error).toLowerCase();
  return (
    msg.includes('offline') ||
    msg.includes('unavailable') ||
    msg.includes('network') ||
    msg.includes('timeout') ||
    msg.includes('failed to get document')
  );
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error('network_timeout'));
    }, ms);
    promise.then(
      (val) => {
        window.clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      }
    );
  });
}

let pinAuthInFlight = false;

export function isPinAuthInFlight(): boolean {
  return pinAuthInFlight;
}

export async function loginWithNameAndPin(
  name: string,
  pin: string
): Promise<UserProfile> {
  const trimmedName = cleanString(name, BLUEPRINT_LIMITS.MAX_DISPLAY_NAME);
  if (trimmedName.length < 2) {
    throw new Error('Ingresá tu nombre completo.');
  }
  if (!isValidPin(pin)) {
    throw new Error('El PIN debe tener entre 4 y 6 números.');
  }

  const cleanPin = pin.trim();
  pinAuthInFlight = true;
  try {
    let currentUser = auth.currentUser;
    if (!currentUser || !currentUser.isAnonymous) {
      if (currentUser && !currentUser.isAnonymous) {
        await signOut(auth);
      }
      const cred = await signInAnonymously(auth);
      currentUser = cred.user;
    }

    const accessKey = await computeAccessKey(trimmedName, cleanPin);
    const painterSnap = await getDoc(doc(db, 'painters', accessKey));

    if (!painterSnap.exists()) {
      const nameKey = await computeNameKey(trimmedName);
      const nameSnap = await getDoc(doc(db, 'painterNames', nameKey));
      if (nameSnap.exists()) {
        const nameData = nameSnap.data() as Omit<PainterNameRecord, 'nameKey'>;
        if (!nameData.hasPin) {
          throw new Error(
            'Todavía no creaste tu PIN. Tocá "Primer ingreso" arriba para elegir tu PIN.'
          );
        }
      }
      throw new Error('Nombre o PIN incorrecto. Verificá los datos o elegí "Primer ingreso".');
    }

    const painterData = painterSnap.data() as Omit<PainterAccess, 'accessKey'>;
    if (!painterData.active) {
      throw new Error('Tu acceso está desactivado. Consultá con el encargado.');
    }

    const sessionPath = `sessions/${currentUser.uid}`;
    try {
      await setDoc(doc(db, 'sessions', currentUser.uid), {
        uid: currentUser.uid,
        painterId: painterData.painterId,
        accessKey,
        displayName: painterData.displayName,
        role: painterData.role,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, sessionPath);
    }

    // Best-effort backfill for legacy painters so their PIN becomes visible to admin
    try {
      const nameKey = painterData.nameKey || (await computeNameKey(trimmedName));
      const nameSnap = await getDoc(doc(db, 'painterNames', nameKey));
      if (!nameSnap.exists()) {
        const batch = writeBatch(db);
        batch.set(doc(db, 'painterNames', nameKey), {
          painterId: painterData.painterId,
          displayName: painterData.displayName,
          accessKey,
          hasPin: true,
          role: painterData.role,
          active: painterData.active,
          createdBy: currentUser.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        batch.set(doc(db, 'painterSecrets', painterData.painterId), {
          painterId: painterData.painterId,
          pin: cleanPin,
          accessKey,
          displayName: painterData.displayName,
          updatedAt: serverTimestamp(),
        });
        await batch.commit();
      }
    } catch {
      // Ignore backfill failure; login already succeeded
    }

    const profile: UserProfile = {
      uid: currentUser.uid,
      painterId: painterData.painterId,
      displayName: painterData.displayName,
      email: '',
      role: painterData.role,
      active: painterData.active,
      isPinSession: true,
      accessKey,
      createdAt: null,
      updatedAt: null,
    };
    saveCachedProfile(profile);
    saveDevicePinSession(profile);
    return profile;
  } finally {
    pinAuthInFlight = false;
  }
}

export async function registerFirstTimePainter(
  name: string,
  pin: string
): Promise<UserProfile> {
  const trimmedName = cleanString(name, BLUEPRINT_LIMITS.MAX_DISPLAY_NAME);
  if (trimmedName.length < 2) {
    throw new Error('Ingresá tu nombre y apellido (mínimo 2 letras).');
  }
  if (!isValidPin(pin)) {
    throw new Error('Elegí un PIN de entre 4 y 6 números.');
  }

  const cleanPin = pin.trim();
  pinAuthInFlight = true;
  try {
    let currentUser = auth.currentUser;
    if (!currentUser || !currentUser.isAnonymous) {
      if (currentUser && !currentUser.isAnonymous) {
        await signOut(auth);
      }
      const cred = await signInAnonymously(auth);
      currentUser = cred.user;
    }

    const nameKey = await computeNameKey(trimmedName);
    const accessKey = await computeAccessKey(trimmedName, cleanPin);
    const nameRef = doc(db, 'painterNames', nameKey);
    const nameSnap = await getDoc(nameRef);

    let painterId = currentUser.uid;
    let finalDisplayName = trimmedName;
    const batch = writeBatch(db);

    if (nameSnap.exists()) {
      const existingName = nameSnap.data() as Omit<PainterNameRecord, 'nameKey'>;
      if (!existingName.active) {
        throw new Error('Tu acceso está pausado. Consultá con el encargado.');
      }
      if (existingName.hasPin) {
        throw new Error(
          'Ya existe un usuario con ese nombre y ya tiene PIN. Entrá desde "Entrar" o pedile al encargado que lo reinicie.'
        );
      }
      if (existingName.role === 'admin') {
        throw new Error(
          'Este acceso de encargado debe configurarse desde el panel de Administración.'
        );
      }

      painterId = existingName.painterId;
      finalDisplayName = existingName.displayName || trimmedName;

      batch.set(doc(db, 'painters', accessKey), {
        painterId,
        displayName: finalDisplayName,
        role: 'painter',
        active: true,
        nameKey,
        createdBy: currentUser.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      batch.update(nameRef, {
        displayName: finalDisplayName,
        accessKey,
        hasPin: true,
        updatedAt: serverTimestamp(),
      });

      batch.set(doc(db, 'painterSecrets', painterId), {
        painterId,
        pin: cleanPin,
        accessKey,
        displayName: finalDisplayName,
        updatedAt: serverTimestamp(),
      });
    } else {
      const existingAccessSnap = await getDoc(doc(db, 'painters', accessKey));
      if (existingAccessSnap.exists()) {
        throw new Error(
          'Ya existe un usuario con ese nombre y PIN. Entrá desde "Entrar".'
        );
      }

      batch.set(doc(db, 'painters', accessKey), {
        painterId,
        displayName: finalDisplayName,
        role: 'painter',
        active: true,
        nameKey,
        createdBy: currentUser.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      batch.set(nameRef, {
        painterId,
        displayName: finalDisplayName,
        accessKey,
        hasPin: true,
        role: 'painter',
        active: true,
        createdBy: currentUser.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      batch.set(doc(db, 'painterSecrets', painterId), {
        painterId,
        pin: cleanPin,
        accessKey,
        displayName: finalDisplayName,
        updatedAt: serverTimestamp(),
      });
    }

    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `painters/${accessKey}`);
    }

    const sessionPath = `sessions/${currentUser.uid}`;
    try {
      await setDoc(doc(db, 'sessions', currentUser.uid), {
        uid: currentUser.uid,
        painterId,
        accessKey,
        displayName: finalDisplayName,
        role: 'painter',
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, sessionPath);
    }

    const profile: UserProfile = {
      uid: currentUser.uid,
      painterId,
      displayName: finalDisplayName,
      email: '',
      role: 'painter',
      active: true,
      isPinSession: true,
      accessKey,
      createdAt: null,
      updatedAt: null,
    };
    saveCachedProfile(profile);
    saveDevicePinSession(profile);
    return profile;
  } finally {
    pinAuthInFlight = false;
  }
}

export async function restorePinSessionByAccessKey(
  accessKey: string,
  existingUser?: User | null
): Promise<UserProfile | null> {
  const cachedDevice = loadDevicePinSession();
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return cachedDevice;
  }

  pinAuthInFlight = true;
  try {
    let currentUser = existingUser ?? auth.currentUser;
    if (!currentUser || !currentUser.isAnonymous) {
      if (currentUser && !currentUser.isAnonymous) {
        return null;
      }
      const cred = await withTimeout(signInAnonymously(auth), 6000);
      currentUser = cred.user;
    }

    const painterSnap = await withTimeout(
      getDoc(doc(db, 'painters', accessKey)),
      5000
    );
    if (!painterSnap.exists()) {
      clearDevicePinSession();
      return null;
    }

    const painterData = painterSnap.data() as Omit<PainterAccess, 'accessKey'>;
    if (painterData.active) {
      await withTimeout(
        setDoc(doc(db, 'sessions', currentUser.uid), {
          uid: currentUser.uid,
          painterId: painterData.painterId,
          accessKey,
          displayName: painterData.displayName,
          role: painterData.role,
          updatedAt: serverTimestamp(),
        }),
        5000
      );
    }

    const profile: UserProfile = {
      uid: currentUser.uid,
      painterId: painterData.painterId,
      displayName: painterData.displayName,
      email: '',
      role: painterData.role,
      active: painterData.active,
      isPinSession: true,
      accessKey,
      createdAt: null,
      updatedAt: null,
    };
    saveCachedProfile(profile);
    saveDevicePinSession(profile);
    return profile;
  } catch (error) {
    if (isNetworkOrOfflineError(error)) {
      return cachedDevice;
    }
    return cachedDevice;
  } finally {
    pinAuthInFlight = false;
  }
}

export async function restorePinSession(user: User): Promise<UserProfile | null> {
  const cached = loadCachedProfile(user.uid) || loadDevicePinSession();
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return cached;
  }

  try {
    const sessionSnap = await withTimeout(
      getDoc(doc(db, 'sessions', user.uid)),
      5000
    );
    if (!sessionSnap.exists()) {
      const deviceSession = loadDevicePinSession();
      if (deviceSession?.accessKey) {
        return await restorePinSessionByAccessKey(deviceSession.accessKey, user);
      }
      return null;
    }
    const sessionData = sessionSnap.data() as {
      uid: string;
      painterId: string;
      accessKey: string;
      displayName: string;
      role: UserRole;
    };

    const painterSnap = await withTimeout(
      getDoc(doc(db, 'painters', sessionData.accessKey)),
      5000
    );
    if (!painterSnap.exists()) {
      clearDevicePinSession();
      clearCachedProfile(user.uid);
      return null;
    }
    const painterData = painterSnap.data() as Omit<PainterAccess, 'accessKey'>;
    const profile: UserProfile = {
      uid: user.uid,
      painterId: painterData.painterId,
      displayName: painterData.displayName,
      email: '',
      role: painterData.role,
      active: painterData.active,
      isPinSession: true,
      accessKey: sessionData.accessKey,
      createdAt: null,
      updatedAt: null,
    };
    saveCachedProfile(profile);
    saveDevicePinSession(profile);
    return profile;
  } catch (error) {
    if (isNetworkOrOfflineError(error)) {
      return cached;
    }
    return cached;
  }
}

export async function signOutAndClearSession(): Promise<void> {
  clearDevicePinSession();
  const current = auth.currentUser;
  if (current) {
    clearCachedProfile(current.uid);
    if (current.isAnonymous && navigator.onLine) {
      try {
        await deleteDoc(doc(db, 'sessions', current.uid));
      } catch {
        // Ignore cleanup failure on sign out
      }
    }
  }
  await signOut(auth);
}

export async function ensureUserProfile(user: User): Promise<UserProfile> {
  const userPath = `users/${user.uid}`;
  const userRef = doc(db, 'users', user.uid);
  const isBootstrap =
    user.email === BOOTSTRAP_ADMIN_EMAIL && user.emailVerified === true;
  const displayName = cleanString(
    user.displayName || user.email?.split('@')[0] || 'Pintor',
    BLUEPRINT_LIMITS.MAX_DISPLAY_NAME
  );
  const email = cleanString(user.email || '', BLUEPRINT_LIMITS.MAX_EMAIL);

  const fallbackProfile = (): UserProfile => {
    const cached = loadCachedProfile(user.uid);
    if (cached) return cached;
    return {
      uid: user.uid,
      painterId: user.uid,
      displayName,
      email,
      role: isBootstrap ? 'admin' : 'painter',
      active: true,
      isPinSession: false,
      createdAt: null,
      updatedAt: null,
    };
  };

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    const profile = fallbackProfile();
    saveCachedProfile(profile);
    return profile;
  }

  try {
    const snap = await withTimeout(getDoc(userRef), 5000);

    if (!snap.exists()) {
      const role: UserRole = isBootstrap ? 'admin' : 'painter';
      const newProfile = {
        uid: user.uid,
        displayName,
        email,
        role,
        active: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      await withTimeout(setDoc(userRef, newProfile), 5000);
      const createdSnap = await withTimeout(getDoc(userRef), 5000);
      const raw = createdSnap.data() as Omit<UserProfile, 'painterId'>;
      const result: UserProfile = {
        ...raw,
        painterId: user.uid,
        isPinSession: false,
      };
      saveCachedProfile(result);
      return result;
    }

    const raw = snap.data() as Omit<UserProfile, 'painterId'>;
    const existing: UserProfile = {
      ...raw,
      painterId: user.uid,
      isPinSession: false,
    };
    if (isBootstrap && existing.role !== 'admin') {
      await updateDoc(userRef, {
        role: 'admin',
        updatedAt: serverTimestamp(),
      });
      const updated = { ...existing, role: 'admin' as const };
      saveCachedProfile(updated);
      return updated;
    }

    saveCachedProfile(existing);
    return existing;
  } catch (error) {
    if (isNetworkOrOfflineError(error)) {
      const profile = fallbackProfile();
      saveCachedProfile(profile);
      return profile;
    }
    handleFirestoreError(error, OperationType.WRITE, userPath);
  }
}

export function subscribeObras(
  includeInactive: boolean,
  onData: (obras: Obra[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = 'obras';
  const q = includeInactive
    ? query(collection(db, path), limit(100))
    : query(collection(db, path), where('active', '==', true), limit(100));
  return onSnapshot(
    q,
    (snap) => {
      const list: Obra[] = snap.docs
        .map((d) => ({
          id: d.id,
          ...(d.data() as Omit<Obra, 'id'>),
        }))
        .sort((a, b) => a.name.localeCompare(b.name, 'es'));
      saveCachedObras(list);
      onData(list);
    },
    (error) => {
      if (isNetworkOrOfflineError(error)) return;
      if (onError) onError(error);
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export function subscribeMyEntries(
  painterId: string,
  onData: (entries: TimeEntry[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = 'entries';
  const q = query(
    collection(db, path),
    where('painterId', '==', painterId),
    limit(150)
  );
  return onSnapshot(
    q,
    (snap) => {
      const list: TimeEntry[] = snap.docs
        .map((d) => ({
          id: d.id,
          ...(d.data() as Omit<TimeEntry, 'id'>),
        }))
        .sort((a, b) => {
          const tA = a.clockInAt?.toMillis() ?? Date.now();
          const tB = b.clockInAt?.toMillis() ?? Date.now();
          return tB - tA;
        });
      saveCachedEntries(painterId, list);
      onData(list);
    },
    (error) => {
      if (isNetworkOrOfflineError(error)) return;
      if (onError) onError(error);
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export function subscribeAllEntries(
  onData: (entries: TimeEntry[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = 'entries';
  const q = query(
    collection(db, path),
    orderBy('clockInAt', 'desc'),
    limit(500)
  );
  return onSnapshot(
    q,
    (snap) => {
      const list: TimeEntry[] = snap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<TimeEntry, 'id'>),
      }));
      onData(list);
    },
    (error) => {
      if (isNetworkOrOfflineError(error)) return;
      if (onError) onError(error);
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export function subscribeTeamUsers(
  onData: (users: UserProfile[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = 'users';
  const q = query(collection(db, path), limit(100));
  return onSnapshot(
    q,
    (snap) => {
      const list: UserProfile[] = snap.docs
        .map((d) => {
          const raw = d.data() as Omit<UserProfile, 'painterId'>;
          return { ...raw, painterId: raw.uid };
        })
        .sort((a, b) => a.displayName.localeCompare(b.displayName, 'es'));
      onData(list);
    },
    (error) => {
      if (isNetworkOrOfflineError(error)) return;
      if (onError) onError(error);
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export function subscribePainters(
  onData: (painters: PainterAccess[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = 'painters';
  const q = query(collection(db, path), limit(100));
  return onSnapshot(
    q,
    (snap) => {
      const list: PainterAccess[] = snap.docs
        .map((d) => ({
          accessKey: d.id,
          ...(d.data() as Omit<PainterAccess, 'accessKey'>),
        }))
        .sort((a, b) => a.displayName.localeCompare(b.displayName, 'es'));
      onData(list);
    },
    (error) => {
      if (isNetworkOrOfflineError(error)) return;
      if (onError) onError(error);
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export function subscribePainterNames(
  onData: (records: PainterNameRecord[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = 'painterNames';
  const q = query(collection(db, path), limit(150));
  return onSnapshot(
    q,
    (snap) => {
      const list: PainterNameRecord[] = snap.docs
        .map((d) => ({
          nameKey: d.id,
          ...(d.data() as Omit<PainterNameRecord, 'nameKey'>),
        }))
        .sort((a, b) => a.displayName.localeCompare(b.displayName, 'es'));
      onData(list);
    },
    (error) => {
      if (isNetworkOrOfflineError(error)) return;
      if (onError) onError(error);
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export function subscribePainterSecrets(
  onData: (secrets: PainterSecret[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = 'painterSecrets';
  const q = query(collection(db, path), limit(150));
  return onSnapshot(
    q,
    (snap) => {
      const list: PainterSecret[] = snap.docs.map((d) => ({
        ...(d.data() as Omit<PainterSecret, 'painterId'>),
        painterId: d.id,
      }));
      onData(list);
    },
    (error) => {
      if (isNetworkOrOfflineError(error)) return;
      if (onError) onError(error);
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export async function createPainterAccess(params: {
  displayName: string;
  pin?: string;
  role: UserRole;
  createdBy: string;
}): Promise<{
  painterId: string;
  displayName: string;
  pin: string | null;
  role: UserRole;
  accessKey: string;
}> {
  const cleanName = cleanString(params.displayName, BLUEPRINT_LIMITS.MAX_DISPLAY_NAME);
  if (cleanName.length < 2) {
    throw new Error('Ingresá un nombre válido (mínimo 2 caracteres).');
  }

  const cleanPin = (params.pin || '').trim();
  const hasPin = cleanPin.length > 0;
  if (hasPin && !isValidPin(cleanPin)) {
    throw new Error('El PIN debe tener entre 4 y 6 números.');
  }
  if (!hasPin && params.role === 'admin') {
    throw new Error('Para crear un Encargado debés asignarle un PIN.');
  }

  const nameKey = await computeNameKey(cleanName);
  const existingNameSnap = await getDoc(doc(db, 'painterNames', nameKey));
  if (existingNameSnap.exists()) {
    throw new Error('Ya existe un pintor registrado con ese nombre.');
  }

  const painterId = generateValidId('p');
  const batch = writeBatch(db);

  if (hasPin) {
    const accessKey = await computeAccessKey(cleanName, cleanPin);
    const existingAccess = await getDoc(doc(db, 'painters', accessKey));
    if (existingAccess.exists()) {
      throw new Error('Ya existe un acceso con ese mismo nombre y PIN.');
    }

    batch.set(doc(db, 'painters', accessKey), {
      painterId,
      displayName: cleanName,
      role: params.role,
      active: true,
      nameKey,
      createdBy: params.createdBy,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    batch.set(doc(db, 'painterNames', nameKey), {
      painterId,
      displayName: cleanName,
      accessKey,
      hasPin: true,
      role: params.role,
      active: true,
      createdBy: params.createdBy,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    batch.set(doc(db, 'painterSecrets', painterId), {
      painterId,
      pin: cleanPin,
      accessKey,
      displayName: cleanName,
      updatedAt: serverTimestamp(),
    });

    try {
      await batch.commit();
      return {
        painterId,
        displayName: cleanName,
        pin: cleanPin,
        role: params.role,
        accessKey,
      };
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `painters/${accessKey}`);
    }
  } else {
    batch.set(doc(db, 'painterNames', nameKey), {
      painterId,
      displayName: cleanName,
      accessKey: '',
      hasPin: false,
      role: params.role,
      active: true,
      createdBy: params.createdBy,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    try {
      await batch.commit();
      return {
        painterId,
        displayName: cleanName,
        pin: null,
        role: params.role,
        accessKey: '',
      };
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `painterNames/${nameKey}`);
    }
  }
}

export async function resetPainterPin(
  item: AdminPainterItem,
  adminUid: string
): Promise<void> {
  const nameKey = item.nameKey || (await computeNameKey(item.displayName));
  const batch = writeBatch(db);

  if (item.accessKey) {
    batch.delete(doc(db, 'painters', item.accessKey));
  }
  batch.delete(doc(db, 'painterSecrets', item.painterId));

  const nameRef = doc(db, 'painterNames', nameKey);
  const nameSnap = await getDoc(nameRef);
  if (nameSnap.exists()) {
    batch.update(nameRef, {
      accessKey: '',
      hasPin: false,
      updatedAt: serverTimestamp(),
    });
  } else {
    batch.set(nameRef, {
      painterId: item.painterId,
      displayName: item.displayName,
      accessKey: '',
      hasPin: false,
      role: item.role,
      active: item.active,
      createdBy: adminUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `painterNames/${nameKey}`);
  }
}

export async function togglePainterActive(
  item: AdminPainterItem,
  active: boolean
): Promise<void> {
  const nameKey = item.nameKey || (await computeNameKey(item.displayName));
  const batch = writeBatch(db);

  if (item.accessKey) {
    const accessSnap = await getDoc(doc(db, 'painters', item.accessKey));
    if (accessSnap.exists()) {
      batch.update(doc(db, 'painters', item.accessKey), {
        active,
        updatedAt: serverTimestamp(),
      });
    }
  }

  const nameSnap = await getDoc(doc(db, 'painterNames', nameKey));
  if (nameSnap.exists()) {
    batch.update(doc(db, 'painterNames', nameKey), {
      active,
      updatedAt: serverTimestamp(),
    });
  }

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `painters/${item.accessKey || nameKey}`);
  }
}

export async function deletePainterAccess(item: AdminPainterItem): Promise<void> {
  const nameKey = item.nameKey || (await computeNameKey(item.displayName));
  const batch = writeBatch(db);

  if (item.accessKey) {
    batch.delete(doc(db, 'painters', item.accessKey));
  }
  batch.delete(doc(db, 'painterNames', nameKey));
  batch.delete(doc(db, 'painterSecrets', item.painterId));

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `painters/${item.accessKey || nameKey}`);
  }
}

async function writeClockInToServer(
  op: OfflineClockInOp,
  offlineTagged: boolean
): Promise<void> {
  const path = `entries/${op.entryId}`;
  const noteWithTime = offlineTagged
    ? cleanString(
        op.note
          ? `${op.note} [Sin datos ${formatHourMin(op.clientTimeMs)}]`
          : `Fichado sin datos a las ${formatHourMin(op.clientTimeMs)}`,
        BLUEPRINT_LIMITS.MAX_NOTE
      )
    : cleanString(op.note, BLUEPRINT_LIMITS.MAX_NOTE);

  try {
    await setDoc(doc(db, 'entries', op.entryId), {
      userId: auth.currentUser?.uid || op.uid,
      painterId: op.painterId,
      userName: cleanString(op.userName || 'Pintor', BLUEPRINT_LIMITS.MAX_DISPLAY_NAME),
      obraId: cleanString(op.obraId || 'general', BLUEPRINT_LIMITS.MAX_ID),
      obraName: cleanString(
        op.obraName || 'Ubicación libre (GPS)',
        BLUEPRINT_LIMITS.MAX_ENTRY_OBRA_NAME
      ),
      status: 'active',
      clockInAt: serverTimestamp(),
      clockInLat: op.geo.lat,
      clockInLng: op.geo.lng,
      clockInAccuracy: Math.min(50000, Math.max(0, Math.round(op.geo.accuracy))),
      clockInDistanceMeters: Math.max(-1, Math.round(op.distanceMeters)),
      clockInWithinGeofence: op.withinGeofence,
      clockOutAt: null,
      clockOutLat: null,
      clockOutLng: null,
      clockOutAccuracy: null,
      clockOutDistanceMeters: null,
      note: noteWithTime,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    if (isNetworkOrOfflineError(error)) {
      throw error;
    }
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

async function writeClockOutToServer(
  op: OfflineClockOutOp,
  offlineTagged: boolean
): Promise<void> {
  const path = `entries/${op.entryId}`;
  const noteWithTime = offlineTagged
    ? cleanString(
        op.note
          ? `${op.note} [Salida sin datos ${formatHourMin(op.clientTimeMs)}]`
          : `Salida sin datos a las ${formatHourMin(op.clientTimeMs)}`,
        BLUEPRINT_LIMITS.MAX_NOTE
      )
    : cleanString(op.note, BLUEPRINT_LIMITS.MAX_NOTE);

  try {
    await updateDoc(doc(db, 'entries', op.entryId), {
      status: 'completed',
      clockOutAt: serverTimestamp(),
      clockOutLat: op.geo.lat,
      clockOutLng: op.geo.lng,
      clockOutAccuracy: Math.min(50000, Math.max(0, Math.round(op.geo.accuracy))),
      clockOutDistanceMeters: Math.max(-1, Math.round(op.distanceMeters)),
      note: noteWithTime,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    if (isNetworkOrOfflineError(error)) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function clockIn(params: {
  uid: string;
  painterId: string;
  userName: string;
  obraId: string;
  obraName: string;
  geo: GeoPosition;
  distanceMeters: number;
  withinGeofence: boolean;
  note?: string;
}): Promise<{ entryId: string; queuedOffline: boolean }> {
  if (!params.obraId || params.obraId === 'general' || !params.withinGeofence) {
    throw new Error('Tu ubicación no coincide con ninguna obra habilitada.');
  }

  const entryId = generateValidId('e');
  const op: OfflineClockInOp = {
    id: generateValidId('op'),
    type: 'clock_in',
    entryId,
    uid: params.uid,
    painterId: params.painterId,
    userName: params.userName,
    obraId: params.obraId,
    obraName: params.obraName,
    geo: params.geo,
    distanceMeters: params.distanceMeters,
    withinGeofence: params.withinGeofence,
    note: params.note || '',
    clientTimeMs: Date.now(),
  };

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    enqueuePendingOp(params.painterId, op);
    return { entryId, queuedOffline: true };
  }

  try {
    await withTimeout(writeClockInToServer(op, false), 4500);
    return { entryId, queuedOffline: false };
  } catch (error) {
    if (isNetworkOrOfflineError(error)) {
      enqueuePendingOp(params.painterId, op);
      return { entryId, queuedOffline: true };
    }
    throw error;
  }
}

export async function clockOut(params: {
  painterId: string;
  entryId: string;
  geo: GeoPosition;
  distanceMeters: number;
  note: string;
}): Promise<{ queuedOffline: boolean }> {
  const op: OfflineClockOutOp = {
    id: generateValidId('op'),
    type: 'clock_out',
    entryId: params.entryId,
    geo: params.geo,
    distanceMeters: params.distanceMeters,
    note: params.note,
    clientTimeMs: Date.now(),
  };

  const pendingQueue = loadPendingQueue(params.painterId);
  const hasPendingCreateForEntry = pendingQueue.some(
    (item) => item.type === 'clock_in' && item.entryId === params.entryId
  );

  if (
    hasPendingCreateForEntry ||
    (typeof navigator !== 'undefined' && !navigator.onLine)
  ) {
    enqueuePendingOp(params.painterId, op);
    return { queuedOffline: true };
  }

  try {
    await withTimeout(writeClockOutToServer(op, false), 4500);
    return { queuedOffline: false };
  } catch (error) {
    if (isNetworkOrOfflineError(error)) {
      enqueuePendingOp(params.painterId, op);
      return { queuedOffline: true };
    }
    throw error;
  }
}

let isFlushing = false;

export async function flushOfflineQueue(painterId: string): Promise<number> {
  if (isFlushing) return 0;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return 0;

  const queue = loadPendingQueue(painterId);
  if (queue.length === 0) return 0;

  isFlushing = true;
  let syncedCount = 0;

  try {
    for (const op of queue) {
      try {
        if (op.type === 'clock_in') {
          await withTimeout(writeClockInToServer(op, true), 6000);
        } else {
          await withTimeout(writeClockOutToServer(op, true), 6000);
        }
        removePendingOp(painterId, op.id);
        syncedCount += 1;
      } catch (err) {
        if (isNetworkOrOfflineError(err)) {
          break;
        }
        console.error('Error sincronizando operación pendiente:', err);
        removePendingOp(painterId, op.id);
      }
    }
  } finally {
    isFlushing = false;
  }

  return syncedCount;
}

export async function adminForceClockOut(entry: TimeEntry): Promise<void> {
  const path = `entries/${entry.id}`;
  try {
    await updateDoc(doc(db, 'entries', entry.id), {
      status: 'completed',
      clockOutAt: serverTimestamp(),
      clockOutLat: entry.clockInLat,
      clockOutLng: entry.clockInLng,
      clockOutAccuracy: 0,
      clockOutDistanceMeters: entry.clockInDistanceMeters,
      note: cleanString(
        entry.note
          ? `${entry.note} (Cierre por encargado)`
          : 'Cierre por encargado',
        BLUEPRINT_LIMITS.MAX_NOTE
      ),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function adminCreateManualEntry(params: {
  painter: { painterId: string; displayName: string };
  obra: Obra | null;
  clockInMs: number;
  clockOutMs: number;
  note?: string;
}): Promise<string> {
  if (params.clockOutMs <= params.clockInMs) {
    throw new Error('La hora de salida debe ser posterior al ingreso.');
  }

  const entryId = generateValidId('e');
  const path = `entries/${entryId}`;
  const lat = params.obra ? params.obra.lat : -34.5875;
  const lng = params.obra ? params.obra.lng : -58.431;
  const dist = params.obra ? 12 : -1;

  try {
    await setDoc(doc(db, 'entries', entryId), {
      userId: params.painter.painterId,
      painterId: params.painter.painterId,
      userName: cleanString(
        params.painter.displayName,
        BLUEPRINT_LIMITS.MAX_DISPLAY_NAME
      ),
      obraId: params.obra ? params.obra.id : 'general',
      obraName: cleanString(
        params.obra ? params.obra.name : 'Ubicación libre',
        BLUEPRINT_LIMITS.MAX_ENTRY_OBRA_NAME
      ),
      status: 'completed',
      clockInAt: Timestamp.fromMillis(params.clockInMs),
      clockInLat: lat,
      clockInLng: lng,
      clockInAccuracy: 15,
      clockInDistanceMeters: dist,
      clockInWithinGeofence: Boolean(params.obra),
      clockOutAt: Timestamp.fromMillis(params.clockOutMs),
      clockOutLat: lat,
      clockOutLng: lng,
      clockOutAccuracy: 15,
      clockOutDistanceMeters: dist,
      note: cleanString(params.note || 'Cargado por encargado', BLUEPRINT_LIMITS.MAX_NOTE),
      updatedAt: serverTimestamp(),
    });
    return entryId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function adminSeedDemoDaysForPainter(params: {
  painter: { painterId: string; displayName: string };
  obras: Obra[];
}): Promise<number> {
  const activeObras = params.obras.filter((o) => o.active);
  const pool = activeObras.length > 0 ? activeObras : params.obras;

  const scheduleOffsets = [
    { daysAgo: 5, inH: 8, inM: 0, outH: 17, outM: 5 },
    { daysAgo: 4, inH: 8, inM: 12, outH: 16, outM: 50 },
    { daysAgo: 3, inH: 7, inM: 55, outH: 17, outM: 15 },
    { daysAgo: 2, inH: 8, inM: 5, outH: 16, outM: 40 },
    { daysAgo: 1, inH: 8, inM: 0, outH: 17, outM: 0 },
  ];

  let created = 0;
  for (let i = 0; i < scheduleOffsets.length; i += 1) {
    const slot = scheduleOffsets[i];
    const start = new Date();
    start.setDate(start.getDate() - slot.daysAgo);
    start.setHours(slot.inH, slot.inM, 0, 0);

    const end = new Date(start);
    end.setHours(slot.outH, slot.outM, 0, 0);

    const obra = pool.length > 0 ? pool[i % pool.length] : null;
    await adminCreateManualEntry({
      painter: params.painter,
      obra,
      clockInMs: start.getTime(),
      clockOutMs: end.getTime(),
      note: 'Día de prueba',
    });
    created += 1;
  }

  return created;
}

export async function createObra(params: {
  name: string;
  address: string;
  lat: number;
  lng: number;
  radiusMeters: number;
  createdBy: string;
}): Promise<string> {
  const obraId = generateValidId('obra');
  const path = `obras/${obraId}`;
  const radius = Math.min(
    BLUEPRINT_LIMITS.MAX_RADIUS_METERS,
    Math.max(BLUEPRINT_LIMITS.MIN_RADIUS_METERS, Math.round(params.radiusMeters))
  );
  try {
    await setDoc(doc(db, 'obras', obraId), {
      name: cleanString(params.name, BLUEPRINT_LIMITS.MAX_OBRA_NAME),
      address: cleanString(params.address, BLUEPRINT_LIMITS.MAX_OBRA_ADDRESS),
      lat: Number(params.lat.toFixed(6)),
      lng: Number(params.lng.toFixed(6)),
      radiusMeters: radius,
      active: true,
      createdBy: params.createdBy,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return obraId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateObra(params: {
  obraId: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  radiusMeters: number;
  active: boolean;
}): Promise<void> {
  const path = `obras/${params.obraId}`;
  const radius = Math.min(
    BLUEPRINT_LIMITS.MAX_RADIUS_METERS,
    Math.max(BLUEPRINT_LIMITS.MIN_RADIUS_METERS, Math.round(params.radiusMeters))
  );
  try {
    await updateDoc(doc(db, 'obras', params.obraId), {
      name: cleanString(params.name, BLUEPRINT_LIMITS.MAX_OBRA_NAME),
      address: cleanString(params.address, BLUEPRINT_LIMITS.MAX_OBRA_ADDRESS),
      lat: Number(params.lat.toFixed(6)),
      lng: Number(params.lng.toFixed(6)),
      radiusMeters: radius,
      active: params.active,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteObra(obraId: string): Promise<void> {
  const path = `obras/${obraId}`;
  try {
    await deleteDoc(doc(db, 'obras', obraId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function setUserAdminRole(params: {
  targetUser: UserProfile;
  makeAdmin: boolean;
  grantedByUid: string;
}): Promise<void> {
  const userPath = `users/${params.targetUser.uid}`;
  const adminPath = `admins/${params.targetUser.uid}`;
  try {
    await updateDoc(doc(db, 'users', params.targetUser.uid), {
      role: params.makeAdmin ? 'admin' : 'painter',
      updatedAt: serverTimestamp(),
    });
    if (params.makeAdmin) {
      await setDoc(doc(db, 'admins', params.targetUser.uid), {
        uid: params.targetUser.uid,
        email: cleanString(params.targetUser.email, BLUEPRINT_LIMITS.MAX_EMAIL),
        grantedBy: params.grantedByUid,
        createdAt: serverTimestamp(),
      });
    } else {
      await deleteDoc(doc(db, 'admins', params.targetUser.uid));
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `${userPath} | ${adminPath}`);
  }
}

export async function setUserActiveStatus(
  uid: string,
  active: boolean
): Promise<void> {
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      active,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}
