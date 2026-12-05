import React, { useState, useEffect, useRef } from 'react';
import { ExternalLink, Loader2, LogIn } from 'lucide-react';
import NextoRobot3D from './NextoRobot3D';
import NextoLogo from './NextoLogo';
import { DEFAULT_ROBOT_BRIGHTNESS } from '../constants';

export interface NextAccountUser {
  uid: string;
  username: string;
  name: string;
  email?: string;
}

interface NextLoginModalProps {
  onLoginSuccess: (user: NextAccountUser) => void;
  isOpen: boolean;
  brightness?: number;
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
  onLoginSuccess,
  isOpen,
  brightness = DEFAULT_ROBOT_BRIGHTNESS,
}: NextLoginModalProps) {
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pollTimerRef = useRef<number | null>(null);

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

    return () => {
      if (pollTimerRef.current) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const handleContinueWithNext = async () => {
    setIsLoading(true);
    setError(null);

    let popup: Window | null = null;
    try {
      popup = window.open('about:blank', 'next_sso_popup', 'width=560,height=700');

      const origin = encodeURIComponent(window.location.origin);
      const res = await fetch(`/api/auth/next/url?origin=${origin}`, {
        credentials: 'include',
      });
      const data = await safeParseJson<{ url?: string; error?: string }>(res);
      if (!res.ok || !data.url) {
        if (popup && !popup.closed) popup.close();
        throw new Error(data.error || 'Could not start Next sign-in. Please try again.');
      }

      if (!popup || popup.closed) {
        window.location.href = data.url;
        return;
      }

      const handleMessage = (event: MessageEvent) => {
        if (event.origin !== window.location.origin) return;
        const payload = event.data as {
          type?: string;
          user?: NextAccountUser;
          error?: string;
        };

        if (payload?.type === 'NEXT_SSO_SUCCESS' && payload.user) {
          cleanup();
          setIsLoading(false);
          onLoginSuccess(payload.user);
        } else if (payload?.type === 'NEXT_SSO_ERROR') {
          cleanup();
          setIsLoading(false);
          setError(payload.error || 'Authentication failed. Please try again.');
        }
      };

      const cleanup = () => {
        window.removeEventListener('message', handleMessage);
        if (pollTimerRef.current) {
          window.clearInterval(pollTimerRef.current);
          pollTimerRef.current = null;
        }
        try {
          if (popup && !popup.closed) popup.close();
        } catch {
          // ignore
        }
      };

      window.addEventListener('message', handleMessage);
      popup.location.href = data.url;

      pollTimerRef.current = window.setInterval(() => {
        if (popup && popup.closed) {
          cleanup();
          fetch('/api/auth/me', { credentials: 'include' })
            .then((r) => safeParseJson<{ user?: NextAccountUser | null }>(r))
            .then((me) => {
              if (me?.user) {
                onLoginSuccess(me.user);
              }
            })
            .catch(() => {})
            .finally(() => {
              setIsLoading(false);
            });
        }
      }, 500);
    } catch (err) {
      if (popup && !popup.closed) {
        try {
          popup.close();
        } catch {
          // ignore
        }
      }
      setIsLoading(false);
      setError(err instanceof Error ? err.message : 'Failed to connect with Next.');
    }
  };

  return (
    <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center z-[100] p-4">
      <div className="bg-white rounded-3xl shadow-2xl w-full max-w-sm overflow-hidden border border-slate-200">
        {/* Clean Robot Stage matching app's sky/white theme */}
        <div className="relative h-56 w-full bg-gradient-to-b from-sky-50 via-blue-50/50 to-white border-b border-slate-100">
          <NextoRobot3D
            state={isLoading ? 'thinking' : 'idle'}
            brightness={brightness}
            enableOrbit={false}
            cameraDistance={4.4}
            cameraY={1.56}
            targetY={1.34}
          />
        </div>

        {/* Clean Content Body */}
        <div className="p-6 space-y-4">
          <div className="text-center space-y-1">
            <div className="flex items-center justify-center gap-1.5">
              <NextoLogo className="w-5 h-5" brightness={brightness} />
              <h2 className="text-lg font-bold text-slate-900 tracking-tight">Sign in to Nexto</h2>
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
              <ExternalLink size={14} className="opacity-75 ml-auto" />
            </button>

            <div className="text-center">
              <a
                href="https://next-nexto.vercel.app"
                target="_blank"
                rel="noreferrer"
                className="text-[11px] text-slate-400 hover:text-blue-600 transition-colors"
              >
                next-nexto.vercel.app
              </a>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
