import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Crosshair,
  ExternalLink,
  Maximize2,
  Minimize2,
  Monitor,
  Package,
  Plus,
  RefreshCw,
  Smartphone,
  Tablet,
  Terminal,
  Trash2,
} from 'lucide-react';
import type { ConsoleEntry, SelectedPreviewElement } from '../../types';
import {
  analyzeWorkspaceDiagnostics,
  buildPreviewSrcDoc,
  parsePackageJson,
  updatePackageJsonDependency,
} from '../../utils/codePreviewBuilder';
import NextoLogo from '../NextoLogo';

interface LivePreviewPaneProps {
  files: Record<string, string>;
  refreshKey: number;
  consoleEntries: ConsoleEntry[];
  inspectMode: boolean;
  onToggleInspectMode: () => void;
  onSelectElement: (element: SelectedPreviewElement) => void;
  onAddConsoleEntry: (entry: Omit<ConsoleEntry, 'id' | 'timestamp'>) => void;
  onClearConsole: () => void;
  onFixErrorWithAI: (errorSummary: string) => void;
  onUpdateWorkspaceFiles: (nextFiles: Record<string, string>) => void;
  onTriggerRefresh: () => void;
  onOpenPublishModal: () => void;
}

type ViewportSize = 'desktop' | 'tablet' | 'mobile';
type DrawerTab = 'console' | 'terminal' | 'packages';

interface TerminalLine {
  id: string;
  kind: 'cmd' | 'out' | 'err' | 'ok';
  text: string;
}

const POPULAR_PACKAGES = [
  'recharts',
  'framer-motion',
  'canvas-confetti',
  'zustand',
  'date-fns',
  'three',
  'axios',
  'clsx',
];

const PACKAGE_NAME_RE = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/i;

const LivePreviewPane: React.FC<LivePreviewPaneProps> = ({
  files,
  refreshKey,
  consoleEntries,
  inspectMode,
  onToggleInspectMode,
  onSelectElement,
  onAddConsoleEntry,
  onClearConsole,
  onFixErrorWithAI,
  onUpdateWorkspaceFiles,
  onTriggerRefresh,
  onOpenPublishModal,
}) => {
  const [viewport, setViewport] = useState<ViewportSize>('desktop');
  const [manualReloadKey, setManualReloadKey] = useState(0);
  const [showDrawer, setShowDrawer] = useState(false);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('console');
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Terminal state
  const [terminalInput, setTerminalInput] = useState('');
  const [terminalHistory, setTerminalHistory] = useState<TerminalLine[]>([
    {
      id: 'init-1',
      kind: 'ok',
      text: 'Nexto Workspace Shell ready. Type "help", "npm install <pkg>", "npm run check", or "npm run build".',
    },
  ]);

  // Packages state
  const [pkgInput, setPkgInput] = useState('');

  const iframeRef = useRef<HTMLIFrameElement>(null);
  const termScrollRef = useRef<HTMLDivElement>(null);

  const srcDoc = useMemo(() => buildPreviewSrcDoc(files), [files]);
  const installedDeps = useMemo(() => parsePackageJson(files), [files]);

  useEffect(() => {
    const win = iframeRef.current?.contentWindow;
    if (win) {
      win.postMessage({ type: 'NEXTO_INSPECT_MODE', enabled: inspectMode }, '*');
    }
  }, [inspectMode, refreshKey, manualReloadKey, isFullscreen]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (!iframeRef.current?.contentWindow || event.source !== iframeRef.current.contentWindow) {
        return;
      }
      const data = event.data as {
        type?: string;
        level?: string;
        text?: string;
        element?: SelectedPreviewElement;
      } | null;
      if (!data) return;

      if (data.type === 'NEXTO_PREVIEW_CONSOLE') {
        const level = (['log', 'info', 'warn', 'error'].includes(String(data.level))
          ? data.level
          : 'log') as ConsoleEntry['level'];
        onAddConsoleEntry({
          level,
          text: String(data.text || '').slice(0, 1200),
        });
      } else if (data.type === 'NEXTO_ELEMENT_SELECTED' && data.element) {
        onSelectElement(data.element);
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [onAddConsoleEntry, onSelectElement]);

  useEffect(() => {
    if (termScrollRef.current && showDrawer && drawerTab === 'terminal') {
      termScrollRef.current.scrollTop = termScrollRef.current.scrollHeight;
    }
  }, [terminalHistory, showDrawer, drawerTab]);

  const appendTerminal = (kind: TerminalLine['kind'], text: string) => {
    setTerminalHistory((prev) => [
      ...prev.slice(-120),
      { id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, kind, text },
    ]);
  };

  const handleInstallPkg = (rawName: string) => {
    const clean = rawName.trim().split('@').length > 1 && !rawName.startsWith('@')
      ? rawName.trim().split('@')[0]
      : rawName.trim();
    if (!clean || !PACKAGE_NAME_RE.test(clean)) {
      appendTerminal('err', `Invalid package name: "${rawName}"`);
      return;
    }
    const nextFiles = updatePackageJsonDependency(files, clean, 'install', 'latest');
    onUpdateWorkspaceFiles(nextFiles);
    onTriggerRefresh();
    appendTerminal('ok', `+ added ${clean}@latest to package.json (preview CDN ready)`);
  };

  const handleRemovePkg = (pkgName: string) => {
    if (pkgName === 'react' || pkgName === 'react-dom') {
      appendTerminal('err', `Cannot uninstall core runtime package "${pkgName}".`);
      return;
    }
    const nextFiles = updatePackageJsonDependency(files, pkgName, 'uninstall');
    onUpdateWorkspaceFiles(nextFiles);
    onTriggerRefresh();
    appendTerminal('out', `- removed ${pkgName} from package.json`);
  };

  const runTerminalCommand = (rawCmd: string) => {
    const cmd = rawCmd.trim();
    if (!cmd) return;
    appendTerminal('cmd', `$ ${cmd}`);

    const parts = cmd.split(/\s+/);
    const bin = parts[0].toLowerCase();

    if (bin === 'clear') {
      setTerminalHistory([]);
      return;
    }

    if (bin === 'help') {
      appendTerminal(
        'out',
        [
          'Available workspace commands:',
          '  ls                      List workspace files',
          '  cat <path>              Print file contents',
          '  touch <path>            Create an empty file',
          '  rm <path>               Delete a file',
          '  npm install <pkg>       Add npm package to package.json & preview',
          '  npm uninstall <pkg>     Remove npm package',
          '  npm run check / tsc     Run static syntax & import diagnostics',
          '  npm run build           Verify production preview bundle',
          '  clear                   Clear terminal output',
        ].join('\n'),
      );
      return;
    }

    if (bin === 'ls') {
      const list = Object.keys(files).sort();
      appendTerminal('out', list.length ? list.join('\n') : '(empty workspace)');
      return;
    }

    if (bin === 'cat') {
      const target = (parts[1] || '').replace(/^\/+/, '');
      if (!target || files[target] === undefined) {
        appendTerminal('err', `cat: ${target || '<path>'}: No such file`);
      } else {
        appendTerminal('out', files[target].slice(0, 3000));
      }
      return;
    }

    if (bin === 'touch') {
      const target = (parts[1] || '').replace(/\\/g, '/').replace(/^\/+/, '');
      if (!target || target.includes('..')) {
        appendTerminal('err', 'touch: Invalid file path');
      } else if (files[target] === undefined) {
        onUpdateWorkspaceFiles({ ...files, [target]: '' });
        appendTerminal('ok', `Created ${target}`);
      } else {
        appendTerminal('out', `${target} already exists`);
      }
      return;
    }

    if (bin === 'rm') {
      const target = (parts[1] || '').replace(/^\/+/, '');
      if (!target || files[target] === undefined) {
        appendTerminal('err', `rm: ${target || '<path>'}: No such file`);
      } else {
        const next = { ...files };
        delete next[target];
        onUpdateWorkspaceFiles(next);
        onTriggerRefresh();
        appendTerminal('ok', `Deleted ${target}`);
      }
      return;
    }

    if ((bin === 'npm' || bin === 'bun' || bin === 'yarn') && (parts[1] === 'install' || parts[1] === 'i' || parts[1] === 'add')) {
      const pkgs = parts.slice(2).filter((p) => !p.startsWith('-'));
      if (pkgs.length === 0) {
        appendTerminal('ok', `Verified ${Object.keys(installedDeps).length} dependencies in package.json`);
        return;
      }
      let nextFiles = files;
      for (const pkg of pkgs) {
        if (!PACKAGE_NAME_RE.test(pkg)) {
          appendTerminal('err', `Invalid package specifier: ${pkg}`);
          continue;
        }
        nextFiles = updatePackageJsonDependency(nextFiles, pkg, 'install', 'latest');
        appendTerminal('ok', `+ added ${pkg}@latest`);
      }
      onUpdateWorkspaceFiles(nextFiles);
      onTriggerRefresh();
      return;
    }

    if ((bin === 'npm' || bin === 'bun') && (parts[1] === 'uninstall' || parts[1] === 'remove' || parts[1] === 'rm')) {
      const pkg = parts[2];
      if (!pkg) {
        appendTerminal('err', 'Specify a package name to remove.');
      } else {
        handleRemovePkg(pkg);
      }
      return;
    }

    if (
      cmd === 'npm run check' ||
      cmd === 'npx tsc' ||
      cmd === 'tsc' ||
      cmd === 'npm test'
    ) {
      const diags = analyzeWorkspaceDiagnostics(files);
      if (diags.length === 0) {
        appendTerminal('ok', `0 errors across ${Object.keys(files).length} workspace files.`);
      } else {
        appendTerminal(
          'err',
          diags.map((d) => `${d.file}:${d.line} [${d.severity}] ${d.message}`).join('\n'),
        );
      }
      return;
    }

    if (cmd === 'npm run build' || cmd === 'vite build') {
      const diags = analyzeWorkspaceDiagnostics(files).filter((d) => d.severity === 'error');
      if (diags.length > 0) {
        appendTerminal(
          'err',
          `Build failed with ${diags.length} error(s):\n` +
            diags.map((d) => `  ${d.file}:${d.line} - ${d.message}`).join('\n'),
        );
        return;
      }
      const bundle = buildPreviewSrcDoc(files);
      const kb = (bundle.length / 1024).toFixed(1);
      appendTerminal(
        'ok',
        `Build succeeded: bundled ${Object.keys(files).length} files -> standalone preview (${kb} KB).`,
      );
      return;
    }

    appendTerminal('err', `Unknown command "${cmd}". Type "help" to see supported commands.`);
  };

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

  const containerClasses = isFullscreen
    ? 'fixed inset-0 z-[115] flex flex-col bg-[#0B0F19]'
    : 'flex flex-col h-full bg-[#0B0F19] min-w-0 w-full';

  return (
    <div className={containerClasses}>
      {/* Preview Toolbar */}
      <div className="flex items-center justify-between px-2.5 min-h-[40px] border-b border-slate-800 bg-[#0F172A] gap-2">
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

          <div className="w-px h-4 bg-slate-800 mx-0.5" />

          <button
            type="button"
            onClick={onToggleInspectMode}
            className={`px-2 py-1 rounded-md text-[11px] font-medium flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 ${
              inspectMode
                ? 'bg-blue-600 text-white'
                : 'text-slate-400 hover:text-white hover:bg-slate-800'
            }`}
            title="Select element in preview to edit with AI"
          >
            <Crosshair size={13} />
            <span className="hidden sm:inline">{inspectMode ? 'Selecting' : 'Select'}</span>
          </button>
        </div>

        <div className="flex items-center gap-1">
          {latestError && (
            <button
              type="button"
              onClick={() => onFixErrorWithAI(latestError.text)}
              className="px-2 py-1 rounded-md bg-rose-600/20 hover:bg-rose-600/30 border border-rose-500/40 text-rose-200 text-[11px] font-medium flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors"
              title="Ask Nexto Code to fix this error"
            >
              <NextoLogo className="w-4 h-4" />
              <span>Fix Error</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              if (showDrawer && drawerTab === 'console') {
                setShowDrawer(false);
              } else {
                setDrawerTab('console');
                setShowDrawer(true);
              }
            }}
            className={`px-2 py-1 rounded-md text-[11px] font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
              showDrawer
                ? 'bg-slate-800 text-white border border-slate-700'
                : 'text-slate-400 hover:text-white hover:bg-slate-800 border border-transparent'
            }`}
          >
            <Terminal size={13} />
            <span className="hidden sm:inline">Console</span>
            {errorCount > 0 && (
              <span className="px-1.5 py-0.2 bg-rose-500 text-white rounded text-[10px] tabular-nums font-semibold">
                {errorCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={onOpenPublishModal}
            className="px-2 py-1 rounded-md text-[11px] font-medium text-slate-300 hover:text-white hover:bg-slate-800 flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors"
            title="Publish or open standalone preview"
          >
            <ExternalLink size={13} />
            <span className="hidden md:inline">Share</span>
          </button>

          <button
            type="button"
            onClick={() => setIsFullscreen((f) => !f)}
            className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
            title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen Preview'}
          >
            {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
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
      <div className="flex-1 min-h-0 bg-slate-950 flex justify-center overflow-hidden relative">
        <iframe
          ref={iframeRef}
          key={`${refreshKey}-${manualReloadKey}`}
          title="Nexto Code Live Preview"
          sandbox="allow-scripts allow-modals allow-forms"
          srcDoc={srcDoc}
          onLoad={() => {
            if (inspectMode && iframeRef.current?.contentWindow) {
              iframeRef.current.contentWindow.postMessage({ type: 'NEXTO_INSPECT_MODE', enabled: true }, '*');
            }
          }}
          className={`h-full bg-white transition-all duration-200 ${frameWidthClass}`}
        />
      </div>

      {/* Bottom Drawer: Console / Terminal / Packages */}
      {showDrawer && (
        <div className="h-52 border-t border-slate-800 bg-[#090D16] flex flex-col">
          <div className="px-3 py-1.5 border-b border-slate-800 flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setDrawerTab('console')}
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors whitespace-nowrap ${
                  drawerTab === 'console' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Console {errorCount > 0 ? `(${errorCount})` : ''}
              </button>
              <button
                type="button"
                onClick={() => setDrawerTab('terminal')}
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors whitespace-nowrap ${
                  drawerTab === 'terminal' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Terminal
              </button>
              <button
                type="button"
                onClick={() => setDrawerTab('packages')}
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium flex items-center gap-1 transition-colors whitespace-nowrap ${
                  drawerTab === 'packages' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Package size={12} />
                <span>Packages ({Object.keys(installedDeps).length})</span>
              </button>
            </div>

            {drawerTab === 'console' && (
              <button
                type="button"
                onClick={onClearConsole}
                className="flex items-center gap-1 text-[11px] text-slate-400 hover:text-slate-200"
              >
                <Trash2 size={12} />
                <span>Clear</span>
              </button>
            )}
          </div>

          {drawerTab === 'console' && (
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
          )}

          {drawerTab === 'terminal' && (
            <div className="flex-1 flex flex-col min-h-0 font-mono text-[11.5px]">
              <div ref={termScrollRef} className="flex-1 overflow-y-auto p-2.5 space-y-1.5">
                {terminalHistory.map((item) => (
                  <pre
                    key={item.id}
                    className={`m-0 whitespace-pre-wrap break-all ${
                      item.kind === 'cmd'
                        ? 'text-blue-300 font-semibold'
                        : item.kind === 'err'
                          ? 'text-rose-300'
                          : item.kind === 'ok'
                            ? 'text-emerald-300'
                            : 'text-slate-300'
                    }`}
                  >
                    {item.text}
                  </pre>
                ))}
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  runTerminalCommand(terminalInput);
                  setTerminalInput('');
                }}
                className="border-t border-slate-800 px-3 py-1.5 flex items-center gap-2 bg-[#0B0F19]"
              >
                <span className="text-emerald-400 font-bold">$</span>
                <input
                  type="text"
                  value={terminalInput}
                  onChange={(e) => setTerminalInput(e.target.value)}
                  placeholder="npm install recharts | npm run check | npm run build | help"
                  className="flex-1 bg-transparent text-slate-100 placeholder-slate-600 focus:outline-none"
                />
              </form>
            </div>
          )}

          {drawerTab === 'packages' && (
            <div className="flex-1 overflow-y-auto p-3 space-y-3 text-xs">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (pkgInput.trim()) {
                    handleInstallPkg(pkgInput);
                    setPkgInput('');
                  }
                }}
                className="flex items-center gap-2"
              >
                <input
                  type="text"
                  value={pkgInput}
                  onChange={(e) => setPkgInput(e.target.value)}
                  placeholder="Install npm package (e.g. framer-motion, zustand)..."
                  className="flex-1 bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 font-mono focus:outline-none focus:border-blue-500"
                />
                <button
                  type="submit"
                  className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium flex items-center gap-1 whitespace-nowrap shrink-0"
                >
                  <Plus size={13} />
                  <span>Install</span>
                </button>
              </form>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-slate-500 mr-1">Quick add:</span>
                {POPULAR_PACKAGES.filter((p) => !installedDeps[p]).map((pkg) => (
                  <button
                    key={pkg}
                    type="button"
                    onClick={() => handleInstallPkg(pkg)}
                    className="px-2 py-0.5 rounded bg-slate-900 hover:bg-slate-800 border border-slate-800 text-[11px] font-mono text-slate-300 transition-colors"
                  >
                    + {pkg}
                  </button>
                ))}
              </div>

              <div className="space-y-1">
                {Object.entries(installedDeps).map(([name, ver]) => (
                  <div
                    key={name}
                    className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-slate-900/70 border border-slate-800/80 font-mono text-[11.5px]"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-slate-200 truncate">{name}</span>
                      <span className="text-slate-500 text-[11px]">{ver}</span>
                    </div>
                    {name !== 'react' && name !== 'react-dom' && (
                      <button
                        type="button"
                        onClick={() => handleRemovePkg(name)}
                        className="text-slate-500 hover:text-rose-400 text-[11px]"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default LivePreviewPane;
