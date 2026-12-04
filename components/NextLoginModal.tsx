import React, { useState } from 'react';
import { ExternalLink, Sparkles, Loader2 } from 'lucide-react';
import NextoLogo from './NextoLogo';

interface NextLoginModalProps {
  onLoginSuccess: (user: { uid: string; username: string; name: string; email?: string }) => void;
  isOpen: boolean;
}

export default function NextLoginModal({ onLoginSuccess, isOpen }: NextLoginModalProps) {
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleContinueWithNext = async () => {
    setIsLoading(true);
    setError(null);
    try {
      const origin = encodeURIComponent(window.location.origin);
      const res = await fetch(`/api/auth/next/url?origin=${origin}`);
      const data = await res.json();
      if (!res.ok || !data.url) {
        throw new Error(data.error || 'Failed to initialize Next SSO authorization.');
      }

      const popup = window.open(data.url, 'next_sso_popup', 'width=620,height=720');
      if (!popup) {
        window.location.href = data.url;
        return;
      }

      const handleMessage = (event: MessageEvent) => {
        if (event.data?.type === 'NEXT_SSO_SUCCESS' && event.data?.user) {
          window.removeEventListener('message', handleMessage);
          try {
            popup.close();
          } catch {
            // ignore
          }
          setIsLoading(false);
          onLoginSuccess(event.data.user);
        } else if (event.data?.type === 'NEXT_SSO_ERROR') {
          window.removeEventListener('message', handleMessage);
          try {
            popup.close();
          } catch {
            // ignore
          }
          setIsLoading(false);
          setError(event.data.error || 'Authentication failed.');
        }
      };

      window.addEventListener('message', handleMessage);

      const checkClosed = setInterval(() => {
        if (popup.closed) {
          clearInterval(checkClosed);
          window.removeEventListener('message', handleMessage);
          setIsLoading(false);
          fetch('/api/auth/me')
            .then((r) => r.json())
            .then((resData) => {
              if (resData?.user) {
                onLoginSuccess(resData.user);
              }
            })
            .catch(() => {});
        }
      }, 500);
    } catch (err) {
      setIsLoading(false);
      setError(err instanceof Error ? err.message : 'Failed to connect with Next SSO.');
    }
  };

  return (
    <div className="fixed inset-0 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center z-[100] p-4">
      <div className="bg-white rounded-3xl shadow-2xl w-full max-w-sm overflow-hidden border border-slate-200 animate-in fade-in zoom-in-95 duration-200">
        {/* Clean minimal header matching app theme */}
        <div className="p-6 pb-2 text-center relative">
          <div className="w-14 h-14 mx-auto mb-3 rounded-2xl bg-blue-50 border border-blue-100 flex items-center justify-center shadow-sm">
            <NextoLogo className="w-8 h-8 text-blue-600" />
          </div>

          <h2 className="text-lg font-bold text-slate-900 tracking-tight">Nexto AI Authentication</h2>
          <p className="text-xs text-slate-500 mt-1 max-w-xs mx-auto">
            Log in with your official Next account to continue.
          </p>
        </div>

        {/* Content body */}
        <div className="p-6 pt-4 space-y-4">
          {error && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-600 text-xs text-center font-medium">
              {error}
            </div>
          )}

          <div className="space-y-3">
            <button
              type="button"
              disabled={isLoading}
              onClick={handleContinueWithNext}
              className="w-full py-3 px-4 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-bold text-xs shadow-md hover:shadow-lg transition-all flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
            >
              {isLoading ? (
                <Loader2 size={16} className="animate-spin" />
              ) : (
                <Sparkles size={16} className="text-sky-200" />
              )}
              <span>Continue with Next</span>
              <ExternalLink size={14} className="opacity-70 ml-auto" />
            </button>

            <div className="text-center">
              <a
                href="https://next-nexto.vercel.app"
                target="_blank"
                rel="noreferrer"
                className="text-[11px] text-slate-400 hover:text-blue-600 underline transition-colors"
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
