import React, { useState } from 'react';
import { ExternalLink, ShieldCheck, Sparkles, Loader2 } from 'lucide-react';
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
    <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-md flex items-center justify-center z-[100] p-4">
      <div className="bg-white rounded-3xl shadow-2xl w-full max-w-md overflow-hidden border border-slate-200 animate-in fade-in zoom-in-95 duration-200">
        {/* Header gradient banner */}
        <div className="bg-gradient-to-r from-slate-900 via-indigo-950 to-blue-950 p-6 text-white text-center relative">
          <div className="absolute top-3 right-3 px-2.5 py-1 rounded-full bg-white/10 text-[10px] font-semibold text-sky-300 tracking-wide uppercase flex items-center gap-1">
            <ShieldCheck size={12} /> Production SSO
          </div>

          <div className="w-16 h-16 mx-auto mb-3 rounded-2xl bg-white/10 border border-white/20 flex items-center justify-center shadow-inner">
            <NextoLogo className="w-10 h-10 text-white" />
          </div>

          <h2 className="text-xl font-bold tracking-tight">Nexto AI Authentication</h2>
          <p className="text-xs text-slate-300 mt-1 max-w-xs mx-auto">
            Please log in with your official Next account to securely access Nexto AI.
          </p>
        </div>

        {/* Content body */}
        <div className="p-6 space-y-5">
          {error && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-600 text-xs text-center font-medium">
              {error}
            </div>
          )}

          <div className="space-y-4">
            <button
              type="button"
              disabled={isLoading}
              onClick={handleContinueWithNext}
              className="w-full py-3.5 px-5 bg-gradient-to-r from-blue-600 via-indigo-600 to-blue-700 hover:from-blue-700 hover:to-indigo-800 text-white rounded-2xl font-bold text-sm shadow-lg hover:shadow-xl transition-all flex items-center justify-center gap-2.5 disabled:opacity-60 cursor-pointer"
            >
              {isLoading ? (
                <Loader2 size={18} className="animate-spin" />
              ) : (
                <Sparkles size={18} className="text-sky-200" />
              )}
              <span>Continue with Next</span>
              <ExternalLink size={15} className="opacity-70 ml-auto" />
            </button>

            <div className="text-center">
              <a
                href="https://next-nexto.vercel.app"
                target="_blank"
                rel="noreferrer"
                className="text-[11px] text-slate-400 hover:text-blue-600 underline transition-colors"
              >
                Official Next Website (next-nexto.vercel.app)
              </a>
            </div>
          </div>

          <div className="text-[11px] text-slate-400 text-center leading-relaxed border-t border-slate-100 pt-4">
            Secured with HMAC-SHA256 token signature verification via <code className="text-slate-600 font-mono">NEXT_SSO_SECRET</code>.
          </div>
        </div>
      </div>
    </div>
  );
}
