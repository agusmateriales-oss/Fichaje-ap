import { useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertCircle,
  CalendarPlus,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  ExternalLink,
  KeyRound,
  MapPin,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  UserCheck,
  UserX,
} from 'lucide-react';
import {
  adminCreateManualEntry,
  adminForceClockOut,
  adminSeedDemoDaysForPainter,
  createPainterAccess,
  deletePainterAccess,
  resetPainterPin,
  togglePainterActive,
} from '../lib/firestoreService';
import {
  exportFullBackup,
  importFullBackup,
  parseBackupFile,
  type AguspinturaBackup,
} from '../lib/backup';
import { formatDistance, formatShortDurationMs } from '../lib/geo';
import {
  BLUEPRINT_LIMITS,
  type AdminPainterItem,
  type Obra,
  type PainterAccess,
  type PainterNameRecord,
  type PainterSecret,
  type TimeEntry,
  type UserProfile,
  type UserRole,
} from '../types/app';

interface TeamDashboardProps {
  profile: UserProfile;
  allEntries: TimeEntry[];
  painters: PainterAccess[];
  painterNames: PainterNameRecord[];
  painterSecrets: PainterSecret[];
  obras: Obra[];
}

export function TeamDashboard({
  profile,
  allEntries,
  painters,
  painterNames,
  painterSecrets,
  obras,
}: TeamDashboardProps) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<
    'all' | 'active' | 'completed'
  >('all');
  const [dateScope, setDateScope] = useState<
    'today' | 'week' | 'month' | 'custom' | 'all'
  >('today');
  const [dateFrom, setDateFrom] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 14);
    return d.toISOString().slice(0, 10);
  });
  const [dateTo, setDateTo] = useState(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [obraFilter, setObraFilter] = useState<string>('all');
  const [busyId, setBusyId] = useState<string | null>(null);

  // Add painter with Name + PIN form
  const [newName, setNewName] = useState('');
  const [newPin, setNewPin] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('painter');
  const [pinSaving, setPinSaving] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);
  const [lastCreatedCreds, setLastCreatedCreds] = useState<{
    name: string;
    pin: string | null;
    role: UserRole;
  } | null>(null);
  const [copiedCreds, setCopiedCreds] = useState(false);

  const adminPainters = useMemo<AdminPainterItem[]>(() => {
    const secretMap = new Map<string, string>();
    for (const s of painterSecrets) {
      if (s.pin) secretMap.set(s.painterId, s.pin);
    }

    const nameByPainterId = new Map<string, PainterNameRecord>();
    for (const n of painterNames) {
      nameByPainterId.set(n.painterId, n);
    }

    const merged = new Map<string, AdminPainterItem>();
    for (const p of painters) {
      const nameRec = nameByPainterId.get(p.painterId);
      merged.set(p.painterId, {
        painterId: p.painterId,
        displayName: p.displayName,
        role: p.role,
        active: p.active,
        accessKey: p.accessKey,
        nameKey: p.nameKey || nameRec?.nameKey || '',
        hasPin: true,
        pin: secretMap.get(p.painterId) || null,
      });
    }

    for (const n of painterNames) {
      if (!merged.has(n.painterId)) {
        merged.set(n.painterId, {
          painterId: n.painterId,
          displayName: n.displayName,
          role: n.role,
          active: n.active,
          accessKey: n.accessKey,
          nameKey: n.nameKey,
          hasPin: n.hasPin,
          pin: secretMap.get(n.painterId) || null,
        });
      }
    }

    return Array.from(merged.values()).sort((a, b) =>
      a.displayName.localeCompare(b.displayName, 'es')
    );
  }, [painters, painterNames, painterSecrets]);

  // Backup export & import state
  const backupInputRef = useRef<HTMLInputElement | null>(null);
  const [backupBusy, setBackupBusy] = useState<'export' | 'import' | null>(null);
  const [pendingBackup, setPendingBackup] = useState<AguspinturaBackup | null>(null);
  const [backupError, setBackupError] = useState<string | null>(null);
  const [backupMessage, setBackupMessage] = useState<string | null>(null);

  // Manual workday / sample days loader state
  const [showManualForm, setShowManualForm] = useState(false);
  const [manualPainterId, setManualPainterId] = useState('');
  const [manualObraId, setManualObraId] = useState('');
  const [manualDate, setManualDate] = useState(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [manualInTime, setManualInTime] = useState('08:00');
  const [manualOutTime, setManualOutTime] = useState('17:00');
  const [manualNote, setManualNote] = useState('');
  const [manualBusy, setManualBusy] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);
  const [manualSuccess, setManualSuccess] = useState<string | null>(null);

  const now = Date.now();
  const startOfToday = useMemo(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }, []);

  const metrics = useMemo(() => {
    const activeEntries = allEntries.filter((e) => e.status === 'active');
    const todayEntries = allEntries.filter(
      (e) => (e.clockInAt?.toMillis() ?? 0) >= startOfToday
    );
    const todayHoursMs = todayEntries.reduce((acc, e) => {
      const start = e.clockInAt?.toMillis();
      if (!start) return acc;
      const end =
        e.status === 'completed' ? (e.clockOutAt?.toMillis() ?? start) : now;
      return acc + Math.max(0, end - start);
    }, 0);
    const activeObrasCount = obras.filter((o) => o.active).length;

    return {
      activePainters: activeEntries.length,
      todayCount: todayEntries.length,
      todayHoursText: formatShortDurationMs(todayHoursMs),
      activeObrasCount,
    };
  }, [allEntries, obras, startOfToday, now]);

  const filteredEntries = useMemo(() => {
    const q = search.trim().toLowerCase();
    const weekAgo = now - 7 * 24 * 60 * 60 * 1000;
    const monthAgo = now - 30 * 24 * 60 * 60 * 1000;
    const fromMs = dateFrom
      ? new Date(`${dateFrom}T00:00:00`).getTime()
      : Number.NEGATIVE_INFINITY;
    const toMs = dateTo
      ? new Date(`${dateTo}T23:59:59.999`).getTime()
      : Number.POSITIVE_INFINITY;

    return allEntries.filter((entry) => {
      if (statusFilter !== 'all' && entry.status !== statusFilter) return false;
      if (obraFilter !== 'all' && entry.obraId !== obraFilter) return false;
      const start = entry.clockInAt?.toMillis() ?? now;
      if (dateScope === 'today' && start < startOfToday) return false;
      if (dateScope === 'week' && start < weekAgo) return false;
      if (dateScope === 'month' && start < monthAgo) return false;
      if (dateScope === 'custom') {
        if (!Number.isNaN(fromMs) && start < fromMs) return false;
        if (!Number.isNaN(toMs) && start > toMs) return false;
      }
      if (q) {
        const hay = `${entry.userName} ${entry.obraName} ${entry.note}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    allEntries,
    search,
    statusFilter,
    dateScope,
    dateFrom,
    dateTo,
    obraFilter,
    startOfToday,
    now,
  ]);

  const painterSummary = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return null;

    const painterEntriesMap = new Map<
      string,
      { name: string; entries: TimeEntry[] }
    >();
    for (const entry of filteredEntries) {
      const pid = entry.painterId || entry.userId;
      if (!entry.userName.toLowerCase().includes(q)) continue;
      const group = painterEntriesMap.get(pid);
      if (group) {
        group.entries.push(entry);
      } else {
        painterEntriesMap.set(pid, { name: entry.userName, entries: [entry] });
      }
    }

    let targetName = '';
    let targetEntries: TimeEntry[] = [];

    if (painterEntriesMap.size === 1) {
      const only = Array.from(painterEntriesMap.values())[0];
      targetName = only.name;
      targetEntries = only.entries;
    } else if (painterEntriesMap.size === 0) {
      const matchedPainters = adminPainters.filter((p) =>
        p.displayName.toLowerCase().includes(q)
      );
      if (matchedPainters.length !== 1) return null;
      targetName = matchedPainters[0].displayName;
      targetEntries = [];
    } else {
      return null;
    }

    const daySet = new Set<string>();
    let totalMs = 0;

    for (const entry of targetEntries) {
      const start = entry.clockInAt?.toMillis();
      if (!start) continue;
      const d = new Date(start);
      const dayKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(
        2,
        '0'
      )}-${String(d.getDate()).padStart(2, '0')}`;
      daySet.add(dayKey);

      const end =
        entry.status === 'completed' ? (entry.clockOutAt?.toMillis() ?? start) : now;
      totalMs += Math.max(0, end - start);
    }

    const days = daySet.size;
    const sevenHoursMs = 7 * 60 * 60 * 1000;
    const overtimeMs = Math.max(0, totalMs - days * sevenHoursMs);

    return {
      name: targetName,
      days,
      totalMs,
      overtimeMs,
    };
  }, [filteredEntries, adminPainters, search, now]);

  const handleExportCsv = () => {
    const headers = [
      'Pintor',
      'Obra',
      'Estado',
      'Fecha Ingreso',
      'Hora Ingreso',
      'Hora Salida',
      'Duración (min)',
      'Distancia a Obra (m)',
      'En Zona',
      'Latitud Ingreso',
      'Longitud Ingreso',
      'Nota',
    ];

    const rows = filteredEntries.map((entry) => {
      const inMs = entry.clockInAt?.toMillis();
      const outMs = entry.clockOutAt?.toMillis();
      const dateStr = inMs
        ? new Intl.DateTimeFormat('es-AR').format(inMs)
        : '';
      const inTime = inMs
        ? new Intl.DateTimeFormat('es-AR', {
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          }).format(inMs)
        : '';
      const outTime = outMs
        ? new Intl.DateTimeFormat('es-AR', {
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          }).format(outMs)
        : '';
      const mins = inMs && outMs ? Math.round((outMs - inMs) / 60000) : '';

      return [
        entry.userName,
        entry.obraName,
        entry.status === 'active' ? 'En obra' : 'Finalizado',
        dateStr,
        inTime,
        outTime,
        String(mins),
        entry.clockInDistanceMeters >= 0
          ? String(entry.clockInDistanceMeters)
          : '',
        entry.clockInWithinGeofence ? 'Sí' : 'No',
        String(entry.clockInLat),
        String(entry.clockInLng),
        entry.note,
      ]
        .map((cell) => `"${String(cell).replace(/"/g, '""')}"`)
        .join(',');
    });

    const csv = '\uFEFF' + [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `aguspintura-fichajes-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleForceClose = async (entry: TimeEntry) => {
    setBusyId(entry.id);
    try {
      await adminForceClockOut(entry);
    } finally {
      setBusyId(null);
    }
  };

  const handleCreatePainter = async (e: FormEvent) => {
    e.preventDefault();
    setPinError(null);
    setLastCreatedCreds(null);
    setCopiedCreds(false);
    setPinSaving(true);
    try {
      const created = await createPainterAccess({
        displayName: newName,
        pin: newPin,
        role: newRole,
        createdBy: profile.uid,
      });
      setLastCreatedCreds({
        name: created.displayName,
        pin: created.pin,
        role: created.role,
      });
      setNewName('');
      setNewPin('');
      setNewRole('painter');
    } catch (err) {
      setPinError(
        err instanceof Error ? err.message : 'No se pudo crear el acceso.'
      );
    } finally {
      setPinSaving(false);
    }
  };

  const handleCopyCreds = async () => {
    if (!lastCreatedCreds) return;
    const text = lastCreatedCreds.pin
      ? `Aguspintura Fichaje\nNombre: ${lastCreatedCreds.name}\nPIN: ${lastCreatedCreds.pin}`
      : `Aguspintura Fichaje\nEntrá en "Primer ingreso" con tu nombre: ${lastCreatedCreds.name} y elegí tu PIN.`;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCreds(true);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleResetPainterPin = async (p: AdminPainterItem) => {
    setBusyId(p.painterId);
    try {
      await resetPainterPin(p, profile.uid);
    } finally {
      setBusyId(null);
    }
  };

  const handleTogglePainterActive = async (p: AdminPainterItem) => {
    setBusyId(p.painterId);
    try {
      await togglePainterActive(p, !p.active);
    } finally {
      setBusyId(null);
    }
  };

  const handleDeletePainter = async (p: AdminPainterItem) => {
    setBusyId(p.painterId);
    try {
      await deletePainterAccess(p);
    } finally {
      setBusyId(null);
    }
  };

  const handleDownloadBackup = async () => {
    setBackupError(null);
    setBackupMessage(null);
    setBackupBusy('export');
    try {
      const backup = await exportFullBackup(
        profile.displayName || profile.email || 'Encargado'
      );
      const blob = new Blob([JSON.stringify(backup, null, 2)], {
        type: 'application/json;charset=utf-8;',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `aguspintura-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      setBackupMessage(
        `Copia descargada: ${backup.counts.obras} obras, ${backup.counts.painters} pintores y ${backup.counts.entries} fichajes.`
      );
    } catch (err) {
      setBackupError(
        err instanceof Error
          ? err.message
          : 'No se pudo descargar la copia de seguridad.'
      );
    } finally {
      setBackupBusy(null);
    }
  };

  const handleBackupFileSelected = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setBackupError(null);
    setBackupMessage(null);
    setPendingBackup(null);

    try {
      const text = await file.text();
      const parsed = parseBackupFile(text);
      setPendingBackup(parsed);
    } catch (err) {
      setBackupError(
        err instanceof Error
          ? err.message
          : 'No se pudo leer el archivo de copia de seguridad.'
      );
    }
  };

  const handleConfirmImportBackup = async () => {
    if (!pendingBackup) return;
    setBackupError(null);
    setBackupMessage(null);
    setBackupBusy('import');
    try {
      const result = await importFullBackup(pendingBackup, profile.uid);
      const obrasTotal = result.obrasCreated + result.obrasUpdated;
      const paintersTotal = result.paintersCreated + result.paintersUpdated;
      setPendingBackup(null);
      setBackupMessage(
        `Copia importada: ${obrasTotal} obra(s), ${paintersTotal} pintor(es) y ${result.entriesCreated} fichaje(s) nuevo(s)${
          result.entriesSkipped > 0
            ? ` (${result.entriesSkipped} ya existían).`
            : '.'
        }`
      );
    } catch (err) {
      setBackupError(
        err instanceof Error
          ? err.message
          : 'No se pudo importar la copia de seguridad.'
      );
    } finally {
      setBackupBusy(null);
    }
  };

  const openManualFormForPainter = (painterId?: string) => {
    setManualError(null);
    setManualSuccess(null);
    const chosenPainter =
      adminPainters.find((p) => p.painterId === painterId) || adminPainters[0];
    setManualPainterId(chosenPainter?.painterId || '');
    const activeObra = obras.find((o) => o.active) || obras[0];
    setManualObraId(activeObra?.id || 'general');
    setShowManualForm(true);
  };

  const handleSaveManualEntry = async (e: FormEvent) => {
    e.preventDefault();
    setManualError(null);
    setManualSuccess(null);
    const painter =
      adminPainters.find((p) => p.painterId === manualPainterId) ||
      adminPainters[0];
    if (!painter) {
      setManualError('Primero agregá al pintor.');
      return;
    }

    const startMs = new Date(`${manualDate}T${manualInTime}:00`).getTime();
    const endMs = new Date(`${manualDate}T${manualOutTime}:00`).getTime();
    if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
      setManualError('Revisá la fecha y los horarios ingresados.');
      return;
    }

    const obra = obras.find((o) => o.id === manualObraId) ?? null;
    setManualBusy(true);
    try {
      await adminCreateManualEntry({
        painter,
        obra,
        clockInMs: startMs,
        clockOutMs: endMs,
        note: manualNote.trim() || 'Cargado por encargado',
      });
      setManualNote('');
      setManualSuccess(
        `Día guardado para ${painter.displayName}. Ya podés verlo en la tabla y en su perfil.`
      );
    } catch (err) {
      setManualError(
        err instanceof Error ? err.message : 'No se pudo guardar el día.'
      );
    } finally {
      setManualBusy(false);
    }
  };

  const handleSeedFiveDays = async () => {
    setManualError(null);
    setManualSuccess(null);
    const painter =
      adminPainters.find((p) => p.painterId === manualPainterId) ||
      adminPainters[0];
    if (!painter) {
      setManualError('Primero agregá al pintor.');
      return;
    }

    setManualBusy(true);
    try {
      const count = await adminSeedDemoDaysForPainter({ painter, obras });
      setManualSuccess(
        `Se cargaron ${count} días de ejemplo en ${painter.displayName}. Podés revisar cómo se ve en la tabla o entrando con su usuario.`
      );
    } catch (err) {
      setManualError(
        err instanceof Error
          ? err.message
          : 'No se pudieron cargar los días de ejemplo.'
      );
    } finally {
      setManualBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* 4-Column Summary Strip */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-2xl p-5">
          <p className="text-xs font-medium text-slate-500">En obra ahora</p>
          <p className="font-mono tabular-nums text-3xl font-bold text-slate-900 mt-1">
            {metrics.activePainters}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-5">
          <p className="text-xs font-medium text-slate-500">Fichajes hoy</p>
          <p className="font-mono tabular-nums text-3xl font-bold text-slate-900 mt-1">
            {metrics.todayCount}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-5">
          <p className="text-xs font-medium text-slate-500">Horas hoy (equipo)</p>
          <p className="font-mono tabular-nums text-3xl font-bold text-slate-900 mt-1">
            {metrics.todayHoursText}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-5">
          <p className="text-xs font-medium text-slate-500">Obras activas</p>
          <p className="font-mono tabular-nums text-3xl font-bold text-slate-900 mt-1">
            {metrics.activeObrasCount}
          </p>
        </div>
      </section>

      {/* PIN Access Management for Painters & Admins */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-3xl p-6 sm:p-7">
          <div className="flex items-center gap-2.5 mb-1">
            <KeyRound className="w-5 h-5 text-[#0B4DA2]" />
            <h2 className="text-lg font-extrabold text-slate-900 tracking-tight">
              Agregar pintor
            </h2>
          </div>
          <p className="text-sm text-slate-600 mb-5">
            Cada pintor puede crear su propio PIN en su primer ingreso, o podés pre-cargarlo acá.
          </p>

          {pinError && (
            <div
              role="alert"
              className="mb-4 flex items-start gap-2 p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 text-sm"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{pinError}</span>
            </div>
          )}

          {lastCreatedCreds && (
            <div
              role="status"
              className="mb-4 p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-950 text-sm space-y-2"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold inline-flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                  {lastCreatedCreds.pin ? 'Acceso creado' : 'Pintor pre-cargado'}
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopyCreds()}
                  className="text-xs font-semibold text-[#0B4DA2] hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  {copiedCreds ? 'Copiado' : 'Copiar para WhatsApp'}
                </button>
              </div>
              <p className="text-xs text-slate-700">
                Nombre: <strong>{lastCreatedCreds.name}</strong> ·{' '}
                {lastCreatedCreds.pin ? (
                  <>
                    PIN: <strong className="font-mono">{lastCreatedCreds.pin}</strong>
                  </>
                ) : (
                  <span>Elegirá su propio PIN en su primer ingreso.</span>
                )}
              </p>
            </div>
          )}

          <form onSubmit={handleCreatePainter} className="space-y-3.5">
            <div>
              <label
                htmlFor="new-painter-name"
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                Nombre y apellido
              </label>
              <input
                id="new-painter-name"
                type="text"
                required
                maxLength={BLUEPRINT_LIMITS.MAX_DISPLAY_NAME}
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Ej: Carlos Gómez"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#0B4DA2] min-h-[44px]"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="new-painter-pin"
                  className="block text-xs font-semibold text-slate-700 mb-1"
                >
                  PIN (opcional)
                </label>
                <input
                  id="new-painter-pin"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]{4,6}"
                  maxLength={6}
                  value={newPin}
                  onChange={(e) =>
                    setNewPin(e.target.value.replace(/\D/g, '').slice(0, 6))
                  }
                  placeholder="Lo elige al entrar"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-mono text-sm min-h-[44px]"
                />
              </div>
              <div>
                <label
                  htmlFor="new-painter-role"
                  className="block text-xs font-semibold text-slate-700 mb-1"
                >
                  Tipo de acceso
                </label>
                <select
                  id="new-painter-role"
                  value={newRole}
                  onChange={(e) => setNewRole(e.target.value as UserRole)}
                  className="w-full px-3 py-2.5 rounded-xl border border-slate-200 bg-white text-sm min-h-[44px]"
                >
                  <option value="painter">Pintor</option>
                  <option value="admin">Encargado</option>
                </select>
              </div>
            </div>

            <button
              type="submit"
              disabled={pinSaving}
              className="w-full min-h-[46px] px-5 py-2.5 rounded-xl bg-[#0B4DA2] hover:bg-[#093D82] text-white font-semibold text-sm inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
            >
              <Plus className="w-4 h-4" />
              {pinSaving
                ? 'Guardando...'
                : newPin.trim()
                ? 'Crear acceso con PIN'
                : 'Pre-cargar pintor (sin PIN)'}
            </button>
          </form>
        </div>

        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-3xl p-6 sm:p-7">
          <h2 className="text-lg font-extrabold text-slate-900 tracking-tight">
            Pintores y PINs ({adminPainters.length})
          </h2>
          <p className="text-xs text-slate-500 mt-0.5 mb-4">
            Cada pintor crea su PIN en su primer ingreso. Acá podés ver el PIN de cada uno o reiniciarlo si lo olvidó.
          </p>

          {adminPainters.length === 0 ? (
            <p className="text-sm text-slate-500 py-8 text-center">
              Todavía no hay pintores registrados. Cuando entren por primera vez con &quot;Primer ingreso&quot;, aparecerán acá con su PIN.
            </p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {adminPainters.map((p) => (
                <li
                  key={p.painterId}
                  className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-slate-900 truncate">
                      {p.displayName}
                      {!p.active && (
                        <span className="ml-2 text-xs font-medium text-red-700">
                          · Desactivado
                        </span>
                      )}
                    </p>
                    <p className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span>{p.role === 'admin' ? 'Encargado' : 'Pintor'}</span>
                      <span aria-hidden="true">·</span>
                      {p.pin ? (
                        <span className="text-slate-700">
                          PIN:{' '}
                          <strong className="font-mono font-bold text-slate-900">
                            {p.pin}
                          </strong>
                        </span>
                      ) : !p.hasPin ? (
                        <span className="text-[#0B4DA2] font-medium">
                          Sin PIN aún (lo elige al entrar)
                        </span>
                      ) : (
                        <span className="text-amber-700">
                          PIN anterior (visible al próximo ingreso o reinicialo)
                        </span>
                      )}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => openManualFormForPainter(p.painterId)}
                      className="min-h-[40px] px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold text-[#0B4DA2] hover:bg-blue-50 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <CalendarPlus className="w-3.5 h-3.5" />
                      Cargar días
                    </button>
                    {p.hasPin && (
                      <button
                        type="button"
                        disabled={busyId === p.painterId}
                        onClick={() => void handleResetPainterPin(p)}
                        title="Borrar PIN actual para que elija uno nuevo en su próximo ingreso"
                        className="min-h-[40px] px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <RotateCcw className="w-3.5 h-3.5 text-slate-600" />
                        Reiniciar PIN
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busyId === p.painterId}
                      onClick={() => void handleTogglePainterActive(p)}
                      className="min-h-[40px] px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      {p.active ? (
                        <>
                          <UserX className="w-3.5 h-3.5 text-amber-700" />
                          Pausar
                        </>
                      ) : (
                        <>
                          <UserCheck className="w-3.5 h-3.5 text-emerald-700" />
                          Activar
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={busyId === p.painterId}
                      onClick={() => void handleDeletePainter(p)}
                      aria-label={`Eliminar acceso de ${p.displayName}`}
                      className="min-h-[40px] min-w-[40px] px-3 py-1.5 rounded-xl border border-slate-200 text-red-700 hover:bg-red-50 text-xs font-semibold inline-flex items-center justify-center cursor-pointer disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {/* Attendance Table Section */}
      <section className="bg-white border border-slate-200 rounded-3xl p-6 sm:p-8">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-6 border-b border-slate-100">
          <div>
            <h1 className="text-2xl font-extrabold text-slate-900 tracking-tight">
              Control de asistencia
            </h1>
            <p className="text-sm text-slate-600 mt-0.5">
              Vista exclusiva de encargados: los pintores solo ven sus propias horas.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {adminPainters.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  if (showManualForm) {
                    setShowManualForm(false);
                  } else {
                    openManualFormForPainter(manualPainterId || undefined);
                  }
                }}
                className="min-h-[44px] px-4 py-2.5 rounded-xl bg-[#0B4DA2] hover:bg-[#093D82] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
              >
                <CalendarPlus className="w-4 h-4" />
                {showManualForm ? 'Cerrar carga' : 'Cargar días'}
              </button>
            )}

            <button
              type="button"
              onClick={handleExportCsv}
              disabled={filteredEntries.length === 0}
              className="min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <Download className="w-4 h-4" />
              Exportar CSV
            </button>
          </div>
        </div>

        {showManualForm && adminPainters.length > 0 && (
          <form
            onSubmit={handleSaveManualEntry}
            className="mt-5 p-5 rounded-2xl border border-slate-200 bg-slate-50 space-y-4"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Cargar día trabajado
                </h2>
                <p className="text-xs text-slate-600">
                  Agregá una jornada manual o cargá 5 días de prueba para ver cómo queda en el perfil del pintor.
                </p>
              </div>
              <button
                type="button"
                disabled={manualBusy}
                onClick={() => void handleSeedFiveDays()}
                className="min-h-[40px] px-3.5 py-2 rounded-xl border border-blue-200 bg-white hover:bg-blue-50 text-[#0B4DA2] text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
              >
                {manualBusy ? 'Cargando...' : 'Cargar 5 días de ejemplo'}
              </button>
            </div>

            {manualError && (
              <div
                role="alert"
                className="flex items-start gap-2 p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{manualError}</span>
              </div>
            )}

            {manualSuccess && (
              <div
                role="status"
                className="flex items-start gap-2 p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-950 text-xs"
              >
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700" />
                <span>{manualSuccess}</span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Pintor
                </label>
                <select
                  value={manualPainterId}
                  onChange={(e) => setManualPainterId(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm min-h-[42px]"
                >
                  {adminPainters.map((p) => (
                    <option key={p.painterId} value={p.painterId}>
                      {p.displayName}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Obra
                </label>
                <select
                  value={manualObraId}
                  onChange={(e) => setManualObraId(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm min-h-[42px]"
                >
                  {obras.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
                  {obras.length === 0 && (
                    <option value="general">Ubicación libre</option>
                  )}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Fecha
                </label>
                <input
                  type="date"
                  required
                  value={manualDate}
                  onChange={(e) => setManualDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm font-mono min-h-[42px]"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Ingreso
                </label>
                <input
                  type="time"
                  required
                  value={manualInTime}
                  onChange={(e) => setManualInTime(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm font-mono min-h-[42px]"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Salida
                </label>
                <input
                  type="time"
                  required
                  value={manualOutTime}
                  onChange={(e) => setManualOutTime(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm font-mono min-h-[42px]"
                />
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
              <input
                type="text"
                maxLength={240}
                value={manualNote}
                onChange={(e) => setManualNote(e.target.value)}
                placeholder="Nota opcional (ej: Pintura frente)"
                className="flex-1 px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-sm min-h-[42px]"
              />
              <button
                type="submit"
                disabled={manualBusy}
                className="min-h-[42px] px-5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold whitespace-nowrap cursor-pointer disabled:opacity-60"
              >
                {manualBusy ? 'Guardando...' : 'Guardar día'}
              </button>
            </div>
          </form>
        )}

        {/* Filters */}
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar pintor u obra..."
              className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#0B4DA2] min-h-[44px]"
            />
          </div>

          <div className="inline-flex flex-wrap items-center p-1 bg-slate-100 rounded-xl">
            {(
              [
                { id: 'today', label: 'Hoy' },
                { id: 'week', label: '7 días' },
                { id: 'month', label: '30 días' },
                { id: 'custom', label: 'Fechas' },
                { id: 'all', label: 'Todo' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setDateScope(opt.id)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap min-h-[36px] cursor-pointer ${
                  dateScope === opt.id
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="inline-flex items-center p-1 bg-slate-100 rounded-xl">
            {(
              [
                { id: 'all', label: 'Todos' },
                { id: 'active', label: 'En obra' },
                { id: 'completed', label: 'Finalizados' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setStatusFilter(opt.id)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap min-h-[36px] cursor-pointer ${
                  statusFilter === opt.id
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {obras.length > 0 && (
            <select
              aria-label="Filtrar por obra"
              value={obraFilter}
              onChange={(e) => setObraFilter(e.target.value)}
              className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-sm text-slate-800 min-h-[44px]"
            >
              <option value="all">Todas las obras</option>
              {obras.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
              <option value="general">Ubicación libre</option>
            </select>
          )}
        </div>

        {dateScope === 'custom' && (
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
              <span>Desde</span>
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-mono min-h-[40px]"
              />
            </label>
            <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
              <span>Hasta</span>
              <input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-mono min-h-[40px]"
              />
            </label>
          </div>
        )}

        {painterSummary && (
          <div className="mt-4 px-4 py-3 rounded-2xl bg-slate-900 text-white flex flex-wrap items-center justify-between gap-x-6 gap-y-1.5 text-sm">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
              <span className="font-bold">{painterSummary.name}</span>
              <span className="font-mono tabular-nums text-slate-200">
                {painterSummary.days}{' '}
                {painterSummary.days === 1 ? 'día' : 'días'}
              </span>
              <span className="font-mono tabular-nums text-slate-200">
                Total: {formatShortDurationMs(painterSummary.totalMs)}
              </span>
            </div>
            <span className="font-mono tabular-nums font-bold text-amber-300">
              Horas extras (+7 h/día):{' '}
              {formatShortDurationMs(painterSummary.overtimeMs)}
            </span>
          </div>
        )}

        {filteredEntries.length === 0 ? (
          <div className="py-12 text-center">
            <Clock className="w-10 h-10 text-slate-300 mx-auto mb-3" />
            <p className="text-base font-semibold text-slate-900">
              No hay fichajes para los filtros seleccionados
            </p>
            <p className="text-sm text-slate-500 mt-1">
              Cuando los pintores marquen ingreso en obra, aparecerán acá en vivo.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto mt-5">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs font-semibold text-slate-500">
                  <th className="py-3 pr-4">Pintor</th>
                  <th className="py-3 pr-4">Obra</th>
                  <th className="py-3 pr-4">Horario</th>
                  <th className="py-3 pr-4">GPS</th>
                  <th className="py-3 pr-4 text-right">Horas</th>
                  <th className="py-3 text-right">Acción</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredEntries.map((entry) => {
                  const inMs = entry.clockInAt?.toMillis();
                  const outMs = entry.clockOutAt?.toMillis();
                  const dateStr = inMs
                    ? new Intl.DateTimeFormat('es-AR', {
                        day: '2-digit',
                        month: '2-digit',
                      }).format(inMs)
                    : '';
                  const inTime = inMs
                    ? new Intl.DateTimeFormat('es-AR', {
                        hour: '2-digit',
                        minute: '2-digit',
                        hour12: false,
                      }).format(inMs)
                    : '--:--';
                  const outTime = outMs
                    ? new Intl.DateTimeFormat('es-AR', {
                        hour: '2-digit',
                        minute: '2-digit',
                        hour12: false,
                      }).format(outMs)
                    : 'En curso';

                  return (
                    <tr key={entry.id} className="hover:bg-slate-50/80">
                      <td className="py-3.5 pr-4 whitespace-nowrap font-semibold text-slate-900">
                        {entry.userName}
                      </td>
                      <td className="py-3.5 pr-4">
                        <p className="font-medium text-slate-800">{entry.obraName}</p>
                        {entry.note && (
                          <p className="text-xs text-slate-500 truncate max-w-[220px]">
                            {entry.note}
                          </p>
                        )}
                      </td>
                      <td className="py-3.5 pr-4 whitespace-nowrap text-xs text-slate-700">
                        <span className="font-mono tabular-nums font-medium text-slate-900">
                          {inTime} – {outTime}
                        </span>
                        <span className="text-slate-400 ml-2">{dateStr}</span>
                      </td>
                      <td className="py-3.5 pr-4 whitespace-nowrap text-xs">
                        <div className="flex items-center gap-2">
                          {entry.clockInWithinGeofence ? (
                            <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              En zona ({formatDistance(entry.clockInDistanceMeters)})
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-amber-700 font-medium">
                              <MapPin className="w-3.5 h-3.5" />
                              {entry.clockInDistanceMeters >= 0
                                ? `A ${formatDistance(entry.clockInDistanceMeters)}`
                                : 'GPS libre'}
                            </span>
                          )}
                          <a
                            href={`https://maps.google.com/?q=${entry.clockInLat},${entry.clockInLng}`}
                            target="_blank"
                            rel="noreferrer"
                            className="text-[#0B4DA2] hover:underline inline-flex items-center gap-0.5"
                          >
                            Mapa
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        </div>
                      </td>
                      <td className="py-3.5 pr-4 text-right whitespace-nowrap font-mono tabular-nums font-semibold text-slate-900">
                        {entry.status === 'active' && inMs
                          ? formatShortDurationMs(now - inMs)
                          : inMs && outMs
                          ? formatShortDurationMs(outMs - inMs)
                          : '—'}
                      </td>
                      <td className="py-3.5 text-right whitespace-nowrap">
                        {entry.status === 'active' ? (
                          <button
                            type="button"
                            disabled={busyId === entry.id}
                            onClick={() => void handleForceClose(entry)}
                            className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-100 min-h-[36px] cursor-pointer disabled:opacity-50"
                          >
                            Cerrar turno
                          </button>
                        ) : (
                          <span className="text-xs text-slate-400">Cerrado</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Full Backup Export / Import Section */}
      <section className="bg-white border border-slate-200 rounded-3xl p-6 sm:p-8">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-extrabold text-slate-900 tracking-tight">
              Copia de seguridad
            </h2>
            <p className="text-sm text-slate-600 mt-0.5">
              Guardá un archivo con todas las obras, pintores con PIN y fichajes, o restaurá una copia anterior.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <button
              type="button"
              disabled={backupBusy !== null}
              onClick={() => void handleDownloadBackup()}
              className="min-h-[44px] px-4 py-2.5 rounded-xl bg-[#0B4DA2] hover:bg-[#093D82] text-white text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap cursor-pointer disabled:opacity-60"
            >
              <Download className="w-4 h-4" />
              {backupBusy === 'export' ? 'Preparando...' : 'Descargar copia'}
            </button>

            <input
              ref={backupInputRef}
              type="file"
              accept=".json,application/json"
              onChange={(e) => void handleBackupFileSelected(e)}
              className="sr-only"
            />
            <button
              type="button"
              disabled={backupBusy !== null}
              onClick={() => backupInputRef.current?.click()}
              className="min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap cursor-pointer disabled:opacity-60"
            >
              <Upload className="w-4 h-4" />
              Importar copia
            </button>
          </div>
        </div>

        {backupError && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2.5 p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-800 text-sm"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{backupError}</span>
          </div>
        )}

        {backupMessage && (
          <div
            role="status"
            className="mt-4 flex items-start gap-2.5 p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-950 text-sm"
          >
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700" />
            <span>{backupMessage}</span>
          </div>
        )}

        {pendingBackup && (
          <div className="mt-4 p-4 rounded-2xl border border-blue-200 bg-blue-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="text-sm text-slate-800">
              <p className="font-bold text-slate-900">
                Archivo listo para restaurar
              </p>
              <p className="text-xs text-slate-600 mt-0.5">
                Contiene {pendingBackup.counts.obras} obra(s),{' '}
                {pendingBackup.counts.painters} pintor(es) y{' '}
                {pendingBackup.counts.entries} fichaje(s). Los fichajes ya existentes no se pisan.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={backupBusy !== null}
                onClick={() => void handleConfirmImportBackup()}
                className="min-h-[42px] px-4 py-2 rounded-xl bg-[#0B4DA2] hover:bg-[#093D82] text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {backupBusy === 'import' ? 'Importando...' : 'Confirmar importación'}
              </button>
              <button
                type="button"
                disabled={backupBusy !== null}
                onClick={() => setPendingBackup(null)}
                className="min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
              >
                Cancelar
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
