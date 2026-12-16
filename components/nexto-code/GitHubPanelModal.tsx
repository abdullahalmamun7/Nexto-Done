import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FolderGit2,
  GitBranch,
  Github,
  KeyRound,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Search,
  UploadCloud,
  UserCheck,
  X,
} from 'lucide-react';
import type { GitHubAccount, GitHubRepo, LinkedGitHubRepo } from '../../types';
import NextoLogo from '../NextoLogo';
import { isAllowedOriginStrictly, withClientSealHeaders } from '../../utils/clientSecurity';

interface GitHubPanelModalProps {
  isOpen: boolean;
  initialTab?: 'import' | 'create' | 'push';
  onClose: () => void;
  accounts: GitHubAccount[];
  activeAccountId: number | null;
  onAddAccount: (account: GitHubAccount) => void;
  onSwitchAccount: (id: number) => void;
  onRemoveAccount: (id: number) => void;
  linkedRepo: LinkedGitHubRepo | null;
  onLinkRepo: (repo: LinkedGitHubRepo | null) => void;
  files: Record<string, string>;
  baselineFiles: Record<string, string>;
  onImportFiles: (files: Record<string, string>, repo: LinkedGitHubRepo) => void;
  onPushSuccess: (pushedFiles: Record<string, string>, commitUrl: string, branch: string) => void;
  onNotify: (message: string, tone?: 'info' | 'success' | 'error') => void;
}

interface GitHubConfigResponse {
  clientId: string;
  oauthReady: boolean;
  callbackUrl: string;
  appCallbackUrl: string;
}

async function safeParseJson<T = any>(res: Response): Promise<T> {
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    const text = await res.text().catch(() => '');
    const cleanMsg = text.trim().slice(0, 160) || `Server error (${res.status})`;
    throw new Error(cleanMsg);
  }
  return res.json();
}

const GitHubPanelModal: React.FC<GitHubPanelModalProps> = ({
  isOpen,
  initialTab = 'import',
  onClose,
  accounts,
  activeAccountId,
  onAddAccount,
  onSwitchAccount,
  onRemoveAccount,
  linkedRepo,
  onLinkRepo,
  files,
  baselineFiles,
  onImportFiles,
  onPushSuccess,
  onNotify,
}) => {
  const [activeTab, setActiveTab] = useState<'import' | 'create' | 'push'>(initialTab);
  const [config, setConfig] = useState<GitHubConfigResponse | null>(null);
  const [showPatBox, setShowPatBox] = useState(false);
  const [patInput, setPatInput] = useState('');
  const [isConnectingAuth, setIsConnectingAuth] = useState(false);

  // Repos state
  const [repos, setRepos] = useState<GitHubRepo[]>([]);
  const [isLoadingRepos, setIsLoadingRepos] = useState(false);
  const [repoSearch, setRepoSearch] = useState('');
  const [manualRepoInput, setManualRepoInput] = useState('');
  const [importBranch, setImportBranch] = useState('');
  const [isImporting, setIsImporting] = useState(false);

  // Create repo state
  const [newRepoName, setNewRepoName] = useState('');
  const [newRepoDesc, setNewRepoDesc] = useState('');
  const [newRepoPrivate, setNewRepoPrivate] = useState(false);
  const [pushAfterCreate, setPushAfterCreate] = useState(true);
  const [isCreatingRepo, setIsCreatingRepo] = useState(false);

  // Push state
  const [commitMessage, setCommitMessage] = useState('');
  const [pushBranch, setPushBranch] = useState(linkedRepo?.branch || 'main');
  const [isGeneratingMsg, setIsGeneratingMsg] = useState(false);
  const [isPushing, setIsPushing] = useState(false);
  const [lastCommitUrl, setLastCommitUrl] = useState<string | null>(null);

  const [panelError, setPanelError] = useState<string | null>(null);

  const activeAccount = useMemo(
    () => accounts.find((a) => a.id === activeAccountId) || accounts[0] || null,
    [accounts, activeAccountId],
  );

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
      setPanelError(null);
      setLastCommitUrl(null);
      if (linkedRepo?.branch) {
        setPushBranch(linkedRepo.branch);
      }
      fetch('/api/github/config', { credentials: 'include', headers: withClientSealHeaders() })
        .then((r) => safeParseJson<GitHubConfigResponse>(r))
        .then((data: GitHubConfigResponse) => {
          setConfig(data);
        })
        .catch(() => {
          // Fallback gracefully so UI doesn't crash on serverless 404
          setConfig({
            clientId: 'Ov23liOJduMkCIWU262G',
            oauthReady: true,
            callbackUrl: `${window.location.origin}/api/github/callback`,
            appCallbackUrl: `${window.location.origin}/api/github/callback`,
          });
        });
    }
  }, [isOpen, initialTab, linkedRepo?.branch]);

  const loadRepos = useCallback(async () => {
    if (!activeAccount) {
      setRepos([]);
      return;
    }
    setIsLoadingRepos(true);
    setPanelError(null);
    try {
      const res = await fetch('/api/github/repos', {
        credentials: 'include',
        headers: withClientSealHeaders({ Authorization: `Bearer ${activeAccount.sessionToken}` }),
      });
      const data = await safeParseJson<{ repos?: GitHubRepo[]; error?: string }>(res);
      if (!res.ok) {
        throw new Error(data.error || 'Failed to load repositories.');
      }
      setRepos(Array.isArray(data.repos) ? data.repos : []);
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Failed to fetch repositories.');
    } finally {
      setIsLoadingRepos(false);
    }
  }, [activeAccount]);

  useEffect(() => {
    if (isOpen && activeAccount) {
      loadRepos();
    } else if (!activeAccount) {
      setRepos([]);
    }
  }, [isOpen, activeAccount, loadRepos]);

  // Listen for OAuth popup postMessage
  useEffect(() => {
    if (!isOpen) return;
    const handleMessage = (event: MessageEvent) => {
      let configOrigin: string | null = null;
      if (config?.callbackUrl) {
        try {
          configOrigin = new URL(config.callbackUrl).origin;
        } catch {
          configOrigin = null;
        }
      }
      if (!event.origin || !isAllowedOriginStrictly(event.origin, configOrigin)) {
        return;
      }

      const payload = event.data as {
        type?: string;
        account?: GitHubAccount;
        error?: string;
      } | null;
      if (!payload) return;

      if (payload.type === 'GITHUB_OAUTH_SUCCESS' && payload.account) {
        setIsConnectingAuth(false);
        setPanelError(null);
        onAddAccount(payload.account);
        onNotify(`Connected GitHub account @${payload.account.login}`, 'success');
      } else if (payload.type === 'GITHUB_OAUTH_ERROR') {
        setIsConnectingAuth(false);
        setPanelError(payload.error || 'GitHub OAuth failed.');
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [isOpen, config?.callbackUrl, onAddAccount, onNotify]);

  const changedFiles = useMemo(() => {
    const list: Array<{ path: string; status: 'added' | 'modified' }> = [];
    for (const [path, content] of Object.entries(files)) {
      if (baselineFiles[path] === undefined) {
        list.push({ path, status: 'added' });
      } else if (baselineFiles[path] !== content) {
        list.push({ path, status: 'modified' });
      }
    }
    return list;
  }, [files, baselineFiles]);

  const filteredRepos = useMemo(() => {
    const q = repoSearch.trim().toLowerCase();
    if (!q) return repos;
    return repos.filter(
      (r) =>
        r.fullName.toLowerCase().includes(q) ||
        (r.description || '').toLowerCase().includes(q),
    );
  }, [repos, repoSearch]);

  const handleOAuthConnect = async (switchAccount: boolean) => {
    setPanelError(null);
    setIsConnectingAuth(true);
    let popup: Window | null = null;
    try {
      popup = window.open('about:blank', 'github_oauth_popup', 'width=620,height=720');
      const origin = encodeURIComponent(window.location.origin);
      const res = await fetch(
        `/api/github/auth/url?origin=${origin}&switchAccount=${switchAccount ? 'true' : 'false'}`,
        { credentials: 'include', headers: withClientSealHeaders() },
      );
      const data = await safeParseJson<{ url?: string; message?: string; error?: string }>(res);
      if (!res.ok || !data.url) {
        if (popup && !popup.closed) popup.close();
        throw new Error(data.message || data.error || 'Failed to start GitHub authorization.');
      }
      if (popup && !popup.closed) {
        popup.location.href = data.url;
      } else {
        window.location.href = data.url;
      }
    } catch (err) {
      if (popup && !popup.closed) {
        try {
          popup.close();
        } catch {
          // ignore
        }
      }
      setIsConnectingAuth(false);
      setPanelError(err instanceof Error ? err.message : 'OAuth connection error.');
    }
  };

  const handleConnectPat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!patInput.trim()) return;
    setPanelError(null);
    setIsConnectingAuth(true);
    try {
      const res = await fetch('/api/github/pat', {
        method: 'POST',
        credentials: 'include',
        headers: withClientSealHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ token: patInput.trim() }),
      });
      const data = await safeParseJson<{ account?: GitHubAccount; error?: string }>(res);
      if (!res.ok || !data.account) {
        throw new Error(data.error || 'Failed to verify GitHub token.');
      }
      onAddAccount(data.account);
      setPatInput('');
      setShowPatBox(false);
      onNotify(`Connected GitHub account @${data.account.login}`, 'success');
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Token connection failed.');
    } finally {
      setIsConnectingAuth(false);
    }
  };

  const handleImportRepository = async (target: { owner?: string; repo?: string; branch?: string; repoInput?: string }) => {
    setIsImporting(true);
    setPanelError(null);
    try {
      const headers = withClientSealHeaders({ 'Content-Type': 'application/json' });
      if (activeAccount) {
        headers.Authorization = `Bearer ${activeAccount.sessionToken}`;
      }

      const res = await fetch('/api/github/import', {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({
          owner: target.owner,
          repo: target.repo,
          branch: target.branch || importBranch.trim() || undefined,
          repoInput: target.repoInput,
        }),
      });
      const data = await safeParseJson<{
        owner: string;
        repo: string;
        branch?: string;
        htmlUrl: string;
        private?: boolean;
        files?: Record<string, string>;
        error?: string;
      }>(res);
      if (!res.ok) {
        throw new Error(data.error || 'Failed to import repository.');
      }
      if (!data.files || Object.keys(data.files).length === 0) {
        throw new Error('No supported text/code files were found in this repository.');
      }

      const linked: LinkedGitHubRepo = {
        owner: data.owner,
        repo: data.repo,
        branch: data.branch || 'main',
        htmlUrl: data.htmlUrl,
        private: Boolean(data.private),
        accountLogin: activeAccount?.login,
      };
      onImportFiles(data.files, linked);
      onNotify(
        `Imported ${Object.keys(data.files).length} files from ${data.owner}/${data.repo}`,
        'success',
      );
      onClose();
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Repository import failed.');
    } finally {
      setIsImporting(false);
    }
  };

  const handleCreateRepository = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeAccount) {
      setPanelError('Please connect a GitHub account first.');
      return;
    }
    if (!newRepoName.trim()) {
      setPanelError('Enter a repository name.');
      return;
    }

    setIsCreatingRepo(true);
    setPanelError(null);
    try {
      const res = await fetch('/api/github/repos', {
        method: 'POST',
        credentials: 'include',
        headers: withClientSealHeaders({
          'Content-Type': 'application/json',
          Authorization: `Bearer ${activeAccount.sessionToken}`,
        }),
        body: JSON.stringify({
          name: newRepoName.trim(),
          description: newRepoDesc.trim(),
          private: newRepoPrivate,
        }),
      });
      const data = await safeParseJson<{ repo?: GitHubRepo; error?: string }>(res);
      if (!res.ok || !data.repo) {
        throw new Error(data.error || 'Failed to create repository.');
      }

      const created: GitHubRepo = data.repo;
      const linked: LinkedGitHubRepo = {
        owner: created.owner,
        repo: created.name,
        branch: created.defaultBranch || 'main',
        htmlUrl: created.htmlUrl,
        private: created.private,
        accountLogin: activeAccount.login,
      };
      onLinkRepo(linked);
      setPushBranch(linked.branch);
      setRepos((prev) => [created, ...prev]);
      setNewRepoName('');
      setNewRepoDesc('');

      if (pushAfterCreate && Object.keys(files).length > 0) {
        const pushRes = await fetch('/api/github/push', {
          method: 'POST',
          credentials: 'include',
          headers: withClientSealHeaders({
            'Content-Type': 'application/json',
            Authorization: `Bearer ${activeAccount.sessionToken}`,
          }),
          body: JSON.stringify({
            owner: linked.owner,
            repo: linked.repo,
            branch: linked.branch,
            message: 'feat: initial commit from Nexto Code',
            files,
          }),
        });
        const pushData = await safeParseJson<{ commitUrl: string; filesPushed: number; error?: string }>(pushRes);
        if (!pushRes.ok) {
          throw new Error(pushData.error || 'Repository created, but initial push failed.');
        }
        onPushSuccess(files, pushData.commitUrl, linked.branch);
        setLastCommitUrl(pushData.commitUrl);
        onNotify(`Created ${created.fullName} and pushed ${pushData.filesPushed} files!`, 'success');
        setActiveTab('push');
      } else {
        onNotify(`Created repository ${created.fullName}`, 'success');
        setActiveTab('push');
      }
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Failed to create repository.');
    } finally {
      setIsCreatingRepo(false);
    }
  };

  const handleGenerateCommitMessage = async () => {
    setIsGeneratingMsg(true);
    try {
      const payload = changedFiles.length > 0
        ? changedFiles
        : Object.keys(files).slice(0, 15).map((p) => ({ path: p, status: 'updated' }));
      const res = await fetch('/api/code/commit-message', {
        method: 'POST',
        credentials: 'include',
        headers: withClientSealHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ changedFiles: payload }),
      });
      const data = await safeParseJson<{ message?: string }>(res);
      if (data.message) {
        setCommitMessage(data.message);
      }
    } catch {
      setCommitMessage('feat: update project via Nexto Code');
    } finally {
      setIsGeneratingMsg(false);
    }
  };

  const handlePushToGitHub = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeAccount) {
      setPanelError('Connect a GitHub account first.');
      return;
    }
    if (!linkedRepo) {
      setPanelError('Select or create a repository first.');
      return;
    }
    if (Object.keys(files).length === 0) {
      setPanelError('No files in workspace to push.');
      return;
    }

    setIsPushing(true);
    setPanelError(null);
    setLastCommitUrl(null);
    try {
      const res = await fetch('/api/github/push', {
        method: 'POST',
        credentials: 'include',
        headers: withClientSealHeaders({
          'Content-Type': 'application/json',
          Authorization: `Bearer ${activeAccount.sessionToken}`,
        }),
        body: JSON.stringify({
          owner: linkedRepo.owner,
          repo: linkedRepo.repo,
          branch: pushBranch.trim() || linkedRepo.branch || 'main',
          message: commitMessage.trim() || 'feat: update project via Nexto Code',
          files,
        }),
      });
      const data = await safeParseJson<{ commitUrl: string; filesPushed: number; error?: string }>(res);
      if (!res.ok) {
        throw new Error(data.error || 'Push failed.');
      }

      setLastCommitUrl(data.commitUrl);
      setCommitMessage('');
      onPushSuccess(files, data.commitUrl, pushBranch.trim() || linkedRepo.branch || 'main');
      onNotify(`Pushed ${data.filesPushed} files to ${linkedRepo.owner}/${linkedRepo.repo}`, 'success');
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'GitHub push failed.');
    } finally {
      setIsPushing(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-3 sm:p-6">
      <div
        className="absolute inset-0 bg-black/70 backdrop-blur-sm"
        onClick={onClose}
      />
      <div className="relative w-full max-w-3xl max-h-[92vh] bg-[#0F172A] border border-slate-700/80 rounded-2xl shadow-2xl flex flex-col overflow-hidden text-slate-100">
        {/* Modal Header */}
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-3 bg-[#0B0F19]">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-slate-800 border border-slate-700 flex items-center justify-center">
              <Github size={20} className="text-white" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white leading-tight">GitHub Workspace Sync</h2>
              <p className="text-xs text-slate-400">
                Switch accounts, import repositories, create repos, or push commits
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition-colors"
          >
            <X size={18} />
          </button>
        </div>

        {/* Account Switcher / Connect Bar */}
        <div className="px-5 py-3 border-b border-slate-800 bg-slate-900/60 space-y-2.5">
          {accounts.length === 0 ? (
            <div className="space-y-2">
              <div className="p-4 rounded-xl bg-slate-950/80 border border-slate-800 flex flex-col sm:flex-row items-center justify-between gap-3">
                <div className="space-y-0.5 text-center sm:text-left">
                  <p className="text-xs font-bold text-white flex items-center justify-center sm:justify-start gap-1.5">
                    <Github size={15} className="text-white" />
                    Connect with GitHub
                  </p>
                  <p className="text-[11px] text-slate-400">
                    Log in directly to import repositories, create new repos, and push code.
                  </p>
                </div>

                <div className="flex items-center gap-2 w-full sm:w-auto">
                  <button
                    type="button"
                    disabled={isConnectingAuth}
                    onClick={() => handleOAuthConnect(false)}
                    className="flex-1 sm:flex-initial px-5 py-2.5 rounded-xl bg-white text-slate-950 hover:bg-slate-200 disabled:opacity-60 text-xs font-bold flex items-center justify-center gap-2 shadow-lg transition-all cursor-pointer whitespace-nowrap"
                  >
                    {isConnectingAuth ? <Loader2 size={15} className="animate-spin" /> : <Github size={16} />}
                    <span>Connect with GitHub</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowPatBox((v) => !v)}
                    className="p-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-slate-200 text-xs transition-colors"
                    title="Or connect with Personal Access Token"
                  >
                    <KeyRound size={14} />
                  </button>
                </div>
              </div>

              {showPatBox && (
                <form onSubmit={handleConnectPat} className="p-3 rounded-xl bg-slate-950/60 border border-slate-800/80 flex flex-col sm:flex-row gap-2">
                  <input
                    type="password"
                    value={patInput}
                    onChange={(e) => setPatInput(e.target.value)}
                    placeholder="Paste Personal Access Token (ghp_...)"
                    className="flex-1 bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-blue-500 font-mono"
                  />
                  <button
                    type="submit"
                    disabled={isConnectingAuth || !patInput.trim()}
                    className="px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-semibold text-white whitespace-nowrap cursor-pointer"
                  >
                    Connect Token
                  </button>
                </form>
              )}
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 flex-wrap">
                  {accounts.map((acc) => {
                    const isActive = activeAccount?.id === acc.id;
                    return (
                      <div
                        key={acc.id}
                        onClick={() => onSwitchAccount(acc.id)}
                        className={`flex items-center gap-2 pl-1.5 pr-2 py-1 rounded-lg border text-xs cursor-pointer transition-colors ${
                          isActive
                            ? 'bg-blue-600/20 border-blue-500/50 text-white'
                            : 'bg-slate-800/70 border-slate-700 text-slate-300 hover:border-slate-500'
                        }`}
                      >
                        <img
                          src={acc.avatarUrl}
                          alt={acc.login}
                          className="w-5 h-5 rounded-md object-cover"
                        />
                        <span className="font-medium">@{acc.login}</span>
                        <span className="text-[10px] uppercase px-1 py-0.2 rounded bg-slate-950/70 text-slate-400">
                          {acc.authType}
                        </span>
                        {isActive && <UserCheck size={12} className="text-blue-400" />}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRemoveAccount(acc.id);
                          }}
                          className="text-slate-500 hover:text-rose-400 ml-0.5"
                          title="Disconnect this account"
                        >
                          <X size={12} />
                        </button>
                      </div>
                    );
                  })}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={isConnectingAuth}
                    onClick={() => handleOAuthConnect(true)}
                    className="px-3 py-1.5 rounded-lg bg-white text-slate-950 hover:bg-slate-200 disabled:opacity-60 text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap"
                  >
                    {isConnectingAuth ? <Loader2 size={13} className="animate-spin" /> : <Github size={13} />}
                    <span>Switch / Add OAuth</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowPatBox((v) => !v)}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 font-medium flex items-center gap-1 whitespace-nowrap"
                  >
                    <KeyRound size={12} />
                    <span>+ Add Token</span>
                    {showPatBox ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                  </button>
                </div>
              </div>

              {showPatBox && (
                <form onSubmit={handleConnectPat} className="pt-2 border-t border-slate-800 flex flex-col sm:flex-row gap-2">
                  <input
                    type="password"
                    value={patInput}
                    onChange={(e) => setPatInput(e.target.value)}
                    placeholder="Paste another GitHub Token to add account..."
                    className="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-blue-500 font-mono"
                  />
                  <button
                    type="submit"
                    disabled={isConnectingAuth || !patInput.trim()}
                    className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-semibold text-white whitespace-nowrap cursor-pointer"
                  >
                    Add Account
                  </button>
                </form>
              )}
            </div>
          )}
        </div>

        {/* Tab Navigation */}
        <div className="px-5 pt-3 border-b border-slate-800 flex items-center gap-2 bg-[#0F172A]">
          <button
            type="button"
            onClick={() => {
              setActiveTab('import');
              setPanelError(null);
            }}
            className={`px-3.5 py-2 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 ${
              activeTab === 'import'
                ? 'border-blue-500 text-blue-400'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <FolderGit2 size={14} />
            <span>Import Repository</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('create');
              setPanelError(null);
            }}
            className={`px-3.5 py-2 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 ${
              activeTab === 'create'
                ? 'border-blue-500 text-blue-400'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Plus size={14} />
            <span>Create Repo</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('push');
              setPanelError(null);
            }}
            className={`px-3.5 py-2 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 ${
              activeTab === 'push'
                ? 'border-blue-500 text-blue-400'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <UploadCloud size={14} />
            <span>Commit & Push</span>
            {changedFiles.length > 0 && (
              <span className="px-1.5 py-0.2 rounded bg-amber-500/20 text-amber-300 text-[10px] tabular-nums">
                {changedFiles.length}
              </span>
            )}
          </button>
        </div>

        {/* Tab Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {panelError && (
            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-200 text-xs space-y-1.5">
              <p>{panelError}</p>
              {config?.callbackUrl && panelError.toLowerCase().includes('oauth') && (
                <p className="text-[11px] text-rose-300/90 font-mono break-all">
                  Callback URL: {config.callbackUrl}
                </p>
              )}
            </div>
          )}

          {activeTab === 'import' && (
            <div className="space-y-4">
              {/* Public or direct repo URL import */}
              <div className="p-3.5 rounded-xl bg-slate-900/80 border border-slate-800 space-y-2.5">
                <label className="text-xs font-semibold text-slate-200 block">
                  Import by GitHub URL or owner/repo
                </label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    value={manualRepoInput}
                    onChange={(e) => setManualRepoInput(e.target.value)}
                    placeholder="https://github.com/owner/repo or owner/repo"
                    className="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-blue-500"
                  />
                  <input
                    type="text"
                    value={importBranch}
                    onChange={(e) => setImportBranch(e.target.value)}
                    placeholder="Branch (optional)"
                    className="sm:w-36 bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-blue-500"
                  />
                  <button
                    type="button"
                    disabled={isImporting || !manualRepoInput.trim()}
                    onClick={() => handleImportRepository({ repoInput: manualRepoInput })}
                    className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-semibold text-white flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    {isImporting ? <Loader2 size={13} className="animate-spin" /> : <FolderGit2 size={13} />}
                    <span>Import</span>
                  </button>
                </div>
              </div>

              {/* Connected Account Repos */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="relative flex-1">
                    <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
                    <input
                      type="text"
                      value={repoSearch}
                      onChange={(e) => setRepoSearch(e.target.value)}
                      placeholder={
                        activeAccount
                          ? `Search @${activeAccount.login} repositories...`
                          : 'Connect a GitHub account to browse your repositories...'
                      }
                      disabled={!activeAccount}
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg pl-8 pr-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-blue-500 disabled:opacity-50"
                    />
                  </div>
                  {activeAccount && (
                    <button
                      type="button"
                      onClick={loadRepos}
                      disabled={isLoadingRepos}
                      className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 transition-colors"
                      title="Refresh repositories"
                    >
                      <RefreshCw size={14} className={isLoadingRepos ? 'animate-spin' : ''} />
                    </button>
                  )}
                </div>

                {activeAccount && (
                  <div className="max-h-64 overflow-y-auto space-y-1.5 pr-1">
                    {isLoadingRepos ? (
                      <div className="py-8 flex items-center justify-center gap-2 text-xs text-slate-400">
                        <Loader2 size={15} className="animate-spin" />
                        <span>Loading repositories...</span>
                      </div>
                    ) : filteredRepos.length === 0 ? (
                      <div className="py-8 text-center text-xs text-slate-500">
                        No repositories match your filter.
                      </div>
                    ) : (
                      filteredRepos.map((repo) => (
                        <div
                          key={repo.id}
                          className="p-3 rounded-xl bg-slate-900/70 border border-slate-800 hover:border-slate-700 flex items-center justify-between gap-3 transition-colors"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-semibold text-white truncate">
                                {repo.fullName}
                              </span>
                              {repo.private && (
                                <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px] flex items-center gap-1 shrink-0">
                                  <Lock size={9} /> Private
                                </span>
                              )}
                              {repo.language && (
                                <span className="text-[10px] text-blue-300 shrink-0">{repo.language}</span>
                              )}
                            </div>
                            {repo.description && (
                              <p className="text-[11px] text-slate-400 truncate mt-0.5">
                                {repo.description}
                              </p>
                            )}
                          </div>
                          <button
                            type="button"
                            disabled={isImporting}
                            onClick={() =>
                              handleImportRepository({
                                owner: repo.owner,
                                repo: repo.name,
                                branch: repo.defaultBranch,
                              })
                            }
                            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-blue-600 text-xs font-medium text-slate-200 hover:text-white transition-colors shrink-0"
                          >
                            Import
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === 'create' && (
            <form onSubmit={handleCreateRepository} className="space-y-4">
              {!activeAccount && (
                <div className="p-3 rounded-xl bg-blue-500/10 border border-blue-500/30 text-blue-200 text-xs">
                  Connect a GitHub account above to create a new repository.
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-200 mb-1.5">
                  Repository Name
                </label>
                <input
                  type="text"
                  value={newRepoName}
                  onChange={(e) => setNewRepoName(e.target.value)}
                  placeholder="my-awesome-nexto-app"
                  required
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-200 mb-1.5">
                  Description (optional)
                </label>
                <input
                  type="text"
                  value={newRepoDesc}
                  onChange={(e) => setNewRepoDesc(e.target.value)}
                  placeholder="Built with Nexto Code"
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-blue-500"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl bg-slate-900 border border-slate-800">
                <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newRepoPrivate}
                    onChange={(e) => setNewRepoPrivate(e.target.checked)}
                    className="rounded border-slate-600 bg-slate-950 text-blue-600"
                  />
                  <Lock size={13} className="text-slate-400" />
                  <span>Private repository</span>
                </label>

                <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={pushAfterCreate}
                    onChange={(e) => setPushAfterCreate(e.target.checked)}
                    className="rounded border-slate-600 bg-slate-950 text-blue-600"
                  />
                  <UploadCloud size={13} className="text-blue-400" />
                  <span>Push workspace files immediately</span>
                </label>
              </div>

              <button
                type="submit"
                disabled={isCreatingRepo || !activeAccount || !newRepoName.trim()}
                className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-semibold text-white flex items-center justify-center gap-2 transition-colors"
              >
                {isCreatingRepo ? (
                  <Loader2 size={15} className="animate-spin" />
                ) : (
                  <Plus size={15} />
                )}
                <span>
                  {pushAfterCreate ? 'Create Repository & Push Code' : 'Create Repository'}
                </span>
              </button>
            </form>
          )}

          {activeTab === 'push' && (
            <form onSubmit={handlePushToGitHub} className="space-y-4">
              {!activeAccount && (
                <div className="p-3 rounded-xl bg-blue-500/10 border border-blue-500/30 text-blue-200 text-xs">
                  Connect a GitHub account above to push changes.
                </div>
              )}

              {/* Target repository selector */}
              <div className="p-3.5 rounded-xl bg-slate-900 border border-slate-800 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-200">Target Repository</span>
                  <button
                    type="button"
                    onClick={() => setActiveTab('create')}
                    className="text-[11px] text-blue-400 hover:underline font-medium"
                  >
                    + Create new repo instead
                  </button>
                </div>

                {linkedRepo ? (
                  <div className="flex items-center justify-between gap-2 bg-slate-950 border border-slate-800 rounded-lg px-3 py-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <FolderGit2 size={15} className="text-blue-400 shrink-0" />
                      <span className="text-xs font-mono text-white truncate">
                        {linkedRepo.owner}/{linkedRepo.repo}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => onLinkRepo(null)}
                      className="text-[11px] text-slate-400 hover:text-white shrink-0"
                    >
                      Change
                    </button>
                  </div>
                ) : (
                  <select
                    value=""
                    onChange={(e) => {
                      const picked = repos.find((r) => r.fullName === e.target.value);
                      if (picked) {
                        onLinkRepo({
                          owner: picked.owner,
                          repo: picked.name,
                          branch: picked.defaultBranch || 'main',
                          htmlUrl: picked.htmlUrl,
                          private: picked.private,
                          accountLogin: activeAccount?.login,
                        });
                        setPushBranch(picked.defaultBranch || 'main');
                      }
                    }}
                    disabled={!activeAccount || repos.length === 0}
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-blue-500"
                  >
                    <option value="">
                      {activeAccount
                        ? 'Select a repository to link...'
                        : 'Connect an account first...'}
                    </option>
                    {repos.map((r) => (
                      <option key={r.id} value={r.fullName}>
                        {r.fullName} ({r.defaultBranch})
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {/* Changed files list */}
              <div className="p-3.5 rounded-xl bg-slate-900 border border-slate-800 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-200">
                    Workspace Snapshot ({Object.keys(files).length} files)
                  </span>
                  <span className="text-slate-400 tabular-nums">
                    {changedFiles.length} modified/new since sync
                  </span>
                </div>
                {changedFiles.length > 0 && (
                  <div className="max-h-28 overflow-y-auto space-y-1 font-mono text-[11px]">
                    {changedFiles.map((cf) => (
                      <div key={cf.path} className="flex items-center gap-2">
                        <span
                          className={`uppercase text-[10px] font-bold w-4 ${
                            cf.status === 'added' ? 'text-emerald-400' : 'text-amber-400'
                          }`}
                        >
                          {cf.status === 'added' ? 'A' : 'M'}
                        </span>
                        <span className="text-slate-300 truncate">{cf.path}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Branch and commit message */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-200 mb-1.5">
                    Branch
                  </label>
                  <div className="relative">
                    <GitBranch size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
                    <input
                      type="text"
                      value={pushBranch}
                      onChange={(e) => setPushBranch(e.target.value)}
                      placeholder="main"
                      className="w-full bg-slate-950 border border-slate-700 rounded-lg pl-8 pr-3 py-2 text-xs font-mono text-slate-100 focus:outline-none focus:border-blue-500"
                    />
                  </div>
                </div>

                <div className="sm:col-span-2">
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-xs font-semibold text-slate-200">
                      Commit Message
                    </label>
                    <button
                      type="button"
                      onClick={handleGenerateCommitMessage}
                      disabled={isGeneratingMsg}
                      className="text-[11px] text-blue-400 hover:text-blue-300 flex items-center gap-1"
                    >
                      {isGeneratingMsg ? (
                        <Loader2 size={11} className="animate-spin" />
                      ) : (
                        <NextoLogo className="w-3.5 h-3.5" />
                      )}
                      <span>AI Generate</span>
                    </button>
                  </div>
                  <input
                    type="text"
                    value={commitMessage}
                    onChange={(e) => setCommitMessage(e.target.value)}
                    placeholder="feat: update project via Nexto Code"
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-blue-500"
                  />
                </div>
              </div>

              {lastCommitUrl && (
                <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-between gap-2 text-xs text-emerald-200">
                  <span className="flex items-center gap-1.5">
                    <Check size={14} className="text-emerald-400" />
                    Pushed successfully to GitHub!
                  </span>
                  <a
                    href={lastCommitUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-1 font-semibold underline hover:text-white shrink-0"
                  >
                    <span>View Commit</span>
                    <ExternalLink size={12} />
                  </a>
                </div>
              )}

              <button
                type="submit"
                disabled={isPushing || !activeAccount || !linkedRepo}
                className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-semibold text-white flex items-center justify-center gap-2 transition-colors"
              >
                {isPushing ? (
                  <Loader2 size={15} className="animate-spin" />
                ) : (
                  <UploadCloud size={15} />
                )}
                <span>Push {Object.keys(files).length} Files to GitHub</span>
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};

export default GitHubPanelModal;
