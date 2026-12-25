import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Layers,
  Loader2,
  Lock,
  LogOut,
  Plus,
  RefreshCw,
  Rocket,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type {
  LinkedVercelProject,
  VercelAccount,
  VercelDeploymentInfo,
  VercelDomainInfo,
  VercelEnvVar,
  VercelProjectSummary,
  VercelTeam,
} from '../../types';
import { isAllowedOriginStrictly, withClientSealHeaders } from '../../utils/clientSecurity';

interface VercelPanelModalProps {
  isOpen: boolean;
  initialTab?: 'deploy' | 'env' | 'domains' | 'account';
  onClose: () => void;
  account: VercelAccount | null;
  onSetAccount: (account: VercelAccount | null) => void;
  linkedVercel: LinkedVercelProject | null;
  onLinkVercel: (project: LinkedVercelProject | null) => void;
  workspaceName: string;
  files: Record<string, string>;
  onNotify: (message: string, tone?: 'info' | 'success' | 'error') => void;
  isPublishingPreview?: boolean;
  publishedPreviewUrl?: string | null;
  onPublishPreview?: () => void;
  onDownloadHtml?: () => void;
}

interface VercelConfigResponse {
  clientId: string;
  slug: string;
  isMarketplaceIntegration?: boolean;
  needsSlug?: boolean;
  oauthReady: boolean;
  oauthMode?: 'integration' | 'oauth' | 'needs_slug' | 'none';
  callbackUrl: string;
  webhookUrl: string;
  configureUrl: string;
  importUrl: string;
  customBaseDomain: string | null;
}

interface SubdomainCheckResult {
  status: 'available' | 'owned' | 'taken' | 'invalid' | 'unknown';
  available?: boolean;
  slug: string;
  projectId?: string;
  url?: string;
  customDomain?: string | null;
  message: string;
}

type ModalTab = 'deploy' | 'env' | 'domains' | 'account';

const VercelTriangle: React.FC<{ className?: string }> = ({ className = 'w-4 h-4' }) => (
  <svg viewBox="0 0 76 65" fill="currentColor" className={className} aria-hidden="true">
    <path d="M37.5274 0L75.0548 65H0L37.5274 0Z" />
  </svg>
);

function slugifyName(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/\.vercel\.app$/i, '')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63);
}

async function safeParseJson<T = Record<string, unknown>>(res: Response): Promise<T> {
  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('application/json')) {
    const text = await res.text().catch(() => '');
    throw new Error(text.trim().slice(0, 160) || `Server error (${res.status})`);
  }
  return res.json();
}

const VercelPanelModal: React.FC<VercelPanelModalProps> = ({
  isOpen,
  initialTab = 'deploy',
  onClose,
  account,
  onSetAccount,
  linkedVercel,
  onLinkVercel,
  workspaceName,
  files,
  onNotify,
  isPublishingPreview = false,
  publishedPreviewUrl = null,
  onPublishPreview,
  onDownloadHtml,
}) => {
  const [activeTab, setActiveTab] = useState<ModalTab>(initialTab);
  const [config, setConfig] = useState<VercelConfigResponse | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);

  // Auth states
  const [isConnectingAuth, setIsConnectingAuth] = useState(false);
  const [showPatBox, setShowPatBox] = useState(false);
  const [patInput, setPatInput] = useState('');
  const [patTeamInput, setPatTeamInput] = useState('');
  const [slugInput, setSlugInput] = useState(() => {
    try {
      return localStorage.getItem('nexto_vercel_slug_hint') || '';
    } catch {
      return '';
    }
  });
  const [showSlugPrompt, setShowSlugPrompt] = useState(false);
  const popupRef = useRef<Window | null>(null);

  // Teams & Projects
  const [teams, setTeams] = useState<VercelTeam[]>([]);
  const [selectedTeamId, setSelectedTeamId] = useState<string>('personal');
  const [projects, setProjects] = useState<VercelProjectSummary[]>([]);
  const [isLoadingProjects, setIsLoadingProjects] = useState(false);

  // Deploy & Subdomain checker
  const [projectSlug, setProjectSlug] = useState<string>(() =>
    linkedVercel?.name || slugifyName(workspaceName) || 'nexto-app',
  );
  const [deployTarget, setDeployTarget] = useState<'production' | 'preview'>('production');
  const [isCheckingSubdomain, setIsCheckingSubdomain] = useState(false);
  const [subdomainCheck, setSubdomainCheck] = useState<SubdomainCheckResult | null>(null);
  const [isDeploying, setIsDeploying] = useState(false);
  const [activeDeployment, setActiveDeployment] = useState<VercelDeploymentInfo | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Env vars
  const [envProjectId, setEnvProjectId] = useState<string>(linkedVercel?.id || linkedVercel?.name || '');
  const [envs, setEnvs] = useState<VercelEnvVar[]>([]);
  const [isLoadingEnvs, setIsLoadingEnvs] = useState(false);
  const [newEnvKey, setNewEnvKey] = useState('');
  const [newEnvValue, setNewEnvValue] = useState('');
  const [newEnvType, setNewEnvType] = useState<'encrypted' | 'plain'>('encrypted');
  const [newEnvTargets, setNewEnvTargets] = useState<Array<'production' | 'preview' | 'development'>>([
    'production',
    'preview',
    'development',
  ]);
  const [showNewEnvVal, setShowNewEnvVal] = useState(false);
  const [isSavingEnv, setIsSavingEnv] = useState(false);
  const [editingEnvId, setEditingEnvId] = useState<string | null>(null);
  const [editingEnvValue, setEditingEnvValue] = useState('');
  const [envChangedSinceDeploy, setEnvChangedSinceDeploy] = useState(false);

  // Domains
  const [domainProjectId, setDomainProjectId] = useState<string>(linkedVercel?.id || linkedVercel?.name || '');
  const [domains, setDomains] = useState<VercelDomainInfo[]>([]);
  const [isLoadingDomains, setIsLoadingDomains] = useState(false);
  const [newDomainInput, setNewDomainInput] = useState('');
  const [isAddingDomain, setIsAddingDomain] = useState(false);
  const [verifyingDomain, setVerifyingDomain] = useState<string | null>(null);

  const effectiveTeamParam = selectedTeamId && selectedTeamId !== 'personal' ? selectedTeamId : '';

  const vercelApiFetch = useCallback(
    async (url: string, init?: RequestInit): Promise<Response> => {
      if (!account) {
        throw new Error('Connect your Vercel account first.');
      }
      const headers = withClientSealHeaders({
        ...(init?.headers as Record<string, string> | undefined),
        Authorization: `Bearer ${account.sessionToken}`,
      });
      const res = await fetch(url, { ...init, credentials: 'include', headers });
      const rotatedToken = res.headers.get('X-Nexto-Vercel-Token');
      if (rotatedToken) {
        const expHeader = res.headers.get('X-Nexto-Vercel-Expires-At');
        onSetAccount({
          ...account,
          sessionToken: rotatedToken,
          expiresAt: expHeader ? Number(expHeader) || account.expiresAt : account.expiresAt,
        });
      }
      return res;
    },
    [account, onSetAccount],
  );

  const copyText = useCallback(async (value: string, key: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 1600);
    } catch {
      // ignore clipboard errors
    }
  }, []);

  // Load config & sync initial state on open
  useEffect(() => {
    if (!isOpen) return;
    setActiveTab(initialTab);
    setPanelError(null);
    if (linkedVercel?.name) {
      setProjectSlug(linkedVercel.name);
      setEnvProjectId(linkedVercel.id || linkedVercel.name);
      setDomainProjectId(linkedVercel.id || linkedVercel.name);
    } else if (!projectSlug) {
      setProjectSlug(slugifyName(workspaceName) || 'nexto-app');
    }
    if (account?.teamId) {
      setSelectedTeamId(account.teamId);
    }
    fetch('/api/vercel/config', { credentials: 'include', headers: withClientSealHeaders() })
      .then((r) => safeParseJson<VercelConfigResponse>(r))
      .then((data) => setConfig(data))
      .catch(() => {
        setConfig({
          clientId: '',
          slug: '',
          oauthReady: false,
          callbackUrl: `${window.location.origin}/api/vercel/callback`,
          webhookUrl: `${window.location.origin}/api/vercel/webhook`,
          configureUrl: `${window.location.origin}/vercel/configure`,
          importUrl: `${window.location.origin}/vercel/import`,
          customBaseDomain: null,
        });
      });
  }, [isOpen, initialTab, linkedVercel, workspaceName, account?.teamId]);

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
      const data = event.data as {
        type?: string;
        account?: VercelAccount;
        error?: string;
      } | null;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'VERCEL_OAUTH_SUCCESS' && data.account) {
        onSetAccount(data.account);
        if (data.account.teamId) {
          setSelectedTeamId(data.account.teamId);
        }
        setIsConnectingAuth(false);
        setPanelError(null);
        onNotify(`Connected Vercel as @${data.account.username}`, 'success');
      } else if (data.type === 'VERCEL_OAUTH_ERROR') {
        setIsConnectingAuth(false);
        setPanelError(data.error || 'Vercel connection failed.');
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [isOpen, config?.callbackUrl, onSetAccount, onNotify]);

  // Reset connecting spinner if popup is closed manually
  useEffect(() => {
    if (!isConnectingAuth) return;
    const timer = window.setInterval(() => {
      if (popupRef.current && popupRef.current.closed) {
        popupRef.current = null;
        setIsConnectingAuth(false);
      }
    }, 600);
    return () => window.clearInterval(timer);
  }, [isConnectingAuth]);

  const loadTeamsAndProjects = useCallback(async () => {
    if (!account) return;
    setIsLoadingProjects(true);
    try {
      const [teamsRes, projRes] = await Promise.all([
        vercelApiFetch('/api/vercel/teams').catch(() => null),
        vercelApiFetch(
          `/api/vercel/projects${effectiveTeamParam ? `?teamId=${encodeURIComponent(effectiveTeamParam)}` : ''}`,
        ),
      ]);
      if (teamsRes && teamsRes.ok) {
        const tData = await safeParseJson<{ teams?: VercelTeam[] }>(teamsRes);
        setTeams(Array.isArray(tData.teams) ? tData.teams : []);
      }
      const pData = await safeParseJson<{ projects?: VercelProjectSummary[]; error?: string }>(projRes);
      if (!projRes.ok) {
        throw new Error(pData.error || 'Failed to load Vercel projects.');
      }
      const list = Array.isArray(pData.projects) ? pData.projects : [];
      setProjects(list);
      if (!envProjectId && list[0]) {
        setEnvProjectId(list[0].id);
      }
      if (!domainProjectId && list[0]) {
        setDomainProjectId(list[0].id);
      }
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Failed to load Vercel projects.');
    } finally {
      setIsLoadingProjects(false);
    }
  }, [account, vercelApiFetch, effectiveTeamParam, envProjectId, domainProjectId]);

  useEffect(() => {
    if (isOpen && account) {
      loadTeamsAndProjects();
    }
  }, [isOpen, account, selectedTeamId]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadEnvs = useCallback(async () => {
    if (!account || !envProjectId) {
      setEnvs([]);
      return;
    }
    setIsLoadingEnvs(true);
    setPanelError(null);
    try {
      const qs = new URLSearchParams({ projectId: envProjectId });
      if (effectiveTeamParam) qs.set('teamId', effectiveTeamParam);
      const res = await vercelApiFetch(`/api/vercel/env?${qs.toString()}`);
      const data = await safeParseJson<{ envs?: VercelEnvVar[]; error?: string }>(res);
      if (!res.ok) throw new Error(data.error || 'Failed to load environment variables.');
      setEnvs(Array.isArray(data.envs) ? data.envs : []);
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Failed to load environment variables.');
    } finally {
      setIsLoadingEnvs(false);
    }
  }, [account, envProjectId, effectiveTeamParam, vercelApiFetch]);

  const loadDomains = useCallback(async () => {
    if (!account || !domainProjectId) {
      setDomains([]);
      return;
    }
    setIsLoadingDomains(true);
    setPanelError(null);
    try {
      const qs = new URLSearchParams({ projectId: domainProjectId });
      if (effectiveTeamParam) qs.set('teamId', effectiveTeamParam);
      const res = await vercelApiFetch(`/api/vercel/domains?${qs.toString()}`);
      const data = await safeParseJson<{ domains?: VercelDomainInfo[]; error?: string }>(res);
      if (!res.ok) throw new Error(data.error || 'Failed to load domains.');
      setDomains(Array.isArray(data.domains) ? data.domains : []);
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Failed to load domains.');
    } finally {
      setIsLoadingDomains(false);
    }
  }, [account, domainProjectId, effectiveTeamParam, vercelApiFetch]);

  useEffect(() => {
    if (isOpen && account && activeTab === 'env' && envProjectId) {
      loadEnvs();
    }
  }, [isOpen, account, activeTab, envProjectId, loadEnvs]);

  useEffect(() => {
    if (isOpen && account && activeTab === 'domains' && domainProjectId) {
      loadDomains();
    }
  }, [isOpen, account, activeTab, domainProjectId, loadDomains]);

  // Poll active deployment status until READY / ERROR / CANCELED
  useEffect(() => {
    if (!isOpen || !account || !activeDeployment) return;
    if (
      activeDeployment.state === 'READY' ||
      activeDeployment.state === 'ERROR' ||
      activeDeployment.state === 'CANCELED'
    ) {
      return;
    }
    const timer = window.setInterval(async () => {
      try {
        const qs = new URLSearchParams({ id: activeDeployment.id });
        if (effectiveTeamParam) qs.set('teamId', effectiveTeamParam);
        const res = await vercelApiFetch(`/api/vercel/deployment?${qs.toString()}`);
        const data = await safeParseJson<{ deployment?: VercelDeploymentInfo }>(res);
        if (res.ok && data.deployment) {
          setActiveDeployment(data.deployment);
          if (data.deployment.state === 'READY') {
            onNotify(`Live on Vercel: ${data.deployment.aliases?.[0] || data.deployment.url}`, 'success');
            loadTeamsAndProjects();
          } else if (data.deployment.state === 'ERROR') {
            onNotify('Vercel build failed. Open inspector link for build logs.', 'error');
          }
        }
      } catch {
        // keep polling silently
      }
    }, 3000);
    return () => window.clearInterval(timer);
  }, [isOpen, account, activeDeployment, effectiveTeamParam, vercelApiFetch, onNotify, loadTeamsAndProjects]);

  const handleOAuthConnect = async () => {
    setPanelError(null);
    const trimmedSlug = slugInput.trim().toLowerCase();
    if (trimmedSlug) {
      try {
        localStorage.setItem('nexto_vercel_slug_hint', trimmedSlug);
      } catch {
        // ignore storage errors
      }
    }
    setIsConnectingAuth(true);
    try {
      const qs = new URLSearchParams({ origin: window.location.origin });
      if (trimmedSlug) qs.set('slug', trimmedSlug);
      const res = await fetch(`/api/vercel/auth/url?${qs.toString()}`, {
        credentials: 'include',
        headers: withClientSealHeaders(),
      });
      const data = await safeParseJson<{
        url?: string;
        message?: string;
        error?: string;
        needsSlug?: boolean;
      }>(res);
      if (!res.ok || !data.url) {
        if (data.needsSlug) {
          setShowSlugPrompt(true);
        }
        throw new Error(data.message || data.error || 'Could not start Vercel connection.');
      }
      const popup = window.open(data.url, 'nexto_vercel_oauth', 'width=640,height=740');
      if (!popup) {
        throw new Error('Popup was blocked. Allow popups for this site and try again.');
      }
      popupRef.current = popup;
    } catch (err) {
      setIsConnectingAuth(false);
      setPanelError(err instanceof Error ? err.message : 'Failed to start Vercel OAuth.');
    }
  };

  const handlePatConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!patInput.trim()) return;
    setPanelError(null);
    setIsConnectingAuth(true);
    try {
      const res = await fetch('/api/vercel/pat', {
        method: 'POST',
        credentials: 'include',
        headers: withClientSealHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          token: patInput.trim(),
          teamId: patTeamInput.trim() || undefined,
        }),
      });
      const data = await safeParseJson<{ account?: VercelAccount; error?: string }>(res);
      if (!res.ok || !data.account) {
        throw new Error(data.error || 'Could not verify Vercel token.');
      }
      onSetAccount(data.account);
      if (data.account.teamId) {
        setSelectedTeamId(data.account.teamId);
      }
      setPatInput('');
      setShowPatBox(false);
      onNotify(`Connected Vercel as @${data.account.username}`, 'success');
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Failed to connect with token.');
    } finally {
      setIsConnectingAuth(false);
    }
  };

  const handleCheckSubdomain = async () => {
    const clean = slugifyName(projectSlug);
    if (!clean) {
      setSubdomainCheck({
        status: 'invalid',
        slug: '',
        message: 'Enter a valid subdomain name (letters, numbers, hyphens).',
      });
      return;
    }
    setProjectSlug(clean);
    setIsCheckingSubdomain(true);
    setPanelError(null);
    try {
      const qs = new URLSearchParams({ name: clean });
      if (effectiveTeamParam) qs.set('teamId', effectiveTeamParam);
      const res = account
        ? await vercelApiFetch(`/api/vercel/check-subdomain?${qs.toString()}`)
        : await fetch(`/api/vercel/check-subdomain?${qs.toString()}`, {
            credentials: 'include',
            headers: withClientSealHeaders(),
          });
      const data = await safeParseJson<SubdomainCheckResult>(res);
      setSubdomainCheck(data);
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Failed to check subdomain availability.');
    } finally {
      setIsCheckingSubdomain(false);
    }
  };

  const handleDeploy = async () => {
    const clean = slugifyName(projectSlug);
    if (!clean) {
      setPanelError('Enter a valid project / subdomain name first.');
      return;
    }
    setProjectSlug(clean);
    setIsDeploying(true);
    setPanelError(null);
    try {
      const res = await vercelApiFetch('/api/vercel/deploy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectName: clean,
          target: deployTarget,
          teamId: effectiveTeamParam || undefined,
          files,
        }),
      });
      const data = await safeParseJson<{
        deployment?: VercelDeploymentInfo;
        project?: LinkedVercelProject;
        filesUploaded?: number;
        error?: string;
      }>(res);
      if (!res.ok || !data.deployment) {
        throw new Error(data.error || 'Deployment failed.');
      }
      setActiveDeployment(data.deployment);
      setEnvChangedSinceDeploy(false);
      if (data.project) {
        onLinkVercel(data.project);
        setEnvProjectId(data.project.id);
        setDomainProjectId(data.project.id);
      }
      onNotify(
        `Deploying ${data.filesUploaded || Object.keys(files).length} files to ${clean}.vercel.app…`,
        'success',
      );
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Vercel deployment failed.');
    } finally {
      setIsDeploying(false);
    }
  };

  const handleAddEnv = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!envProjectId || !newEnvKey.trim()) return;
    setIsSavingEnv(true);
    setPanelError(null);
    try {
      const res = await vercelApiFetch('/api/vercel/env', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: envProjectId,
          key: newEnvKey.trim(),
          value: newEnvValue,
          type: newEnvType,
          target: newEnvTargets,
          teamId: effectiveTeamParam || undefined,
        }),
      });
      const data = await safeParseJson<{ ok?: boolean; error?: string }>(res);
      if (!res.ok) throw new Error(data.error || 'Failed to save environment variable.');
      setNewEnvKey('');
      setNewEnvValue('');
      setEnvChangedSinceDeploy(true);
      onNotify('Environment variable saved on Vercel.', 'success');
      await loadEnvs();
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Failed to save environment variable.');
    } finally {
      setIsSavingEnv(false);
    }
  };

  const handleUpdateEnv = async (env: VercelEnvVar) => {
    if (!envProjectId) return;
    setIsSavingEnv(true);
    setPanelError(null);
    try {
      const res = await vercelApiFetch('/api/vercel/env', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: envProjectId,
          envId: env.id,
          value: editingEnvValue,
          teamId: effectiveTeamParam || undefined,
        }),
      });
      const data = await safeParseJson<{ ok?: boolean; error?: string }>(res);
      if (!res.ok) throw new Error(data.error || 'Failed to update environment variable.');
      setEditingEnvId(null);
      setEditingEnvValue('');
      setEnvChangedSinceDeploy(true);
      onNotify(`Updated ${env.key} on Vercel.`, 'success');
      await loadEnvs();
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Failed to update variable.');
    } finally {
      setIsSavingEnv(false);
    }
  };

  const handleDeleteEnv = async (env: VercelEnvVar) => {
    if (!envProjectId) return;
    setPanelError(null);
    try {
      const qs = new URLSearchParams({ projectId: envProjectId, envId: env.id });
      if (effectiveTeamParam) qs.set('teamId', effectiveTeamParam);
      const res = await vercelApiFetch(`/api/vercel/env?${qs.toString()}`, { method: 'DELETE' });
      const data = await safeParseJson<{ ok?: boolean; error?: string }>(res);
      if (!res.ok) throw new Error(data.error || 'Failed to delete variable.');
      setEnvChangedSinceDeploy(true);
      onNotify(`Deleted ${env.key}`, 'info');
      await loadEnvs();
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Failed to delete variable.');
    }
  };

  const handleAddDomain = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!domainProjectId || !newDomainInput.trim()) return;
    setIsAddingDomain(true);
    setPanelError(null);
    try {
      const res = await vercelApiFetch('/api/vercel/domains', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: domainProjectId,
          domain: newDomainInput.trim(),
          teamId: effectiveTeamParam || undefined,
        }),
      });
      const data = await safeParseJson<{ domain?: VercelDomainInfo; error?: string }>(res);
      if (!res.ok) throw new Error(data.error || 'Failed to add domain.');
      setNewDomainInput('');
      onNotify(`Attached ${data.domain?.name || newDomainInput.trim()} to project.`, 'success');
      await loadDomains();
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Failed to add domain.');
    } finally {
      setIsAddingDomain(false);
    }
  };

  const handleVerifyDomain = async (domainName: string) => {
    if (!domainProjectId) return;
    setVerifyingDomain(domainName);
    setPanelError(null);
    try {
      const res = await vercelApiFetch('/api/vercel/domains/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: domainProjectId,
          domain: domainName,
          teamId: effectiveTeamParam || undefined,
        }),
      });
      const data = await safeParseJson<{ domain?: VercelDomainInfo; error?: string }>(res);
      if (!res.ok) throw new Error(data.error || 'Verification check failed.');
      onNotify(
        data.domain?.verified
          ? `${domainName} is verified and live!`
          : `${domainName} is still awaiting DNS propagation.`,
        data.domain?.verified ? 'success' : 'info',
      );
      await loadDomains();
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setVerifyingDomain(null);
    }
  };

  const handleRemoveDomain = async (domainName: string) => {
    if (!domainProjectId) return;
    setPanelError(null);
    try {
      const qs = new URLSearchParams({ projectId: domainProjectId, domain: domainName });
      if (effectiveTeamParam) qs.set('teamId', effectiveTeamParam);
      const res = await vercelApiFetch(`/api/vercel/domains?${qs.toString()}`, { method: 'DELETE' });
      const data = await safeParseJson<{ ok?: boolean; error?: string }>(res);
      if (!res.ok) throw new Error(data.error || 'Failed to remove domain.');
      onNotify(`Removed ${domainName}.`, 'info');
      await loadDomains();
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Failed to remove domain.');
    }
  };

  const toggleTarget = (target: 'production' | 'preview' | 'development') => {
    setNewEnvTargets((prev) =>
      prev.includes(target)
        ? prev.length > 1
          ? prev.filter((t) => t !== target)
          : prev
        : [...prev, target],
    );
  };

  const liveUrlDisplay = useMemo(() => {
    if (activeDeployment?.aliases?.[0]) return `https://${activeDeployment.aliases[0]}`;
    if (activeDeployment?.url) return activeDeployment.url;
    if (linkedVercel?.productionUrl) return linkedVercel.productionUrl;
    return null;
  }, [activeDeployment, linkedVercel]);

  const fileCount = Object.keys(files).length;

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[140] bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
      <div className="w-full max-w-2xl max-h-[90vh] bg-[#0B0F19] border border-slate-800 rounded-2xl shadow-2xl flex flex-col overflow-hidden text-xs text-slate-200">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between bg-[#0F172A]">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-blue-600 text-white flex items-center justify-center">
              <Rocket size={14} />
            </div>
            <div>
              <h2 className="text-sm font-bold text-white leading-tight">Deploy Project</h2>
              <p className="text-[11px] text-slate-400">
                {workspaceName}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition-colors"
            title="Close"
          >
            <X size={16} />
          </button>
        </div>

        {/* Navigation tabs when connected */}
        {account && (
          <div className="px-5 pt-2 border-b border-slate-800 bg-[#0F172A]/60 flex items-center gap-1 overflow-x-auto">
            {(
              [
                { id: 'deploy', label: 'Deploy', icon: Rocket },
                { id: 'env', label: 'Env Vars', icon: KeyRound },
                { id: 'domains', label: 'Domains', icon: Globe },
                { id: 'account', label: 'Account', icon: Layers },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setActiveTab(tab.id);
                    setPanelError(null);
                  }}
                  className={`px-3 py-2 text-xs font-semibold flex items-center gap-1.5 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'border-blue-400 text-white'
                      : 'border-transparent text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Icon size={13} />
                  <span>{tab.label}</span>
                  {tab.id === 'env' && envChangedSinceDeploy && (
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-400" title="Redeploy to apply changes" />
                  )}
                </button>
              );
            })}
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {panelError && (
            <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-red-200 flex items-start gap-2">
              <AlertCircle size={15} className="shrink-0 mt-0.5 text-red-400" />
              <div className="flex-1">{panelError}</div>
              <button
                type="button"
                onClick={() => setPanelError(null)}
                className="text-red-300 hover:text-white"
              >
                <X size={13} />
              </button>
            </div>
          )}

          {!account ? (
            /* Clean Unified Deploy Screen (Google AI Studio / Antigravity style) */
            <div className="space-y-4">
              {/* Primary Option: Deploy with Vercel */}
              <div className="p-5 rounded-2xl bg-[#0F172A] border border-slate-800 space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="w-9 h-9 rounded-xl bg-white text-black flex items-center justify-center shrink-0">
                      <VercelTriangle className="w-4 h-4" />
                    </div>
                    <div>
                      <h3 className="text-sm font-bold text-white">Host on Vercel</h3>
                      <p className="text-[11px] text-slate-400">
                        Custom subdomain, env vars &amp; live deploys
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={isConnectingAuth}
                    onClick={handleOAuthConnect}
                    className="py-2 px-4 rounded-xl bg-white hover:bg-slate-200 disabled:opacity-60 text-slate-950 font-bold text-xs flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
                  >
                    {isConnectingAuth ? (
                      <Loader2 size={13} className="animate-spin" />
                    ) : (
                      <VercelTriangle className="w-3 h-3" />
                    )}
                    <span>Connect Vercel</span>
                  </button>
                </div>

                {(config?.needsSlug || showSlugPrompt) && (
                  <div className="p-3 rounded-xl bg-slate-950 border border-blue-500/30 space-y-1.5">
                    <label className="block text-[11px] font-medium text-slate-300">
                      Integration URL Slug
                    </label>
                    <div className="flex items-center bg-slate-900 border border-slate-700 rounded-lg px-2.5 focus-within:border-blue-400">
                      <span className="text-slate-500 font-mono text-[10px] shrink-0">
                        vercel.com/integrations/
                      </span>
                      <input
                        type="text"
                        value={slugInput}
                        onChange={(e) =>
                          setSlugInput(
                            e.target.value
                              .toLowerCase()
                              .replace(/^https?:\/\/vercel\.com\/integrations\//i, '')
                              .split('/')[0]
                              .replace(/[^a-z0-9-]/g, ''),
                          )
                        }
                        placeholder="nexto-ai"
                        className="flex-1 bg-transparent py-1.5 text-slate-100 font-mono text-[11px] focus:outline-none min-w-0"
                      />
                    </div>
                  </div>
                )}

                {/* Inline Subdomain Availability Checker */}
                <div className="pt-3 border-t border-slate-800/80 space-y-2">
                  <div className="flex gap-2">
                    <div className="flex-1 flex items-center bg-slate-950 border border-slate-700/80 rounded-lg px-2.5 focus-within:border-blue-500">
                      <input
                        type="text"
                        value={projectSlug}
                        onChange={(e) => {
                          setProjectSlug(e.target.value.toLowerCase().replace(/\s+/g, '-'));
                          setSubdomainCheck(null);
                        }}
                        placeholder="your-app-name"
                        className="flex-1 bg-transparent py-1.5 text-slate-100 font-mono text-[11px] focus:outline-none"
                      />
                      <span className="text-slate-500 font-mono text-[11px]">.vercel.app</span>
                    </div>
                    <button
                      type="button"
                      disabled={isCheckingSubdomain}
                      onClick={handleCheckSubdomain}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 font-semibold flex items-center gap-1.5 whitespace-nowrap"
                    >
                      {isCheckingSubdomain ? <Loader2 size={12} className="animate-spin" /> : <Search size={12} />}
                      <span>Check</span>
                    </button>
                  </div>
                  {subdomainCheck && (
                    <p
                      className={`text-[11px] flex items-center gap-1.5 ${
                        subdomainCheck.status === 'available' || subdomainCheck.status === 'owned'
                          ? 'text-emerald-300'
                          : subdomainCheck.status === 'taken' || subdomainCheck.status === 'invalid'
                            ? 'text-amber-300'
                            : 'text-slate-400'
                      }`}
                    >
                      {subdomainCheck.status === 'available' || subdomainCheck.status === 'owned' ? (
                        <CheckCircle2 size={12} className="shrink-0" />
                      ) : (
                        <AlertCircle size={12} className="shrink-0" />
                      )}
                      <span>{subdomainCheck.message}</span>
                    </p>
                  )}
                </div>

                {/* Subtle optional access token button */}
                <div className="pt-1 flex flex-col items-end">
                  <button
                    type="button"
                    onClick={() => setShowPatBox((v) => !v)}
                    className="text-[11px] text-slate-400 hover:text-slate-200 underline underline-offset-2 flex items-center gap-1 transition-colors"
                  >
                    <KeyRound size={11} />
                    <span>{showPatBox ? 'Hide access token' : 'Use access token (optional)'}</span>
                  </button>

                  {showPatBox && (
                    <form onSubmit={handlePatConnect} className="w-full mt-3 p-3 rounded-xl bg-slate-950 border border-slate-800 space-y-2">
                      <input
                        type="password"
                        value={patInput}
                        onChange={(e) => setPatInput(e.target.value)}
                        placeholder="Vercel access token"
                        className="w-full px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-slate-100 placeholder:text-slate-500 font-mono text-[11px] focus:outline-none focus:border-blue-500"
                      />
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={patTeamInput}
                          onChange={(e) => setPatTeamInput(e.target.value)}
                          placeholder="Team ID (optional)"
                          className="flex-1 px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-slate-100 placeholder:text-slate-500 font-mono text-[11px] focus:outline-none focus:border-blue-500"
                        />
                        <button
                          type="submit"
                          disabled={isConnectingAuth || !patInput.trim()}
                          className="px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-semibold flex items-center gap-1.5 whitespace-nowrap"
                        >
                          {isConnectingAuth ? <Loader2 size={12} className="animate-spin" /> : <Lock size={12} />}
                          <span>Connect</span>
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              </div>

              {/* Compact Secondary Row: Quick Preview Link & Download HTML */}
              {(onPublishPreview || onDownloadHtml) && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {onPublishPreview && (
                    <button
                      type="button"
                      disabled={isPublishingPreview}
                      onClick={onPublishPreview}
                      className="p-3.5 rounded-xl bg-[#0F172A] hover:bg-slate-800/80 border border-slate-800 text-left space-y-0.5 transition-colors disabled:opacity-60"
                    >
                      <div className="font-semibold text-white flex items-center gap-1.5">
                        {isPublishingPreview ? (
                          <Loader2 size={13} className="animate-spin text-blue-400" />
                        ) : (
                          <Globe size={13} className="text-blue-400" />
                        )}
                        <span>{publishedPreviewUrl ? 'Update Share Link' : 'Share Preview Link'}</span>
                      </div>
                      <p className="text-[11px] text-slate-400">
                        Instant isolated preview link
                      </p>
                    </button>
                  )}
                  {onDownloadHtml && (
                    <button
                      type="button"
                      onClick={onDownloadHtml}
                      className="p-3.5 rounded-xl bg-[#0F172A] hover:bg-slate-800/80 border border-slate-800 text-left space-y-0.5 transition-colors"
                    >
                      <div className="font-semibold text-white flex items-center gap-1.5">
                        <ExternalLink size={13} className="text-emerald-400" />
                        <span>Download HTML</span>
                      </div>
                      <p className="text-[11px] text-slate-400">
                        Single offline-ready file
                      </p>
                    </button>
                  )}
                </div>
              )}

              {publishedPreviewUrl && (
                <div className="flex items-center gap-2 bg-slate-950 border border-slate-800 rounded-xl px-3 py-2">
                  <span className="flex-1 font-mono text-[11px] text-emerald-300 truncate">
                    {publishedPreviewUrl}
                  </span>
                  <button
                    type="button"
                    onClick={() => copyText(publishedPreviewUrl, 'preview-url')}
                    className="p-1 text-slate-400 hover:text-white"
                    title="Copy URL"
                  >
                    {copiedKey === 'preview-url' ? <Check size={13} className="text-emerald-400" /> : <Copy size={13} />}
                  </button>
                  <a
                    href={publishedPreviewUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-2.5 py-1 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-emerald-200 font-semibold text-[11px] whitespace-nowrap"
                  >
                    Open
                  </a>
                </div>
              )}
            </div>
          ) : activeTab === 'deploy' ? (
            /* DEPLOY & SUBDOMAIN TAB */
            <div className="space-y-4">
              {/* Team & Existing Project selector */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-slate-400 mb-1">
                    Vercel Scope / Team
                  </label>
                  <select
                    value={selectedTeamId}
                    onChange={(e) => setSelectedTeamId(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-xs focus:outline-none focus:border-sky-400"
                  >
                    <option value="personal">Personal (@{account.username})</option>
                    {teams.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name} ({t.slug})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-400 mb-1 flex items-center justify-between">
                    <span>Existing Project (optional)</span>
                    <button
                      type="button"
                      onClick={loadTeamsAndProjects}
                      className="text-sky-400 hover:text-sky-300 flex items-center gap-1"
                    >
                      <RefreshCw size={10} className={isLoadingProjects ? 'animate-spin' : ''} />
                      Refresh
                    </button>
                  </label>
                  <select
                    value={projects.some((p) => p.name === projectSlug) ? projectSlug : ''}
                    onChange={(e) => {
                      const chosen = projects.find((p) => p.name === e.target.value);
                      if (chosen) {
                        setProjectSlug(chosen.name);
                        setEnvProjectId(chosen.id);
                        setDomainProjectId(chosen.id);
                        setSubdomainCheck(null);
                      }
                    }}
                    className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-xs focus:outline-none focus:border-sky-400"
                  >
                    <option value="">Create new or type name below…</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.name}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Subdomain / Project Name + Live Availability Check */}
              <div className="p-4 rounded-xl bg-[#0F172A] border border-slate-800 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <label className="font-semibold text-white">Subdomain / Project Name</label>
                  <span className="text-[11px] text-slate-400">{fileCount} files ready</span>
                </div>

                <div className="flex gap-2">
                  <div className="flex-1 flex items-center bg-slate-950 border border-slate-700 rounded-lg px-3 focus-within:border-sky-400">
                    <input
                      type="text"
                      value={projectSlug}
                      onChange={(e) => {
                        setProjectSlug(e.target.value.toLowerCase().replace(/\s+/g, '-'));
                        setSubdomainCheck(null);
                      }}
                      placeholder="my-nexto-app"
                      className="flex-1 bg-transparent py-2 text-slate-100 font-mono text-xs focus:outline-none"
                    />
                    <span className="text-slate-500 font-mono text-[11px]">.vercel.app</span>
                  </div>
                  <button
                    type="button"
                    disabled={isCheckingSubdomain}
                    onClick={handleCheckSubdomain}
                    className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-white font-semibold flex items-center gap-1.5 whitespace-nowrap"
                  >
                    {isCheckingSubdomain ? (
                      <Loader2 size={13} className="animate-spin" />
                    ) : (
                      <Search size={13} />
                    )}
                    <span>Check</span>
                  </button>
                </div>

                {subdomainCheck && (
                  <div
                    className={`px-3 py-2 rounded-lg border text-[11px] flex items-center gap-2 ${
                      subdomainCheck.status === 'available'
                        ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                        : subdomainCheck.status === 'owned'
                          ? 'bg-sky-500/10 border-sky-500/30 text-sky-200'
                          : subdomainCheck.status === 'taken' || subdomainCheck.status === 'invalid'
                            ? 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                            : 'bg-slate-800/70 border-slate-700 text-slate-300'
                    }`}
                  >
                    {subdomainCheck.status === 'available' || subdomainCheck.status === 'owned' ? (
                      <CheckCircle2 size={14} className="shrink-0" />
                    ) : (
                      <AlertCircle size={14} className="shrink-0" />
                    )}
                    <span>{subdomainCheck.message}</span>
                  </div>
                )}

                {config?.customBaseDomain && projectSlug && (
                  <p className="text-[11px] text-slate-400">
                    Custom subdomain option: <span className="font-mono text-sky-300">{slugifyName(projectSlug)}.{config.customBaseDomain}</span> (attach in Domains tab after first deploy)
                  </p>
                )}

                {/* Target + Deploy CTA */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800">
                  <div className="flex items-center bg-slate-950 rounded-lg p-0.5 border border-slate-800">
                    <button
                      type="button"
                      onClick={() => setDeployTarget('production')}
                      className={`px-3 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                        deployTarget === 'production'
                          ? 'bg-sky-600 text-white'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Production
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeployTarget('preview')}
                      className={`px-3 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                        deployTarget === 'preview'
                          ? 'bg-slate-700 text-white'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Preview
                    </button>
                  </div>

                  <button
                    type="button"
                    disabled={isDeploying || fileCount === 0}
                    onClick={handleDeploy}
                    className="px-4 py-2 rounded-xl bg-white hover:bg-slate-200 disabled:opacity-50 text-slate-950 font-bold text-xs flex items-center gap-2 transition-colors"
                  >
                    {isDeploying ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <VercelTriangle className="w-3.5 h-3.5" />
                    )}
                    <span>{linkedVercel?.name === slugifyName(projectSlug) ? 'Redeploy Now' : 'Deploy to Vercel'}</span>
                  </button>
                </div>
              </div>

              {(onPublishPreview || onDownloadHtml) && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {onPublishPreview && (
                    <button
                      type="button"
                      disabled={isPublishingPreview}
                      onClick={onPublishPreview}
                      className="p-3 rounded-xl bg-[#0F172A] hover:bg-slate-800/80 border border-slate-800 text-left space-y-0.5 transition-colors disabled:opacity-60"
                    >
                      <div className="font-semibold text-white flex items-center gap-1.5">
                        {isPublishingPreview ? (
                          <Loader2 size={13} className="animate-spin text-blue-400" />
                        ) : (
                          <Globe size={13} className="text-blue-400" />
                        )}
                        <span>{publishedPreviewUrl ? 'Update Share Link' : 'Share Preview Link'}</span>
                      </div>
                      <p className="text-[11px] text-slate-400">Instant isolated preview</p>
                    </button>
                  )}
                  {onDownloadHtml && (
                    <button
                      type="button"
                      onClick={onDownloadHtml}
                      className="p-3 rounded-xl bg-[#0F172A] hover:bg-slate-800/80 border border-slate-800 text-left space-y-0.5 transition-colors"
                    >
                      <div className="font-semibold text-white flex items-center gap-1.5">
                        <ExternalLink size={13} className="text-emerald-400" />
                        <span>Download HTML</span>
                      </div>
                      <p className="text-[11px] text-slate-400">Single offline-ready file</p>
                    </button>
                  )}
                </div>
              )}

              {/* Active deployment / live URL card */}
              {(activeDeployment || liveUrlDisplay) && (
                <div className="p-4 rounded-xl bg-[#0F172A] border border-slate-800 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {activeDeployment?.state === 'READY' || (!activeDeployment && liveUrlDisplay) ? (
                        <CheckCircle2 size={15} className="text-emerald-400" />
                      ) : activeDeployment?.state === 'ERROR' ? (
                        <AlertCircle size={15} className="text-red-400" />
                      ) : (
                        <Loader2 size={15} className="animate-spin text-sky-400" />
                      )}
                      <span className="font-semibold text-white">
                        {activeDeployment?.state === 'READY'
                          ? 'Deployment Ready'
                          : activeDeployment?.state === 'ERROR'
                            ? 'Build Failed'
                            : activeDeployment
                              ? `Status: ${activeDeployment.state}`
                              : 'Linked Project'}
                      </span>
                    </div>
                    {activeDeployment?.inspectorUrl && (
                      <a
                        href={activeDeployment.inspectorUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[11px] text-sky-400 hover:underline flex items-center gap-1"
                      >
                        Build logs <ExternalLink size={11} />
                      </a>
                    )}
                  </div>

                  {activeDeployment?.errorMessage && (
                    <p className="text-[11px] text-red-300 bg-red-500/10 border border-red-500/20 rounded-lg px-2.5 py-2">
                      {activeDeployment.errorMessage}
                    </p>
                  )}

                  {liveUrlDisplay && (
                    <div className="flex items-center gap-2 bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5">
                      <span className="flex-1 font-mono text-[11px] text-emerald-300 truncate">
                        {liveUrlDisplay}
                      </span>
                      <button
                        type="button"
                        onClick={() => copyText(liveUrlDisplay, 'live-url')}
                        className="p-1 text-slate-400 hover:text-white"
                        title="Copy URL"
                      >
                        {copiedKey === 'live-url' ? <Check size={13} className="text-emerald-400" /> : <Copy size={13} />}
                      </button>
                      <a
                        href={liveUrlDisplay}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-2.5 py-1 rounded-md bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-emerald-200 font-semibold flex items-center gap-1 whitespace-nowrap"
                      >
                        Open <ExternalLink size={11} />
                      </a>
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : activeTab === 'env' ? (
            /* ENVIRONMENT VARIABLES TAB */
            <div className="space-y-4">
              <div className="flex items-center gap-2">
                <select
                  value={envProjectId}
                  onChange={(e) => setEnvProjectId(e.target.value)}
                  className="flex-1 px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-xs focus:outline-none focus:border-sky-400"
                >
                  <option value="">Select a Vercel project…</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                  {linkedVercel && !projects.some((p) => p.id === linkedVercel.id) && (
                    <option value={linkedVercel.id}>{linkedVercel.name}</option>
                  )}
                </select>
                <button
                  type="button"
                  onClick={loadEnvs}
                  disabled={!envProjectId || isLoadingEnvs}
                  className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-semibold flex items-center gap-1.5"
                >
                  <RefreshCw size={12} className={isLoadingEnvs ? 'animate-spin' : ''} />
                  <span>Refresh</span>
                </button>
              </div>

              {envChangedSinceDeploy && (
                <div className="px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-200 flex items-center justify-between gap-2">
                  <span>Environment variables changed. Redeploy to apply them to your live site.</span>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTab('deploy');
                      handleDeploy();
                    }}
                    className="px-2.5 py-1 rounded bg-amber-400 text-slate-950 font-bold whitespace-nowrap"
                  >
                    Redeploy
                  </button>
                </div>
              )}

              {/* Add Variable Form */}
              <form
                onSubmit={handleAddEnv}
                className="p-4 rounded-xl bg-[#0F172A] border border-slate-800 space-y-3"
              >
                <div className="font-semibold text-white flex items-center gap-1.5">
                  <Plus size={13} className="text-sky-400" />
                  <span>Add or Replace Environment Variable</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <input
                    type="text"
                    value={newEnvKey}
                    onChange={(e) => setNewEnvKey(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_'))}
                    placeholder="VARIABLE_NAME (e.g. API_KEY)"
                    className="px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 placeholder:text-slate-500 font-mono text-[11px] focus:outline-none focus:border-sky-400"
                  />
                  <div className="flex items-center bg-slate-950 border border-slate-700 rounded-lg px-2.5 focus-within:border-sky-400">
                    <input
                      type={showNewEnvVal ? 'text' : 'password'}
                      value={newEnvValue}
                      onChange={(e) => setNewEnvValue(e.target.value)}
                      placeholder="Value"
                      className="flex-1 bg-transparent py-2 text-slate-100 placeholder:text-slate-500 font-mono text-[11px] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowNewEnvVal((v) => !v)}
                      className="text-slate-400 hover:text-white p-1"
                    >
                      {showNewEnvVal ? <EyeOff size={13} /> : <Eye size={13} />}
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(['production', 'preview', 'development'] as const).map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => toggleTarget(t)}
                        className={`px-2 py-1 rounded text-[10px] font-semibold capitalize border transition-colors ${
                          newEnvTargets.includes(t)
                            ? 'bg-sky-600/25 border-sky-500/50 text-sky-200'
                            : 'bg-slate-950 border-slate-800 text-slate-500'
                        }`}
                      >
                        {t}
                      </button>
                    ))}
                    <select
                      value={newEnvType}
                      onChange={(e) => setNewEnvType(e.target.value === 'plain' ? 'plain' : 'encrypted')}
                      className="px-2 py-1 rounded bg-slate-950 border border-slate-800 text-[10px] text-slate-300"
                    >
                      <option value="encrypted">Encrypted</option>
                      <option value="plain">Plain</option>
                    </select>
                  </div>
                  <button
                    type="submit"
                    disabled={isSavingEnv || !envProjectId || !newEnvKey.trim()}
                    className="px-3.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white font-semibold flex items-center gap-1.5"
                  >
                    {isSavingEnv ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} />}
                    <span>Save Variable</span>
                  </button>
                </div>
              </form>

              {/* Variables List */}
              <div className="space-y-2">
                {!envProjectId ? (
                  <p className="text-center text-slate-500 py-6">
                    Select a deployed project above to view and update its API keys &amp; environment variables.
                  </p>
                ) : isLoadingEnvs ? (
                  <div className="flex items-center justify-center py-6 text-slate-400 gap-2">
                    <Loader2 size={14} className="animate-spin" /> Loading variables…
                  </div>
                ) : envs.length === 0 ? (
                  <p className="text-center text-slate-500 py-6">
                    No environment variables configured on this project yet.
                  </p>
                ) : (
                  envs.map((env) => (
                    <div
                      key={env.id}
                      className="p-3 rounded-xl bg-[#0F172A] border border-slate-800 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-semibold text-white truncate">{env.key}</span>
                            <span className="px-1.5 py-0.5 rounded bg-slate-800 text-[10px] text-slate-400 uppercase">
                              {env.type}
                            </span>
                          </div>
                          <div className="text-[10px] text-slate-500 mt-0.5 flex flex-wrap gap-1">
                            {env.target.map((t) => (
                              <span key={t} className="capitalize">
                                {t}
                              </span>
                            ))}
                            {env.type === 'plain' && env.value !== undefined && (
                              <span className="text-slate-400 font-mono">• {env.value}</span>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingEnvId(editingEnvId === env.id ? null : env.id);
                              setEditingEnvValue(env.type === 'plain' ? env.value || '' : '');
                            }}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-sky-300 hover:bg-slate-800"
                            title="Update value"
                          >
                            <Edit3 size={13} />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteEnv(env)}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-red-400 hover:bg-slate-800"
                            title="Delete variable"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>
                      {editingEnvId === env.id && (
                        <div className="flex gap-2 pt-2 border-t border-slate-800">
                          <input
                            type="password"
                            value={editingEnvValue}
                            onChange={(e) => setEditingEnvValue(e.target.value)}
                            placeholder={`Enter new value for ${env.key}`}
                            className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 font-mono text-[11px] focus:outline-none focus:border-sky-400"
                          />
                          <button
                            type="button"
                            disabled={isSavingEnv}
                            onClick={() => handleUpdateEnv(env)}
                            className="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-semibold"
                          >
                            Update
                          </button>
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : activeTab === 'domains' ? (
            /* DOMAINS & SUBDOMAINS TAB */
            <div className="space-y-4">
              <div className="flex items-center gap-2">
                <select
                  value={domainProjectId}
                  onChange={(e) => setDomainProjectId(e.target.value)}
                  className="flex-1 px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-xs focus:outline-none focus:border-sky-400"
                >
                  <option value="">Select a Vercel project…</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                  {linkedVercel && !projects.some((p) => p.id === linkedVercel.id) && (
                    <option value={linkedVercel.id}>{linkedVercel.name}</option>
                  )}
                </select>
                <button
                  type="button"
                  onClick={loadDomains}
                  disabled={!domainProjectId || isLoadingDomains}
                  className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-semibold flex items-center gap-1.5"
                >
                  <RefreshCw size={12} className={isLoadingDomains ? 'animate-spin' : ''} />
                  <span>Refresh</span>
                </button>
              </div>

              <form onSubmit={handleAddDomain} className="p-4 rounded-xl bg-[#0F172A] border border-slate-800 space-y-2.5">
                <label className="font-semibold text-white block">
                  Add Custom Domain or Subdomain
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={newDomainInput}
                    onChange={(e) => setNewDomainInput(e.target.value)}
                    placeholder={
                      config?.customBaseDomain
                        ? `e.g. ${slugifyName(projectSlug) || 'app'}.${config.customBaseDomain}`
                        : 'e.g. app.yourdomain.com'
                    }
                    className="flex-1 px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 placeholder:text-slate-500 font-mono text-[11px] focus:outline-none focus:border-sky-400"
                  />
                  <button
                    type="submit"
                    disabled={isAddingDomain || !domainProjectId || !newDomainInput.trim()}
                    className="px-3.5 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white font-semibold flex items-center gap-1.5 whitespace-nowrap"
                  >
                    {isAddingDomain ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} />}
                    <span>Add</span>
                  </button>
                </div>
                <p className="text-[11px] text-slate-500">
                  For a free <span className="font-mono">.vercel.app</span> address, rename or check your project slug in the Deploy tab.
                </p>
              </form>

              <div className="space-y-2">
                {!domainProjectId ? (
                  <p className="text-center text-slate-500 py-6">
                    Select a project above to attach custom domains or subdomains.
                  </p>
                ) : isLoadingDomains ? (
                  <div className="flex items-center justify-center py-6 text-slate-400 gap-2">
                    <Loader2 size={14} className="animate-spin" /> Loading domains…
                  </div>
                ) : domains.length === 0 ? (
                  <p className="text-center text-slate-500 py-6">
                    No custom domains attached yet. Your project is served on its <span className="font-mono">.vercel.app</span> URL.
                  </p>
                ) : (
                  domains.map((dom) => (
                    <div
                      key={dom.name}
                      className="p-3 rounded-xl bg-[#0F172A] border border-slate-800 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0 flex items-center gap-2">
                          {dom.verified ? (
                            <CheckCircle2 size={14} className="text-emerald-400 shrink-0" />
                          ) : (
                            <AlertCircle size={14} className="text-amber-400 shrink-0" />
                          )}
                          <a
                            href={`https://${dom.name}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-mono font-semibold text-white hover:text-sky-300 truncate flex items-center gap-1"
                          >
                            {dom.name} <ExternalLink size={10} />
                          </a>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                              dom.verified
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : 'bg-amber-500/15 text-amber-300'
                            }`}
                          >
                            {dom.verified ? 'Verified' : 'DNS Required'}
                          </span>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {!dom.verified && (
                            <button
                              type="button"
                              disabled={verifyingDomain === dom.name}
                              onClick={() => handleVerifyDomain(dom.name)}
                              className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-sky-300 font-semibold text-[11px]"
                            >
                              {verifyingDomain === dom.name ? 'Checking…' : 'Verify'}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleRemoveDomain(dom.name)}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-red-400 hover:bg-slate-800"
                            title="Remove domain"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>
                      {!dom.verified && dom.verification && dom.verification.length > 0 && (
                        <div className="bg-slate-950 border border-slate-800 rounded-lg p-2.5 space-y-1.5 text-[10px] font-mono">
                          <div className="text-slate-400 font-sans">Add this DNS record at your registrar:</div>
                          {dom.verification.map((rec, i) => (
                            <div key={i} className="flex flex-wrap items-center gap-2 text-slate-200">
                              <span className="px-1.5 py-0.5 rounded bg-slate-800 text-sky-300">{rec.type}</span>
                              <span className="text-slate-400">{rec.domain}</span>
                              <span className="text-emerald-300 break-all">{rec.value}</span>
                              <button
                                type="button"
                                onClick={() => copyText(rec.value, `dns-${dom.name}-${i}`)}
                                className="text-slate-400 hover:text-white ml-auto"
                              >
                                {copiedKey === `dns-${dom.name}-${i}` ? (
                                  <Check size={11} className="text-emerald-400" />
                                ) : (
                                  <Copy size={11} />
                                )}
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : (
            /* ACCOUNT & INTEGRATION DETAILS TAB */
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-[#0F172A] border border-slate-800 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  {account.avatarUrl ? (
                    <img
                      src={account.avatarUrl}
                      alt={account.username}
                      referrerPolicy="no-referrer"
                      className="w-10 h-10 rounded-full object-cover border border-slate-700"
                    />
                  ) : (
                    <div className="w-10 h-10 rounded-full bg-white text-black flex items-center justify-center">
                      <VercelTriangle className="w-4 h-4" />
                    </div>
                  )}
                  <div className="min-w-0">
                    <div className="font-bold text-white truncate">
                      {account.name || `@${account.username}`}
                    </div>
                    <div className="text-[11px] text-slate-400 truncate">
                      @{account.username} • {account.authType === 'oauth' ? 'OAuth (auto-refresh)' : 'Access Token'}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onSetAccount(null);
                    setActiveDeployment(null);
                    onNotify('Disconnected Vercel account.', 'info');
                  }}
                  className="px-3 py-1.5 rounded-lg bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 text-red-200 font-semibold flex items-center gap-1.5 whitespace-nowrap"
                >
                  <LogOut size={12} />
                  Disconnect
                </button>
              </div>

              {config && (
                <div className="p-4 rounded-xl bg-[#0F172A] border border-slate-800 space-y-2.5">
                  <div className="font-semibold text-white">Integration URLs (for Vercel Console)</div>
                  {[
                    { label: 'Redirect URL', value: config.callbackUrl },
                    { label: 'Webhook URL', value: config.webhookUrl },
                    { label: 'Configuration URL', value: config.configureUrl },
                    { label: 'Import Resource URL', value: config.importUrl },
                  ].map((item) => (
                    <div key={item.label} className="flex items-center gap-2 bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5">
                      <span className="text-slate-400 w-32 shrink-0 text-[11px]">{item.label}</span>
                      <span className="flex-1 font-mono text-[10px] text-sky-300 truncate">{item.value}</span>
                      <button
                        type="button"
                        onClick={() => copyText(item.value, item.label)}
                        className="text-slate-400 hover:text-white p-1"
                        title={`Copy ${item.label}`}
                      >
                        {copiedKey === item.label ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default VercelPanelModal;
