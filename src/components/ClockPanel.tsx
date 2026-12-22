import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  CloudOff,
  LogIn,
  LogOut,
  MapPin,
  RefreshCw,
} from 'lucide-react';
import {
  calculateDistanceMeters,
  formatDistance,
  formatDurationMs,
  formatShortDurationMs,
  getCurrentPosition,
  getFreshHighAccuracyPosition,
  getLastCachedPosition,
  rankObrasByDistance,
} from '../lib/geo';
import { clockIn, clockOut } from '../lib/firestoreService';
import type { MergedTimeEntry } from '../lib/offlineQueue';
import type { User } from 'firebase/auth';
import type { GeoPosition, Obra, UserProfile } from '../types/app';
import { addNativeBgEventListener } from '../lib/nativeBackground';
import { BackgroundTrackingCard } from './BackgroundTrackingCard';

const AUTO_EXIT_CHECK_INTERVAL_MS = 30_000;
const AUTO_EXIT_CONFIRM_DELAY_MS = 15_000;
const AUTO_EXIT_CLOCK_IN_GRACE_MS = 30_000;
const AUTO_EXIT_BUFFER_MIN_METERS = 40;
const AUTO_EXIT_BUFFER_RATIO = 0.25;
const AUTO_EXIT_MAX_ACCURACY_MIN_METERS = 150;

interface ClockPanelProps {
  firebaseUser: User | null;
  profile: UserProfile;
  obras: Obra[];
  myEntries: MergedTimeEntry[];
  isOnline: boolean;
  onQueueChanged: () => void;
  onGoToHistory: () => void;
}

export function ClockPanel({
  firebaseUser,
  profile,
  obras,
  myEntries,
  isOnline,
  onQueueChanged,
  onGoToHistory,
}: ClockPanelProps) {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [geo, setGeo] = useState<GeoPosition | null>(null);
  const [geoLoading, setGeoLoading] = useState<boolean>(true);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [manualObraId, setManualObraId] = useState<string | null>(null);
  const [showObraPicker, setShowObraPicker] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [feedbackBanner, setFeedbackBanner] = useState<string | null>(null);
  const [autoExitPending, setAutoExitPending] = useState<{
    obraName: string;
    distanceMeters: number;
  } | null>(null);

  const isMountedRef = useRef(true);
  const submittingRef = useRef(false);
  const autoCheckRunningRef = useRef(false);
  const outsideHitsRef = useRef(0);
  const lastAutoClosedIdRef = useRef<string | null>(null);
  const confirmTimerRef = useRef<number | null>(null);

  const activeEntry = useMemo(
    () => myEntries.find((entry) => entry.status === 'active') ?? null,
    [myEntries]
  );
  const activeEntryId = activeEntry?.id ?? null;
  const activeEntryObraId = activeEntry?.obraId ?? null;
  const activeEntryStartMs = activeEntry?.clockInAt?.toMillis() ?? 0;
  const activeEntryNote = activeEntry?.note ?? '';

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    submittingRef.current = submitting;
  }, [submitting]);

  useEffect(() => {
    let remove: (() => void) | null = null;
    void addNativeBgEventListener((event) => {
      if (isMountedRef.current && event.message) {
        setFeedbackBanner(event.message);
      }
    }).then((fn) => {
      remove = fn;
    });
    return () => {
      if (remove) remove();
    };
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  const refreshGps = useCallback(
    async (forceFresh = false): Promise<GeoPosition | null> => {
      setGeoLoading(true);
      setGeoError(null);
      try {
        const pos = await getCurrentPosition(forceFresh);
        setGeo(pos);
        return pos;
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : 'No pudimos obtener tu ubicación automática.';
        const isDenied = msg.toLowerCase().includes('denegado');
        const cached = getLastCachedPosition();
        if (
          !forceFresh &&
          !isDenied &&
          cached &&
          Date.now() - cached.capturedAt < 10 * 60 * 1000
        ) {
          setGeo(cached);
          return cached;
        }
        setGeoError(msg);
        return null;
      } finally {
        setGeoLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    void refreshGps();
  }, [refreshGps]);

  const rankedObras = useMemo(() => rankObrasByDistance(obras, geo), [obras, geo]);

  const matchingObras = useMemo(
    () => rankedObras.filter((o) => o.withinGeofence),
    [rankedObras]
  );

  const nearestObra = rankedObras[0] ?? null;

  const selectedObra = useMemo(() => {
    if (matchingObras.length === 0) return null;
    if (manualObraId) {
      const manual = matchingObras.find((o) => o.id === manualObraId);
      if (manual) return manual;
    }
    return matchingObras[0];
  }, [matchingObras, manualObraId]);

  const selectedObraId = selectedObra ? selectedObra.id : '';
  const canClockIn = Boolean(
    geo && !(geoLoading && !geo) && selectedObra && selectedObra.withinGeofence
  );

  const handleClockIn = async () => {
    setActionError(null);
    setFeedbackBanner(null);
    setSubmitting(true);
    try {
      let currentGeo = geo;
      if (!currentGeo || Date.now() - currentGeo.capturedAt > 60000) {
        const fresh = await refreshGps();
        if (fresh) currentGeo = fresh;
      }
      if (!currentGeo) {
        setActionError('Activá el GPS del teléfono para poder marcar el ingreso.');
        return;
      }

      const freshRanked = rankObrasByDistance(obras, currentGeo);
      const freshMatching = freshRanked.filter((o) => o.withinGeofence);
      const chosen =
        manualObraId
          ? freshMatching.find((o) => o.id === manualObraId) ??
            freshMatching[0] ??
            null
          : freshMatching[0] ?? null;

      if (!chosen) {
        const closest = freshRanked[0];
        setActionError(
          closest
            ? `No estás en ninguna obra. Estás a ${formatDistance(closest.distanceMeters)} de ${closest.name}.`
            : 'No hay obras activas disponibles para fichar.'
        );
        return;
      }

      const dist = calculateDistanceMeters(
        currentGeo.lat,
        currentGeo.lng,
        chosen.lat,
        chosen.lng
      );

      if (dist > chosen.radiusMeters) {
        setActionError(
          `Estás a ${formatDistance(dist)} de ${chosen.name} (fuera del radio permitido).`
        );
        return;
      }

      const result = await clockIn({
        uid: profile.uid,
        painterId: profile.painterId,
        userName: profile.displayName,
        obraId: chosen.id,
        obraName: chosen.name,
        geo: currentGeo,
        distanceMeters: dist,
        withinGeofence: true,
        note: '',
      });
      onQueueChanged();
      setShowObraPicker(false);

      setFeedbackBanner(
        result.queuedOffline
          ? `Ingreso guardado en el teléfono (${chosen.name}). Se envía solo cuando vuelva la señal.`
          : `Listo, ya marcaste ingreso en ${chosen.name}.`
      );
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : 'No pudimos guardar el ingreso. Probá otra vez.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleClockOut = async () => {
    if (!activeEntry) return;
    if (confirmTimerRef.current !== null) {
      window.clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = null;
    }
    outsideHitsRef.current = 0;
    setAutoExitPending(null);
    setActionError(null);
    setFeedbackBanner(null);
    setSubmitting(true);
    try {
      let currentGeo = geo;
      try {
        currentGeo = await getCurrentPosition();
        setGeo(currentGeo);
      } catch {
        if (!currentGeo) currentGeo = getLastCachedPosition();
      }
      if (!currentGeo) {
        setActionError('Activá el GPS del teléfono para marcar la salida.');
        return;
      }

      const obraRef = obras.find((o) => o.id === activeEntry.obraId) ?? null;
      const dist = obraRef
        ? calculateDistanceMeters(
            currentGeo.lat,
            currentGeo.lng,
            obraRef.lat,
            obraRef.lng
          )
        : -1;

      const result = await clockOut({
        painterId: profile.painterId,
        entryId: activeEntry.id,
        geo: currentGeo,
        distanceMeters: dist,
        note: activeEntry.note || '',
      });
      onQueueChanged();

      setFeedbackBanner(
        result.queuedOffline
          ? 'Salida guardada en el teléfono. Se envía sola cuando vuelva la señal.'
          : 'Salida registrada. ¡Buen descanso!'
      );
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : 'No pudimos guardar la salida. Probá otra vez.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  // Automatic clock-out when the painter leaves the active obra (while the app is open)
  useEffect(() => {
    if (!activeEntryId || !activeEntryObraId) {
      if (confirmTimerRef.current !== null) {
        window.clearTimeout(confirmTimerRef.current);
        confirmTimerRef.current = null;
      }
      outsideHitsRef.current = 0;
      setAutoExitPending(null);
      return;
    }

    const obraRef = obras.find((o) => o.id === activeEntryObraId) ?? null;
    if (!obraRef) return;

    let cancelled = false;
    let didStartSubmit = false;
    const entryId = activeEntryId;
    const startMs = activeEntryStartMs;
    const existingNote = activeEntryNote;

    const exitBuffer = Math.max(
      AUTO_EXIT_BUFFER_MIN_METERS,
      Math.round(obraRef.radiusMeters * AUTO_EXIT_BUFFER_RATIO)
    );
    const exitThreshold = obraRef.radiusMeters + exitBuffer;
    const maxAllowedAccuracy = Math.max(
      AUTO_EXIT_MAX_ACCURACY_MIN_METERS,
      obraRef.radiusMeters
    );

    const clearConfirmTimer = () => {
      if (confirmTimerRef.current !== null) {
        window.clearTimeout(confirmTimerRef.current);
        confirmTimerRef.current = null;
      }
    };

    const runCheck = async () => {
      if (
        cancelled ||
        submittingRef.current ||
        autoCheckRunningRef.current ||
        lastAutoClosedIdRef.current === entryId
      ) {
        return;
      }
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        return;
      }
      if (startMs > 0 && Date.now() - startMs < AUTO_EXIT_CLOCK_IN_GRACE_MS) {
        return;
      }

      autoCheckRunningRef.current = true;
      didStartSubmit = false;
      try {
        const pos = await getFreshHighAccuracyPosition();
        if (
          cancelled ||
          !pos ||
          submittingRef.current ||
          lastAutoClosedIdRef.current === entryId
        ) {
          return;
        }
        setGeo(pos);

        // Ignore coarse/network readings so poor GPS never triggers a false exit
        if (pos.accuracy > maxAllowedAccuracy) {
          return;
        }

        const dist = calculateDistanceMeters(
          pos.lat,
          pos.lng,
          obraRef.lat,
          obraRef.lng
        );

        if (dist <= exitThreshold) {
          outsideHitsRef.current = 0;
          clearConfirmTimer();
          setAutoExitPending(null);
          return;
        }

        outsideHitsRef.current += 1;

        if (outsideHitsRef.current < 2) {
          setAutoExitPending({
            obraName: obraRef.name,
            distanceMeters: dist,
          });
          clearConfirmTimer();
          confirmTimerRef.current = window.setTimeout(() => {
            confirmTimerRef.current = null;
            void runCheck();
          }, AUTO_EXIT_CONFIRM_DELAY_MS);
          return;
        }

        // Confirmed outside on 2 consecutive fresh readings -> clock out automatically
        clearConfirmTimer();
        lastAutoClosedIdRef.current = entryId;
        didStartSubmit = true;
        setSubmitting(true);
        setActionError(null);
        setAutoExitPending(null);

        const autoNote = existingNote
          ? `${existingNote} · Salida automática (fuera de obra)`
          : 'Salida automática (fuera de obra)';

        const result = await clockOut({
          painterId: profile.painterId,
          entryId,
          geo: pos,
          distanceMeters: dist,
          note: autoNote,
        });
        onQueueChanged();
        outsideHitsRef.current = 0;

        if (isMountedRef.current) {
          setFeedbackBanner(
            result.queuedOffline
              ? `Salida automática guardada en el teléfono: ya no estabas en ${obraRef.name}. Se envía sola cuando vuelva la señal.`
              : `Salida automática registrada: ya no estabas en ${obraRef.name}.`
          );
        }
      } catch (err) {
        lastAutoClosedIdRef.current = null;
        if (isMountedRef.current) {
          setActionError(
            err instanceof Error
              ? err.message
              : 'No se pudo marcar la salida automática.'
          );
        }
      } finally {
        autoCheckRunningRef.current = false;
        if (didStartSubmit && isMountedRef.current) {
          setSubmitting(false);
        }
      }
    };

    const initialTimer = window.setTimeout(() => {
      void runCheck();
    }, 3000);

    const intervalId = window.setInterval(() => {
      void runCheck();
    }, AUTO_EXIT_CHECK_INTERVAL_MS);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void runCheck();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      cancelled = true;
      window.clearTimeout(initialTimer);
      window.clearInterval(intervalId);
      clearConfirmTimer();
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [
    activeEntryId,
    activeEntryObraId,
    activeEntryStartMs,
    activeEntryNote,
    obras,
    profile.painterId,
    onQueueChanged,
  ]);

  const formattedTime = new Intl.DateTimeFormat('es-AR', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(nowMs);

  const formattedDate = new Intl.DateTimeFormat('es-AR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(nowMs);

  const activeStartMs = activeEntry?.clockInAt?.toMillis() ?? nowMs;
  const elapsedMs = Math.max(0, nowMs - activeStartMs);

  const recentEntries = useMemo(() => myEntries.slice(0, 3), [myEntries]);

  const weeklyMinutesMs = useMemo(() => {
    const startOfWeek = new Date(nowMs);
    const day = startOfWeek.getDay();
    const diff = day === 0 ? 6 : day - 1;
    startOfWeek.setDate(startOfWeek.getDate() - diff);
    startOfWeek.setHours(0, 0, 0, 0);
    const cutoff = startOfWeek.getTime();

    return myEntries.reduce((acc, entry) => {
      const start = entry.clockInAt?.toMillis();
      if (!start || start < cutoff) return acc;
      const end =
        entry.status === 'completed'
          ? (entry.clockOutAt?.toMillis() ?? start)
          : nowMs;
      return acc + Math.max(0, end - start);
    }, 0);
  }, [myEntries, nowMs]);

  if (!profile.active) {
    return (
      <div className="max-w-xl mx-auto bg-white border border-slate-200 rounded-2xl p-8 text-center">
        <AlertCircle className="w-10 h-10 text-amber-600 mx-auto mb-3" />
        <h2 className="text-xl font-bold text-slate-900 mb-2">
          Acceso pausado
        </h2>
        <p className="text-sm text-slate-600">
          Consultá con el encargado para volver a habilitar tu usuario.
        </p>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Main 1-Button Clock Card */}
      <section className="lg:col-span-7 bg-white border border-slate-200 rounded-3xl p-6 sm:p-8">
        <div className="flex items-baseline justify-between gap-4 pb-5 border-b border-slate-100">
          <div>
            <p className="text-sm font-medium text-slate-500 capitalize">
              {formattedDate}
            </p>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight mt-0.5">
              Hola, {profile.displayName.split(' ')[0]}
            </h1>
          </div>
          <p className="font-mono tabular-nums text-3xl sm:text-4xl font-semibold text-slate-900 tracking-tight">
            {formattedTime}
          </p>
        </div>

        {feedbackBanner && (
          <div
            role="status"
            className="mt-5 flex items-center gap-2.5 px-4 py-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-950 text-sm font-semibold"
          >
            <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0" />
            <span>{feedbackBanner}</span>
          </div>
        )}

        {actionError && (
          <div
            role="alert"
            className="mt-5 flex items-start gap-2.5 px-4 py-3.5 rounded-2xl bg-red-50 border border-red-200 text-red-800 text-sm font-medium"
          >
            <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
            <span>{actionError}</span>
          </div>
        )}

        {activeEntry ? (
          /* ALREADY CLOCKED IN -> SINGLE RED BUTTON TO CLOCK OUT */
          <div className="mt-6 space-y-5">
            <div className="rounded-2xl bg-slate-900 text-white p-6">
              <div className="flex items-center justify-between gap-3 mb-3">
                <span className="inline-flex items-center gap-2 text-sm font-semibold text-emerald-300">
                  <Clock className="w-4 h-4" />
                  En obra
                  {activeEntry.pendingSync && (
                    <span className="text-xs font-normal text-amber-300 inline-flex items-center gap-1 ml-1">
                      · <CloudOff className="w-3.5 h-3.5" /> Guardado sin datos
                    </span>
                  )}
                </span>
                <span className="text-xs font-mono tabular-nums text-slate-300">
                  Entraste{' '}
                  {activeEntry.clockInAt
                    ? new Intl.DateTimeFormat('es-AR', {
                        hour: '2-digit',
                        minute: '2-digit',
                        hour12: false,
                      }).format(activeEntry.clockInAt.toMillis())
                    : '--:--'}
                </span>
              </div>

              <p className="font-mono tabular-nums text-5xl font-bold tracking-tight text-white">
                {formatDurationMs(elapsedMs)}
              </p>

              <p className="mt-4 pt-4 border-t border-slate-800 text-sm font-medium text-slate-200 flex items-center gap-2">
                <MapPin className="w-4 h-4 text-emerald-400 shrink-0" />
                {activeEntry.obraName}
              </p>
              <p className="mt-1.5 text-xs text-slate-400">
                Se marca la salida automática si salís de la obra con la app abierta.
              </p>
            </div>

            {autoExitPending && (
              <div
                role="status"
                className="flex items-start gap-2.5 px-4 py-3 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 text-xs sm:text-sm font-medium"
              >
                <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <span>
                  Parece que saliste de {autoExitPending.obraName} (a{' '}
                  {formatDistance(autoExitPending.distanceMeters)}). Confirmando
                  ubicación para marcar la salida automática...
                </span>
              </div>
            )}

            <button
              type="button"
              onClick={handleClockOut}
              disabled={submitting}
              className="w-full min-h-[96px] px-6 py-5 rounded-2xl bg-[#DC2626] hover:bg-[#B91C1C] active:scale-[0.99] text-white transition-all flex items-center justify-center gap-4 cursor-pointer disabled:opacity-60"
            >
              <LogOut className="w-8 h-8 shrink-0" />
              <span className="text-2xl font-extrabold tracking-tight">
                {submitting ? 'Guardando...' : 'MARCAR SALIDA'}
              </span>
            </button>
          </div>
        ) : (
          /* READY TO CLOCK IN -> AUTOMATIC LOCATION + 1 BIG GREEN BUTTON */
          <div className="mt-6 space-y-5">
            <div
              className={`rounded-2xl border px-4 py-4 ${
                geo && !geoLoading && !selectedObra
                  ? 'bg-amber-50 border-amber-200'
                  : 'bg-slate-50 border-slate-200'
              }`}
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <MapPin
                    className={`w-5 h-5 shrink-0 ${
                      geo && !geoLoading && !selectedObra
                        ? 'text-amber-700'
                        : 'text-[#0B4DA2]'
                    }`}
                  />
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-slate-900 truncate">
                      {geoLoading && !geo
                        ? 'Buscando tu ubicación...'
                        : geoError && !geo
                        ? 'Activá el GPS para fichar'
                        : selectedObra
                        ? selectedObra.name
                        : rankedObras.length === 0
                        ? 'No hay obras activas'
                        : 'No estás en ninguna obra'}
                    </p>
                    {!geoLoading && !geoError && geo && (
                      <p
                        className={`text-xs mt-0.5 truncate ${
                          selectedObra ? 'text-slate-500' : 'text-amber-800'
                        }`}
                      >
                        {selectedObra
                          ? `${
                              selectedObra.address
                                ? `${selectedObra.address} · `
                                : ''
                            }A ${formatDistance(selectedObra.distanceMeters)}${
                              isOnline ? '' : ' · Sin datos'
                            }`
                          : nearestObra
                          ? `Estás a ${formatDistance(nearestObra.distanceMeters)} de ${nearestObra.name}.`
                          : 'Pedile al encargado que cargue la obra.'}
                      </p>
                    )}
                    {!geoLoading && geo && geo.accuracy > 500 && (
                      <p className="text-[11px] text-amber-700 mt-0.5">
                        Señal aproximada (±{formatDistance(geo.accuracy)}). Usalo desde el celular con GPS activo para mayor precisión.
                      </p>
                    )}
                    {geoError && !geo && (
                      <p className="text-xs text-red-700 mt-0.5">{geoError}</p>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {matchingObras.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setShowObraPicker((v) => !v)}
                      className="min-h-[40px] px-3 py-1.5 rounded-xl bg-white border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                    >
                      {showObraPicker ? 'Listo' : 'Cambiar'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setManualObraId(null);
                      void refreshGps(true);
                    }}
                    disabled={geoLoading}
                    aria-label="Actualizar ubicación"
                    className="min-h-[40px] min-w-[40px] px-2.5 py-1.5 rounded-xl bg-white border border-slate-200 text-slate-700 hover:bg-slate-100 inline-flex items-center justify-center cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`w-4 h-4 ${geoLoading ? 'animate-spin' : ''}`}
                    />
                  </button>
                </div>
              </div>

              {showObraPicker && matchingObras.length > 1 && (
                <div className="mt-3 pt-3 border-t border-slate-200/80 space-y-1.5">
                  {matchingObras.map((obra) => (
                    <button
                      key={obra.id}
                      type="button"
                      onClick={() => {
                        setManualObraId(obra.id);
                        setShowObraPicker(false);
                      }}
                      className={`w-full text-left px-3.5 py-2.5 rounded-xl text-sm font-medium min-h-[44px] flex flex-col justify-center cursor-pointer ${
                        selectedObraId === obra.id
                          ? 'bg-[#0B4DA2] text-white'
                          : 'bg-white border border-slate-200 text-slate-800 hover:bg-slate-100'
                      }`}
                    >
                      <span className="truncate font-semibold">{obra.name}</span>
                      {obra.address && (
                        <span
                          className={`text-xs truncate ${
                            selectedObraId === obra.id
                              ? 'text-blue-100'
                              : 'text-slate-500'
                          }`}
                        >
                          {obra.address}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={handleClockIn}
              disabled={submitting || !canClockIn}
              className="w-full min-h-[100px] px-6 py-5 rounded-2xl bg-[#16A34A] hover:bg-[#15803D] active:scale-[0.99] text-white transition-all flex items-center justify-center gap-4 cursor-pointer disabled:bg-slate-300 disabled:text-slate-600 disabled:cursor-not-allowed"
            >
              <LogIn className="w-8 h-8 shrink-0" />
              <span className="text-2xl font-extrabold tracking-tight">
                {submitting
                  ? 'Guardando...'
                  : geoLoading && !geo
                  ? 'Buscando ubicación...'
                  : !geo
                  ? 'Activá el GPS para fichar'
                  : !selectedObra
                  ? 'Fuera de obra'
                  : 'MARCAR INGRESO'}
              </span>
            </button>
          </div>
        )}
      </section>

      {/* Simple Personal Hours Summary */}
      <aside className="lg:col-span-5 bg-white border border-slate-200 rounded-3xl p-6">
        <div className="flex items-baseline justify-between gap-4 pb-4 border-b border-slate-100">
          <div>
            <p className="text-xs font-medium text-slate-500">Tus horas esta semana</p>
            <p className="font-mono tabular-nums text-3xl font-bold text-slate-900 mt-1">
              {formatShortDurationMs(weeklyMinutesMs)}
            </p>
          </div>
          <button
            type="button"
            onClick={onGoToHistory}
            className="text-sm font-semibold text-[#0B4DA2] hover:underline whitespace-nowrap shrink-0 min-h-[44px] px-2 cursor-pointer"
          >
            Ver todas
          </button>
        </div>

        <h2 className="text-sm font-semibold text-slate-900 mt-5 mb-2">
          Tus últimos días
        </h2>

        {recentEntries.length === 0 ? (
          <p className="text-sm text-slate-500 py-5 text-center">
            Todavía no marcaste ingresos esta semana.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {recentEntries.map((entry) => {
              const startMs = entry.clockInAt?.toMillis();
              const endMs = entry.clockOutAt?.toMillis();
              const dayLabel = startMs
                ? new Intl.DateTimeFormat('es-AR', {
                    weekday: 'short',
                    day: 'numeric',
                    month: 'short',
                  }).format(startMs)
                : 'Hoy';
              const inLabel = startMs
                ? new Intl.DateTimeFormat('es-AR', {
                    hour: '2-digit',
                    minute: '2-digit',
                    hour12: false,
                  }).format(startMs)
                : '--:--';
              const outLabel = endMs
                ? new Intl.DateTimeFormat('es-AR', {
                    hour: '2-digit',
                    minute: '2-digit',
                    hour12: false,
                  }).format(endMs)
                : 'En obra';

              return (
                <li
                  key={entry.id}
                  className="py-3.5 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900 truncate">
                      {entry.obraName}
                    </p>
                    <p className="text-xs text-slate-500 mt-0.5 flex items-center gap-1.5">
                      <span className="capitalize">{dayLabel}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        {inLabel} – {outLabel}
                      </span>
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="font-mono tabular-nums text-sm font-semibold text-slate-900">
                      {entry.status === 'active'
                        ? 'Activo'
                        : startMs && endMs
                        ? formatShortDurationMs(endMs - startMs)
                        : '—'}
                    </p>
                    {entry.pendingSync && (
                      <p className="text-xs text-amber-700 mt-0.5">
                        Por enviar
                      </p>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        <BackgroundTrackingCard
          firebaseUser={firebaseUser}
          profile={profile}
          obras={obras}
          activeEntry={activeEntry}
        />
      </aside>
    </div>
  );
}
