import { useState, type FormEvent } from 'react';
import { signInWithPopup } from 'firebase/auth';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  UserPlus,
} from 'lucide-react';
import { auth, googleProvider } from '../lib/firebase';
import {
  loginWithNameAndPin,
  registerFirstTimePainter,
} from '../lib/firestoreService';
import type { UserProfile } from '../types/app';

interface LoginScreenProps {
  onPinLoginSuccess: (profile: UserProfile) => void;
}

const LAST_NAME_KEY = 'aguspintura_last_painter_name';

export function LoginScreen({ onPinLoginSuccess }: LoginScreenProps) {
  const [showAdminAccess, setShowAdminAccess] = useState(false);
  const [pinMode, setPinMode] = useState<'login' | 'register'>('login');
  const [pinName, setPinName] = useState(() => {
    try {
      return localStorage.getItem(LAST_NAME_KEY) || '';
    } catch {
      return '';
    }
  });
  const [pinCode, setPinCode] = useState('');
  const [pinConfirm, setPinConfirm] = useState('');
  const [showPinDigits, setShowPinDigits] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const mapAuthError = (err: unknown): string => {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code: unknown }).code)
        : '';
    const msg = err instanceof Error ? err.message : '';

    if (
      code === 'auth/operation-not-allowed' ||
      code === 'auth/admin-restricted-operation'
    ) {
      if (!showAdminAccess) {
        return 'Falta activar el acceso "Anónimo" una vez en Firebase Console para entrar con Nombre y PIN.';
      }
      return 'El acceso con correo y contraseña aún no está activado en Firebase Console.';
    }
    if (
      code === 'auth/unauthorized-domain' ||
      msg.includes('unauthorized-domain')
    ) {
      const host =
        typeof window !== 'undefined' ? window.location.hostname : 'tu dominio';
      return `El dominio "${host}" no está autorizado para Google en Firebase.`;
    }
    if (code === 'auth/popup-closed-by-user') {
      return 'Cerraste la ventana de Google. Probá nuevamente.';
    }
    if (code === 'auth/popup-blocked') {
      return 'El navegador bloqueó la ventana emergente de Google.';
    }
    if (
      code === 'auth/invalid-credential' ||
      code === 'auth/wrong-password' ||
      code === 'auth/user-not-found'
    ) {
      return 'Correo o contraseña incorrectos.';
    }
    if (code === 'auth/email-already-in-use') {
      return 'Ese correo ya está registrado.';
    }
    if (code === 'auth/weak-password') {
      return 'La contraseña debe tener al menos 6 caracteres.';
    }
    if (code === 'auth/invalid-email') {
      return 'Ingresá un correo electrónico válido.';
    }
    return msg || 'No se pudo iniciar sesión. Intentá nuevamente.';
  };

  const handlePinSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);

    if (pinMode === 'register' && pinCode !== pinConfirm) {
      setError('Los dos PIN no coinciden. Revisá los números e intentá otra vez.');
      return;
    }

    setLoading(true);
    try {
      const profile =
        pinMode === 'register'
          ? await registerFirstTimePainter(pinName, pinCode)
          : await loginWithNameAndPin(pinName, pinCode);
      try {
        localStorage.setItem(LAST_NAME_KEY, pinName.trim());
      } catch {
        // Ignore
      }
      onPinLoginSuccess(profile);
    } catch (err) {
      setError(mapAuthError(err));
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setLoading(true);
    setError(null);
    setInfo(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setError(mapAuthError(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-center px-4 py-8 sm:px-6">
      <main className="w-full max-w-md mx-auto bg-white border border-slate-200 rounded-3xl p-7 sm:p-9">
        <div className="mb-7 text-center">
          <img
            src="/assets/aistudio/1000403214_0edda666.png"
            alt="Aguspintura Servicio de Calidad"
            referrerPolicy="no-referrer"
            className="h-14 w-auto object-contain mx-auto mb-5"
          />
          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">
            {showAdminAccess
              ? 'Acceso de administrador'
              : pinMode === 'register'
              ? 'Creá tu PIN'
              : 'Entrá a fichar'}
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            {showAdminAccess
              ? 'Ingresá con tu cuenta de Google.'
              : pinMode === 'register'
              ? 'Elegí tu propio PIN de 4 a 6 números para tu primer ingreso.'
              : 'Poné tu nombre y tu PIN.'}
          </p>
        </div>

        {error && (
          <div
            role="alert"
            className="mb-4 flex items-start gap-2.5 p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-800 text-sm"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {info && (
          <div
            role="status"
            className="mb-4 flex items-start gap-2.5 p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-sm"
          >
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700" />
            <span>{info}</span>
          </div>
        )}

        {!showAdminAccess ? (
          <div className="space-y-4">
            <div className="inline-flex w-full p-1 bg-slate-100 rounded-xl">
              <button
                type="button"
                onClick={() => {
                  setPinMode('login');
                  setError(null);
                  setInfo(null);
                }}
                className={`flex-1 py-2 text-sm font-semibold rounded-lg min-h-[42px] cursor-pointer transition-colors ${
                  pinMode === 'login'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Ya tengo PIN
              </button>
              <button
                type="button"
                onClick={() => {
                  setPinMode('register');
                  setError(null);
                  setInfo(null);
                }}
                className={`flex-1 py-2 text-sm font-semibold rounded-lg min-h-[42px] cursor-pointer transition-colors ${
                  pinMode === 'register'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Primer ingreso
              </button>
            </div>

            <form onSubmit={handlePinSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="pin-name"
                  className="block text-sm font-semibold text-slate-800 mb-1.5"
                >
                  Tu nombre y apellido
                </label>
                <input
                  id="pin-name"
                  type="text"
                  required
                  autoComplete="name"
                  maxLength={80}
                  value={pinName}
                  onChange={(e) => setPinName(e.target.value)}
                  placeholder="Ej: Carlos Gómez"
                  className="w-full px-4 py-3.5 rounded-xl border border-slate-200 text-base text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#0B4DA2] min-h-[52px]"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label
                    htmlFor="pin-code"
                    className="block text-sm font-semibold text-slate-800"
                  >
                    {pinMode === 'register'
                      ? 'Elegí tu PIN (4 a 6 números)'
                      : 'PIN'}
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowPinDigits((v) => !v)}
                    className="text-xs font-medium text-slate-500 hover:text-slate-800 inline-flex items-center gap-1 cursor-pointer"
                  >
                    {showPinDigits ? (
                      <>
                        <EyeOff className="w-3.5 h-3.5" />
                        Ocultar
                      </>
                    ) : (
                      <>
                        <Eye className="w-3.5 h-3.5" />
                        Ver
                      </>
                    )}
                  </button>
                </div>
                <input
                  id="pin-code"
                  type={showPinDigits ? 'text' : 'password'}
                  inputMode="numeric"
                  pattern="[0-9]{4,6}"
                  maxLength={6}
                  required
                  value={pinCode}
                  onChange={(e) =>
                    setPinCode(e.target.value.replace(/\D/g, '').slice(0, 6))
                  }
                  placeholder="••••"
                  className="w-full px-4 py-3.5 rounded-xl border border-slate-200 font-mono text-2xl tracking-[0.4em] text-center text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#0B4DA2] min-h-[54px]"
                />
              </div>

              {pinMode === 'register' && (
                <div>
                  <label
                    htmlFor="pin-confirm"
                    className="block text-sm font-semibold text-slate-800 mb-1.5"
                  >
                    Repetí tu PIN
                  </label>
                  <input
                    id="pin-confirm"
                    type={showPinDigits ? 'text' : 'password'}
                    inputMode="numeric"
                    pattern="[0-9]{4,6}"
                    maxLength={6}
                    required
                    value={pinConfirm}
                    onChange={(e) =>
                      setPinConfirm(e.target.value.replace(/\D/g, '').slice(0, 6))
                    }
                    placeholder="••••"
                    className="w-full px-4 py-3.5 rounded-xl border border-slate-200 font-mono text-2xl tracking-[0.4em] text-center text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#0B4DA2] min-h-[54px]"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full min-h-[56px] px-6 py-3.5 rounded-2xl bg-[#0B4DA2] hover:bg-[#093D82] active:scale-[0.99] text-white font-bold text-lg inline-flex items-center justify-center gap-2.5 transition-all disabled:opacity-60 cursor-pointer"
              >
                {pinMode === 'register' ? (
                  <>
                    <UserPlus className="w-5 h-5" />
                    {loading ? 'Creando...' : 'Crear mi PIN y entrar'}
                  </>
                ) : (
                  <>
                    <KeyRound className="w-5 h-5" />
                    {loading ? 'Entrando...' : 'Entrar'}
                  </>
                )}
              </button>
            </form>
          </div>
        ) : (
          <div className="space-y-4">
            <button
              type="button"
              onClick={handleGoogleSignIn}
              disabled={loading}
              className="w-full min-h-[52px] px-6 py-3.5 rounded-xl bg-[#0B4DA2] text-white font-semibold text-base hover:bg-[#093D82] transition-all flex items-center justify-center gap-3 disabled:opacity-60 cursor-pointer"
            >
              <svg className="w-5 h-5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#ffffff"
                  d="M21.35 11.1h-9.17v2.73h6.51c-.33 3.81-3.5 5.44-6.5 5.44C8.36 19.27 5 16.25 5 12c0-4.1 3.2-7.27 7.2-7.27 3.09 0 4.9 1.97 4.9 1.97L19 4.72S16.56 2 12.1 2C6.42 2 2.03 6.8 2.03 12c0 5.05 4.13 10 10.22 10 5.35 0 9.25-3.67 9.25-9.09 0-1.15-.15-1.81-.15-1.81Z"
                />
              </svg>
              <span>Entrar con Google</span>
            </button>
          </div>
        )}

        <div className="mt-6 pt-5 border-t border-slate-100 text-center">
          <button
            type="button"
            onClick={() => {
              setShowAdminAccess((v) => !v);
              setError(null);
              setInfo(null);
            }}
            className="text-xs font-medium text-slate-500 hover:text-slate-800 cursor-pointer py-1.5 px-3"
          >
            {showAdminAccess
              ? 'Volver al ingreso con Nombre y PIN'
              : 'Soy administrador'}
          </button>
        </div>
      </main>
    </div>
  );
}
