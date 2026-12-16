import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  FileCode2,
  GitCompare,
  Replace,
  RotateCcw,
  Search,
  WrapText,
  X,
} from 'lucide-react';
import type { WorkspaceDiagnostic } from '../../utils/codePreviewBuilder';

interface CodeEditorPaneProps {
  files: Record<string, string>;
  baselineFiles: Record<string, string>;
  openTabs: string[];
  activeFile: string | null;
  diagnostics?: WorkspaceDiagnostic[];
  onSelectTab: (path: string) => void;
  onCloseTab: (path: string) => void;
  onChangeContent: (path: string, content: string) => void;
  onRevertFile: (path: string) => void;
  onFixDiagnosticWithAI?: (diag: WorkspaceDiagnostic) => void;
}

interface DiffLine {
  type: 'same' | 'added' | 'removed';
  text: string;
}

function computeSimpleDiff(beforeText: string, afterText: string): DiffLine[] {
  const a = beforeText.split('\n');
  const b = afterText.split('\n');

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
  while (i < m) result.push({ type: 'removed', text: a[i++] });
  while (j < n) result.push({ type: 'added', text: b[j++] });
  return result;
}

interface HighlightToken {
  text: string;
  className: string;
}

const JS_KEYWORDS = new Set([
  'import', 'from', 'export', 'default', 'const', 'let', 'var', 'function', 'return',
  'if', 'else', 'for', 'while', 'switch', 'case', 'break', 'continue', 'try', 'catch',
  'finally', 'throw', 'async', 'await', 'new', 'class', 'extends', 'implements',
  'interface', 'type', 'enum', 'true', 'false', 'null', 'undefined', 'typeof', 'instanceof',
  'as', 'in', 'of', 'void',
]);

function tokenizeLine(line: string, ext: string): HighlightToken[] {
  if (!line) return [{ text: '', className: '' }];

  // Guard very long single-line minified files
  if (line.length > 600) {
    return [{ text: line, className: 'text-slate-200' }];
  }

  const tokens: HighlightToken[] = [];
  let i = 0;

  while (i < line.length) {
    const rest = line.slice(i);

    // Line comments
    if ((ext !== 'html' && rest.startsWith('//')) || (ext === 'css' && rest.startsWith('/*'))) {
      tokens.push({ text: rest, className: 'text-slate-500 italic' });
      break;
    }

    // HTML comments
    if (ext === 'html' && rest.startsWith('<!--')) {
      const end = rest.indexOf('-->');
      const slice = end >= 0 ? rest.slice(0, end + 3) : rest;
      tokens.push({ text: slice, className: 'text-slate-500 italic' });
      i += slice.length;
      continue;
    }

    // Block comments /* ... */
    if (rest.startsWith('/*')) {
      const end = rest.indexOf('*/');
      const slice = end >= 0 ? rest.slice(0, end + 2) : rest;
      tokens.push({ text: slice, className: 'text-slate-500 italic' });
      i += slice.length;
      continue;
    }

    // Strings
    const ch = line[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === '\\') {
          j += 2;
          continue;
        }
        if (line[j] === ch) {
          j++;
          break;
        }
        j++;
      }
      tokens.push({ text: line.slice(i, j), className: 'text-emerald-300' });
      i = j;
      continue;
    }

    // JSX / HTML tag names
    if (ch === '<' && /^<\/?[A-Za-z][A-Za-z0-9._-]*/.test(rest)) {
      const tagMatch = rest.match(/^<\/?[A-Za-z][A-Za-z0-9._-]*/)!;
      const prefix = tagMatch[0].startsWith('</') ? '</' : '<';
      const tagName = tagMatch[0].slice(prefix.length);
      tokens.push({ text: prefix, className: 'text-slate-400' });
      tokens.push({
        text: tagName,
        className: /^[A-Z]/.test(tagName) ? 'text-amber-300' : 'text-sky-400',
      });
      i += tagMatch[0].length;
      continue;
    }

    // Numbers
    if (/[0-9]/.test(ch) && (i === 0 || !/[A-Za-z_$]/.test(line[i - 1]))) {
      const numMatch = rest.match(/^[0-9]+(?:\.[0-9]+)?(?:px|rem|em|vh|vw|%)?/);
      if (numMatch) {
        tokens.push({ text: numMatch[0], className: 'text-orange-300' });
        i += numMatch[0].length;
        continue;
      }
    }

    // Identifiers & Keywords
    if (/[A-Za-z_$]/.test(ch)) {
      const wordMatch = rest.match(/^[A-Za-z_$][A-Za-z0-9_$-]*/);
      if (wordMatch) {
        const word = wordMatch[0];
        let cls = 'text-slate-100';
        if (ext === 'css' && rest.slice(word.length).trimStart().startsWith(':')) {
          cls = 'text-sky-300';
        } else if (JS_KEYWORDS.has(word)) {
          cls = 'text-violet-400';
        } else if (/^[A-Z]/.test(word)) {
          cls = 'text-amber-200';
        } else if (rest.slice(word.length).startsWith('(')) {
          cls = 'text-blue-300';
        }
        tokens.push({ text: word, className: cls });
        i += word.length;
        continue;
      }
    }

    // Punctuation / Operators / Whitespace
    const plainMatch = rest.match(/^[^A-Za-z0-9_$"'`/<]+|^./);
    const plain = plainMatch ? plainMatch[0] : ch;
    tokens.push({
      text: plain,
      className: /[{}()[\]=<>!+\-*/&|?:;,.]/.test(plain) ? 'text-slate-400' : 'text-slate-200',
    });
    i += plain.length;
  }

  return tokens;
}

const PAIRS: Record<string, string> = {
  '(': ')',
  '[': ']',
  '{': '}',
  '"': '"',
  "'": "'",
  '`': '`',
};

const CodeEditorPane: React.FC<CodeEditorPaneProps> = ({
  files,
  baselineFiles,
  openTabs,
  activeFile,
  diagnostics = [],
  onSelectTab,
  onCloseTab,
  onChangeContent,
  onRevertFile,
  onFixDiagnosticWithAI,
}) => {
  const [showDiff, setShowDiff] = useState(false);
  const [wordWrap, setWordWrap] = useState(false);
  const [copied, setCopied] = useState(false);

  // In-file Find & Replace
  const [showFindBar, setShowFindBar] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [replaceQuery, setReplaceQuery] = useState('');
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);

  const gutterRef = useRef<HTMLDivElement>(null);
  const highlightRef = useRef<HTMLPreElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const findInputRef = useRef<HTMLInputElement>(null);

  const currentContent = activeFile ? files[activeFile] ?? '' : '';
  const baselineContent = activeFile ? baselineFiles[activeFile] : undefined;
  const isDirty = activeFile ? baselineContent !== currentContent : false;
  const canRevert = Boolean(activeFile && baselineContent !== undefined && isDirty);
  const fileExt = useMemo(() => (activeFile?.split('.').pop() || 'tsx').toLowerCase(), [activeFile]);

  const lines = useMemo(() => currentContent.split('\n'), [currentContent]);

  const activeDiagnostics = useMemo(
    () => (activeFile ? diagnostics.filter((d) => d.file === activeFile) : []),
    [diagnostics, activeFile],
  );

  const highlightedLines = useMemo(() => {
    if (showDiff || !activeFile) return [];
    // Cap highlighting lines at 1500 to keep typing ultra-responsive
    return lines.slice(0, 1500).map((line) => tokenizeLine(line, fileExt));
  }, [lines, fileExt, showDiff, activeFile]);

  const diffLines = useMemo(() => {
    if (!showDiff || !activeFile) return [];
    return computeSimpleDiff(baselineContent ?? '', currentContent);
  }, [showDiff, activeFile, baselineContent, currentContent]);

  const findMatches = useMemo(() => {
    if (!showFindBar || !findQuery) return [];
    const matches: number[] = [];
    const lowerContent = currentContent.toLowerCase();
    const lowerQuery = findQuery.toLowerCase();
    let idx = 0;
    while (idx < lowerContent.length) {
      const found = lowerContent.indexOf(lowerQuery, idx);
      if (found === -1) break;
      matches.push(found);
      idx = found + Math.max(1, lowerQuery.length);
      if (matches.length >= 500) break;
    }
    return matches;
  }, [showFindBar, findQuery, currentContent]);

  useEffect(() => {
    if (activeMatchIdx >= findMatches.length) {
      setActiveMatchIdx(0);
    }
  }, [findMatches.length, activeMatchIdx]);

  const jumpToOffset = (offset: number, length: number) => {
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(offset, offset + length);
    const lineCountBefore = currentContent.slice(0, offset).split('\n').length - 1;
    el.scrollTop = Math.max(0, lineCountBefore * 24 - 96);
    handleScrollSync();
  };

  const handleFindStep = (dir: 1 | -1) => {
    if (findMatches.length === 0) return;
    const nextIdx = (activeMatchIdx + dir + findMatches.length) % findMatches.length;
    setActiveMatchIdx(nextIdx);
    jumpToOffset(findMatches[nextIdx], findQuery.length);
  };

  const handleReplaceCurrent = () => {
    if (!activeFile || findMatches.length === 0) return;
    const offset = findMatches[activeMatchIdx] ?? findMatches[0];
    const updated =
      currentContent.slice(0, offset) +
      replaceQuery +
      currentContent.slice(offset + findQuery.length);
    onChangeContent(activeFile, updated);
  };

  const handleReplaceAll = () => {
    if (!activeFile || !findQuery) return;
    const escaped = findQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const updated = currentContent.replace(new RegExp(escaped, 'gi'), replaceQuery);
    onChangeContent(activeFile, updated);
  };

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
    if (!textareaRef.current) return;
    if (gutterRef.current) {
      gutterRef.current.scrollTop = textareaRef.current.scrollTop;
    }
    if (highlightRef.current) {
      highlightRef.current.scrollTop = textareaRef.current.scrollTop;
      highlightRef.current.scrollLeft = textareaRef.current.scrollLeft;
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      setShowFindBar(true);
      setTimeout(() => findInputRef.current?.focus(), 20);
      return;
    }

    if (!activeFile) return;
    const target = e.currentTarget;
    const start = target.selectionStart;
    const end = target.selectionEnd;

    if (e.key === 'Tab') {
      e.preventDefault();
      if (e.shiftKey && start === end) {
        const lineStart = currentContent.lastIndexOf('\n', start - 1) + 1;
        if (currentContent.slice(lineStart, lineStart + 2) === '  ') {
          const updated = currentContent.slice(0, lineStart) + currentContent.slice(lineStart + 2);
          onChangeContent(activeFile, updated);
          requestAnimationFrame(() => {
            if (textareaRef.current) {
              const pos = Math.max(lineStart, start - 2);
              textareaRef.current.selectionStart = pos;
              textareaRef.current.selectionEnd = pos;
            }
          });
        }
        return;
      }

      const updated = `${currentContent.slice(0, start)}  ${currentContent.slice(end)}`;
      onChangeContent(activeFile, updated);
      requestAnimationFrame(() => {
        if (textareaRef.current) {
          textareaRef.current.selectionStart = start + 2;
          textareaRef.current.selectionEnd = start + 2;
        }
      });
      return;
    }

    // Smart auto-indent on Enter
    if (e.key === 'Enter') {
      const lineStart = currentContent.lastIndexOf('\n', start - 1) + 1;
      const linePrefix = currentContent.slice(lineStart, start);
      const indentMatch = linePrefix.match(/^\s*/);
      const baseIndent = indentMatch ? indentMatch[0] : '';
      const charBefore = currentContent[start - 1];
      const charAfter = currentContent[end];
      const extraIndent = charBefore === '{' || charBefore === '(' || charBefore === '[' ? '  ' : '';

      if (extraIndent && ((charBefore === '{' && charAfter === '}') || (charBefore === '(' && charAfter === ')') || (charBefore === '[' && charAfter === ']'))) {
        e.preventDefault();
        const insert = `\n${baseIndent}${extraIndent}\n${baseIndent}`;
        const updated = currentContent.slice(0, start) + insert + currentContent.slice(end);
        onChangeContent(activeFile, updated);
        const caret = start + 1 + baseIndent.length + extraIndent.length;
        requestAnimationFrame(() => {
          if (textareaRef.current) {
            textareaRef.current.selectionStart = caret;
            textareaRef.current.selectionEnd = caret;
          }
        });
        return;
      }

      if (baseIndent || extraIndent) {
        e.preventDefault();
        const insert = `\n${baseIndent}${extraIndent}`;
        const updated = currentContent.slice(0, start) + insert + currentContent.slice(end);
        onChangeContent(activeFile, updated);
        const caret = start + insert.length;
        requestAnimationFrame(() => {
          if (textareaRef.current) {
            textareaRef.current.selectionStart = caret;
            textareaRef.current.selectionEnd = caret;
          }
        });
        return;
      }
    }

    // Auto-close brackets & quotes
    if (!e.ctrlKey && !e.metaKey && !e.altKey && PAIRS[e.key]) {
      const closeChar = PAIRS[e.key];
      const nextChar = currentContent[end];
      if (start === end && nextChar && !/[\s)}\],.;]/.test(nextChar) && e.key !== '(' && e.key !== '{' && e.key !== '[') {
        return;
      }
      e.preventDefault();
      const selected = currentContent.slice(start, end);
      const updated = `${currentContent.slice(0, start)}${e.key}${selected}${closeChar}${currentContent.slice(end)}`;
      onChangeContent(activeFile, updated);
      requestAnimationFrame(() => {
        if (textareaRef.current) {
          textareaRef.current.selectionStart = start + 1;
          textareaRef.current.selectionEnd = end + 1;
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
              const hasErr = diagnostics.some((d) => d.file === tabPath && d.severity === 'error');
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
                  <FileCode2
                    size={13}
                    className={hasErr ? 'text-rose-400' : isSelected ? 'text-blue-400' : 'text-slate-500'}
                  />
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
              onClick={() => {
                setShowFindBar((s) => !s);
                setTimeout(() => findInputRef.current?.focus(), 20);
              }}
              className={`p-1.5 rounded-md transition-colors ${
                showFindBar ? 'bg-slate-800 text-blue-300' : 'text-slate-400 hover:text-white hover:bg-slate-800'
              }`}
              title="Find & Replace (Ctrl+F)"
            >
              <Search size={13} />
            </button>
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

      {/* Find & Replace Bar */}
      {activeFile && showFindBar && !showDiff && (
        <div className="px-3 py-2 bg-[#0F172A] border-b border-slate-800 flex flex-wrap items-center gap-2 text-xs">
          <div className="flex items-center gap-1.5 bg-slate-950 border border-slate-700 rounded-lg px-2 py-1">
            <Search size={12} className="text-slate-500" />
            <input
              ref={findInputRef}
              type="text"
              value={findQuery}
              onChange={(e) => setFindQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleFindStep(e.shiftKey ? -1 : 1);
                if (e.key === 'Escape') setShowFindBar(false);
              }}
              placeholder="Find..."
              className="bg-transparent text-slate-100 placeholder-slate-500 focus:outline-none w-32 font-mono text-[11.5px]"
            />
            <span className="text-[10.5px] font-mono tabular-nums text-slate-400">
              {findMatches.length > 0 ? `${activeMatchIdx + 1}/${findMatches.length}` : '0'}
            </span>
          </div>

          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => handleFindStep(-1)}
              className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800"
              title="Previous match"
            >
              <ChevronUp size={13} />
            </button>
            <button
              type="button"
              onClick={() => handleFindStep(1)}
              className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800"
              title="Next match"
            >
              <ChevronDown size={13} />
            </button>
          </div>

          <div className="flex items-center gap-1.5 bg-slate-950 border border-slate-700 rounded-lg px-2 py-1">
            <Replace size={12} className="text-slate-500" />
            <input
              type="text"
              value={replaceQuery}
              onChange={(e) => setReplaceQuery(e.target.value)}
              placeholder="Replace..."
              className="bg-transparent text-slate-100 placeholder-slate-500 focus:outline-none w-28 font-mono text-[11.5px]"
            />
          </div>

          <button
            type="button"
            onClick={handleReplaceCurrent}
            disabled={findMatches.length === 0}
            className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 text-[11px]"
          >
            Replace
          </button>
          <button
            type="button"
            onClick={handleReplaceAll}
            disabled={!findQuery || findMatches.length === 0}
            className="px-2 py-1 rounded bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/40 disabled:opacity-40 text-blue-200 text-[11px]"
          >
            All
          </button>
          <button
            type="button"
            onClick={() => setShowFindBar(false)}
            className="ml-auto p-1 text-slate-400 hover:text-white"
            title="Close Find bar"
          >
            <X size={13} />
          </button>
        </div>
      )}

      {/* Breadcrumb bar */}
      {activeFile && (
        <div className="px-3 py-1 bg-[#0B0F19] border-b border-slate-800/70 flex items-center justify-between text-[11px] text-slate-500 font-mono">
          <span className="truncate">{activeFile}</span>
          <div className="flex items-center gap-3 shrink-0 ml-2">
            {activeDiagnostics.length > 0 && (
              <span className="text-rose-400 flex items-center gap-1 tabular-nums">
                <AlertTriangle size={11} />
                {activeDiagnostics.length} issue{activeDiagnostics.length === 1 ? '' : 's'}
              </span>
            )}
            <span className="tabular-nums">{lines.length} lines</span>
          </div>
        </div>
      )}

      {/* Active File Diagnostics Strip */}
      {activeFile && activeDiagnostics.length > 0 && !showDiff && (
        <div className="px-3 py-1.5 bg-rose-950/35 border-b border-rose-500/25 flex items-center justify-between gap-2 text-[11.5px] text-rose-200">
          <button
            type="button"
            onClick={() => {
              const targetLine = activeDiagnostics[0].line;
              const offset = lines.slice(0, Math.max(0, targetLine - 1)).join('\n').length;
              jumpToOffset(offset, 0);
            }}
            className="text-left truncate hover:underline font-mono"
          >
            Line {activeDiagnostics[0].line}: {activeDiagnostics[0].message}
          </button>
          {onFixDiagnosticWithAI && (
            <button
              type="button"
              onClick={() => onFixDiagnosticWithAI(activeDiagnostics[0])}
              className="px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-500 text-white text-[10.5px] font-medium shrink-0"
            >
              Fix with AI
            </button>
          )}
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
            {lines.map((_, idx) => {
              const hasErrLine = activeDiagnostics.some((d) => d.line === idx + 1);
              return (
                <div key={idx} className={hasErrLine ? 'text-rose-400 font-semibold' : ''}>
                  {idx + 1}
                </div>
              );
            })}
          </div>

          <div className="flex-1 relative min-w-0 min-h-0 overflow-hidden">
            {/* Syntax-highlighted mirror layer */}
            <pre
              ref={highlightRef}
              aria-hidden="true"
              className={`absolute inset-0 m-0 font-mono text-[12.5px] leading-6 p-3 pointer-events-none overflow-hidden ${
                wordWrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'
              }`}
            >
              {highlightedLines.map((toks, lineIdx) => (
                <div key={lineIdx} className="min-h-[24px]">
                  {toks.length === 0 ? (
                    ' '
                  ) : (
                    toks.map((t, tIdx) => (
                      <span key={tIdx} className={t.className}>
                        {t.text || ' '}
                      </span>
                    ))
                  )}
                </div>
              ))}
              {lines.length > 1500 && (
                <div className="text-slate-200">{lines.slice(1500).join('\n')}</div>
              )}
            </pre>

            {/* Interactive transparent textarea */}
            <textarea
              ref={textareaRef}
              value={currentContent}
              onChange={(e) => onChangeContent(activeFile, e.target.value)}
              onScroll={handleScrollSync}
              onKeyDown={handleKeyDown}
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              autoCorrect="off"
              wrap={wordWrap ? 'soft' : 'off'}
              className={`relative z-10 w-full h-full bg-transparent text-transparent caret-blue-400 selection:bg-blue-500/30 font-mono text-[12.5px] leading-6 p-3 focus:outline-none resize-none overflow-auto ${
                wordWrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'
              }`}
            />
          </div>
        </div>
      )}
    </div>
  );
};

export default CodeEditorPane;
