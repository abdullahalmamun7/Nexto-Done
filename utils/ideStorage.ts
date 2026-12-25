import type { CodeAgentMessage, GitHubAccount, VercelAccount, VibeProject } from '../types';
import { STARTER_TEMPLATES } from './starterTemplates';

const DB_NAME = 'nexto_code_ide_v1';
const DB_VERSION = 1;
const STORE_PROJECTS = 'projects';
const LEGACY_WORKSPACE_KEY = 'nexto_code_workspace_v1';
const ACTIVE_PROJECT_ID_KEY = 'nexto_code_active_project_id';
const GITHUB_SESSION_KEY = 'nexto_code_github_session_v1';
const VERCEL_SESSION_KEY = 'nexto_code_vercel_session_v1';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
        db.createObjectStore(STORE_PROJECTS, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
  });
}

function sanitizeFilesMap(raw: unknown): Record<string, string> {
  const clean: Record<string, string> = {};
  if (!raw || typeof raw !== 'object') return clean;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string' && k && !k.includes('..') && !k.includes('\0')) {
      clean[k.replace(/^\/+/, '')] = v;
    }
  }
  return clean;
}

function sanitizeMessages(raw: unknown): CodeAgentMessage[] {
  if (!Array.isArray(raw)) return [];
  const valid: CodeAgentMessage[] = [];
  for (const item of raw.slice(-80)) {
    if (!item || typeof item !== 'object') continue;
    const m = item as CodeAgentMessage;
    if ((m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string') {
      valid.push({
        id: String(m.id || `${m.role}-${Date.now()}-${Math.random()}`),
        role: m.role,
        content: m.content.slice(0, 30_000),
        image: typeof m.image === 'string' && m.image.startsWith('data:image/') ? m.image : undefined,
        operations: Array.isArray(m.operations) ? m.operations.slice(0, 40) : undefined,
        timestamp: typeof m.timestamp === 'number' ? m.timestamp : Date.now(),
        snapshotBefore: m.snapshotBefore ? sanitizeFilesMap(m.snapshotBefore) : undefined,
      });
    }
  }
  return valid;
}

export function createDefaultProject(templateIndex = 0, customName?: string): VibeProject {
  const tpl = STARTER_TEMPLATES[templateIndex] || STARTER_TEMPLATES[0];
  const filesCopy = { ...tpl.files };
  return {
    id: `proj-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: customName || 'nexto-vibe-app',
    files: filesCopy,
    baselineFiles: { ...filesCopy },
    chatMessages: [],
    linkedRepo: null,
    updatedAt: Date.now(),
  };
}

export async function loadAllProjects(): Promise<VibeProject[]> {
  try {
    const db = await openDatabase();
    const list = await new Promise<VibeProject[]>((resolve, reject) => {
      const tx = db.transaction(STORE_PROJECTS, 'readonly');
      const store = tx.objectStore(STORE_PROJECTS);
      const req = store.getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => reject(req.error);
    });
    db.close();

    const sanitized = list
      .map((p) => {
        const files = sanitizeFilesMap(p.files);
        if (Object.keys(files).length === 0) return null;
        return {
          id: String(p.id),
          name: typeof p.name === 'string' && p.name.trim() ? p.name.slice(0, 80) : 'nexto-vibe-app',
          files,
          baselineFiles: Object.keys(sanitizeFilesMap(p.baselineFiles)).length > 0
            ? sanitizeFilesMap(p.baselineFiles)
            : { ...files },
          chatMessages: sanitizeMessages(p.chatMessages),
          linkedRepo: p.linkedRepo || null,
          linkedVercel: p.linkedVercel || null,
          updatedAt: typeof p.updatedAt === 'number' ? p.updatedAt : Date.now(),
        } as VibeProject;
      })
      .filter((p): p is VibeProject => p !== null)
      .sort((a, b) => b.updatedAt - a.updatedAt);

    if (sanitized.length > 0) {
      return sanitized;
    }
  } catch {
    // Fall back to localStorage migration
  }

  // Migrate legacy localStorage project if present
  try {
    const raw = localStorage.getItem(LEGACY_WORKSPACE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { projectName?: string; files?: Record<string, string> };
      const cleanFiles = sanitizeFilesMap(parsed?.files);
      if (Object.keys(cleanFiles).length > 0) {
        const migrated: VibeProject = {
          id: 'proj-default',
          name: typeof parsed?.projectName === 'string' ? parsed.projectName.slice(0, 80) : 'nexto-vibe-app',
          files: cleanFiles,
          baselineFiles: { ...cleanFiles },
          chatMessages: [],
          linkedRepo: null,
          updatedAt: Date.now(),
        };
        await saveProject(migrated);
        return [migrated];
      }
    }
  } catch {
    // ignore migration errors
  }

  const fresh = createDefaultProject(0);
  await saveProject(fresh);
  return [fresh];
}

export async function saveProject(project: VibeProject): Promise<void> {
  try {
    localStorage.setItem(
      LEGACY_WORKSPACE_KEY,
      JSON.stringify({ projectName: project.name, files: project.files }),
    );
  } catch {
    // ignore localStorage quota errors (IndexedDB handles large projects)
  }

  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_PROJECTS, 'readwrite');
      const store = tx.objectStore(STORE_PROJECTS);
      const req = store.put(project);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
    db.close();
  } catch {
    // ignore IndexedDB errors
  }
}

export async function deleteStoredProject(projectId: string): Promise<void> {
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_PROJECTS, 'readwrite');
      const store = tx.objectStore(STORE_PROJECTS);
      const req = store.delete(projectId);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
    db.close();
  } catch {
    // ignore errors
  }
}

export function getSavedActiveProjectId(): string | null {
  try {
    return localStorage.getItem(ACTIVE_PROJECT_ID_KEY);
  } catch {
    return null;
  }
}

export function setSavedActiveProjectId(id: string): void {
  try {
    localStorage.setItem(ACTIVE_PROJECT_ID_KEY, id);
  } catch {
    // ignore
  }
}

export function loadSessionGitHubAccounts(): {
  accounts: GitHubAccount[];
  activeAccountId: number | null;
} {
  try {
    const raw = sessionStorage.getItem(GITHUB_SESSION_KEY);
    if (!raw) return { accounts: [], activeAccountId: null };
    const parsed = JSON.parse(raw) as {
      accounts?: GitHubAccount[];
      activeAccountId?: number | null;
    };
    const accounts = Array.isArray(parsed?.accounts)
      ? parsed.accounts.filter(
          (a) => a && typeof a.id === 'number' && typeof a.login === 'string' && typeof a.sessionToken === 'string',
        )
      : [];
    return {
      accounts,
      activeAccountId: typeof parsed?.activeAccountId === 'number' ? parsed.activeAccountId : null,
    };
  } catch {
    return { accounts: [], activeAccountId: null };
  }
}

export function saveSessionGitHubAccounts(
  accounts: GitHubAccount[],
  activeAccountId: number | null,
): void {
  try {
    sessionStorage.setItem(GITHUB_SESSION_KEY, JSON.stringify({ accounts, activeAccountId }));
  } catch {
    // ignore
  }
}

export function loadSessionVercelAccount(): VercelAccount | null {
  try {
    const raw = sessionStorage.getItem(VERCEL_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as VercelAccount;
    if (
      parsed &&
      typeof parsed.id === 'string' &&
      typeof parsed.username === 'string' &&
      typeof parsed.sessionToken === 'string'
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveSessionVercelAccount(account: VercelAccount | null): void {
  try {
    if (!account) {
      sessionStorage.removeItem(VERCEL_SESSION_KEY);
    } else {
      sessionStorage.setItem(VERCEL_SESSION_KEY, JSON.stringify(account));
    }
  } catch {
    // ignore
  }
}
