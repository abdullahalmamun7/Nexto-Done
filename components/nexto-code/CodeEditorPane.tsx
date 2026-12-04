import React, { useMemo, useRef, useState } from 'react';
import { Check, Copy, FileCode2, GitCompare, RotateCcw, WrapText, X } from 'lucide-react';

interface CodeEditorPaneProps {
  files: Record<string, string>;
  baselineFiles: Record<string, string>;
  openTabs: string[];
  activeFile: string | null;
  onSelectTab: (path: string) => void;
  onCloseTab: (path: string) => void;
  onChangeContent: (path: string, content: string) => void;
  onRevertFile: (path: string) => void;
}

interface DiffLine {
  type: 'same' | 'added' | 'removed';
  text: string;
}

function computeSimpleDiff(beforeText: string, afterText: string): DiffLine[] {
  const a = beforeText.split('\n');
  const b = afterText.split('\n');

  // Guard for very large files
  if (a.length * b.length > 160_000) {
    return [
      ...a.map((text) => ({ type: 'removed' as const, text })),
      ...b.map((text) => ({ type: 'added' as const, text })),
    ];
  }

  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));

  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }

  const result: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      result.push({ type: 'same', text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      result.push({ type: 'removed', text: a[i] });
      i++;
    } else {
      result.push({ type: 'added', text: b[j] });
      j++;
    }
  }
  while (i < m) {
    result.push({ type: 'removed', text: a[i++] });
  }
  while (j < n) {
    result.push({ type: 'added', text: b[j++] });
  }
  return result;
}

const CodeEditorPane: React.FC<CodeEditorPaneProps> = ({
  files,
  baselineFiles,
  openTabs,
  activeFile,
  onSelectTab,
  onCloseTab,
  onChangeContent,
  onRevertFile,
}) => {
  const [showDiff, setShowDiff] = useState(false);
  const [wordWrap, setWordWrap] = useState(false);
  const [copied, setCopied] = useState(false);
  const gutterRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const currentContent = activeFile ? files[activeFile] ?? '' : '';
  const baselineContent = activeFile ? baselineFiles[activeFile] : undefined;
  const isDirty = activeFile ? baselineContent !== currentContent : false;
  const canRevert = Boolean(activeFile && baselineContent !== undefined && isDirty);

  const lines = useMemo(() => currentContent.split('\n'), [currentContent]);

  const diffLines = useMemo(() => {
    if (!showDiff || !activeFile) return [];
    return computeSimpleDiff(baselineContent ?? '', currentContent);
  }, [showDiff, activeFile, baselineContent, currentContent]);

  const handleCopy = async () => {
    if (!activeFile) return;
    try {
      await navigator.clipboard.writeText(currentContent);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleScrollSync = () => {
    if (gutterRef.current && textareaRef.current) {
      gutterRef.current.scrollTop = textareaRef.current.scrollTop;
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Tab' && activeFile) {
      e.preventDefault();
      const target = e.currentTarget;
      const start = target.selectionStart;
      const end = target.selectionEnd;
      const updated = `${currentContent.slice(0, start)}  ${currentContent.slice(end)}`;
      onChangeContent(activeFile, updated);
      requestAnimationFrame(() => {
        if (textareaRef.current) {
          textareaRef.current.selectionStart = start + 2;
          textareaRef.current.selectionEnd = start + 2;
        }
      });
    }
  };

  return (
    <div className="flex flex-col h-full bg-[#0B0F19] text-slate-200 min-w-0">
      {/* Tabs Bar */}
      <div className="flex items-center justify-between border-b border-slate-800 bg-[#0F172A] px-2 min-h-[40px]">
        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar py-1">
          {openTabs.length === 0 ? (
            <span className="px-2 text-xs text-slate-500">No open files</span>
          ) : (
            openTabs.map((tabPath) => {
              const isSelected = tabPath === activeFile;
              const name = tabPath.split('/').pop() || tabPath;
              const modified = baselineFiles[tabPath] !== files[tabPath];
              return (
                <div
                  key={tabPath}
                  onClick={() => onSelectTab(tabPath)}
                  className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
                    isSelected
                      ? 'bg-[#1E293B] text-white border border-slate-700'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60 border border-transparent'
                  }`}
                  title={tabPath}
                >
                  <FileCode2 size={13} className={isSelected ? 'text-blue-400' : 'text-slate-500'} />
                  <span className="font-mono text-[12px]">{name}</span>
                  {modified && (
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" title="Modified" />
                  )}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseTab(tabPath);
                    }}
                    className="p-0.5 text-slate-500 hover:text-slate-200 rounded"
                    title="Close tab"
                  >
                    <X size={11} />
                  </button>
                </div>
              );
            })
          )}
        </div>

        {activeFile && (
          <div className="flex items-center gap-1 pl-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowDiff((d) => !d)}
              className={`px-2 py-1 rounded-md text-[11px] font-medium flex items-center gap-1 transition-colors whitespace-nowrap ${
                showDiff
                  ? 'bg-blue-600/20 text-blue-300 border border-blue-500/40'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800 border border-transparent'
              }`}
              title="Toggle Diff View"
            >
              <GitCompare size={13} />
              <span className="hidden sm:inline">Diff</span>
            </button>
            <button
              type="button"
              onClick={() => setWordWrap((w) => !w)}
              className={`p-1.5 rounded-md transition-colors ${
                wordWrap ? 'bg-slate-800 text-blue-300' : 'text-slate-400 hover:text-white hover:bg-slate-800'
              }`}
              title="Toggle Word Wrap"
            >
              <WrapText size={13} />
            </button>
            {canRevert && (
              <button
                type="button"
                onClick={() => onRevertFile(activeFile)}
                className="p-1.5 rounded-md text-amber-400 hover:bg-slate-800 transition-colors"
                title="Revert file changes"
              >
                <RotateCcw size={13} />
              </button>
            )}
            <button
              type="button"
              onClick={handleCopy}
              className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
              title="Copy file contents"
            >
              {copied ? <Check size={13} className="text-emerald-400" /> : <Copy size={13} />}
            </button>
          </div>
        )}
      </div>

      {/* Breadcrumb bar */}
      {activeFile && (
        <div className="px-3 py-1 bg-[#0B0F19] border-b border-slate-800/70 flex items-center justify-between text-[11px] text-slate-500 font-mono">
          <span className="truncate">{activeFile}</span>
          <span className="tabular-nums shrink-0 ml-2">
            {lines.length} lines
          </span>
        </div>
      )}

      {/* Editor Body */}
      {!activeFile ? (
        <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-slate-500">
          <FileCode2 size={36} className="mb-3 text-slate-700" />
          <p className="text-sm font-medium text-slate-300">Select a file to inspect or edit</p>
          <p className="text-xs text-slate-500 mt-1">
            Or ask Nexto Code in the Vibe Chat to generate or modify code for you.
          </p>
        </div>
      ) : showDiff ? (
        <div className="flex-1 overflow-auto font-mono text-[12.5px] leading-6 py-2">
          {diffLines.map((line, idx) => (
            <div
              key={idx}
              className={`px-3 flex items-start gap-3 ${
                line.type === 'added'
                  ? 'bg-emerald-500/15 text-emerald-200'
                  : line.type === 'removed'
                    ? 'bg-rose-500/15 text-rose-200'
                    : 'text-slate-300'
              }`}
            >
              <span className="w-4 shrink-0 select-none opacity-70">
                {line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' '}
              </span>
              <pre className="whitespace-pre-wrap break-all m-0 flex-1">{line.text || ' '}</pre>
            </div>
          ))}
        </div>
      ) : (
        <div className="flex-1 flex min-h-0 relative overflow-hidden">
          <div
            ref={gutterRef}
            aria-hidden="true"
            className="w-12 shrink-0 bg-[#0B0F19] border-r border-slate-800/80 py-3 pr-2 text-right font-mono text-[12px] leading-6 text-slate-600 select-none overflow-hidden tabular-nums"
          >
            {lines.map((_, idx) => (
              <div key={idx}>{idx + 1}</div>
            ))}
          </div>
          <textarea
            ref={textareaRef}
            value={currentContent}
            onChange={(e) => onChangeContent(activeFile, e.target.value)}
            onScroll={handleScrollSync}
            onKeyDown={handleKeyDown}
            spellCheck={false}
            wrap={wordWrap ? 'soft' : 'off'}
            className="flex-1 w-full h-full bg-[#0B0F19] text-slate-100 font-mono text-[12.5px] leading-6 p-3 focus:outline-none resize-none overflow-auto caret-blue-400"
          />
        </div>
      )}
    </div>
  );
};

export default CodeEditorPane;
