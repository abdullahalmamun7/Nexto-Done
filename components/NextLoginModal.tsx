import React, { useState, useEffect } from 'react';
import { ArrowRight, Loader2, LogIn, X } from 'lucide-react';
import NextoRobot3D from './NextoRobot3D';
import NextoLogo from './NextoLogo';
import ErrorBoundary from './ErrorBoundary';
import { DEFAULT_ROBOT_BRIGHTNESS } from '../constants';
import { isAllowedOriginStrictly, withClientSealHeaders } from '../utils/clientSecurity';

export interface NextAccountUser {
  uid: string;
  username: string;
  name: string;
  email?: string;
  avatar?: string;
}

interface NextLoginModalProps {
  onLoginSuccess: (user: NextAccountUser) => void;
  onClose?: () => void;
  isOpen: boolean;
  brightness?: number;
  isSwitchAccount?: boolean;
  externalError?: string | null;
}

async function safeParseJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  if (!text) {
    throw new Error(`Empty response from server (HTTP ${res.status}).`);
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    const cleanSnippet = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140);
    throw new Error(
      cleanSnippet || `Server returned an unexpected response (HTTP ${res.status}).`,
    );
  }
}

export default function NextLoginModal({
  onLoginSuccess: _onLoginSuccess,
  onClose,
  isOpen,
  brightness = DEFAULT_ROBOT_BRIGHTNESS,
  isSwitchAccount = false,
  externalError = null,
}: NextLoginModalProps) {
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (externalError) {
      setError(externalError);
    }
  }, [externalError]);

  useEffect(() => {
    if (!isOpen) return;
    try {
      const params = new URLSearchParams(window.location.search);
      const authError = params.get('auth_error');
      if (authError) {
        setError(authError);
        params.delete('auth_error');
        const nextUrl =
          window.location.pathname +
          (params.toString() ? `?${params.toString()}` : '') +
          window.location.hash;
        window.history.replaceState({}, '', nextUrl);
      }
    } catch {
      // ignore URL parsing errors
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleContinueWithNext = async () => {
    setIsLoading(true);
    setError(null);

    try {
      sessionStorage.removeItem('nexto_skip_auto_sso');
    } catch {
      // ignore storage errors
    }

    try {
      const origin = encodeURIComponent(window.location.origin);
      const res = await fetch(`/api/auth/next/url?origin=${origin}`, {
        credentials: 'include',
        headers: withClientSealHeaders(),
      });
      const data = await safeParseJson<{ url?: string; error?: string }>(res);
      if (!res.ok || !data.url) {
        throw new Error(data.error || 'Could not start Next sign-in. Please try again.');
      }

      try {
        if (window.self !== window.top && window.parent) {
          let targetOrigin = 'https://next-nexto.vercel.app';
          try {
            if (document.referrer) {
              const refOrigin = new URL(document.referrer).origin;
              if (isAllowedOriginStrictly(refOrigin)) {
                targetOrigin = refOrigin;
              }
            }
          } catch {
            // keep default Next origin
          }
          window.parent.postMessage({ type: 'NEXTO_AUTH_REQUEST', url: data.url }, targetOrigin);
        }
      } catch {
        // ignore cross-origin postMessage errors
      }

      // Navigate in the same frame/WebView cleanly without window.open or target="_blank"
      window.location.assign(data.url);
    } catch (err) {
      setIsLoading(false);
      setError(err instanceof Error ? err.message : 'Failed to connect with Next.');
    }
  };

  return (
    <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center z-[100] p-4">
      <div className="bg-white rounded-3xl shadow-2xl w-full max-w-sm overflow-hidden border border-slate-200 relative">
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="absolute top-3 right-3 z-20 p-1.5 rounded-full bg-white/85 hover:bg-white text-slate-500 hover:text-slate-800 border border-slate-200/80 shadow-sm transition-colors cursor-pointer"
            aria-label="Close sign in"
          >
            <X size={16} />
          </button>
        )}

        <div className="relative h-56 w-full bg-gradient-to-b from-sky-50 via-blue-50/50 to-white border-b border-slate-100 flex items-center justify-center">
          <ErrorBoundary fallback={<NextoLogo className="w-16 h-16" brightness={brightness} />}>
            <NextoRobot3D
              state={isLoading ? 'thinking' : 'idle'}
              brightness={brightness}
              enableOrbit={false}
              cameraDistance={4.4}
              cameraY={1.56}
              targetY={1.34}
            />
          </ErrorBoundary>
        </div>

        <div className="p-6 space-y-4">
          <div className="text-center space-y-1">
            <div className="flex items-center justify-center gap-1.5">
              <NextoLogo className="w-5 h-5" brightness={brightness} />
              <h2 className="text-lg font-bold text-slate-900 tracking-tight">
                {isSwitchAccount ? 'Switch Next account' : 'Sign in to Nexto'}
              </h2>
            </div>
            <p className="text-xs text-slate-500 max-w-xs mx-auto">
              Use your Next account to continue to Nexto AI.
            </p>
          </div>

          {error && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-600 text-xs text-center font-medium leading-relaxed">
              {error}
            </div>
          )}

          <div className="space-y-3 pt-1">
            <button
              type="button"
              disabled={isLoading}
              onClick={handleContinueWithNext}
              className="w-full py-3.5 px-4 bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white rounded-xl font-semibold text-sm shadow-sm hover:shadow transition-all flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
            >
              {isLoading ? (
                <Loader2 size={17} className="animate-spin" />
              ) : (
                <LogIn size={17} />
              )}
              <span>Continue with Next</span>
              <ArrowRight size={14} className="opacity-75 ml-auto" />
            </button>

            <p className="text-center text-[11px] text-slate-400">
              next-nexto.vercel.app
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
