import {
  collection,
  doc,
  documentId,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  startAfter,
  Timestamp,
  updateDoc,
  type DocumentData,
  type Query,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import { computeNameKey, isValidPin } from './pinAuth';
import {
  BLUEPRINT_LIMITS,
  type Obra,
  type PainterAccess,
  type PainterNameRecord,
  type PainterSecret,
  type TimeEntry,
  type UserRole,
} from '../types/app';

export interface BackupObra {
  id: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  radiusMeters: number;
  active: boolean;
  createdBy: string;
  createdAtMs: number | null;
  updatedAtMs: number | null;
}

export interface BackupPainter {
  accessKey: string;
  painterId: string;
  displayName: string;
  role: UserRole;
  active: boolean;
  nameKey?: string;
  hasPin?: boolean;
  pin?: string | null;
  createdBy: string;
  createdAtMs: number | null;
  updatedAtMs: number | null;
}

export interface BackupTimeEntry {
  id: string;
  userId: string;
  painterId: string;
  userName: string;
  obraId: string;
  obraName: string;
  status: 'active' | 'completed';
  clockInAtMs: number;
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

export interface AguspinturaBackup {
  app: 'aguspintura';
  version: 1;
  exportedAt: string;
  exportedBy: string;
  counts: {
    obras: number;
    painters: number;
    entries: number;
  };
  obras: BackupObra[];
  painters: BackupPainter[];
  entries: BackupTimeEntry[];
}

export interface BackupImportSummary {
  obrasCreated: number;
  obrasUpdated: number;
  paintersCreated: number;
  paintersUpdated: number;
  entriesCreated: number;
  entriesSkipped: number;
}

function cleanStr(val: unknown, maxLen: number, fallback = ''): string {
  const s = typeof val === 'string' ? val.trim() : '';
  return (s || fallback).slice(0, maxLen);
}

function isValidDocId(val: unknown): val is string {
  return (
    typeof val === 'string' &&
    val.length >= 1 &&
    val.length <= BLUEPRINT_LIMITS.MAX_ID &&
    /^[a-zA-Z0-9_-]+$/.test(val)
  );
}

function isValidAccessKey(val: unknown): val is string {
  return typeof val === 'string' && /^[a-f0-9]{64}$/.test(val);
}

function isValidLatLng(lat: unknown, lng: unknown): boolean {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    !Number.isNaN(lat) &&
    !Number.isNaN(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

async function fetchAllDocs(
  collectionName: string
): Promise<QueryDocumentSnapshot<DocumentData>[]> {
  const docs: QueryDocumentSnapshot<DocumentData>[] = [];
  let lastDoc: QueryDocumentSnapshot<DocumentData> | null = null;
  const pageSize = 500;

  while (true) {
    const q: Query<DocumentData> = lastDoc
      ? query(
          collection(db, collectionName),
          orderBy(documentId()),
          startAfter(lastDoc),
          limit(pageSize)
        )
      : query(
          collection(db, collectionName),
          orderBy(documentId()),
          limit(pageSize)
        );

    const snap: QuerySnapshot<DocumentData> = await getDocs(q);
    docs.push(...snap.docs);
    if (snap.docs.length < pageSize) break;
    lastDoc = snap.docs[snap.docs.length - 1];
  }

  return docs;
}

export async function exportFullBackup(adminLabel: string): Promise<AguspinturaBackup> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error('Necesitás conexión a internet para descargar la copia completa.');
  }

  try {
    const [obraDocs, painterDocs, nameDocs, secretDocs, entryDocs] = await Promise.all([
      fetchAllDocs('obras'),
      fetchAllDocs('painters'),
      fetchAllDocs('painterNames'),
      fetchAllDocs('painterSecrets'),
      fetchAllDocs('entries'),
    ]);

    const obras: BackupObra[] = obraDocs.map((d) => {
      const data = d.data() as Omit<Obra, 'id'>;
      return {
        id: d.id,
        name: data.name,
        address: data.address || '',
        lat: data.lat,
        lng: data.lng,
        radiusMeters: data.radiusMeters,
        active: data.active,
        createdBy: data.createdBy,
        createdAtMs: data.createdAt ? data.createdAt.toMillis() : null,
        updatedAtMs: data.updatedAt ? data.updatedAt.toMillis() : null,
      };
    });

    const secretMap = new Map<string, string>();
    for (const d of secretDocs) {
      const data = d.data() as Omit<PainterSecret, 'painterId'>;
      if (data.pin) secretMap.set(d.id, data.pin);
    }

    const nameByPainterId = new Map<string, PainterNameRecord>();
    for (const d of nameDocs) {
      const data = d.data() as Omit<PainterNameRecord, 'nameKey'>;
      nameByPainterId.set(data.painterId, { nameKey: d.id, ...data });
    }

    const paintersById = new Map<string, BackupPainter>();
    for (const d of painterDocs) {
      const data = d.data() as Omit<PainterAccess, 'accessKey'>;
      const nameRec = nameByPainterId.get(data.painterId);
      paintersById.set(data.painterId, {
        accessKey: d.id,
        painterId: data.painterId,
        displayName: data.displayName,
        role: data.role,
        active: data.active,
        nameKey: data.nameKey || nameRec?.nameKey,
        hasPin: true,
        pin: secretMap.get(data.painterId) || null,
        createdBy: data.createdBy,
        createdAtMs: data.createdAt ? data.createdAt.toMillis() : null,
        updatedAtMs: data.updatedAt ? data.updatedAt.toMillis() : null,
      });
    }

    for (const nameRec of nameByPainterId.values()) {
      if (!paintersById.has(nameRec.painterId)) {
        paintersById.set(nameRec.painterId, {
          accessKey: nameRec.accessKey || '',
          painterId: nameRec.painterId,
          displayName: nameRec.displayName,
          role: nameRec.role,
          active: nameRec.active,
          nameKey: nameRec.nameKey,
          hasPin: nameRec.hasPin,
          pin: secretMap.get(nameRec.painterId) || null,
          createdBy: nameRec.createdBy,
          createdAtMs: nameRec.createdAt ? nameRec.createdAt.toMillis() : null,
          updatedAtMs: nameRec.updatedAt ? nameRec.updatedAt.toMillis() : null,
        });
      }
    }

    const painters: BackupPainter[] = Array.from(paintersById.values());

    const entries: BackupTimeEntry[] = entryDocs.map((d) => {
      const data = d.data() as Omit<TimeEntry, 'id'>;
      return {
        id: d.id,
        userId: data.userId,
        painterId: data.painterId || data.userId,
        userName: data.userName,
        obraId: data.obraId,
        obraName: data.obraName,
        status: data.status,
        clockInAtMs: data.clockInAt ? data.clockInAt.toMillis() : Date.now(),
        clockInLat: data.clockInLat,
        clockInLng: data.clockInLng,
        clockInAccuracy: data.clockInAccuracy,
        clockInDistanceMeters: data.clockInDistanceMeters,
        clockInWithinGeofence: data.clockInWithinGeofence,
        clockOutAtMs: data.clockOutAt ? data.clockOutAt.toMillis() : null,
        clockOutLat: data.clockOutLat ?? null,
        clockOutLng: data.clockOutLng ?? null,
        clockOutAccuracy: data.clockOutAccuracy ?? null,
        clockOutDistanceMeters: data.clockOutDistanceMeters ?? null,
        note: data.note || '',
        updatedAtMs: data.updatedAt ? data.updatedAt.toMillis() : null,
      };
    });

    return {
      app: 'aguspintura',
      version: 1,
      exportedAt: new Date().toISOString(),
      exportedBy: adminLabel,
      counts: {
        obras: obras.length,
        painters: painters.length,
        entries: entries.length,
      },
      obras,
      painters,
      entries,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'backup');
  }
}

export function parseBackupFile(rawText: string): AguspinturaBackup {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('El archivo no es un JSON válido.');
  }

  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('Formato de copia de seguridad inválido.');
  }

  const obj = parsed as Partial<AguspinturaBackup>;
  if (obj.app !== 'aguspintura' || obj.version !== 1) {
    throw new Error('Este archivo no corresponde a una copia de seguridad de Aguspintura.');
  }

  if (
    !Array.isArray(obj.obras) ||
    !Array.isArray(obj.painters) ||
    !Array.isArray(obj.entries)
  ) {
    throw new Error('La copia de seguridad está incompleta o dañada.');
  }

  const obras = obj.obras.filter(
    (o): o is BackupObra =>
      Boolean(o) &&
      isValidDocId(o.id) &&
      typeof o.name === 'string' &&
      o.name.trim().length >= 2 &&
      isValidLatLng(o.lat, o.lng)
  );

  const painters = obj.painters.filter(
    (p): p is BackupPainter =>
      Boolean(p) &&
      (isValidAccessKey(p.accessKey) || p.hasPin === false) &&
      isValidDocId(p.painterId) &&
      typeof p.displayName === 'string' &&
      p.displayName.trim().length >= 1 &&
      (p.role === 'painter' || p.role === 'admin')
  );

  const entries = obj.entries.filter(
    (e): e is BackupTimeEntry =>
      Boolean(e) &&
      isValidDocId(e.id) &&
      isValidDocId(e.userId) &&
      isValidDocId(e.painterId) &&
      isValidDocId(e.obraId) &&
      typeof e.userName === 'string' &&
      typeof e.obraName === 'string' &&
      (e.status === 'active' || e.status === 'completed') &&
      typeof e.clockInAtMs === 'number' &&
      isValidLatLng(e.clockInLat, e.clockInLng)
  );

  return {
    app: 'aguspintura',
    version: 1,
    exportedAt: typeof obj.exportedAt === 'string' ? obj.exportedAt : '',
    exportedBy: typeof obj.exportedBy === 'string' ? obj.exportedBy : '',
    counts: {
      obras: obras.length,
      painters: painters.length,
      entries: entries.length,
    },
    obras,
    painters,
    entries,
  };
}

export async function importFullBackup(
  backup: AguspinturaBackup,
  adminUid: string
): Promise<BackupImportSummary> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error('Necesitás conexión a internet para importar la copia.');
  }

  const summary: BackupImportSummary = {
    obrasCreated: 0,
    obrasUpdated: 0,
    paintersCreated: 0,
    paintersUpdated: 0,
    entriesCreated: 0,
    entriesSkipped: 0,
  };

  // 1. Restore obras first so entry rules can verify obraId exists
  const restoredObraIds = new Set<string>();
  for (const obra of backup.obras) {
    const path = `obras/${obra.id}`;
    const ref = doc(db, 'obras', obra.id);
    const radius = Math.min(
      BLUEPRINT_LIMITS.MAX_RADIUS_METERS,
      Math.max(
        BLUEPRINT_LIMITS.MIN_RADIUS_METERS,
        Math.round(Number(obra.radiusMeters) || 200)
      )
    );
    const name = cleanStr(obra.name, BLUEPRINT_LIMITS.MAX_OBRA_NAME, 'Obra');
    const address = cleanStr(obra.address, BLUEPRINT_LIMITS.MAX_OBRA_ADDRESS, '');
    const lat = Number(obra.lat.toFixed(6));
    const lng = Number(obra.lng.toFixed(6));
    const active = Boolean(obra.active);

    try {
      const snap = await getDoc(ref);
      if (snap.exists()) {
        await updateDoc(ref, {
          name,
          address,
          lat,
          lng,
          radiusMeters: radius,
          active,
          updatedAt: serverTimestamp(),
        });
        summary.obrasUpdated += 1;
      } else {
        await setDoc(ref, {
          name,
          address,
          lat,
          lng,
          radiusMeters: radius,
          active,
          createdBy: adminUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        summary.obrasCreated += 1;
      }
      restoredObraIds.add(obra.id);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }

  // 2. Restore painters (PIN accesses, name registry & visible secrets)
  for (const painter of backup.painters) {
    const displayName = cleanStr(
      painter.displayName,
      BLUEPRINT_LIMITS.MAX_DISPLAY_NAME,
      'Pintor'
    );
    const role: UserRole = painter.role === 'admin' ? 'admin' : 'painter';
    const active = Boolean(painter.active);
    const hasPin = painter.hasPin !== false && isValidAccessKey(painter.accessKey);
    const nameKey = isValidAccessKey(painter.nameKey)
      ? painter.nameKey
      : await computeNameKey(displayName);

    try {
      if (hasPin) {
        const ref = doc(db, 'painters', painter.accessKey);
        const snap = await getDoc(ref);
        if (snap.exists()) {
          await updateDoc(ref, {
            displayName,
            role,
            active,
            nameKey,
            updatedAt: serverTimestamp(),
          });
          summary.paintersUpdated += 1;
        } else {
          await setDoc(ref, {
            painterId: painter.painterId,
            displayName,
            role,
            active,
            nameKey,
            createdBy: adminUid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          summary.paintersCreated += 1;
        }
      }

      const nameRef = doc(db, 'painterNames', nameKey);
      const nameSnap = await getDoc(nameRef);
      if (nameSnap.exists()) {
        await updateDoc(nameRef, {
          displayName,
          accessKey: hasPin ? painter.accessKey : '',
          hasPin,
          role,
          active,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(nameRef, {
          painterId: painter.painterId,
          displayName,
          accessKey: hasPin ? painter.accessKey : '',
          hasPin,
          role,
          active,
          createdBy: adminUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        if (!hasPin) {
          summary.paintersCreated += 1;
        }
      }

      if (hasPin && typeof painter.pin === 'string' && isValidPin(painter.pin)) {
        const secretRef = doc(db, 'painterSecrets', painter.painterId);
        const secretSnap = await getDoc(secretRef);
        if (secretSnap.exists()) {
          await updateDoc(secretRef, {
            pin: painter.pin.trim(),
            accessKey: painter.accessKey,
            displayName,
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(secretRef, {
            painterId: painter.painterId,
            pin: painter.pin.trim(),
            accessKey: painter.accessKey,
            displayName,
            updatedAt: serverTimestamp(),
          });
        }
      }
    } catch (error) {
      handleFirestoreError(
        error,
        OperationType.WRITE,
        hasPin ? `painters/${painter.accessKey}` : `painterNames/${nameKey}`
      );
    }
  }

  // 3. Restore missing time entries without overwriting newer live records
  for (const entry of backup.entries) {
    const path = `entries/${entry.id}`;
    const ref = doc(db, 'entries', entry.id);

    try {
      const snap = await getDoc(ref);
      if (snap.exists()) {
        summary.entriesSkipped += 1;
        continue;
      }

      let safeObraId = entry.obraId;
      if (safeObraId !== 'general' && !restoredObraIds.has(safeObraId)) {
        const obraCheck = await getDoc(doc(db, 'obras', safeObraId));
        if (!obraCheck.exists()) {
          safeObraId = 'general';
        } else {
          restoredObraIds.add(safeObraId);
        }
      }

      const hasClockOut =
        entry.clockOutAtMs !== null &&
        typeof entry.clockOutAtMs === 'number' &&
        isValidLatLng(entry.clockOutLat, entry.clockOutLng);

      await setDoc(ref, {
        userId: entry.userId,
        painterId: entry.painterId,
        userName: cleanStr(
          entry.userName,
          BLUEPRINT_LIMITS.MAX_DISPLAY_NAME,
          'Pintor'
        ),
        obraId: safeObraId,
        obraName: cleanStr(
          entry.obraName,
          BLUEPRINT_LIMITS.MAX_ENTRY_OBRA_NAME,
          'Obra'
        ),
        status: entry.status === 'completed' && hasClockOut ? 'completed' : 'active',
        clockInAt: Timestamp.fromMillis(entry.clockInAtMs),
        clockInLat: Number(entry.clockInLat.toFixed(6)),
        clockInLng: Number(entry.clockInLng.toFixed(6)),
        clockInAccuracy: Math.min(
          50000,
          Math.max(0, Math.round(Number(entry.clockInAccuracy) || 0))
        ),
        clockInDistanceMeters: Math.min(
          20000000,
          Math.max(-1, Math.round(Number(entry.clockInDistanceMeters) || 0))
        ),
        clockInWithinGeofence: Boolean(entry.clockInWithinGeofence),
        clockOutAt: hasClockOut
          ? Timestamp.fromMillis(entry.clockOutAtMs as number)
          : null,
        clockOutLat: hasClockOut
          ? Number((entry.clockOutLat as number).toFixed(6))
          : null,
        clockOutLng: hasClockOut
          ? Number((entry.clockOutLng as number).toFixed(6))
          : null,
        clockOutAccuracy: hasClockOut
          ? Math.min(
              50000,
              Math.max(0, Math.round(Number(entry.clockOutAccuracy) || 0))
            )
          : null,
        clockOutDistanceMeters: hasClockOut
          ? Math.min(
              20000000,
              Math.max(-1, Math.round(Number(entry.clockOutDistanceMeters) || 0))
            )
          : null,
        note: cleanStr(entry.note, BLUEPRINT_LIMITS.MAX_NOTE, ''),
        updatedAt: serverTimestamp(),
      });
      summary.entriesCreated += 1;
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }

  return summary;
}
