import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  FileJson,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  Pencil,
  Search,
  Trash2,
  Check,
  X,
} from 'lucide-react';

interface FileTreeProps {
  files: Record<string, string>;
  baselineFiles: Record<string, string>;
  activeFile: string | null;
  onSelectFile: (path: string) => void;
  onCreateFile: (path: string) => void;
  onRenameFile: (oldPath: string, newPath: string) => void;
  onDeleteFile: (path: string) => void;
}

interface TreeNode {
  name: string;
  path: string;
  isDir: boolean;
  children: TreeNode[];
}

function buildFileTree(paths: string[]): TreeNode[] {
  const root: TreeNode = { name: '', path: '', isDir: true, children: [] };

  for (const fullPath of paths) {
    const parts = fullPath.split('/').filter(Boolean);
    let current = root;
    let runningPath = '';

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      runningPath = runningPath ? `${runningPath}/${part}` : part;
      const isDir = i < parts.length - 1;
      let existing = current.children.find((c) => c.name === part && c.isDir === isDir);
      if (!existing) {
        existing = { name: part, path: runningPath, isDir, children: [] };
        current.children.push(existing);
      }
      current = existing;
    }
  }

  const sortNodes = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const node of nodes) {
      if (node.isDir) sortNodes(node.children);
    }
  };

  sortNodes(root.children);
  return root.children;
}

function getFileIcon(fileName: string) {
  const ext = fileName.split('.').pop()?.toLowerCase() || '';
  if (ext === 'json') {
    return <FileJson size={14} className="text-amber-400 shrink-0" />;
  }
  if (['ts', 'tsx', 'js', 'jsx', 'html', 'css', 'scss', 'py', 'go', 'rs'].includes(ext)) {
    return <FileCode2 size={14} className="text-sky-400 shrink-0" />;
  }
  return <FileText size={14} className="text-slate-400 shrink-0" />;
}

const FileTree: React.FC<FileTreeProps> = ({
  files,
  baselineFiles,
  activeFile,
  onSelectFile,
  onCreateFile,
  onRenameFile,
  onDeleteFile,
}) => {
  const [sidebarMode, setSidebarMode] = useState<'files' | 'search'>('files');
  const [searchQuery, setSearchQuery] = useState('');
  const [contentQuery, setContentQuery] = useState('');
  const [collapsedDirs, setCollapsedDirs] = useState<Record<string, boolean>>({});
  const [isCreating, setIsCreating] = useState(false);
  const [newFilePath, setNewFilePath] = useState('');
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [confirmDeletePath, setConfirmDeletePath] = useState<string | null>(null);

  const filePaths = useMemo(() => Object.keys(files).sort(), [files]);

  const filteredPaths = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return filePaths;
    return filePaths.filter((p) => p.toLowerCase().includes(q));
  }, [filePaths, searchQuery]);

  const contentSearchResults = useMemo(() => {
    const q = contentQuery.trim().toLowerCase();
    if (!q || sidebarMode !== 'search') return [];
    const results: Array<{ path: string; line: number; preview: string }> = [];
    for (const path of filePaths) {
      const lines = (files[path] || '').split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].toLowerCase().includes(q)) {
          results.push({
            path,
            line: i + 1,
            preview: lines[i].trim().slice(0, 90),
          });
          if (results.length >= 80) return results;
        }
      }
    }
    return results;
  }, [contentQuery, sidebarMode, filePaths, files]);

  const tree = useMemo(() => buildFileTree(filteredPaths), [filteredPaths]);

  const toggleDir = (dirPath: string) => {
    setCollapsedDirs((prev) => ({ ...prev, [dirPath]: !prev[dirPath] }));
  };

  const handleConfirmCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newFilePath.replace(/\\/g, '/').replace(/^\/+/, '').trim();
    if (!cleaned || cleaned.includes('..')) return;
    onCreateFile(cleaned);
    setNewFilePath('');
    setIsCreating(false);
  };

  const handleConfirmRename = (e: React.FormEvent, oldPath: string) => {
    e.preventDefault();
    const cleaned = renameValue.replace(/\\/g, '/').replace(/^\/+/, '').trim();
    if (cleaned && !cleaned.includes('..') && cleaned !== oldPath) {
      onRenameFile(oldPath, cleaned);
    }
    setRenamingPath(null);
    setRenameValue('');
  };

  const getChangeBadge = (path: string) => {
    if (baselineFiles[path] === undefined) {
      return <span className="text-[10px] font-mono font-semibold text-emerald-400 shrink-0">A</span>;
    }
    if (baselineFiles[path] !== files[path]) {
      return <span className="text-[10px] font-mono font-semibold text-amber-400 shrink-0">M</span>;
    }
    return null;
  };

  const renderNode = (node: TreeNode, depth: number) => {
    if (node.isDir) {
      const isExpanded = searchQuery.trim() ? true : !collapsedDirs[node.path];
      return (
        <div key={`dir-${node.path}`}>
          <button
            type="button"
            onClick={() => toggleDir(node.path)}
            className="w-full flex items-center gap-1.5 py-1.5 px-2 text-left text-xs text-slate-300 hover:bg-slate-800/70 rounded-md transition-colors"
            style={{ paddingLeft: `${depth * 12 + 8}px` }}
          >
            {isExpanded ? (
              <ChevronDown size={13} className="text-slate-500 shrink-0" />
            ) : (
              <ChevronRight size={13} className="text-slate-500 shrink-0" />
            )}
            {isExpanded ? (
              <FolderOpen size={14} className="text-blue-400 shrink-0" />
            ) : (
              <Folder size={14} className="text-blue-400 shrink-0" />
            )}
            <span className="truncate font-medium">{node.name}</span>
          </button>
          {isExpanded && node.children.map((child) => renderNode(child, depth + 1))}
        </div>
      );
    }

    const isSelected = activeFile === node.path;
    const isRenaming = renamingPath === node.path;
    const isConfirmingDelete = confirmDeletePath === node.path;

    if (isRenaming) {
      return (
        <form
          key={`rename-${node.path}`}
          onSubmit={(e) => handleConfirmRename(e, node.path)}
          className="flex items-center gap-1 py-1 px-2"
          style={{ paddingLeft: `${depth * 12 + 12}px` }}
        >
          <input
            type="text"
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            autoFocus
            className="flex-1 min-w-0 bg-slate-950 border border-blue-500 rounded px-1.5 py-0.5 text-xs text-slate-100 font-mono focus:outline-none"
          />
          <button
            type="submit"
            className="p-1 text-emerald-400 hover:bg-slate-800 rounded"
            title="Save"
          >
            <Check size={12} />
          </button>
          <button
            type="button"
            onClick={() => setRenamingPath(null)}
            className="p-1 text-slate-400 hover:bg-slate-800 rounded"
            title="Cancel"
          >
            <X size={12} />
          </button>
        </form>
      );
    }

    return (
      <div
        key={`file-${node.path}`}
        className={`group flex items-center justify-between gap-1.5 py-1.5 pr-2 rounded-md text-xs transition-colors cursor-pointer ${
          isSelected
            ? 'bg-blue-600/20 text-blue-200 border border-blue-500/30'
            : 'text-slate-300 hover:bg-slate-800/70 border border-transparent'
        }`}
        style={{ paddingLeft: `${depth * 12 + 16}px` }}
        onClick={() => onSelectFile(node.path)}
      >
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          {getFileIcon(node.name)}
          <span className="truncate font-mono text-[12px]">{node.name}</span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {getChangeBadge(node.path)}
          {isConfirmingDelete ? (
            <div className="flex items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                onClick={() => {
                  onDeleteFile(node.path);
                  setConfirmDeletePath(null);
                }}
                className="p-0.5 text-rose-400 hover:bg-rose-500/20 rounded"
                title="Confirm delete"
              >
                <Check size={12} />
              </button>
              <button
                type="button"
                onClick={() => setConfirmDeletePath(null)}
                className="p-0.5 text-slate-400 hover:bg-slate-700 rounded"
                title="Cancel"
              >
                <X size={12} />
              </button>
            </div>
          ) : (
            <div
              className="hidden group-hover:flex items-center gap-0.5"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                onClick={() => {
                  setRenamingPath(node.path);
                  setRenameValue(node.path);
                }}
                className="p-0.5 text-slate-400 hover:text-slate-100 hover:bg-slate-700 rounded"
                title="Rename file"
              >
                <Pencil size={11} />
              </button>
              <button
                type="button"
                onClick={() => setConfirmDeletePath(node.path)}
                className="p-0.5 text-slate-400 hover:text-rose-400 hover:bg-slate-700 rounded"
                title="Delete file"
              >
                <Trash2 size={11} />
              </button>
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="flex flex-col h-full bg-[#0F172A] border-r border-slate-800 select-none">
      <div className="px-2.5 py-2 border-b border-slate-800 flex items-center justify-between gap-1.5">
        <div className="flex items-center gap-1 bg-slate-950/90 p-0.5 rounded-md border border-slate-800">
          <button
            type="button"
            onClick={() => setSidebarMode('files')}
            className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors whitespace-nowrap ${
              sidebarMode === 'files' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Files ({filePaths.length})
          </button>
          <button
            type="button"
            onClick={() => setSidebarMode('search')}
            className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors whitespace-nowrap ${
              sidebarMode === 'search' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Search
          </button>
        </div>

        {sidebarMode === 'files' && (
          <button
            type="button"
            onClick={() => {
              setIsCreating((prev) => !prev);
              setNewFilePath('');
            }}
            className="p-1 text-slate-400 hover:text-white hover:bg-slate-800 rounded-md transition-colors"
            title="New File"
          >
            <FilePlus2 size={15} />
          </button>
        )}
      </div>

      {sidebarMode === 'files' ? (
        <>
          <div className="p-2 border-b border-slate-800/80">
            <div className="relative">
              <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter files..."
                className="w-full bg-slate-950/80 border border-slate-800 rounded-lg pl-7 pr-2.5 py-1.5 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-blue-500"
              />
            </div>

            {isCreating && (
              <form onSubmit={handleConfirmCreate} className="mt-2 flex items-center gap-1">
                <input
                  type="text"
                  value={newFilePath}
                  onChange={(e) => setNewFilePath(e.target.value)}
                  placeholder="src/components/Card.tsx"
                  autoFocus
                  className="flex-1 min-w-0 bg-slate-950 border border-blue-500 rounded-md px-2 py-1 text-xs font-mono text-slate-100 placeholder-slate-600 focus:outline-none"
                />
                <button
                  type="submit"
                  className="p-1 bg-blue-600 hover:bg-blue-500 text-white rounded-md"
                  title="Create"
                >
                  <Check size={13} />
                </button>
                <button
                  type="button"
                  onClick={() => setIsCreating(false)}
                  className="p-1 text-slate-400 hover:bg-slate-800 rounded-md"
                  title="Cancel"
                >
                  <X size={13} />
                </button>
              </form>
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
            {tree.length === 0 ? (
              <div className="p-4 text-center text-xs text-slate-500">
                No matching files found.
              </div>
            ) : (
              tree.map((node) => renderNode(node, 0))
            )}
          </div>
        </>
      ) : (
        <div className="flex-1 flex flex-col min-h-0">
          <div className="p-2 border-b border-slate-800/80">
            <div className="relative">
              <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={contentQuery}
                onChange={(e) => setContentQuery(e.target.value)}
                placeholder="Search text in all files..."
                autoFocus
                className="w-full bg-slate-950/80 border border-slate-800 rounded-lg pl-7 pr-2.5 py-1.5 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-blue-500"
              />
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-1.5 space-y-1">
            {!contentQuery.trim() ? (
              <p className="p-3 text-center text-xs text-slate-500">
                Type to search across {filePaths.length} project files.
              </p>
            ) : contentSearchResults.length === 0 ? (
              <p className="p-3 text-center text-xs text-slate-500">
                No text matches found.
              </p>
            ) : (
              contentSearchResults.map((res, idx) => (
                <button
                  key={`${res.path}-${res.line}-${idx}`}
                  type="button"
                  onClick={() => onSelectFile(res.path)}
                  className="w-full text-left p-2 rounded-lg hover:bg-slate-800/70 transition-colors space-y-0.5"
                >
                  <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-blue-300">
                    <span className="truncate">{res.path}</span>
                    <span className="text-slate-500 tabular-nums shrink-0">:{res.line}</span>
                  </div>
                  <p className="text-[11px] font-mono text-slate-400 truncate">{res.preview}</p>
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default FileTree;
