import React, { useState } from 'react';
import { ExternalLink, ShieldCheck, Sparkles, UserCheck, Loader2 } from 'lucide-react';
import NextoLogo from './NextoLogo';

interface NextLoginModalProps {
  onLoginSuccess: (user: { uid: string; username: string; name: string; email?: string }) => void;
  isOpen: boolean;
}

export default function NextLoginModal({ onLoginSuccess, isOpen }: NextLoginModalProps) {
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showCustomDemo, setShowCustomDemo] = useState(false);
  const [customUsername, setCustomUsername] = useState('mamun_next');
  const [customName, setCustomName] = useState('Abdullah Al Mamun');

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
        // Fallback to direct redirect if popup blocked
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

      // Poll in case popup closes without messaging
      const checkClosed = setInterval(() => {
        if (popup.closed) {
          clearInterval(checkClosed);
          window.removeEventListener('message', handleMessage);
          setIsLoading(false);
          // Verify session via API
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

  const handleDemoLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/auth/demo-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: customUsername.trim() || 'mamun_next',
          name: customName.trim() || 'Abdullah Al Mamun',
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.user) {
        throw new Error(data.error || 'Demo login failed.');
      }
      setIsLoading(false);
      onLoginSuccess(data.user);
    } catch (err) {
      setIsLoading(false);
      setError(err instanceof Error ? err.message : 'Demo login failed.');
    }
  };

  return (
    <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-md flex items-center justify-center z-[100] p-4">
      <div className="bg-white rounded-3xl shadow-2xl w-full max-w-md overflow-hidden border border-slate-200 animate-in fade-in zoom-in-95 duration-200">
        {/* Header gradient banner */}
        <div className="bg-gradient-to-r from-slate-900 via-indigo-950 to-blue-950 p-6 text-white text-center relative">
          <div className="absolute top-3 right-3 px-2.5 py-1 rounded-full bg-white/10 text-[10px] font-semibold text-sky-300 tracking-wide uppercase flex items-center gap-1">
            <ShieldCheck size={12} /> Secure SSO
          </div>

          <div className="w-16 h-16 mx-auto mb-3 rounded-2xl bg-white/10 border border-white/20 flex items-center justify-center shadow-inner">
            <NextoLogo className="w-10 h-10 text-white" />
          </div>

          <h2 className="text-xl font-bold tracking-tight">Welcome to Nexto AI</h2>
          <p className="text-xs text-slate-300 mt-1 max-w-xs mx-auto">
            Log in with your official Next account to access Nexto AI workspace and assistant.
          </p>
        </div>

        {/* Content body */}
        <div className="p-6 space-y-5">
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
              className="w-full py-3.5 px-5 bg-gradient-to-r from-blue-600 via-indigo-600 to-blue-700 hover:from-blue-700 hover:to-indigo-800 text-white rounded-2xl font-bold text-sm shadow-lg hover:shadow-xl transition-all flex items-center justify-center gap-2.5 disabled:opacity-60 cursor-pointer"
            >
              {isLoading ? (
                <Loader2 size={18} className="animate-spin" />
              ) : (
                <Sparkles size={18} className="text-sky-200" />
              )}
              <span>Continue with Next (Next SSO)</span>
              <ExternalLink size={15} className="opacity-70 ml-auto" />
            </button>

            <div className="text-center">
              <a
                href="https://next-nexto.vercel.app"
                target="_blank"
                rel="noreferrer"
                className="text-[11px] text-slate-400 hover:text-blue-600 underline transition-colors"
              >
                Visit official Next Website (next-nexto.vercel.app)
              </a>
            </div>
          </div>

          {/* Divider */}
          <div className="relative flex py-1 items-center">
            <div className="flex-grow border-t border-slate-200"></div>
            <span className="flex-shrink mx-3 text-xs text-slate-400 font-medium">or quick test login</span>
            <div className="flex-grow border-t border-slate-200"></div>
          </div>

          {!showCustomDemo ? (
            <button
              type="button"
              onClick={() => setShowCustomDemo(true)}
              className="w-full py-2.5 px-4 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <UserCheck size={15} className="text-slate-500" />
              <span>Instant Next Demo Account Login</span>
            </button>
          ) : (
            <form onSubmit={handleDemoLogin} className="space-y-3 p-3.5 bg-slate-50 border border-slate-200 rounded-2xl">
              <div className="text-xs font-bold text-slate-700">Custom Next Account Info:</div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Username (e.g. mamun_next)</label>
                <input
                  type="text"
                  value={customUsername}
                  onChange={(e) => setCustomUsername(e.target.value)}
                  className="w-full bg-white border border-slate-300 rounded-lg px-3 py-1.5 text-xs text-slate-800 focus:outline-none focus:border-blue-500"
                  required
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Full Name</label>
                <input
                  type="text"
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  className="w-full bg-white border border-slate-300 rounded-lg px-3 py-1.5 text-xs text-slate-800 focus:outline-none focus:border-blue-500"
                  required
                />
              </div>
              <button
                type="submit"
                disabled={isLoading}
                className="w-full py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 shadow cursor-pointer"
              >
                {isLoading ? <Loader2 size={14} className="animate-spin" /> : <UserCheck size={14} />}
                <span>Login with this Profile</span>
              </button>
            </form>
          )}

          <div className="text-[11px] text-slate-400 text-center leading-relaxed">
            By continuing, you authorize Nexto AI to access your Next account username & profile details.
          </div>
        </div>
      </div>
    </div>
  );
}
