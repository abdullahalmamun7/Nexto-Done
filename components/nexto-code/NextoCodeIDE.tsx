import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  Columns2,
  Copy,
  CopyPlus,
  Download,
  ExternalLink,
  Eye,
  FileCode2,
  FolderGit2,
  FolderOpen,
  Github,
  Globe,
  ImagePlus,
  Layers,
  Loader2,
  PanelLeft,
  Plus,
  Rocket,
  Send,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  Upload,
  Wrench,
  X,
} from 'lucide-react';
import NextoLogo from '../NextoLogo';
import NextoRobot3D from '../NextoRobot3D';
import type {
  CodeAgentMessage,
  CodeAgentOperation,
  ConsoleEntry,
  GitHubAccount,
  LinkedGitHubRepo,
  LinkedVercelProject,
  SelectedPreviewElement,
  VercelAccount,
  VibeProject,
} from '../../types';
import { STARTER_TEMPLATES } from '../../utils/starterTemplates';
import { exportWorkspaceAsZip, importFromDeviceFiles } from '../../utils/zipTransfer';
import {
  analyzeWorkspaceDiagnostics,
  buildPreviewSrcDoc,
} from '../../utils/codePreviewBuilder';
import {
  createDefaultProject,
  deleteStoredProject,
  getSavedActiveProjectId,
  loadAllProjects,
  loadSessionGitHubAccounts,
  loadSessionVercelAccount,
  saveProject,
  saveSessionGitHubAccounts,
  saveSessionVercelAccount,
  setSavedActiveProjectId,
} from '../../utils/ideStorage';
import FileTree from './FileTree';
import CodeEditorPane from './CodeEditorPane';
import LivePreviewPane from './LivePreviewPane';
import GitHubPanelModal from './GitHubPanelModal';
import VercelPanelModal from './VercelPanelModal';
import { withClientSealHeaders } from '../../utils/clientSecurity';

interface NextoCodeIDEProps {
  isOpen: boolean;
  onClose: () => void;
  brightness?: number;
}

type DesktopViewMode = 'split' | 'editor' | 'preview';
type MobileTab = 'chat' | 'code' | 'preview';

interface ToastState {
  id: number;
  message: string;
  tone: 'info' | 'success' | 'error';
}

const QUICK_PROMPTS = [
  'Build a modern dark SaaS landing page with pricing toggle and interactive features',
  'Create a responsive expense tracker app with Recharts graphs and local state',
  'Build a full-stack feedback board using api/feedback.ts endpoints and live updates',
  'Build an interactive Pomodoro focus timer with task list and visual progress ring',
];

function getDefaultEntryFile(files: Record<string, string>): string | null {
  const preferred = ['src/App.tsx', 'src/App.jsx', 'App.tsx', 'index.html'];
  for (const p of preferred) {
    if (files[p] !== undefined) return p;
  }
  const keys = Object.keys(files).sort();
  return keys[0] || null;
}

const NextoCodeIDE: React.FC<NextoCodeIDEProps> = ({ isOpen, onClose, brightness }) => {
  const initialProject = useMemo(() => createDefaultProject(0), []);
  const initialGitHubSession = useMemo(() => loadSessionGitHubAccounts(), []);
  const initialVercelAccount = useMemo(() => loadSessionVercelAccount(), []);

  // Multi-project state
  const [projects, setProjects] = useState<VibeProject[]>([initialProject]);
  const [activeProjectId, setActiveProjectId] = useState<string>(initialProject.id);
  const [storageReady, setStorageReady] = useState(false);

  const [projectName, setProjectName] = useState<string>(initialProject.name);
  const [files, setFiles] = useState<Record<string, string>>(initialProject.files);
  const [baselineFiles, setBaselineFiles] = useState<Record<string, string>>(initialProject.baselineFiles);
  const [openTabs, setOpenTabs] = useState<string[]>(() => {
    const entry = getDefaultEntryFile(initialProject.files);
    return entry ? [entry] : [];
  });
  const [activeFile, setActiveFile] = useState<string | null>(() =>
    getDefaultEntryFile(initialProject.files),
  );

  // IDE layout state
  const [desktopView, setDesktopView] = useState<DesktopViewMode>('split');
  const [mobileTab, setMobileTab] = useState<MobileTab>('chat');
  const [showExplorer, setShowExplorer] = useState<boolean>(true);
  const [showImportMenu, setShowImportMenu] = useState<boolean>(false);
  const [showProjectMenu, setShowProjectMenu] = useState<boolean>(false);
  const [isDraggingOver, setIsDraggingOver] = useState<boolean>(false);
  const [previewRefreshKey, setPreviewRefreshKey] = useState<number>(0);

  // Agent chat state
  const [chatMessages, setChatMessages] = useState<CodeAgentMessage[]>([]);
  const [promptInput, setPromptInput] = useState<string>('');
  const [attachedImage, setAttachedImage] = useState<string | undefined>(undefined);
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [agentStatus, setAgentStatus] = useState<string>('');
  const [liveOperations, setLiveOperations] = useState<CodeAgentOperation[]>([]);
  const [autoFixEnabled, setAutoFixEnabled] = useState<boolean>(true);

  // Visual element inspector
  const [inspectMode, setInspectMode] = useState<boolean>(false);
  const [selectedElement, setSelectedElement] = useState<SelectedPreviewElement | null>(null);

  // Runtime preview console
  const [consoleEntries, setConsoleEntries] = useState<ConsoleEntry[]>([]);

  // GitHub state (encrypted server sessionTokens stored in sessionStorage)
  const [githubAccounts, setGithubAccounts] = useState<GitHubAccount[]>(
    initialGitHubSession.accounts,
  );
  const [activeAccountId, setActiveAccountId] = useState<number | null>(
    initialGitHubSession.activeAccountId,
  );
  const [linkedRepo, setLinkedRepo] = useState<LinkedGitHubRepo | null>(null);
  const [isGitHubModalOpen, setIsGitHubModalOpen] = useState<boolean>(false);
  const [githubModalTab, setGithubModalTab] = useState<'import' | 'create' | 'push'>('import');

  // Vercel Integration state (sealed AES-256-GCM session token stored in sessionStorage)
  const [vercelAccount, setVercelAccount] = useState<VercelAccount | null>(initialVercelAccount);
  const [linkedVercel, setLinkedVercel] = useState<LinkedVercelProject | null>(null);
  const [isVercelModalOpen, setIsVercelModalOpen] = useState<boolean>(false);
  const [vercelModalTab, setVercelModalTab] = useState<'deploy' | 'env' | 'domains' | 'account'>('deploy');

  // Share / Publish modal state
  const [isPublishModalOpen, setIsPublishModalOpen] = useState<boolean>(false);
  const [isPublishing, setIsPublishing] = useState<boolean>(false);
  const [publishedUrl, setPublishedUrl] = useState<string | null>(null);
  const [copiedPublishUrl, setCopiedPublishUrl] = useState<boolean>(false);

  // Toast feedback
  const [toast, setToast] = useState<ToastState | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const importMenuRef = useRef<HTMLDivElement>(null);
  const projectMenuRef = useRef<HTMLDivElement>(null);
  const chatScrollRef = useRef<HTMLDivElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const filesRef = useRef<Record<string, string>>(files);
  const consoleEntriesRef = useRef<ConsoleEntry[]>(consoleEntries);
  const autoFixAttemptsRef = useRef<number>(0);

  const notify = useCallback((message: string, tone: 'info' | 'success' | 'error' = 'info') => {
    const id = Date.now();
    setToast({ id, message, tone });
    setTimeout(() => {
      setToast((curr) => (curr?.id === id ? null : curr));
    }, 4200);
  }, []);

  const applyProjectToState = useCallback((project: VibeProject) => {
    setActiveProjectId(project.id);
    setSavedActiveProjectId(project.id);
    setProjectName(project.name);
    setFiles(project.files);
    setBaselineFiles(project.baselineFiles);
    setChatMessages(project.chatMessages);
    setLinkedRepo(project.linkedRepo);
    setLinkedVercel(project.linkedVercel || null);
    const entry = getDefaultEntryFile(project.files);
    setOpenTabs(entry ? [entry] : []);
    setActiveFile(entry);
    setConsoleEntries([]);
    setSelectedElement(null);
    setInspectMode(false);
    setPublishedUrl(null);
    setPreviewRefreshKey((k) => k + 1);
  }, []);

  // Hydrate projects from IndexedDB on initial mount
  useEffect(() => {
    let mounted = true;
    loadAllProjects()
      .then((loaded) => {
        if (!mounted || loaded.length === 0) return;
        setProjects(loaded);
        const savedId = getSavedActiveProjectId();
        const chosen = loaded.find((p) => p.id === savedId) || loaded[0];
        applyProjectToState(chosen);
      })
      .finally(() => {
        if (mounted) setStorageReady(true);
      });
    return () => {
      mounted = false;
    };
  }, [applyProjectToState]);

  // Persist GitHub session accounts in sessionStorage
  useEffect(() => {
    saveSessionGitHubAccounts(githubAccounts, activeAccountId);
  }, [githubAccounts, activeAccountId]);

  // Persist sealed Vercel session bundle in sessionStorage
  useEffect(() => {
    saveSessionVercelAccount(vercelAccount);
  }, [vercelAccount]);

  useEffect(() => {
    filesRef.current = files;
  }, [files]);

  useEffect(() => {
    consoleEntriesRef.current = consoleEntries;
  }, [consoleEntries]);

  // Persist active project to IndexedDB
  useEffect(() => {
    if (!storageReady) return;
    const timer = setTimeout(() => {
      const updatedProject: VibeProject = {
        id: activeProjectId,
        name: projectName.trim() || 'nexto-vibe-app',
        files,
        baselineFiles,
        chatMessages: chatMessages.slice(-60),
        linkedRepo,
        linkedVercel,
        updatedAt: Date.now(),
      };
      setProjects((prev) => {
        const exists = prev.some((p) => p.id === activeProjectId);
        const nextList = exists
          ? prev.map((p) => (p.id === activeProjectId ? updatedProject : p))
          : [updatedProject, ...prev];
        return [...nextList].sort((a, b) => b.updatedAt - a.updatedAt);
      });
      saveProject(updatedProject);
    }, 250);
    return () => clearTimeout(timer);
  }, [storageReady, activeProjectId, projectName, files, baselineFiles, chatMessages, linkedRepo, linkedVercel]);

  useEffect(() => {
    if (chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
    }
  }, [chatMessages, liveOperations, agentStatus]);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (importMenuRef.current && !importMenuRef.current.contains(e.target as Node)) {
        setShowImportMenu(false);
      }
      if (projectMenuRef.current && !projectMenuRef.current.contains(e.target as Node)) {
        setShowProjectMenu(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  const diagnostics = useMemo(() => analyzeWorkspaceDiagnostics(files), [files]);

  const openFileInEditor = useCallback((path: string) => {
    setActiveFile(path);
    setOpenTabs((prev) => (prev.includes(path) ? prev : [...prev, path]));
  }, []);

  const handleCloseTab = useCallback(
    (path: string) => {
      setOpenTabs((prev) => {
        const next = prev.filter((p) => p !== path);
        if (activeFile === path) {
          setActiveFile(next[next.length - 1] || null);
        }
        return next;
      });
    },
    [activeFile],
  );

  const handleCreateFile = useCallback(
    (path: string) => {
      setFiles((prev) => {
        if (prev[path] !== undefined) return prev;
        return { ...prev, [path]: '' };
      });
      openFileInEditor(path);
    },
    [openFileInEditor],
  );

  const handleRenameFile = useCallback((oldPath: string, newPath: string) => {
    setFiles((prev) => {
      if (prev[oldPath] === undefined || prev[newPath] !== undefined) return prev;
      const next = { ...prev };
      next[newPath] = next[oldPath];
      delete next[oldPath];
      return next;
    });
    setOpenTabs((prev) => prev.map((t) => (t === oldPath ? newPath : t)));
    setActiveFile((curr) => (curr === oldPath ? newPath : curr));
  }, []);

  const handleDeleteFile = useCallback(
    (path: string) => {
      setFiles((prev) => {
        const next = { ...prev };
        delete next[path];
        return next;
      });
      handleCloseTab(path);
    },
    [handleCloseTab],
  );

  const handleChangeContent = useCallback((path: string, content: string) => {
    setFiles((prev) => ({ ...prev, [path]: content }));
  }, []);

  const handleRevertFile = useCallback(
    (path: string) => {
      if (baselineFiles[path] === undefined) return;
      setFiles((prev) => ({ ...prev, [path]: baselineFiles[path] }));
      notify(`Reverted ${path}`, 'info');
    },
    [baselineFiles, notify],
  );

  const loadWorkspaceFiles = useCallback(
    (newFiles: Record<string, string>, newName?: string, newLinkedRepo?: LinkedGitHubRepo | null) => {
      setFiles(newFiles);
      setBaselineFiles(newFiles);
      if (newName) setProjectName(newName);
      if (newLinkedRepo !== undefined) setLinkedRepo(newLinkedRepo);
      const entry = getDefaultEntryFile(newFiles);
      setOpenTabs(entry ? [entry] : []);
      setActiveFile(entry);
      setConsoleEntries([]);
      setPublishedUrl(null);
      setPreviewRefreshKey((k) => k + 1);
    },
    [],
  );

  const handleCreateNewProject = async (templateIdx = 0) => {
    const tpl = STARTER_TEMPLATES[templateIdx] || STARTER_TEMPLATES[0];
    const nextProj = createDefaultProject(
      templateIdx,
      `${tpl.id}-${projects.length + 1}`,
    );
    setProjects((prev) => [nextProj, ...prev]);
    await saveProject(nextProj);
    applyProjectToState(nextProj);
    setShowProjectMenu(false);
    notify(`Created "${nextProj.name}"`, 'success');
  };

  const handleDuplicateProject = async () => {
    const copy: VibeProject = {
      id: `proj-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: `${projectName}-copy`,
      files: { ...files },
      baselineFiles: { ...baselineFiles },
      chatMessages: [...chatMessages],
      linkedRepo: null,
      updatedAt: Date.now(),
    };
    setProjects((prev) => [copy, ...prev]);
    await saveProject(copy);
    applyProjectToState(copy);
    setShowProjectMenu(false);
    notify(`Duplicated to "${copy.name}"`, 'success');
  };

  const handleDeleteProject = async (id: string) => {
    if (projects.length <= 1) {
      notify('At least one project must remain in workspace.', 'error');
      return;
    }
    const remaining = projects.filter((p) => p.id !== id);
    setProjects(remaining);
    await deleteStoredProject(id);
    if (activeProjectId === id && remaining[0]) {
      applyProjectToState(remaining[0]);
    }
    notify('Project deleted.', 'info');
  };

  const handleDeviceImport = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    try {
      const { files: imported, skippedCount } = await importFromDeviceFiles(fileList);
      const count = Object.keys(imported).length;
      if (count === 0) {
        notify('No supported text or code files were found in selection.', 'error');
        return;
      }

      const firstZipName = Array.from(fileList).find((f) => f.name.toLowerCase().endsWith('.zip'))?.name;
      const derivedName = firstZipName ? firstZipName.replace(/\.zip$/i, '') : projectName;

      loadWorkspaceFiles(imported, derivedName, null);
      notify(
        `Imported ${count} files from device${skippedCount > 0 ? ` (${skippedCount} binary/ignored skipped)` : ''}.`,
        'success',
      );
      setShowImportMenu(false);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to import files.', 'error');
    }
  };

  const handleDropFiles = async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      await handleDeviceImport(e.dataTransfer.files);
    }
  };

  const handleExportZip = async () => {
    if (Object.keys(files).length === 0) {
      notify('Workspace is empty.', 'error');
      return;
    }
    try {
      await exportWorkspaceAsZip(files, projectName);
      notify(`Exported ${projectName}.zip`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to export ZIP.', 'error');
    }
  };

  const handleDownloadStandaloneHtml = () => {
    const html = buildPreviewSrcDoc(files);
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${projectName.replace(/[^a-z0-9-_]/gi, '-') || 'nexto-app'}.html`;
    a.click();
    URL.revokeObjectURL(url);
    notify('Downloaded standalone HTML bundle.', 'success');
  };

  const handlePublishLive = async () => {
    if (isPublishing) return;
    setIsPublishing(true);
    setPublishedUrl(null);
    try {
      const html = buildPreviewSrcDoc(files);
      const res = await fetch('/api/code/publish', {
        method: 'POST',
        headers: withClientSealHeaders({ 'Content-Type': 'application/json' }),
        credentials: 'include',
        body: JSON.stringify({
          title: projectName,
          html,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.url) {
        throw new Error(data?.error || 'Publish failed');
      }
      const fullUrl = `${window.location.origin}${data.url}`;
      setPublishedUrl(fullUrl);
      notify('Published sandboxed live preview link!', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not publish preview.', 'error');
    } finally {
      setIsPublishing(false);
    }
  };

  const handleAttachScreenshot = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setAttachedImage(reader.result);
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const runVibeAgent = useCallback(
    async (customPrompt?: string, options?: { isAutoFix?: boolean }) => {
      const promptText = (customPrompt ?? promptInput).trim();
      const imagePayload = customPrompt ? undefined : attachedImage;
      if (isGenerating || (!promptText && !imagePayload)) return;

      if (!options?.isAutoFix) {
        autoFixAttemptsRef.current = 0;
      }

      const activeSelectedElement = customPrompt ? undefined : selectedElement;
      const snapshotBefore = { ...filesRef.current };
      const userMsg: CodeAgentMessage = {
        id: `u-${Date.now()}`,
        role: 'user',
        content: activeSelectedElement
          ? `[Target: <${activeSelectedElement.tagName}> ${activeSelectedElement.selectorHint}] ${promptText}`
          : promptText || 'Implement from attached screenshot',
        image: imagePayload,
        timestamp: Date.now(),
      };

      const historyPayload = chatMessages.slice(-8).map((m) => ({
        role: m.role,
        content: m.content,
      }));

      setChatMessages((prev) => [...prev, userMsg]);
      if (!customPrompt) {
        setPromptInput('');
        setAttachedImage(undefined);
        setSelectedElement(null);
      }
      setIsGenerating(true);
      setAgentStatus(options?.isAutoFix ? 'Auto-fixing runtime preview issue...' : 'Inspecting workspace...');
      setLiveOperations([]);

      const collectedOps: CodeAgentOperation[] = [];
      let assistantText = '';
      const controller = new AbortController();
      abortControllerRef.current = controller;

      const recentErrors = consoleEntriesRef.current
        .filter((e) => e.level === 'error')
        .slice(-5)
        .map((e) => e.text);

      let updatedAnyFile = false;

      try {
        const response = await fetch('/api/code/agent', {
          method: 'POST',
          headers: withClientSealHeaders({ 'Content-Type': 'application/json' }),
          credentials: 'include',
          signal: controller.signal,
          body: JSON.stringify({
            prompt: promptText,
            imageBase64: imagePayload,
            files: filesRef.current,
            activeFilePath: activeFile || '',
            selectedElement: activeSelectedElement || undefined,
            consoleErrors: recentErrors,
            history: historyPayload,
          }),
        });

        if (!response.ok || !response.body) {
          let errMsg = `Agent request failed (${response.status})`;
          try {
            const ct = response.headers.get('content-type') || '';
            if (ct.includes('application/json')) {
              const j = await response.json();
              if (j?.error) errMsg = j.error;
            } else {
              const t = await response.text();
              if (t) errMsg = t.trim().slice(0, 120);
            }
          } catch {
            // ignore
          }
          throw new Error(errMsg);
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith('data:')) continue;
            const rawJson = trimmed.slice(5).trim();
            if (!rawJson) continue;

            let evt: {
              type?: string;
              message?: string;
              operation?: CodeAgentOperation;
              path?: string;
              content?: string;
              text?: string;
              error?: string;
            };
            try {
              evt = JSON.parse(rawJson);
            } catch {
              continue;
            }

            if (evt.type === 'status' && evt.message) {
              setAgentStatus(evt.message);
            } else if (evt.type === 'operation' && evt.operation) {
              collectedOps.push(evt.operation);
              setLiveOperations([...collectedOps]);
            } else if (evt.type === 'file_update' && evt.path && typeof evt.content === 'string') {
              const targetPath = evt.path;
              const newContent = evt.content;
              updatedAnyFile = true;
              setFiles((prev) => ({ ...prev, [targetPath]: newContent }));
              openFileInEditor(targetPath);
            } else if (evt.type === 'file_delete' && evt.path) {
              const delPath = evt.path;
              updatedAnyFile = true;
              setFiles((prev) => {
                const copy = { ...prev };
                delete copy[delPath];
                return copy;
              });
              handleCloseTab(delPath);
            } else if (evt.type === 'text' && evt.text) {
              assistantText = evt.text;
            } else if (evt.type === 'error') {
              throw new Error(evt.error || 'Agent execution error');
            }
          }
        }

        if (updatedAnyFile) {
          setConsoleEntries([]);
          setPreviewRefreshKey((k) => k + 1);
        }

        const assistantMsg: CodeAgentMessage = {
          id: `a-${Date.now()}`,
          role: 'assistant',
          content: assistantText || 'Workspace updated.',
          operations: collectedOps,
          timestamp: Date.now(),
          snapshotBefore,
        };
        setChatMessages((prev) => [...prev, assistantMsg]);
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') {
          setChatMessages((prev) => [
            ...prev,
            {
              id: `a-${Date.now()}`,
              role: 'assistant',
              content: 'Generation stopped by user.',
              operations: collectedOps,
              timestamp: Date.now(),
              snapshotBefore,
            },
          ]);
        } else {
          const msg = err instanceof Error ? err.message : 'Something went wrong.';
          setChatMessages((prev) => [
            ...prev,
            {
              id: `a-${Date.now()}`,
              role: 'assistant',
              content: `Error: ${msg}`,
              operations: collectedOps,
              timestamp: Date.now(),
            },
          ]);
        }
      } finally {
        abortControllerRef.current = null;
        setIsGenerating(false);
        setAgentStatus('');
        setLiveOperations([]);

        // Autonomous Auto-Fix Loop (bounded max 2 retries per manual prompt)
        if (updatedAnyFile && autoFixEnabled && autoFixAttemptsRef.current < 2) {
          setTimeout(() => {
            const errs = consoleEntriesRef.current.filter((e) => e.level === 'error');
            if (errs.length > 0 && autoFixAttemptsRef.current < 2) {
              autoFixAttemptsRef.current += 1;
              const summary = errs.slice(-3).map((e) => e.text).join('\n');
              runVibeAgent(
                `Auto-Fix detected runtime console error(s) in preview. Diagnose and fix the root cause:\n${summary}`,
                { isAutoFix: true },
              );
            }
          }, 1400);
        }
      }
    },
    [
      promptInput,
      attachedImage,
      isGenerating,
      selectedElement,
      chatMessages,
      activeFile,
      autoFixEnabled,
      openFileInEditor,
      handleCloseTab,
    ],
  );

  const handleStopAgent = () => {
    abortControllerRef.current?.abort();
  };

  const handleUndoTurn = (snapshot: Record<string, string>) => {
    setFiles(snapshot);
    const entry = getDefaultEntryFile(snapshot);
    if (entry && !openTabs.includes(entry)) {
      openFileInEditor(entry);
    }
    setPreviewRefreshKey((k) => k + 1);
    notify('Restored workspace to before this turn.', 'info');
  };

  const handleAddConsoleEntry = useCallback(
    (entry: Omit<ConsoleEntry, 'id' | 'timestamp'>) => {
      setConsoleEntries((prev) => [
        ...prev.slice(-80),
        {
          ...entry,
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          timestamp: Date.now(),
        },
      ]);
    },
    [],
  );

  const handleAddGitHubAccount = useCallback((account: GitHubAccount) => {
    setGithubAccounts((prev) => {
      const exists = prev.some((a) => a.id === account.id);
      if (exists) {
        return prev.map((a) => (a.id === account.id ? account : a));
      }
      return [...prev, account];
    });
    setActiveAccountId(account.id);
  }, []);

  const handleRemoveGitHubAccount = useCallback(
    (id: number) => {
      setGithubAccounts((prev) => {
        const remaining = prev.filter((a) => a.id !== id);
        if (activeAccountId === id) {
          setActiveAccountId(remaining[0]?.id ?? null);
        }
        return remaining;
      });
    },
    [activeAccountId],
  );

  const activeAccount = useMemo(
    () => githubAccounts.find((a) => a.id === activeAccountId) || githubAccounts[0] || null,
    [githubAccounts, activeAccountId],
  );

  const modifiedCount = useMemo(() => {
    let count = 0;
    for (const [k, v] of Object.entries(files)) {
      if (baselineFiles[k] !== v) count += 1;
    }
    return count;
  }, [files, baselineFiles]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[80] bg-[#0B0F19] text-slate-100 flex flex-col font-sans overflow-hidden"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDraggingOver(true);
      }}
      onDragLeave={() => setIsDraggingOver(false)}
      onDrop={handleDropFiles}
    >
      {/* Hidden device file/folder inputs */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          handleDeviceImport(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
        className="hidden"
        onChange={(e) => {
          handleDeviceImport(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleAttachScreenshot}
      />

      {/* Drag & Drop Overlay */}
      {isDraggingOver && (
        <div className="absolute inset-0 z-[120] bg-blue-950/80 backdrop-blur-sm border-2 border-dashed border-blue-400 flex flex-col items-center justify-center p-6 text-center pointer-events-none">
          <Upload size={42} className="text-blue-300 mb-3" />
          <p className="text-lg font-bold text-white">Drop files or .zip archive to import</p>
          <p className="text-sm text-blue-200 mt-1">Workspace files will update immediately</p>
        </div>
      )}

      {/* Toast Notification */}
      {toast && (
        <div
          className={`fixed top-16 right-4 z-[130] px-3.5 py-2.5 rounded-xl border shadow-xl flex items-center gap-2 text-xs font-medium max-w-sm ${
            toast.tone === 'success'
              ? 'bg-emerald-950/95 border-emerald-500/40 text-emerald-100'
              : toast.tone === 'error'
                ? 'bg-rose-950/95 border-rose-500/40 text-rose-100'
                : 'bg-slate-900/95 border-slate-700 text-slate-100'
          }`}
        >
          {toast.tone === 'success' ? (
            <CheckCircle2 size={15} className="text-emerald-400 shrink-0" />
          ) : toast.tone === 'error' ? (
            <AlertCircle size={15} className="text-rose-400 shrink-0" />
          ) : (
            <NextoLogo className="w-5 h-5 shrink-0" brightness={brightness} />
          )}
          <span className="flex-1">{toast.message}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="text-slate-400 hover:text-white"
          >
            <X size={13} />
          </button>
        </div>
      )}

      {/* Top IDE Header */}
      <header className="h-14 px-2.5 sm:px-4 bg-[#0F172A] border-b border-slate-800 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 transition-colors shrink-0"
            title="Back to Nexto Chat"
          >
            <ArrowLeft size={18} />
          </button>

          <div className="flex items-center gap-2 min-w-0 relative" ref={projectMenuRef}>
            <NextoLogo className="w-8 h-8 shrink-0" brightness={brightness} />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-bold tracking-tight text-white whitespace-nowrap">
                  Nexto Code
                </span>
              </div>
              <div className="flex items-center gap-1">
                <input
                  type="text"
                  value={projectName}
                  onChange={(e) => setProjectName(e.target.value)}
                  aria-label="Project Name"
                  className="bg-transparent text-[11px] font-mono text-slate-300 hover:text-white focus:text-white focus:outline-none w-24 sm:w-36 truncate"
                />
                <button
                  type="button"
                  onClick={() => setShowProjectMenu((m) => !m)}
                  className="p-0.5 rounded text-slate-400 hover:text-white hover:bg-slate-800 transition-colors shrink-0"
                  title="Switch or manage saved projects"
                >
                  <ChevronDown size={13} />
                </button>
              </div>
            </div>

            {showProjectMenu && (
              <div className="absolute left-0 top-12 w-72 bg-[#0F172A] border border-slate-700 rounded-xl shadow-2xl py-2 z-[115] text-xs">
                <div className="px-3.5 pb-1.5 flex items-center justify-between border-b border-slate-800">
                  <span className="text-[11px] font-semibold text-slate-400">
                    Saved Projects ({projects.length})
                  </span>
                  <button
                    type="button"
                    onClick={handleDuplicateProject}
                    className="text-[11px] text-blue-400 hover:text-blue-300 flex items-center gap-1"
                  >
                    <CopyPlus size={12} />
                    <span>Duplicate</span>
                  </button>
                </div>

                <div className="max-h-52 overflow-y-auto py-1">
                  {projects.map((p) => {
                    const isActive = p.id === activeProjectId;
                    return (
                      <div
                        key={p.id}
                        className={`flex items-center justify-between gap-2 px-3.5 py-2 hover:bg-slate-800/80 ${
                          isActive ? 'bg-blue-600/15 text-white' : 'text-slate-300'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            applyProjectToState(p);
                            setShowProjectMenu(false);
                          }}
                          className="flex-1 text-left min-w-0"
                        >
                          <div className="font-mono font-medium truncate flex items-center gap-1.5">
                            {isActive && <Check size={12} className="text-blue-400 shrink-0" />}
                            <span className="truncate">{p.name}</span>
                          </div>
                          <div className="text-[10.5px] text-slate-500 tabular-nums">
                            {Object.keys(p.files).length} files ·{' '}
                            {new Date(p.updatedAt).toLocaleDateString()}
                          </div>
                        </button>
                        {projects.length > 1 && (
                          <button
                            type="button"
                            onClick={() => handleDeleteProject(p.id)}
                            className="p-1 text-slate-500 hover:text-rose-400 rounded"
                            title="Delete project"
                          >
                            <Trash2 size={12} />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>

                <div className="mt-1 pt-2 border-t border-slate-800 px-3.5 space-y-1">
                  <p className="text-[10.5px] font-semibold text-slate-400 flex items-center gap-1">
                    <Plus size={12} />
                    <span>New Project from Template</span>
                  </p>
                  {STARTER_TEMPLATES.map((tpl, idx) => (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => handleCreateNewProject(idx)}
                      className="w-full text-left px-2 py-1.5 rounded-lg hover:bg-slate-800 text-slate-300 flex items-center gap-2 transition-colors"
                    >
                      <Layers size={12} className="text-blue-400 shrink-0" />
                      <span className="truncate">{tpl.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Center Desktop Layout Switcher */}
        <div className="hidden lg:flex items-center gap-1 bg-slate-950/90 border border-slate-800 p-1 rounded-lg">
          <button
            type="button"
            onClick={() => setShowExplorer((e) => !e)}
            className={`px-2 py-1 rounded-md text-xs font-medium flex items-center gap-1 transition-colors ${
              showExplorer ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
            }`}
            title="Toggle File Explorer"
          >
            <PanelLeft size={13} />
          </button>
          <div className="w-px h-4 bg-slate-800" />
          <button
            type="button"
            onClick={() => setDesktopView('split')}
            className={`px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
              desktopView === 'split'
                ? 'bg-blue-600 text-white'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <Columns2 size={13} />
            <span>Split</span>
          </button>
          <button
            type="button"
            onClick={() => setDesktopView('editor')}
            className={`px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
              desktopView === 'editor'
                ? 'bg-blue-600 text-white'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <FileCode2 size={13} />
            <span>Code</span>
          </button>
          <button
            type="button"
            onClick={() => setDesktopView('preview')}
            className={`px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
              desktopView === 'preview'
                ? 'bg-blue-600 text-white'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <Eye size={13} />
            <span>Preview</span>
          </button>
        </div>

        {/* Right Actions: Import, Export ZIP, Share/Deploy, GitHub */}
        <div className="flex items-center gap-1.5 shrink-0">
          {/* Import Dropdown */}
          <div className="relative" ref={importMenuRef}>
            <button
              type="button"
              onClick={() => setShowImportMenu((m) => !m)}
              className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-slate-200 flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
            >
              <Upload size={13} />
              <span className="hidden sm:inline">Import</span>
              <ChevronDown size={12} />
            </button>

            {showImportMenu && (
              <div className="absolute right-0 mt-1.5 w-64 bg-[#0F172A] border border-slate-700 rounded-xl shadow-2xl py-1.5 z-[110] text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setShowImportMenu(false);
                    setGithubModalTab('import');
                    setIsGitHubModalOpen(true);
                  }}
                  className="w-full px-3.5 py-2 text-left text-slate-200 hover:bg-slate-800 flex items-center gap-2.5"
                >
                  <FolderGit2 size={14} className="text-blue-400 shrink-0" />
                  <span>Import from GitHub Repo</span>
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="w-full px-3.5 py-2 text-left text-slate-200 hover:bg-slate-800 flex items-center gap-2.5"
                >
                  <Upload size={14} className="text-emerald-400 shrink-0" />
                  <span>Import Files or .ZIP (Phone / PC)</span>
                </button>
                <button
                  type="button"
                  onClick={() => folderInputRef.current?.click()}
                  className="w-full px-3.5 py-2 text-left text-slate-200 hover:bg-slate-800 flex items-center gap-2.5"
                >
                  <FolderOpen size={14} className="text-amber-400 shrink-0" />
                  <span>Import Project Folder</span>
                </button>
                <div className="my-1 border-t border-slate-800" />
                <div className="px-3.5 py-1 text-[11px] text-slate-500 font-semibold">
                  Load Template into Current
                </div>
                {STARTER_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => {
                      loadWorkspaceFiles({ ...tpl.files }, tpl.id, null);
                      setShowImportMenu(false);
                      notify(`Loaded "${tpl.name}" template`, 'info');
                    }}
                    className="w-full px-3.5 py-2 text-left text-slate-300 hover:bg-slate-800 flex items-center gap-2.5"
                  >
                    <Layers size={13} className="text-slate-400 shrink-0" />
                    <span className="truncate">{tpl.name}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Export ZIP */}
          <button
            type="button"
            onClick={handleExportZip}
            className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-slate-200 flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
            title="Export workspace as ZIP"
          >
            <Download size={13} />
            <span className="hidden xl:inline">ZIP</span>
          </button>

          {/* Vercel Integration Button */}
          <button
            type="button"
            onClick={() => {
              setVercelModalTab('deploy');
              setIsVercelModalOpen(true);
            }}
            className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
              vercelAccount
                ? 'bg-emerald-600/20 hover:bg-emerald-600/30 border-emerald-500/40 text-emerald-100'
                : 'bg-slate-900 hover:bg-slate-800 border-slate-700 text-white'
            }`}
            title="Host on Vercel, check subdomain, manage env vars & domains"
          >
            <svg viewBox="0 0 76 65" fill="currentColor" className="w-3 h-3" aria-hidden="true">
              <path d="M37.5274 0L75.0548 65H0L37.5274 0Z" />
            </svg>
            <span className="hidden sm:inline">
              {linkedVercel ? linkedVercel.name : 'Vercel'}
            </span>
          </button>

          {/* Publish / Deploy */}
          <button
            type="button"
            onClick={() => setIsPublishModalOpen(true)}
            className="px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
            title="Publish shareable preview or deploy"
          >
            <Rocket size={13} />
            <span className="hidden sm:inline">Deploy</span>
          </button>

          {/* GitHub Button */}
          <button
            type="button"
            onClick={() => {
              setGithubModalTab(linkedRepo ? 'push' : 'import');
              setIsGitHubModalOpen(true);
            }}
            className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
              activeAccount
                ? 'bg-blue-600/20 hover:bg-blue-600/30 border-blue-500/40 text-blue-100'
                : 'bg-white hover:bg-slate-200 border-white text-slate-950'
            }`}
          >
            {activeAccount ? (
              <img
                src={activeAccount.avatarUrl}
                alt={activeAccount.login}
                referrerPolicy="no-referrer"
                className="w-4 h-4 rounded object-cover"
              />
            ) : (
              <Github size={14} />
            )}
            <span className="hidden md:inline">
              {linkedRepo
                ? `${linkedRepo.owner}/${linkedRepo.repo}`
                : activeAccount
                  ? `@${activeAccount.login}`
                  : 'GitHub'}
            </span>
            <span className="inline md:hidden">
              {activeAccount ? `@${activeAccount.login}` : 'GitHub'}
            </span>
            {modifiedCount > 0 && (
              <span className="px-1.5 py-0.2 rounded bg-amber-500 text-slate-950 text-[10px] font-bold tabular-nums">
                {modifiedCount}
              </span>
            )}
          </button>
        </div>
      </header>

      {/* Mobile Tab Switcher */}
      <div className="lg:hidden flex items-center border-b border-slate-800 bg-[#0F172A] px-2 py-1.5 gap-1 shrink-0">
        <button
          type="button"
          onClick={() => setMobileTab('chat')}
          className={`flex-1 py-1.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors ${
            mobileTab === 'chat' ? 'bg-blue-600 text-white' : 'text-slate-400'
          }`}
        >
          <NextoLogo className="w-4 h-4" brightness={brightness} />
          <span>Vibe Chat</span>
        </button>
        <button
          type="button"
          onClick={() => setMobileTab('code')}
          className={`flex-1 py-1.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors ${
            mobileTab === 'code' ? 'bg-blue-600 text-white' : 'text-slate-400'
          }`}
        >
          <FileCode2 size={13} />
          <span>Files & Code</span>
        </button>
        <button
          type="button"
          onClick={() => setMobileTab('preview')}
          className={`flex-1 py-1.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors ${
            mobileTab === 'preview' ? 'bg-blue-600 text-white' : 'text-slate-400'
          }`}
        >
          <Eye size={13} />
          <span>Preview</span>
        </button>
      </div>

      {/* Main Workspace Area */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Left Vibe Coding Chat Panel */}
        <section
          className={`${
            mobileTab === 'chat' ? 'flex' : 'hidden'
          } lg:flex flex-col w-full lg:w-[370px] xl:w-[410px] shrink-0 border-r border-slate-800 bg-[#0F172A] min-h-0`}
        >
          <div className="px-3.5 py-2.5 border-b border-slate-800 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <NextoLogo className="w-5 h-5 shrink-0" brightness={brightness} />
              <span className="text-xs font-semibold text-slate-200 truncate">Vibe Coding Agent</span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setAutoFixEnabled((v) => !v)}
                className={`px-2 py-1 rounded-md text-[11px] font-medium flex items-center gap-1 transition-colors whitespace-nowrap ${
                  autoFixEnabled
                    ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                    : 'bg-slate-800 text-slate-400 border border-slate-700'
                }`}
                title="Automatically fix runtime preview errors after AI edits"
              >
                <Wrench size={11} />
                <span>Auto-Fix {autoFixEnabled ? 'On' : 'Off'}</span>
              </button>
              {chatMessages.length > 0 && (
                <button
                  type="button"
                  onClick={() => setChatMessages([])}
                  className="p-1 text-slate-500 hover:text-slate-200 rounded transition-colors"
                  title="Clear agent conversation"
                >
                  <Trash2 size={13} />
                </button>
              )}
            </div>
          </div>

          <div ref={chatScrollRef} className="flex-1 overflow-y-auto p-3.5 space-y-4">
            {chatMessages.length === 0 && !isGenerating && (
              <div className="space-y-4 py-2">
                <div className="p-3.5 rounded-xl bg-slate-900/90 border border-slate-800 flex items-center gap-3">
                  <div className="w-14 h-16 shrink-0">
                    <NextoRobot3D
                      state="idle"
                      brightness={brightness}
                      enableOrbit={false}
                      cameraDistance={4.85}
                      cameraY={1.5}
                      targetY={1.34}
                    />
                  </div>
                  <div className="space-y-1 min-w-0">
                    <h3 className="text-sm font-bold text-white">Build anything with Nexto Code</h3>
                    <p className="text-xs text-slate-400 leading-relaxed">
                      Describe features, attach screenshots, click Select on preview elements, install npm packages, or build full-stack virtual APIs.
                    </p>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <p className="text-[11px] font-semibold text-slate-500">
                    Try a prompt
                  </p>
                  {QUICK_PROMPTS.map((qp, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => runVibeAgent(qp)}
                      className="w-full text-left p-2.5 rounded-xl bg-slate-900/60 hover:bg-slate-800 border border-slate-800 hover:border-slate-700 text-xs text-slate-300 transition-colors"
                    >
                      {qp}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {chatMessages.map((msg) => (
              <div
                key={msg.id}
                className={`space-y-2 ${msg.role === 'user' ? 'flex flex-col items-end' : ''}`}
              >
                {msg.role === 'user' ? (
                  <div className="max-w-[90%] rounded-2xl rounded-br-sm bg-blue-600 text-white px-3.5 py-2.5 text-xs leading-relaxed space-y-2 shadow-sm">
                    {msg.image && (
                      <img
                        src={msg.image}
                        alt="Attached UI reference"
                        className="rounded-lg max-h-40 object-contain bg-black/20"
                      />
                    )}
                    <p className="whitespace-pre-wrap break-words">{msg.content}</p>
                  </div>
                ) : (
                  <div className="rounded-2xl rounded-bl-sm bg-slate-900 border border-slate-800 p-3 text-xs text-slate-200 space-y-2.5">
                    {msg.operations && msg.operations.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {msg.operations.map((op, i) => {
                          const canOpen =
                            (op.type === 'create' ||
                              op.type === 'update' ||
                              op.type === 'read' ||
                              op.type === 'install') &&
                            files[op.path] !== undefined;
                          return (
                            <button
                              key={`${op.path}-${i}`}
                              type="button"
                              disabled={!canOpen}
                              onClick={() => {
                                if (canOpen) {
                                  openFileInEditor(op.path);
                                  setMobileTab('code');
                                }
                              }}
                              className={`px-2 py-1 rounded-md border font-mono text-[11px] flex items-center gap-1 transition-colors ${
                                op.type === 'create'
                                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                                  : op.type === 'update'
                                    ? 'bg-blue-500/10 border-blue-500/30 text-blue-300'
                                    : op.type === 'install'
                                      ? 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                                      : op.type === 'delete'
                                        ? 'bg-rose-500/10 border-rose-500/30 text-rose-300'
                                        : 'bg-slate-800 border-slate-700 text-slate-300'
                              }`}
                              title={op.summary || op.path}
                            >
                              <span className="uppercase text-[9px] font-bold opacity-80">
                                {op.type}
                              </span>
                              <span className="truncate max-w-[160px]">{op.path}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    <p className="whitespace-pre-wrap break-words leading-relaxed">{msg.content}</p>

                    {msg.snapshotBefore && (
                      <div className="pt-1 border-t border-slate-800/80 flex justify-end">
                        <button
                          type="button"
                          onClick={() => handleUndoTurn(msg.snapshotBefore!)}
                          className="text-[11px] text-slate-400 hover:text-white flex items-center gap-1 transition-colors"
                        >
                          <Undo2 size={11} />
                          <span>Undo turn</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))}

            {isGenerating && (
              <div className="rounded-2xl bg-slate-900 border border-blue-500/30 p-3 text-xs space-y-2.5">
                <div className="flex items-center gap-2.5 text-blue-300 font-medium">
                  <div className="w-9 h-10 shrink-0">
                    <NextoRobot3D
                      state="thinking"
                      brightness={brightness}
                      enableOrbit={false}
                      cameraDistance={4.85}
                      cameraY={1.5}
                      targetY={1.34}
                    />
                  </div>
                  <div className="flex items-center gap-2 min-w-0">
                    <Loader2 size={14} className="animate-spin shrink-0" />
                    <span className="truncate">{agentStatus || 'Working...'}</span>
                  </div>
                </div>
                {liveOperations.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {liveOperations.map((op, i) => (
                      <span
                        key={`${op.path}-${i}`}
                        className="px-2 py-0.5 rounded bg-slate-950 border border-slate-800 font-mono text-[10.5px] text-slate-300"
                      >
                        {op.type}: {op.path}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Chat Input Area */}
          <div className="p-3 border-t border-slate-800 bg-[#0B0F19] space-y-2">
            {selectedElement && (
              <div className="px-2.5 py-1.5 rounded-lg bg-blue-600/15 border border-blue-500/40 flex items-center justify-between gap-2 text-[11px]">
                <div className="flex items-center gap-1.5 min-w-0 text-blue-200 font-mono">
                  <Sparkles size={12} className="text-blue-400 shrink-0" />
                  <span className="truncate">
                    Selected: &lt;{selectedElement.tagName}&gt;{' '}
                    {selectedElement.textContent
                      ? `"${selectedElement.textContent.slice(0, 32)}"`
                      : selectedElement.selectorHint}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedElement(null)}
                  className="text-blue-300 hover:text-white shrink-0"
                  title="Clear element target"
                >
                  <X size={12} />
                </button>
              </div>
            )}

            {attachedImage && (
              <div className="relative inline-block">
                <img
                  src={attachedImage}
                  alt="Preview"
                  className="h-14 rounded-lg border border-slate-700 object-cover"
                />
                <button
                  type="button"
                  onClick={() => setAttachedImage(undefined)}
                  className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-slate-900 border border-slate-700 text-slate-200 flex items-center justify-center"
                >
                  <X size={11} />
                </button>
              </div>
            )}

            <div className="bg-[#0F172A] border border-slate-700/90 focus-within:border-blue-500 rounded-xl p-2 flex flex-col gap-2">
              <textarea
                value={promptInput}
                onChange={(e) => setPromptInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    runVibeAgent();
                  }
                }}
                rows={2}
                placeholder={
                  selectedElement
                    ? `Describe how to edit <${selectedElement.tagName}>...`
                    : 'Ask Nexto Code to build, refactor, or fix bugs...'
                }
                className="w-full bg-transparent text-xs text-slate-100 placeholder-slate-500 focus:outline-none resize-none leading-relaxed"
              />
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1 min-w-0">
                  <button
                    type="button"
                    onClick={() => imageInputRef.current?.click()}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors shrink-0"
                    title="Attach UI screenshot"
                  >
                    <ImagePlus size={15} />
                  </button>
                  <span className="text-[10px] text-slate-500 font-mono hidden sm:inline truncate">
                    {activeFile ? `Context: ${activeFile}` : `${Object.keys(files).length} files`}
                  </span>
                </div>

                {isGenerating ? (
                  <button
                    type="button"
                    onClick={handleStopAgent}
                    className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold flex items-center gap-1.5 transition-colors shrink-0"
                  >
                    <Square size={12} />
                    <span>Stop</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={!promptInput.trim() && !attachedImage}
                    onClick={() => runVibeAgent()}
                    className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-xs font-semibold flex items-center gap-1.5 transition-colors shrink-0"
                  >
                    <Send size={12} />
                    <span>Build</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Center/Right: File Explorer + Editor + Live Preview */}
        <div className="flex-1 min-w-0 flex overflow-hidden">
          {/* File Tree + Code Editor */}
          <div
            className={`${
              mobileTab === 'code'
                ? 'flex flex-col sm:flex-row flex-1'
                : desktopView === 'preview'
                  ? 'hidden'
                  : desktopView === 'editor'
                    ? 'hidden lg:flex flex-1'
                    : 'hidden lg:flex w-1/2 border-r border-slate-800'
            } min-w-0 min-h-0`}
          >
            {(showExplorer || mobileTab === 'code') && (
              <div className="w-full sm:w-52 lg:w-56 h-48 sm:h-full shrink-0 border-b sm:border-b-0 border-slate-800">
                <FileTree
                  files={files}
                  baselineFiles={baselineFiles}
                  activeFile={activeFile}
                  onSelectFile={(path) => {
                    openFileInEditor(path);
                  }}
                  onCreateFile={handleCreateFile}
                  onRenameFile={handleRenameFile}
                  onDeleteFile={handleDeleteFile}
                />
              </div>
            )}

            <div className="flex-1 min-w-0 min-h-0">
              <CodeEditorPane
                files={files}
                baselineFiles={baselineFiles}
                openTabs={openTabs}
                activeFile={activeFile}
                diagnostics={diagnostics}
                onSelectTab={setActiveFile}
                onCloseTab={handleCloseTab}
                onChangeContent={handleChangeContent}
                onRevertFile={handleRevertFile}
                onFixDiagnosticWithAI={(diag) => {
                  setMobileTab('chat');
                  runVibeAgent(
                    `Fix this diagnostic in ${diag.file} at line ${diag.line}: ${diag.message}`,
                  );
                }}
              />
            </div>
          </div>

          {/* Live Preview */}
          <div
            className={`${
              mobileTab === 'preview'
                ? 'flex flex-1'
                : desktopView === 'editor'
                  ? 'hidden'
                  : desktopView === 'preview'
                    ? 'hidden lg:flex flex-1'
                    : 'hidden lg:flex w-1/2'
            } min-w-0 min-h-0`}
          >
            <LivePreviewPane
              files={files}
              refreshKey={previewRefreshKey}
              consoleEntries={consoleEntries}
              inspectMode={inspectMode}
              onToggleInspectMode={() => setInspectMode((v) => !v)}
              onSelectElement={(el) => {
                setInspectMode(false);
                setSelectedElement(el);
                setMobileTab('chat');
                notify(`Selected <${el.tagName}> to target in Vibe Chat`, 'info');
              }}
              onAddConsoleEntry={handleAddConsoleEntry}
              onClearConsole={() => setConsoleEntries([])}
              onFixErrorWithAI={(errSummary) => {
                setMobileTab('chat');
                runVibeAgent(
                  `Fix this runtime preview error and verify all imports/types are valid:\n${errSummary}`,
                );
              }}
              onUpdateWorkspaceFiles={(nextFiles) => setFiles(nextFiles)}
              onTriggerRefresh={() => setPreviewRefreshKey((k) => k + 1)}
              onOpenPublishModal={() => setIsPublishModalOpen(true)}
            />
          </div>
        </div>
      </div>

      {/* Share / Publish / Deploy Modal */}
      {isPublishModalOpen && (
        <div className="fixed inset-0 z-[130] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#0F172A] border border-slate-700 rounded-2xl shadow-2xl overflow-hidden text-xs">
            <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Globe size={16} className="text-blue-400" />
                <h2 className="text-sm font-bold text-white">Share & Deploy Project</h2>
              </div>
              <button
                type="button"
                onClick={() => setIsPublishModalOpen(false)}
                className="p-1 text-slate-400 hover:text-white rounded"
              >
                <X size={16} />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div className="p-3.5 rounded-xl bg-slate-900 border border-slate-800 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-semibold text-white">Sandboxed Share Link</h3>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Creates an isolated live preview link for "{projectName}"
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={isPublishing}
                    onClick={handlePublishLive}
                    className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    {isPublishing ? <Loader2 size={13} className="animate-spin" /> : <Rocket size={13} />}
                    <span>{publishedUrl ? 'Republish' : 'Publish'}</span>
                  </button>
                </div>

                {publishedUrl && (
                  <div className="pt-2 border-t border-slate-800 space-y-2">
                    <div className="flex items-center gap-1.5 bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5">
                      <input
                        type="text"
                        readOnly
                        value={publishedUrl}
                        className="flex-1 bg-transparent text-slate-200 font-mono text-[11px] focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          await navigator.clipboard.writeText(publishedUrl).catch(() => {});
                          setCopiedPublishUrl(true);
                          setTimeout(() => setCopiedPublishUrl(false), 1800);
                        }}
                        className="p-1 text-slate-400 hover:text-white"
                        title="Copy URL"
                      >
                        {copiedPublishUrl ? <Check size={13} className="text-emerald-400" /> : <Copy size={13} />}
                      </button>
                    </div>
                    <a
                      href={publishedUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="w-full py-2 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-emerald-200 font-semibold flex items-center justify-center gap-1.5 transition-colors"
                    >
                      <ExternalLink size={13} />
                      <span>Open Live Preview in New Tab</span>
                    </a>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={handleDownloadStandaloneHtml}
                  className="p-3 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-left space-y-1 transition-colors"
                >
                  <div className="font-semibold text-white flex items-center gap-1.5">
                    <Download size={13} className="text-emerald-400" />
                    <span>Standalone HTML</span>
                  </div>
                  <p className="text-[11px] text-slate-400">
                    Single offline-ready HTML file
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setIsPublishModalOpen(false);
                    setVercelModalTab('deploy');
                    setIsVercelModalOpen(true);
                  }}
                  className="p-3 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-left space-y-1 transition-colors"
                >
                  <div className="font-semibold text-white flex items-center gap-1.5">
                    <svg viewBox="0 0 76 65" fill="currentColor" className="w-3 h-3 text-white" aria-hidden="true">
                      <path d="M37.5274 0L75.0548 65H0L37.5274 0Z" />
                    </svg>
                    <span>Host on Vercel</span>
                  </div>
                  <p className="text-[11px] text-slate-400 truncate">
                    {linkedVercel
                      ? `${linkedVercel.name}.vercel.app`
                      : 'Subdomain check, env vars & domains'}
                  </p>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* GitHub Sync Modal */}
      <GitHubPanelModal
        isOpen={isGitHubModalOpen}
        initialTab={githubModalTab}
        onClose={() => setIsGitHubModalOpen(false)}
        accounts={githubAccounts}
        activeAccountId={activeAccountId}
        onAddAccount={handleAddGitHubAccount}
        onSwitchAccount={setActiveAccountId}
        onRemoveAccount={handleRemoveGitHubAccount}
        linkedRepo={linkedRepo}
        onLinkRepo={setLinkedRepo}
        files={files}
        baselineFiles={baselineFiles}
        onImportFiles={(importedFiles, repo) => {
          loadWorkspaceFiles(importedFiles, repo.repo, repo);
        }}
        onPushSuccess={(pushedFiles) => {
          setBaselineFiles({ ...pushedFiles });
        }}
        onNotify={notify}
      />

      {/* Vercel Hosting, Subdomain Checker, Env Vars & Domains Modal */}
      <VercelPanelModal
        isOpen={isVercelModalOpen}
        initialTab={vercelModalTab}
        onClose={() => setIsVercelModalOpen(false)}
        account={vercelAccount}
        onSetAccount={setVercelAccount}
        linkedVercel={linkedVercel}
        onLinkVercel={setLinkedVercel}
        workspaceName={projectName}
        files={files}
        onNotify={notify}
      />
    </div>
  );
};

export default NextoCodeIDE;
