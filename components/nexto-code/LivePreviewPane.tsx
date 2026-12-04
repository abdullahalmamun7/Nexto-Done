import React, { useEffect, useMemo, useState } from 'react';
import { Monitor, RefreshCw, Smartphone, Tablet, Terminal, Trash2 } from 'lucide-react';
import type { ConsoleEntry } from '../../types';
import { buildPreviewSrcDoc } from '../../utils/codePreviewBuilder';
import NextoLogo from '../NextoLogo';

interface LivePreviewPaneProps {
  files: Record<string, string>;
  refreshKey: number;
  consoleEntries: ConsoleEntry[];
  onAddConsoleEntry: (entry: Omit<ConsoleEntry, 'id' | 'timestamp'>) => void;
  onClearConsole: () => void;
  onFixErrorWithAI: (errorSummary: string) => void;
}

type ViewportSize = 'desktop' | 'tablet' | 'mobile';

const LivePreviewPane: React.FC<LivePreviewPaneProps> = ({
  files,
  refreshKey,
  consoleEntries,
  onAddConsoleEntry,
  onClearConsole,
  onFixErrorWithAI,
}) => {
  const [viewport, setViewport] = useState<ViewportSize>('desktop');
  const [manualReloadKey, setManualReloadKey] = useState(0);
  const [showConsole, setShowConsole] = useState(false);

  const srcDoc = useMemo(() => buildPreviewSrcDoc(files), [files]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; level?: string; text?: string } | null;
      if (!data || data.type !== 'NEXTO_PREVIEW_CONSOLE') return;
      const level = (['log', 'info', 'warn', 'error'].includes(String(data.level))
        ? data.level
        : 'log') as ConsoleEntry['level'];
      onAddConsoleEntry({
        level,
        text: String(data.text || ''),
      });
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [onAddConsoleEntry]);

  const errorCount = useMemo(
    () => consoleEntries.filter((e) => e.level === 'error').length,
    [consoleEntries],
  );

  const latestError = useMemo(
    () => [...consoleEntries].reverse().find((e) => e.level === 'error'),
    [consoleEntries],
  );

  const frameWidthClass =
    viewport === 'mobile'
      ? 'w-[375px] max-w-full shadow-2xl border-x border-slate-700'
      : viewport === 'tablet'
        ? 'w-[768px] max-w-full shadow-2xl border-x border-slate-700'
        : 'w-full';

  return (
    <div className="flex flex-col h-full bg-[#0B0F19] min-w-0">
      {/* Preview Toolbar */}
      <div className="flex items-center justify-between px-3 min-h-[40px] border-b border-slate-800 bg-[#0F172A] gap-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setViewport('desktop')}
            className={`p-1.5 rounded-md transition-colors ${
              viewport === 'desktop' ? 'bg-slate-800 text-blue-400' : 'text-slate-400 hover:text-white'
            }`}
            title="Desktop viewport"
          >
            <Monitor size={14} />
          </button>
          <button
            type="button"
            onClick={() => setViewport('tablet')}
            className={`p-1.5 rounded-md transition-colors ${
              viewport === 'tablet' ? 'bg-slate-800 text-blue-400' : 'text-slate-400 hover:text-white'
            }`}
            title="Tablet viewport"
          >
            <Tablet size={14} />
          </button>
          <button
            type="button"
            onClick={() => setViewport('mobile')}
            className={`p-1.5 rounded-md transition-colors ${
              viewport === 'mobile' ? 'bg-slate-800 text-blue-400' : 'text-slate-400 hover:text-white'
            }`}
            title="Mobile viewport"
          >
            <Smartphone size={14} />
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          {latestError && (
            <button
              type="button"
              onClick={() => onFixErrorWithAI(latestError.text)}
              className="px-2.5 py-1 rounded-md bg-rose-600/20 hover:bg-rose-600/30 border border-rose-500/40 text-rose-200 text-[11px] font-medium flex items-center gap-1 whitespace-nowrap transition-colors"
              title="Ask Nexto Code to fix this error"
            >
              <NextoLogo className="w-4 h-4" />
              <span>Fix Error</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowConsole((c) => !c)}
            className={`px-2 py-1 rounded-md text-[11px] font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap ${
              showConsole
                ? 'bg-slate-800 text-white border border-slate-700'
                : 'text-slate-400 hover:text-white hover:bg-slate-800 border border-transparent'
            }`}
          >
            <Terminal size={13} />
            <span>Console</span>
            {errorCount > 0 && (
              <span className="px-1.5 py-0.2 bg-rose-500 text-white rounded text-[10px] tabular-nums font-semibold">
                {errorCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setManualReloadKey((k) => k + 1)}
            className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
            title="Reload Preview"
          >
            <RefreshCw size={14} />
          </button>
        </div>
      </div>

      {/* Preview Iframe */}
      <div className="flex-1 min-h-0 bg-slate-950 flex justify-center overflow-hidden">
        <iframe
          key={`${refreshKey}-${manualReloadKey}`}
          title="Nexto Code Live Preview"
          sandbox="allow-scripts allow-modals allow-forms allow-same-origin"
          srcDoc={srcDoc}
          className={`h-full bg-white transition-all duration-200 ${frameWidthClass}`}
        />
      </div>

      {/* Console Drawer */}
      {showConsole && (
        <div className="h-44 border-t border-slate-800 bg-[#090D16] flex flex-col">
          <div className="px-3 py-1.5 border-b border-slate-800 flex items-center justify-between text-xs text-slate-400">
            <span className="font-mono font-semibold">Runtime Console</span>
            <button
              type="button"
              onClick={onClearConsole}
              className="flex items-center gap-1 text-[11px] text-slate-400 hover:text-slate-200"
            >
              <Trash2 size={12} />
              <span>Clear</span>
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-2 space-y-1 font-mono text-[11.5px]">
            {consoleEntries.length === 0 ? (
              <p className="text-slate-600 p-2">No console output yet.</p>
            ) : (
              consoleEntries.map((entry) => (
                <div
                  key={entry.id}
                  className={`px-2 py-1 rounded flex items-start justify-between gap-2 ${
                    entry.level === 'error'
                      ? 'bg-rose-500/10 text-rose-300 border border-rose-500/20'
                      : entry.level === 'warn'
                        ? 'bg-amber-500/10 text-amber-200 border border-amber-500/20'
                        : 'text-slate-300'
                  }`}
                >
                  <span className="break-all whitespace-pre-wrap">{entry.text}</span>
                  {entry.level === 'error' && (
                    <button
                      type="button"
                      onClick={() => onFixErrorWithAI(entry.text)}
                      className="px-1.5 py-0.5 rounded bg-rose-600 hover:bg-rose-500 text-white text-[10px] shrink-0"
                    >
                      Fix
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default LivePreviewPane;
