import JSZip from 'jszip';

const SKIP_PREFIXES = ['node_modules/', '.git/', 'dist/', 'build/', '.next/', '__pycache__/'];
const BINARY_EXTS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp',
  'woff', 'woff2', 'ttf', 'eot', 'otf',
  'mp3', 'wav', 'ogg', 'mp4', 'webm', 'mov',
  'zip', 'tar', 'gz', 'rar', '7z', 'pdf', 'glb', 'gltf', 'bin', 'exe', 'dll',
]);

function normalizePath(rawPath: string): string | null {
  const clean = rawPath.replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!clean || clean.includes('\0')) return null;
  const parts = clean.split('/').filter(Boolean);
  if (parts.some((p) => p === '.' || p === '..')) return null;
  return parts.join('/');
}

function shouldSkipPath(path: string): boolean {
  const lower = path.toLowerCase();
  if (SKIP_PREFIXES.some((p) => lower.startsWith(p) || lower.includes(`/${p}`))) return true;
  const ext = lower.split('.').pop() || '';
  return BINARY_EXTS.has(ext);
}

function stripCommonRootFolder(paths: string[]): (p: string) => string {
  if (paths.length < 2) return (p) => p;
  const firstSegs = paths.map((p) => p.split('/')[0]);
  const common = firstSegs[0];
  if (common && firstSegs.every((s) => s === common) && paths.every((p) => p.includes('/'))) {
    return (p) => p.slice(common.length + 1);
  }
  return (p) => p;
}

export async function importFromDeviceFiles(
  fileList: FileList | File[],
): Promise<{ files: Record<string, string>; skippedCount: number }> {
  const items = Array.from(fileList);
  const files: Record<string, string> = {};
  let skippedCount = 0;

  // Handle single or multiple .zip files directly
  const zipItems = items.filter((f) => f.name.toLowerCase().endsWith('.zip'));
  const normalItems = items.filter((f) => !f.name.toLowerCase().endsWith('.zip'));

  for (const zipFile of zipItems) {
    const zip = await JSZip.loadAsync(zipFile);
    const entryPaths = Object.keys(zip.files).filter((p) => !zip.files[p].dir);
    const stripRoot = stripCommonRootFolder(entryPaths);

    for (const entryPath of entryPaths) {
      const normalized = normalizePath(stripRoot(entryPath));
      if (!normalized || shouldSkipPath(normalized)) {
        skippedCount += 1;
        continue;
      }
      const entry = zip.files[entryPath];
      const bytes = await entry.async('uint8array');
      if (bytes.byteLength > 400_000) {
        skippedCount += 1;
        continue;
      }
      const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
      if (text.includes('\u0000')) {
        skippedCount += 1;
        continue;
      }
      files[normalized] = text;
    }
  }

  if (normalItems.length > 0) {
    const rawPaths = normalItems.map((f) => (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name);
    const stripRoot = stripCommonRootFolder(rawPaths);

    for (let i = 0; i < normalItems.length; i++) {
      const file = normalItems[i];
      const rel = stripRoot(rawPaths[i]);
      const normalized = normalizePath(rel);
      if (!normalized || shouldSkipPath(normalized) || file.size > 400_000) {
        skippedCount += 1;
        continue;
      }
      const text = await file.text();
      if (text.includes('\u0000')) {
        skippedCount += 1;
        continue;
      }
      files[normalized] = text;
    }
  }

  return { files, skippedCount };
}

export async function exportWorkspaceAsZip(
  files: Record<string, string>,
  projectName: string,
): Promise<void> {
  const zip = new JSZip();
  for (const [filePath, content] of Object.entries(files)) {
    const clean = normalizePath(filePath);
    if (clean) {
      zip.file(clean, content);
    }
  }
  const blob = await zip.generateAsync({ type: 'blob' });
  const safeName = (projectName || 'nexto-code-project')
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'nexto-code-project';

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeName}.zip`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
