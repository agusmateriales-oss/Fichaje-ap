import { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  MapPin,
  ShieldCheck,
  Smartphone,
  X,
} from 'lucide-react';
import {
  getNativeBgStatus,
  isNativeAndroidApp,
  loadAutoClockPrefs,
  requestNativeBgPermissions,
  saveAutoClockPrefs,
  startNativeBgMonitoring,
  stopNativeBgMonitoring,
  syncNativeBgConfig,
  type AutoClockPrefs,
  type NativeBgStatus,
} from '../lib/nativeBackground';
import type { User } from 'firebase/auth';
import type { MergedTimeEntry } from '../lib/offlineQueue';
import type { Obra, UserProfile } from '../types/app';

interface BackgroundTrackingCardProps {
  firebaseUser: User | null;
  profile: UserProfile;
  obras: Obra[];
  activeEntry: MergedTimeEntry | null;
}

export function BackgroundTrackingCard({
  firebaseUser,
  profile,
  obras,
  activeEntry,
}: BackgroundTrackingCardProps) {
  const isAndroid = isNativeAndroidApp();
  const [status, setStatus] = useState<NativeBgStatus | null>(null);
  const [prefs, setPrefs] = useState<AutoClockPrefs>(() => loadAutoClockPrefs());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showApkInfo, setShowApkInfo] = useState(false);

  useEffect(() => {
    if (!isAndroid) return;
    let mounted = true;
    const refresh = async () => {
      const next = await getNativeBgStatus();
      if (mounted && next) setStatus(next);
    };
    void refresh();
    const id = window.setInterval(() => void refresh(), 15_000);
    return () => {
      mounted = false;
      window.clearInterval(id);
    };
  }, [isAndroid]);

  const handleToggleService = async () => {
    setError(null);
    setBusy(true);
    try {
      if (status?.running) {
        const next = await stopNativeBgMonitoring();
        if (next) setStatus(next);
      } else {
        let current = await requestNativeBgPermissions();
        if (!current?.hasLocationPermission) {
          setError('Necesitamos permiso de ubicación para detectar la obra.');
          return;
        }
        await syncNativeBgConfig({
          firebaseUser,
          profile,
          obras,
          activeEntry,
          prefs,
        });
        current = await startNativeBgMonitoring();
        if (current) setStatus(current);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'No pudimos actualizar el rastreo en segundo plano.'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleTogglePref = async (key: keyof AutoClockPrefs) => {
    const nextPrefs: AutoClockPrefs = {
      ...prefs,
      [key]: !prefs[key],
    };
    setPrefs(nextPrefs);
    saveAutoClockPrefs(nextPrefs);
    const nextStatus = await syncNativeBgConfig({
      firebaseUser,
      profile,
      obras,
      activeEntry,
      prefs: nextPrefs,
    });
    if (nextStatus) setStatus(nextStatus);
  };

  const handleFixPermissions = async () => {
    setError(null);
    setBusy(true);
    try {
      const next = await requestNativeBgPermissions();
      if (next) setStatus(next);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'No pudimos abrir los permisos.'
      );
    } finally {
      setBusy(false);
    }
  };

  if (!isAndroid) {
    return (
      <>
        <div className="mt-5 pt-4 border-t border-slate-100">
          <button
            type="button"
            onClick={() => setShowApkInfo(true)}
            className="w-full min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-700 inline-flex items-center justify-center gap-2 cursor-pointer"
          >
            <Smartphone className="w-4 h-4 text-[#0B4DA2]" />
            App Android (APK) — rastreo continuo
          </button>
        </div>

        {showApkInfo && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="App Android (APK) con rastreo continuo"
            className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[2px] flex items-center justify-center p-4"
          >
            <div className="w-full max-w-md bg-white border border-slate-200 rounded-3xl p-6 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-lg font-extrabold text-slate-900">
                    APK Android con GPS 24/7
                  </h3>
                  <p className="text-xs text-slate-600 mt-1">
                    Detecta siempre si el pintor está en una obra o si ya se fue,
                    incluso con la pantalla bloqueada o la app cerrada.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowApkInfo(false)}
                  aria-label="Cerrar"
                  className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <ol className="text-xs text-slate-700 space-y-2.5 list-decimal pl-4">
                <li>
                  Subí el proyecto a GitHub y abrí la pestaña{' '}
                  <strong>Actions → Compilar APK Aguspintura</strong> (o abrí{' '}
                  <code className="font-mono bg-slate-100 px-1 rounded">
                    npm run android:prepare
                  </code>{' '}
                  en Android Studio).
                </li>
                <li>
                  Descargá <strong>app-debug.apk</strong> e instalalo en el
                  celular de cada pintor.
                </li>
                <li>
                  Dentro de la APK, entrá con <strong>Nombre + PIN</strong> y
                  activá <strong>Rastreo 24/7</strong> con ubicación en{' '}
                  <strong>Permitir todo el tiempo</strong>.
                </li>
              </ol>

              <p className="text-[11px] text-slate-500 bg-slate-50 border border-slate-200 rounded-xl p-3">
                El panel de administrador con Google sigue funcionando desde la
                web sin cambios.
              </p>

              <button
                type="button"
                onClick={() => setShowApkInfo(false)}
                className="w-full min-h-[44px] rounded-xl bg-[#0B4DA2] hover:bg-[#093D82] text-white text-sm font-semibold cursor-pointer"
              >
                Entendido
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  const allPermissionsReady = Boolean(
    status?.hasLocationPermission &&
      status?.hasBackgroundPermission &&
      status?.hasNotificationPermission &&
      status?.batteryOptimizationIgnored
  );

  return (
    <div className="mt-5 pt-4 border-t border-slate-100 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <MapPin
            className={`w-4 h-4 shrink-0 ${
              status?.running ? 'text-emerald-600' : 'text-slate-400'
            }`}
          />
          <div className="min-w-0">
            <p className="text-xs font-bold text-slate-900">
              GPS continuo en segundo plano
            </p>
            <p className="text-[11px] text-slate-500 truncate">
              {status?.running
                ? 'Activo incluso con pantalla bloqueada'
                : 'Desactivado — tocá para activar'}
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={() => void handleToggleService()}
          className={`min-h-[36px] px-3 rounded-xl text-xs font-bold whitespace-nowrap cursor-pointer disabled:opacity-50 ${
            status?.running
              ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
              : 'bg-[#0B4DA2] hover:bg-[#093D82] text-white'
          }`}
        >
          {busy ? '...' : status?.running ? 'Pausar' : 'Activar'}
        </button>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-[11px] text-red-800">
          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {!allPermissionsReady && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleFixPermissions()}
          className="w-full min-h-[38px] px-3 py-1.5 rounded-xl border border-amber-200 bg-amber-50 hover:bg-amber-100 text-amber-900 text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
          Completar permisos ("Permitir todo el tiempo" y batería)
        </button>
      )}

      <div className="space-y-1.5">
        <label className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer text-xs">
          <span className="font-medium text-slate-700">
            Salida automática al irse de la obra
          </span>
          <input
            type="checkbox"
            checked={prefs.autoClockOut}
            onChange={() => void handleTogglePref('autoClockOut')}
            className="w-4 h-4 accent-[#0B4DA2]"
          />
        </label>
        <label className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer text-xs">
          <span className="font-medium text-slate-700">
            Ingreso automático al llegar a una obra
          </span>
          <input
            type="checkbox"
            checked={prefs.autoClockIn}
            onChange={() => void handleTogglePref('autoClockIn')}
            className="w-4 h-4 accent-[#0B4DA2]"
          />
        </label>
      </div>

      {status?.lastEventText && (
        <p className="flex items-start gap-1.5 text-[11px] text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5 text-emerald-700" />
          <span>{status.lastEventText}</span>
        </p>
      )}
    </div>
  );
}
