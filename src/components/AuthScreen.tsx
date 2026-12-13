import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Eye, EyeOff, Lock, ShieldCheck, UserPlus, LogIn } from 'lucide-react';
import { apiFetch, setInMemoryAuthToken } from '../utils/api';
import { BeruBrandLogo } from './GeminiShell';
import type { UserProfile } from '../types';

interface AuthScreenProps {
  googleClientId: string;
  hasUsers: boolean;
  onAuthenticated: (user: UserProfile) => void;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        id?: {
          initialize: (cfg: { client_id: string; callback: (resp: { credential?: string }) => void }) => void;
          renderButton: (el: HTMLElement, cfg: Record<string, unknown>) => void;
        };
      };
    };
  }
}

export function evaluatePasswordStrength(pw: string): {
  score: 0 | 1 | 2 | 3 | 4;
  label: string;
  barClass: string;
  checks: { len: boolean; mixed: boolean; digit: boolean; symbol: boolean };
} {
  const checks = {
    len: pw.length >= 8,
    mixed: /[a-z]/.test(pw) && /[A-Z]/.test(pw),
    digit: /\d/.test(pw),
    symbol: /[^A-Za-z0-9]/.test(pw),
  };
  if (!pw) {
    return { score: 0, label: '', barClass: 'bg-slate-200 dark:bg-slate-800', checks };
  }
  const raw =
    (pw.length >= 8 ? 1 : 0) +
    (pw.length >= 12 ? 1 : 0) +
    (checks.mixed ? 1 : 0) +
    (checks.digit || checks.symbol ? 1 : 0);
  const score = Math.min(4, Math.max(1, raw)) as 1 | 2 | 3 | 4;
  const meta: Record<1 | 2 | 3 | 4, { label: string; barClass: string }> = {
    1: { label: 'Weak', barClass: 'bg-rose-500' },
    2: { label: 'Fair', barClass: 'bg-amber-500' },
    3: { label: 'Good', barClass: 'bg-emerald-500' },
    4: { label: 'Strong', barClass: 'bg-indigo-500' },
  };
  return { score, label: meta[score].label, barClass: meta[score].barClass, checks };
}

export const AuthScreen: React.FC<AuthScreenProps> = ({ googleClientId, hasUsers, onAuthenticated }) => {
  const [mode, setMode] = useState<'login' | 'register'>(hasUsers ? 'login' : 'register');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const googleBtnRef = useRef<HTMLDivElement>(null);

  const strength = useMemo(() => evaluatePasswordStrength(password), [password]);

  useEffect(() => {
    setMode(hasUsers ? 'login' : 'register');
  }, [hasUsers]);

  useEffect(() => {
    if (!googleClientId || !googleBtnRef.current) return;
    const init = () => {
      if (!window.google?.accounts?.id || !googleBtnRef.current) return false;
      window.google.accounts.id.initialize({
        client_id: googleClientId,
        callback: async (resp) => {
          if (!resp.credential) return;
          setError('');
          setLoading(true);
          try {
            const data = await apiFetch<{ user: UserProfile; token: string }>('/api/auth/google', {
              method: 'POST',
              body: JSON.stringify({ credential: resp.credential }),
            });
            setInMemoryAuthToken(data.token);
            onAuthenticated(data.user);
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Google Sign-In failed.');
          } finally {
            setLoading(false);
          }
        },
      });
      googleBtnRef.current.innerHTML = '';
      window.google.accounts.id.renderButton(googleBtnRef.current, {
        theme: 'outline',
        size: 'large',
        width: 340,
      });
      return true;
    };
    if (!init()) {
      const timer = setInterval(() => {
        if (init()) clearInterval(timer);
      }, 350);
      return () => clearInterval(timer);
    }
  }, [googleClientId, onAuthenticated]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (mode === 'register') {
      if (password.length < 8) {
        setError('Password must be at least 8 characters long.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
    }
    setLoading(true);
    try {
      const endpoint = mode === 'register' ? '/api/auth/register' : '/api/auth/login';
      const body = mode === 'register' ? { name, email, password } : { email, password };
      const data = await apiFetch<{ user: UserProfile; token: string }>(endpoint, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      setInMemoryAuthToken(data.token);
      onAuthenticated(data.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="h-[100dvh] w-full overflow-y-auto overscroll-contain bg-slate-50 px-4 py-6 dark:bg-[#0B0D12] sm:py-10">
      <div className="mx-auto flex min-h-full w-full max-w-md flex-col">
        <div className="my-auto w-full rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-[#121620] sm:p-7">
        <div className="mb-6 flex items-center gap-3">
          <BeruBrandLogo size="md" />
          <div>
            <h1 className="font-display text-xl font-bold text-slate-900 dark:text-white">Beru AI</h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Private multi-provider AI workspace
            </p>
          </div>
        </div>

        <div className="mb-5 grid grid-cols-2 rounded-lg bg-slate-100 p-1 dark:bg-slate-900">
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setError('');
            }}
            className={`flex items-center justify-center gap-1.5 rounded-md py-2 text-xs font-medium transition-colors whitespace-nowrap ${
              mode === 'login'
                ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
            }`}
          >
            <LogIn className="h-3.5 w-3.5" />
            Sign in
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('register');
              setError('');
            }}
            className={`flex items-center justify-center gap-1.5 rounded-md py-2 text-xs font-medium transition-colors whitespace-nowrap ${
              mode === 'register'
                ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
            }`}
          >
            <UserPlus className="h-3.5 w-3.5" />
            Create account
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          {mode === 'register' && (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                Display name
              </label>
              <input
                type="text"
                autoComplete="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Alex Rivera"
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
              Email address
            </label>
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
              Password
            </label>
            <div className="relative">
              <input
                type={showPassword ? 'text' : 'password'}
                required
                minLength={8}
                autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="At least 8 characters"
                className="w-full rounded-lg border border-slate-200 bg-white py-2.5 pl-3 pr-10 text-sm text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            {mode === 'register' && password.length > 0 && (
              <div className="mt-2 space-y-1">
                <div className="grid grid-cols-4 gap-1">
                  {[1, 2, 3, 4].map((step) => (
                    <div
                      key={step}
                      className={`h-1 rounded-full transition-colors ${
                        strength.score >= step ? strength.barClass : 'bg-slate-200 dark:bg-slate-800'
                      }`}
                    />
                  ))}
                </div>
                <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                  <span>Strength: {strength.label}</span>
                  <span className="font-mono">
                    {strength.checks.len ? '8+ chars' : '<8 chars'} · {strength.checks.mixed ? 'Aa' : 'a'} ·{' '}
                    {strength.checks.digit || strength.checks.symbol ? '1/!' : 'no digits'}
                  </span>
                </div>
              </div>
            )}
          </div>

          {mode === 'register' && (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                Confirm password
              </label>
              <input
                type={showPassword ? 'text' : 'password'}
                required
                minLength={8}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter password"
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            <Lock className="h-4 w-4" />
            {loading ? 'Please wait…' : mode === 'register' ? 'Create private workspace' : 'Sign in to workspace'}
          </button>
        </form>

        {googleClientId ? (
          <div className="mt-5 border-t border-slate-200 pt-5 dark:border-slate-800">
            <p className="mb-3 text-center text-xs text-slate-500 dark:text-slate-400">Or continue with Google</p>
            <div ref={googleBtnRef} className="flex justify-center" />
          </div>
        ) : (
          <div className="mt-5 flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900/50 dark:text-slate-400">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <span>
              Your chats, memories, and encrypted provider keys stay isolated to your account in local SQLite.
            </span>
          </div>
        )}
        </div>
      </div>
    </div>
  );
};
