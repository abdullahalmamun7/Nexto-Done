import React, { useMemo } from 'react';
import { ArrowRight, CheckCircle2, Layers } from 'lucide-react';
import NextoLogo from './NextoLogo';

interface VercelIntegrationLandingProps {
  mode: 'configure' | 'import';
  onOpenCodeIDE: () => void;
  onGoHome: () => void;
}

const VercelIntegrationLanding: React.FC<VercelIntegrationLandingProps> = ({
  mode,
  onOpenCodeIDE,
  onGoHome,
}) => {
  const details = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    return {
      configurationId: params.get('configurationId'),
      installationId: params.get('installation_id'),
      teamId: params.get('teamId'),
      returnUrl: params.get('return'),
    };
  }, []);

  const safeReturnUrl = useMemo(() => {
    if (!details.returnUrl) return null;
    try {
      const parsed = new URL(details.returnUrl);
      if (parsed.protocol === 'https:' && (parsed.hostname === 'vercel.com' || parsed.hostname.endsWith('.vercel.com'))) {
        return parsed.toString();
      }
      return null;
    } catch {
      return null;
    }
  }, [details.returnUrl]);

  return (
    <div className="min-h-screen bg-[#0B0F19] text-slate-100 flex items-center justify-center p-4">
      <div className="w-full max-w-lg rounded-2xl bg-[#0F172A] border border-slate-800 shadow-2xl p-6 space-y-5">
        <div className="flex items-center gap-3">
          <NextoLogo className="w-10 h-10" />
          <div>
            <h1 className="text-lg font-bold text-white">
              {mode === 'configure'
                ? 'Nexto AI — Vercel Integration Connected'
                : 'Import Resources to Nexto Code'}
            </h1>
            <p className="text-xs text-slate-400">
              {mode === 'configure'
                ? 'Manage deployments, environment variables, and custom subdomains inside Nexto Code.'
                : 'Open Nexto Code to connect your Vercel projects and deploy directly from the browser.'}
            </p>
          </div>
        </div>

        <div className="rounded-xl bg-slate-950 border border-slate-800 p-4 space-y-2 text-xs">
          <div className="flex items-center gap-2 text-emerald-300 font-semibold">
            <CheckCircle2 size={15} />
            <span>Integration Ready</span>
          </div>
          {(details.configurationId || details.installationId) && (
            <div className="text-slate-400 font-mono text-[11px] break-all">
              ID: {details.configurationId || details.installationId}
            </div>
          )}
          {details.teamId && (
            <div className="text-slate-400 font-mono text-[11px] break-all">
              Team: {details.teamId}
            </div>
          )}
          <div className="text-slate-400 pt-1 leading-relaxed">
            Launch <strong>Nexto Code</strong> and click the <strong>Vercel</strong> button in the top toolbar to check subdomain availability, deploy your project, update environment variables, and attach custom domains.
          </div>
        </div>

        <div className="flex flex-wrap gap-2.5">
          <button
            type="button"
            onClick={onOpenCodeIDE}
            className="flex-1 min-w-[180px] py-2.5 px-4 rounded-xl bg-white hover:bg-slate-200 text-slate-950 font-bold text-xs flex items-center justify-center gap-2 transition-colors"
          >
            <Layers size={14} />
            <span>Open Nexto Code</span>
            <ArrowRight size={14} />
          </button>
          <button
            type="button"
            onClick={onGoHome}
            className="py-2.5 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold text-xs transition-colors"
          >
            Go to Home
          </button>
          {safeReturnUrl && (
            <a
              href={safeReturnUrl}
              className="py-2.5 px-4 rounded-xl border border-slate-700 hover:bg-slate-800 text-sky-300 font-semibold text-xs transition-colors"
            >
              Back to Vercel
            </a>
          )}
        </div>
      </div>
    </div>
  );
};

export default VercelIntegrationLanding;
