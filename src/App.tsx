import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  onAuthStateChanged,
  sendEmailVerification,
  signOut,
  type User,
} from 'firebase/auth';
import {
  Building2,
  Clock,
  CloudUpload,
  History,
  LogOut,
  MailCheck,
  Users,
  WifiOff,
} from 'lucide-react';
import { auth } from './lib/firebase';
import {
  ensureUserProfile,
  flushOfflineQueue,
  isPinAuthInFlight,
  restorePinSession,
  restorePinSessionByAccessKey,
  signOutAndClearSession,
  subscribeAllEntries,
  subscribeMyEntries,
  subscribeObras,
  subscribePainterNames,
  subscribePainters,
  subscribePainterSecrets,
} from './lib/firestoreService';
import {
  loadCachedEntries,
  loadCachedObras,
  loadDevicePinSession,
  loadPendingQueue,
  mergeEntriesWithPending,
  type OfflinePendingOp,
} from './lib/offlineQueue';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LoginScreen } from './components/LoginScreen';
import { ClockPanel } from './components/ClockPanel';
import { HistoryView } from './components/HistoryView';
import { TeamDashboard } from './components/TeamDashboard';
import { ObrasManager } from './components/ObrasManager';
import { PWAInstallButton } from './components/PWAInstallButton';
import {
  isNativeAndroidApp,
  stopNativeBgMonitoring,
  syncNativeBgConfig,
} from './lib/nativeBackground';
import type {
  AppTab,
  Obra,
  PainterAccess,
  PainterNameRecord,
  PainterSecret,
  TimeEntry,
  UserProfile,
} from './types/app';
import { BOOTSTRAP_ADMIN_EMAIL } from './types/app';

function AguspinturaApp() {
  const isOnline = useOnlineStatus();
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);

  const [tab, setTab] = useState<AppTab>('clock');
  const [obras, setObras] = useState<Obra[]>(() => loadCachedObras());
  const [myEntries, setMyEntries] = useState<TimeEntry[]>([]);
  const [pendingOps, setPendingOps] = useState<OfflinePendingOp[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [allEntries, setAllEntries] = useState<TimeEntry[]>([]);
  const [painters, setPainters] = useState<PainterAccess[]>([]);
  const [painterNames, setPainterNames] = useState<PainterNameRecord[]>([]);
  const [painterSecrets, setPainterSecrets] = useState<PainterSecret[]>([]);

  const refreshPendingOps = useCallback((painterId: string) => {
    setPendingOps(loadPendingQueue(painterId));
  }, []);

  const triggerSync = useCallback(
    async (painterId: string) => {
      if (!navigator.onLine) return;
      setSyncing(true);
      try {
        await flushOfflineQueue(painterId);
        refreshPendingOps(painterId);
      } finally {
        setSyncing(false);
      }
    },
    [refreshPendingOps]
  );

  // Auth gate supporting persistent device PIN sessions and Google/Email accounts
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      setFirebaseUser(user);

      if (!user) {
        if (isPinAuthInFlight()) {
          return;
        }
        const savedDevice = loadDevicePinSession();
        if (savedDevice?.accessKey) {
          if (typeof navigator !== 'undefined' && !navigator.onLine) {
            setProfile(savedDevice);
            setMyEntries(loadCachedEntries(savedDevice.painterId));
            setPendingOps(loadPendingQueue(savedDevice.painterId));
            setProfileError(null);
            setAuthReady(true);
            return;
          }
          try {
            const restored = await restorePinSessionByAccessKey(
              savedDevice.accessKey,
              null
            );
            if (restored) {
              setProfile(restored);
              setMyEntries(loadCachedEntries(restored.painterId));
              setPendingOps(loadPendingQueue(restored.painterId));
              setProfileError(null);
              setAuthReady(true);
              return;
            }
          } catch {
            // Fall through to login if restoration failed definitively
          }
        }

        setProfile(null);
        setMyEntries([]);
        setPendingOps([]);
        setAllEntries([]);
        setPainters([]);
        setPainterNames([]);
        setPainterSecrets([]);
        setTab('clock');
        setAuthReady(true);
        return;
      }

      if (user.isAnonymous) {
        if (isPinAuthInFlight()) {
          return;
        }
        try {
          const pinProfile = await restorePinSession(user);
          if (pinProfile) {
            setProfile(pinProfile);
            setMyEntries(loadCachedEntries(pinProfile.painterId));
            setPendingOps(loadPendingQueue(pinProfile.painterId));
            setProfileError(null);
          } else if (!isPinAuthInFlight()) {
            setProfile(null);
          }
        } catch (err) {
          setProfileError(
            err instanceof Error ? err.message : 'Error al restaurar sesión.'
          );
        } finally {
          setAuthReady(true);
        }
        return;
      }

      if (!user.emailVerified) {
        setProfile(null);
        setProfileError(null);
        setAuthReady(true);
        return;
      }

      try {
        const loaded = await ensureUserProfile(user);
        setProfile(loaded);
        setMyEntries(loadCachedEntries(loaded.painterId));
        setPendingOps(loadPendingQueue(loaded.painterId));
        setProfileError(null);
      } catch (err) {
        setProfileError(
          err instanceof Error ? err.message : 'Error al cargar tu perfil.'
        );
      } finally {
        setAuthReady(true);
      }
    });
    return unsub;
  }, []);

  const isAdmin =
    profile?.role === 'admin' ||
    (firebaseUser?.email === BOOTSTRAP_ADMIN_EMAIL &&
      firebaseUser?.emailVerified === true);

  // Core data subscriptions gated on authReady & active profile
  useEffect(() => {
    if (!authReady || !firebaseUser || !profile) return;
    const unsubObras = subscribeObras(isAdmin, setObras);
    const unsubMyEntries = subscribeMyEntries(profile.painterId, setMyEntries);
    return () => {
      unsubObras();
      unsubMyEntries();
    };
  }, [authReady, firebaseUser, profile, isAdmin]);

  // Admin-only subscriptions
  useEffect(() => {
    if (!authReady || !firebaseUser || !profile || !isAdmin) {
      setAllEntries([]);
      setPainters([]);
      setPainterNames([]);
      setPainterSecrets([]);
      return;
    }
    const unsubAll = subscribeAllEntries(setAllEntries);
    const unsubPainters = subscribePainters(setPainters);
    const unsubPainterNames = subscribePainterNames(setPainterNames);
    const unsubPainterSecrets = subscribePainterSecrets(setPainterSecrets);
    return () => {
      unsubAll();
      unsubPainters();
      unsubPainterNames();
      unsubPainterSecrets();
    };
  }, [authReady, firebaseUser, profile, isAdmin]);

  // Re-bind Firebase session if opened offline, then auto-sync queued offline clock-ins/outs
  useEffect(() => {
    if (!authReady || !profile || !isOnline) return;
    let cancelled = false;
    const syncWhenOnline = async () => {
      if (!firebaseUser && profile.isPinSession && profile.accessKey) {
        const restored = await restorePinSessionByAccessKey(
          profile.accessKey,
          null
        );
        if (cancelled || !restored) return;
      }
      await triggerSync(profile.painterId);
    };
    void syncWhenOnline();
    return () => {
      cancelled = true;
    };
  }, [authReady, firebaseUser, profile, isOnline, triggerSync]);

  const mergedMyEntries = useMemo(
    () => mergeEntriesWithPending(myEntries, pendingOps),
    [myEntries, pendingOps]
  );

  // Sync credentials, active obras, and active shift to the native Android 24/7 GPS service
  const activeMergedEntry = useMemo(
    () => mergedMyEntries.find((entry) => entry.status === 'active') ?? null,
    [mergedMyEntries]
  );

  useEffect(() => {
    if (!authReady || !profile || !isNativeAndroidApp()) return;
    void syncNativeBgConfig({
      firebaseUser,
      profile,
      obras,
      activeEntry: activeMergedEntry,
    });
  }, [authReady, firebaseUser, profile, obras, activeMergedEntry]);

  const handlePinLoginSuccess = (loggedProfile: UserProfile) => {
    setProfile(loggedProfile);
    setMyEntries(loadCachedEntries(loggedProfile.painterId));
    setPendingOps(loadPendingQueue(loggedProfile.painterId));
    setProfileError(null);
    setAuthReady(true);
  };

  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="text-center space-y-3">
          <img
            src="/assets/aistudio/1000403214_0edda666.png"
            alt="Aguspintura"
            referrerPolicy="no-referrer"
            className="h-12 w-auto mx-auto opacity-85"
          />
          <p className="text-sm text-slate-500">Cargando...</p>
        </div>
      </div>
    );
  }

  if ((!firebaseUser && !profile) || (firebaseUser?.isAnonymous && !profile)) {
    return <LoginScreen onPinLoginSuccess={handlePinLoginSuccess} />;
  }

  if (firebaseUser && !firebaseUser.isAnonymous && !firebaseUser.emailVerified) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-3xl p-8 text-center">
          <div className="w-12 h-12 rounded-2xl bg-blue-50 text-[#0B4DA2] flex items-center justify-center mx-auto mb-4">
            <MailCheck className="w-6 h-6" />
          </div>
          <h2 className="text-xl font-extrabold text-slate-900 mb-2">
            Verificá tu correo electrónico
          </h2>
          <p className="text-sm text-slate-600 mb-6 leading-relaxed">
            Te enviamos un enlace de confirmación a{' '}
            <strong className="text-slate-900">{firebaseUser.email}</strong>.
            Abrilo desde tu correo y luego tocá el botón de abajo para entrar.
          </p>
          <div className="space-y-3">
            <button
              type="button"
              onClick={async () => {
                await firebaseUser.reload();
                if (auth.currentUser?.emailVerified) {
                  const loaded = await ensureUserProfile(auth.currentUser);
                  setProfile(loaded);
                  setMyEntries(loadCachedEntries(loaded.painterId));
                  setPendingOps(loadPendingQueue(loaded.painterId));
                }
              }}
              className="w-full min-h-[46px] px-5 py-2.5 rounded-xl bg-[#0B4DA2] hover:bg-[#093D82] text-white text-sm font-semibold cursor-pointer"
            >
              Ya verifiqué mi correo
            </button>
            <button
              type="button"
              onClick={() => void sendEmailVerification(firebaseUser)}
              className="w-full min-h-[44px] px-5 py-2.5 rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-50 text-sm font-medium cursor-pointer"
            >
              Reenviar enlace
            </button>
            <button
              type="button"
              onClick={() => void signOut(auth)}
              className="w-full min-h-[40px] text-xs font-medium text-slate-500 hover:text-slate-800 cursor-pointer"
            >
              Usar otra cuenta
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (profileError || !profile) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-2xl p-8 text-center">
          <h2 className="text-lg font-bold text-slate-900 mb-2">
            No pudimos cargar tu cuenta
          </h2>
          <p className="text-sm text-slate-600 mb-5">
            {profileError || 'Intentá cerrar sesión y volver a entrar.'}
          </p>
          <button
            type="button"
            onClick={() => {
              void stopNativeBgMonitoring();
              void signOutAndClearSession();
            }}
            className="px-5 py-2.5 rounded-xl bg-slate-900 text-white text-sm font-semibold min-h-[44px] cursor-pointer"
          >
            Cerrar sesión
          </button>
        </div>
      </div>
    );
  }

  const navItems: { id: AppTab; label: string; icon: typeof Clock }[] = isAdmin
    ? [
        { id: 'clock', label: 'Fichar', icon: Clock },
        { id: 'history', label: 'Mis Horas', icon: History },
        { id: 'team', label: 'Equipo', icon: Users },
        { id: 'obras', label: 'Obras', icon: Building2 },
      ]
    : [
        { id: 'clock', label: 'Fichar', icon: Clock },
        { id: 'history', label: 'Mis Horas', icon: History },
      ];

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Desktop & Mobile Top Header (3-zone contract) */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-md border-b border-slate-200">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-4 sm:gap-8">
          <button
            type="button"
            onClick={() => setTab('clock')}
            className="shrink-0 flex items-center cursor-pointer"
            aria-label="Aguspintura Inicio"
          >
            <img
              src="/assets/aistudio/1000403214_0edda666.png"
              alt="Aguspintura"
              referrerPolicy="no-referrer"
              className="h-8 sm:h-9 w-auto object-contain"
            />
          </button>

          <nav
            aria-label="Navegación principal"
            className="hidden md:flex items-center gap-6"
          >
            {navItems.map((item) => {
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`text-sm font-semibold py-1.5 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'text-[#0B4DA2] border-[#0B4DA2]'
                      : 'text-slate-600 border-transparent hover:text-slate-900'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton />
            <button
              type="button"
              onClick={() => {
                void stopNativeBgMonitoring();
                void signOutAndClearSession();
              }}
              className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Salir
            </button>
          </div>
        </div>

        {/* Mobile Top Navigation Bar */}
        <nav
          aria-label="Navegación móvil"
          className="md:hidden border-t border-slate-100 bg-white"
        >
          <div
            className={`grid max-w-6xl mx-auto ${
              navItems.length === 4 ? 'grid-cols-4' : 'grid-cols-2'
            }`}
          >
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`min-h-[46px] px-2 py-2 flex items-center justify-center gap-1.5 border-b-2 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                    active
                      ? 'text-[#0B4DA2] border-[#0B4DA2] bg-blue-50/40'
                      : 'text-slate-600 border-transparent hover:text-slate-900'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </nav>
      </header>

      {/* Non-intrusive Offline / Pending Sync Strip */}
      {(!isOnline || pendingOps.length > 0) && (
        <div
          role="status"
          className={`border-b px-4 py-2.5 text-xs sm:text-sm ${
            !isOnline
              ? 'bg-amber-50 border-amber-200 text-amber-900'
              : 'bg-blue-50 border-blue-200 text-slate-800'
          }`}
        >
          <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-medium">
              {!isOnline ? (
                <>
                  <WifiOff className="w-4 h-4 text-amber-700 shrink-0" />
                  <span>
                    Sin datos móviles · Podés fichar igual y se sincroniza cuando vuelva la señal
                    {pendingOps.length > 0
                      ? ` (${pendingOps.length} pendiente${pendingOps.length > 1 ? 's' : ''}).`
                      : '.'}
                  </span>
                </>
              ) : (
                <>
                  <CloudUpload className="w-4 h-4 text-[#0B4DA2] shrink-0" />
                  <span>
                    {syncing
                      ? `Sincronizando ${pendingOps.length} fichaje(s) pendientes...`
                      : `${pendingOps.length} fichaje(s) guardados sin datos listos para enviar.`}
                  </span>
                </>
              )}
            </div>

            {isOnline && pendingOps.length > 0 && (
              <button
                type="button"
                disabled={syncing}
                onClick={() => void triggerSync(profile.painterId)}
                className="text-xs font-semibold text-[#0B4DA2] hover:underline whitespace-nowrap cursor-pointer disabled:opacity-50"
              >
                {syncing ? 'Enviando...' : 'Sincronizar ahora'}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8 pb-10">
        {tab === 'clock' && (
          <ClockPanel
            firebaseUser={firebaseUser}
            profile={profile}
            obras={obras}
            myEntries={mergedMyEntries}
            isOnline={isOnline}
            onQueueChanged={() => refreshPendingOps(profile.painterId)}
            onGoToHistory={() => setTab('history')}
          />
        )}
        {tab === 'history' && (
          <HistoryView
            entries={mergedMyEntries}
            obras={obras}
            onGoToClock={() => setTab('clock')}
          />
        )}
        {tab === 'team' && isAdmin && (
          <TeamDashboard
            profile={profile}
            allEntries={allEntries}
            painters={painters}
            painterNames={painterNames}
            painterSecrets={painterSecrets}
            obras={obras}
          />
        )}
        {tab === 'obras' && isAdmin && (
          <ObrasManager profile={profile} obras={obras} />
        )}
      </main>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AguspinturaApp />
    </ErrorBoundary>
  );
}
