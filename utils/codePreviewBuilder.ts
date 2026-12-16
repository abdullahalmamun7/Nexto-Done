export interface WorkspaceDiagnostic {
  file: string;
  line: number;
  message: string;
  severity: 'error' | 'warning';
}

const CONSOLE_BRIDGE_SCRIPT = `
<script>
(function () {
  function send(level, args) {
    try {
      var text = Array.prototype.slice.call(args).map(function (item) {
        if (item instanceof Error) return item.stack || item.message;
        if (typeof item === 'object' && item !== null) {
          try { return JSON.stringify(item); } catch (e) { return String(item); }
        }
        return String(item);
      }).join(' ');
      window.parent.postMessage({ type: 'NEXTO_PREVIEW_CONSOLE', level: level, text: text }, '*');
    } catch (e) {}
  }
  ['log', 'info', 'warn', 'error'].forEach(function (lvl) {
    var orig = console[lvl];
    console[lvl] = function () {
      send(lvl, arguments);
      if (orig) return orig.apply(console, arguments);
    };
  });
  window.addEventListener('error', function (e) {
    send('error', [e.message + (e.lineno ? ' (line ' + e.lineno + ')' : '')]);
  });
  window.addEventListener('unhandledrejection', function (e) {
    send('error', ['Unhandled Promise Rejection:', e.reason]);
  });

  // Visual Element Inspector ("Select & Edit")
  var inspectEnabled = false;
  var overlayEl = null;
  var labelEl = null;

  function ensureOverlay() {
    if (!overlayEl && document.body) {
      overlayEl = document.createElement('div');
      overlayEl.setAttribute('data-nexto-inspector', 'true');
      overlayEl.style.cssText = 'position:fixed;pointer-events:none;border:2px solid #3b82f6;background:rgba(59,130,246,0.14);border-radius:4px;z-index:2147483646;display:none;transition:all 60ms ease-out;';
      labelEl = document.createElement('div');
      labelEl.setAttribute('data-nexto-inspector', 'true');
      labelEl.style.cssText = 'position:fixed;pointer-events:none;background:#1d4ed8;color:#fff;font:600 11px/1.2 ui-monospace,monospace;padding:3px 7px;border-radius:4px;z-index:2147483647;display:none;white-space:nowrap;box-shadow:0 4px 12px rgba(0,0,0,0.35);';
      document.body.appendChild(overlayEl);
      document.body.appendChild(labelEl);
    }
  }

  function hideOverlay() {
    if (overlayEl) overlayEl.style.display = 'none';
    if (labelEl) labelEl.style.display = 'none';
  }

  function buildSelectorHint(el) {
    if (!el || !el.tagName) return 'element';
    var tag = el.tagName.toLowerCase();
    if (el.id) return tag + '#' + el.id;
    var cls = typeof el.className === 'string'
      ? el.className.trim().split(/\\s+/).filter(Boolean).slice(0, 3).join('.')
      : '';
    return cls ? tag + '.' + cls : tag;
  }

  document.addEventListener('mousemove', function (e) {
    if (!inspectEnabled) return;
    var target = e.target;
    if (!target || !(target instanceof Element) || target.getAttribute('data-nexto-inspector')) {
      return;
    }
    ensureOverlay();
    if (!overlayEl || !labelEl) return;
    var rect = target.getBoundingClientRect();
    overlayEl.style.display = 'block';
    overlayEl.style.left = rect.left + 'px';
    overlayEl.style.top = rect.top + 'px';
    overlayEl.style.width = rect.width + 'px';
    overlayEl.style.height = rect.height + 'px';

    labelEl.textContent = '<' + target.tagName.toLowerCase() + '> ' + (target.textContent || '').trim().slice(0, 28);
    labelEl.style.display = 'block';
    labelEl.style.left = Math.max(4, rect.left) + 'px';
    labelEl.style.top = Math.max(4, rect.top - 24) + 'px';
  }, true);

  document.addEventListener('click', function (e) {
    if (!inspectEnabled) return;
    var target = e.target;
    if (!target || !(target instanceof Element) || target.getAttribute('data-nexto-inspector')) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();

    inspectEnabled = false;
    document.documentElement.style.cursor = '';
    hideOverlay();

    window.parent.postMessage({
      type: 'NEXTO_ELEMENT_SELECTED',
      element: {
        tagName: target.tagName.toLowerCase(),
        id: target.id || undefined,
        className: typeof target.className === 'string' ? target.className.slice(0, 200) : undefined,
        textContent: (target.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 140),
        selectorHint: buildSelectorHint(target).slice(0, 140),
        outerHTMLSnippet: (target.outerHTML || '').slice(0, 320)
      }
    }, '*');
  }, true);

  window.addEventListener('message', function (event) {
    var data = event.data;
    if (data && data.type === 'NEXTO_INSPECT_MODE') {
      inspectEnabled = Boolean(data.enabled);
      document.documentElement.style.cursor = inspectEnabled ? 'crosshair' : '';
      if (!inspectEnabled) hideOverlay();
    }
  });
})();
</script>
`;

const REACT_CORE_PACKAGES = new Set([
  'react',
  'react-dom',
  'react-dom/client',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
]);

export function parsePackageJson(files: Record<string, string>): Record<string, string> {
  const raw = files['package.json'];
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    return {
      ...(parsed.dependencies || {}),
    };
  } catch {
    return {};
  }
}

export function updatePackageJsonDependency(
  files: Record<string, string>,
  packageName: string,
  action: 'install' | 'uninstall',
  version = 'latest',
): Record<string, string> {
  const cleanPkg = packageName.trim();
  let pkgObj: Record<string, any> = {
    name: 'nexto-code-project',
    version: '1.0.0',
    private: true,
    dependencies: {
      react: '^19.0.0',
      'react-dom': '^19.0.0',
    },
  };

  if (files['package.json']) {
    try {
      pkgObj = JSON.parse(files['package.json']);
    } catch {
      // keep fallback object
    }
  }

  if (!pkgObj.dependencies || typeof pkgObj.dependencies !== 'object') {
    pkgObj.dependencies = {};
  }

  if (action === 'install') {
    pkgObj.dependencies[cleanPkg] = version;
  } else {
    delete pkgObj.dependencies[cleanPkg];
    if (pkgObj.devDependencies && typeof pkgObj.devDependencies === 'object') {
      delete pkgObj.devDependencies[cleanPkg];
    }
  }

  return {
    ...files,
    'package.json': `${JSON.stringify(pkgObj, null, 2)}\n`,
  };
}

function getBasePackageName(specifier: string): string {
  if (specifier.startsWith('@')) {
    const parts = specifier.split('/');
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : specifier;
  }
  return specifier.split('/')[0];
}

function extractBareImportsFromFiles(files: Record<string, string>): string[] {
  const specs = new Set<string>();
  const importRe = /(?:import\s+(?:[\s\S]*?\s+from\s+)?|import\s*\(\s*|require\s*\(\s*)["']([^"']+)["']/g;

  for (const [path, content] of Object.entries(files)) {
    if (!/\.(tsx?|jsx?)$/i.test(path)) continue;
    let match: RegExpExecArray | null;
    importRe.lastIndex = 0;
    while ((match = importRe.exec(content)) !== null) {
      const spec = match[1].trim();
      if (
        !spec ||
        spec.startsWith('.') ||
        spec.startsWith('/') ||
        spec.startsWith('@/') ||
        spec.startsWith('~/') ||
        spec.startsWith('src/') ||
        spec.startsWith('http://') ||
        spec.startsWith('https://') ||
        REACT_CORE_PACKAGES.has(spec)
      ) {
        continue;
      }
      specs.add(spec);
    }
  }

  const pkgDeps = parsePackageJson(files);
  for (const dep of Object.keys(pkgDeps)) {
    if (!REACT_CORE_PACKAGES.has(dep)) {
      specs.add(dep);
    }
  }

  return Array.from(specs);
}

function buildEsmShUrl(specifier: string, pkgVersions: Record<string, string>): string {
  const baseName = getBasePackageName(specifier);
  const subPath = specifier.slice(baseName.length);
  const rawVer = pkgVersions[baseName];
  const cleanVer = rawVer && rawVer !== 'latest' ? rawVer.replace(/^[\^~>=<]+/, '').trim() : '';
  const versionPart = cleanVer && /^[0-9a-zA-Z._-]+$/.test(cleanVer) ? `@${cleanVer}` : '';
  return `https://esm.sh/${baseName}${versionPart}${subPath}?external=react,react-dom`;
}

function resolveRelativePath(fromFile: string, rel: string): string {
  const cleanRel = rel.split('?')[0].split('#')[0];
  if (cleanRel.startsWith('@/')) {
    return cleanRel.slice(2);
  }
  if (cleanRel.startsWith('~/')) {
    return cleanRel.slice(2);
  }
  if (!cleanRel.startsWith('.')) {
    return cleanRel.replace(/^\/+/, '');
  }
  const baseParts = fromFile.split('/');
  baseParts.pop();
  for (const seg of cleanRel.split('/')) {
    if (seg === '.' || seg === '') continue;
    if (seg === '..') baseParts.pop();
    else baseParts.push(seg);
  }
  return baseParts.join('/');
}

function findMatchingModulePath(
  files: Record<string, string>,
  fromFile: string,
  specifier: string,
): string | null {
  const bases: string[] = [];
  if (specifier.startsWith('@/')) {
    const stripped = specifier.slice(2).split('?')[0].split('#')[0];
    bases.push(`src/${stripped}`, stripped);
  } else {
    bases.push(resolveRelativePath(fromFile, specifier));
  }

  for (const base of bases) {
    const candidates = [
      base,
      `${base}.tsx`,
      `${base}.ts`,
      `${base}.jsx`,
      `${base}.js`,
      `${base}.css`,
      `${base}.json`,
      `${base}.svg`,
      `${base}/index.tsx`,
      `${base}/index.ts`,
      `${base}/index.jsx`,
      `${base}/index.js`,
    ];
    for (const c of candidates) {
      if (files[c] !== undefined) return c;
    }
  }
  return null;
}

export function analyzeWorkspaceDiagnostics(files: Record<string, string>): WorkspaceDiagnostic[] {
  const diagnostics: WorkspaceDiagnostic[] = [];
  const paths = Object.keys(files).sort();

  const hasEntry =
    paths.some((p) =>
      ['src/App.tsx', 'src/App.jsx', 'App.tsx', 'App.jsx', 'src/main.tsx', 'index.html'].includes(p),
    ) || paths.some((p) => p.toLowerCase().endsWith('.html'));

  if (!hasEntry && paths.length > 0) {
    diagnostics.push({
      file: paths[0],
      line: 1,
      severity: 'warning',
      message: 'No preview entry file found (add src/App.tsx, App.tsx, or index.html).',
    });
  }

  for (const filePath of paths) {
    const content = files[filePath];
    if (filePath.endsWith('.json')) {
      try {
        JSON.parse(content);
      } catch (err) {
        diagnostics.push({
          file: filePath,
          line: 1,
          severity: 'error',
          message: `Invalid JSON: ${err instanceof Error ? err.message : 'Syntax error'}`,
        });
      }
      continue;
    }

    if (!/\.(tsx?|jsx?)$/i.test(filePath)) continue;

    const lines = content.split('\n');
    const importLineRe = /^\s*import\s+(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/;

    for (let idx = 0; idx < lines.length; idx++) {
      const m = lines[idx].match(importLineRe);
      if (m) {
        const spec = m[1].trim();
        if (spec.startsWith('.') || spec.startsWith('@/') || spec.startsWith('~/')) {
          const resolved = findMatchingModulePath(files, filePath, spec);
          if (!resolved) {
            diagnostics.push({
              file: filePath,
              line: idx + 1,
              severity: 'error',
              message: `Cannot resolve local module "${spec}"`,
            });
          }
        }
      }
    }

    // Balanced delimiters check ignoring strings and comments
    let brace = 0;
    let paren = 0;
    let bracket = 0;
    let inSingle = false;
    let inDouble = false;
    let inTemplate = false;
    let inLineComment = false;
    let inBlockComment = false;
    let lineNum = 1;
    let lastOpenBraceLine = 1;

    for (let i = 0; i < content.length; i++) {
      const ch = content[i];
      const next = content[i + 1];
      const prev = content[i - 1];

      if (ch === '\n') {
        lineNum++;
        inLineComment = false;
        continue;
      }
      if (inLineComment) continue;
      if (inBlockComment) {
        if (ch === '*' && next === '/') {
          inBlockComment = false;
          i++;
        }
        continue;
      }
      if (!inSingle && !inDouble && !inTemplate) {
        if (ch === '/' && next === '/') {
          inLineComment = true;
          i++;
          continue;
        }
        if (ch === '/' && next === '*') {
          inBlockComment = true;
          i++;
          continue;
        }
      }
      if (ch === "'" && !inDouble && !inTemplate && prev !== '\\') {
        inSingle = !inSingle;
        continue;
      }
      if (ch === '"' && !inSingle && !inTemplate && prev !== '\\') {
        inDouble = !inDouble;
        continue;
      }
      if (ch === '`' && !inSingle && !inDouble && prev !== '\\') {
        inTemplate = !inTemplate;
        continue;
      }
      if (inSingle || inDouble || inTemplate) continue;

      if (ch === '{') {
        brace++;
        lastOpenBraceLine = lineNum;
      } else if (ch === '}') {
        brace--;
        if (brace < 0) {
          diagnostics.push({
            file: filePath,
            line: lineNum,
            severity: 'error',
            message: 'Unexpected closing brace "}"',
          });
          brace = 0;
        }
      } else if (ch === '(') paren++;
      else if (ch === ')') paren--;
      else if (ch === '[') bracket++;
      else if (ch === ']') bracket--;
    }

    if (brace > 0) {
      diagnostics.push({
        file: filePath,
        line: lastOpenBraceLine,
        severity: 'error',
        message: `Unclosed "{" brace (${brace} unclosed)`,
      });
    }
    if (paren !== 0) {
      diagnostics.push({
        file: filePath,
        line: lines.length,
        severity: 'error',
        message: paren > 0 ? `Unclosed "(" parenthesis` : `Unexpected closing ")" parenthesis`,
      });
    }
    if (bracket !== 0) {
      diagnostics.push({
        file: filePath,
        line: lines.length,
        severity: 'error',
        message: bracket > 0 ? `Unclosed "[" bracket` : `Unexpected closing "]" bracket`,
      });
    }
  }

  return diagnostics;
}

function escapeScriptTag(code: string): string {
  return code.replace(/<\/script/gi, '<\\/script');
}

function escapeStyleTag(css: string): string {
  return css.replace(/<\/style/gi, '<\\/style');
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildPreviewSrcDoc(files: Record<string, string>): string {
  const paths = Object.keys(files);

  const reactEntryCandidates = [
    'src/App.tsx',
    'src/App.jsx',
    'App.tsx',
    'App.jsx',
    'src/main.tsx',
    'src/main.jsx',
    'src/index.tsx',
    'src/index.jsx',
  ];
  const hasReactFiles = paths.some((p) => /\.(tsx|jsx)$/i.test(p));
  const reactEntry = reactEntryCandidates.find((p) => files[p] !== undefined);

  if (hasReactFiles && reactEntry) {
    const cssText = paths
      .filter((p) => p.endsWith('.css'))
      .map((p) => files[p])
      .join('\n');

    const moduleFiles: Record<string, string> = {};
    for (const p of paths) {
      if (/\.(tsx?|jsx?|json|css|svg)$/i.test(p)) {
        moduleFiles[p] = files[p];
      }
    }

    const pkgVersions = parsePackageJson(files);
    const bareSpecs = extractBareImportsFromFiles(files);
    const packageUrlMap: Record<string, string> = {};
    for (const spec of bareSpecs) {
      packageUrlMap[spec] = buildEsmShUrl(spec, pkgVersions);
    }

    const serializedFiles = JSON.stringify(moduleFiles).replace(/<\/script/gi, '<\\/script');
    const serializedEntry = JSON.stringify(reactEntry);
    const serializedPkgUrls = JSON.stringify(packageUrlMap).replace(/<\/script/gi, '<\\/script');

    return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Nexto Code Preview</title>
    <script src="https://cdn.tailwindcss.com"></script>
    <style>${escapeStyleTag(cssText)}</style>
    ${CONSOLE_BRIDGE_SCRIPT}
    <script type="importmap">
      {
        "imports": {
          "react": "https://esm.sh/react@19.0.0",
          "react/": "https://esm.sh/react@19.0.0/",
          "react-dom": "https://esm.sh/react-dom@19.0.0",
          "react-dom/": "https://esm.sh/react-dom@19.0.0/",
          "react-dom/client": "https://esm.sh/react-dom@19.0.0/client",
          "lucide-react": "https://esm.sh/lucide-react@0.575.0?external=react"
        }
      }
    </script>
    <script src="https://unpkg.com/@babel/standalone@7.26.9/babel.min.js"></script>
  </head>
  <body class="bg-white text-slate-900">
    <div id="root"></div>
    <script type="module">
      import React from 'react';
      import * as ReactDOM from 'react-dom/client';
      import * as LucideReact from 'lucide-react';

      const workspaceFiles = ${serializedFiles};
      const entryPath = ${serializedEntry};
      const packageUrlMap = ${serializedPkgUrls};

      // Safe process.env shim for client libraries
      window.process = window.process || { env: { NODE_ENV: 'development' } };

      function showPreviewError(err) {
        console.error(err);
        const root = document.getElementById('root');
        if (!root) return;
        root.innerHTML = '';
        const box = document.createElement('div');
        box.style.cssText = 'margin:24px;padding:16px;border-radius:12px;background:#fef2f2;border:1px solid #fecaca;color:#991b1b;font-family:ui-monospace,monospace;font-size:13px;white-space:pre-wrap;';
        box.textContent = 'Preview Error:\\n' + (err && err.stack ? err.stack : String(err));
        root.appendChild(box);
      }

      function resolveModule(fromFile, spec) {
        const clean = spec.split('?')[0].split('#')[0];
        const bases = [];
        if (clean.startsWith('@/')) {
          const stripped = clean.slice(2);
          bases.push('src/' + stripped, stripped);
        } else if (clean.startsWith('~/')) {
          bases.push(clean.slice(2));
        } else if (clean.startsWith('src/')) {
          bases.push(clean);
        } else if (clean.startsWith('.')) {
          const baseParts = fromFile.split('/');
          baseParts.pop();
          for (const seg of clean.split('/')) {
            if (seg === '.' || seg === '') continue;
            if (seg === '..') baseParts.pop();
            else baseParts.push(seg);
          }
          bases.push(baseParts.join('/'));
        } else {
          return null;
        }

        for (const base of bases) {
          const candidates = [
            base,
            base + '.tsx',
            base + '.ts',
            base + '.jsx',
            base + '.js',
            base + '.css',
            base + '.json',
            base + '.svg',
            base + '/index.tsx',
            base + '/index.ts',
            base + '/index.jsx',
            base + '/index.js',
          ];
          const found = candidates.find((c) => workspaceFiles[c] !== undefined);
          if (found) return found;
        }
        return null;
      }

      const moduleCache = {};
      const externalDeps = {
        react: Object.assign({ default: React }, React),
        'react/jsx-runtime': {
          jsx: React.createElement,
          jsxs: React.createElement,
          Fragment: React.Fragment,
        },
        'react-dom': ReactDOM,
        'react-dom/client': ReactDOM,
        'lucide-react': LucideReact,
      };

      function requireModule(fromFile, spec) {
        if (externalDeps[spec]) return externalDeps[spec];
        const target = resolveModule(fromFile, spec);
        if (!target) {
          throw new Error('Cannot resolve module "' + spec + '" from "' + fromFile + '"');
        }
        return loadWorkspaceModule(target);
      }

      function loadWorkspaceModule(filePath) {
        if (moduleCache[filePath]) return moduleCache[filePath].exports;
        const source = workspaceFiles[filePath];
        if (source === undefined) {
          throw new Error('File not found: ' + filePath);
        }
        if (filePath.endsWith('.css')) {
          const style = document.createElement('style');
          style.textContent = source;
          document.head.appendChild(style);
          moduleCache[filePath] = { exports: {} };
          return {};
        }
        if (filePath.endsWith('.json')) {
          const parsed = JSON.parse(source);
          moduleCache[filePath] = { exports: parsed };
          return parsed;
        }
        if (filePath.endsWith('.svg')) {
          const dataUri = 'data:image/svg+xml;utf8,' + encodeURIComponent(source);
          moduleCache[filePath] = { exports: { default: dataUri } };
          return moduleCache[filePath].exports;
        }

        const mod = { exports: {} };
        moduleCache[filePath] = mod;

        const transformed = window.Babel.transform(source, {
          filename: filePath,
          presets: [
            ['env', { modules: 'commonjs' }],
            ['react', { runtime: 'classic' }],
            'typescript',
          ],
        }).code;

        const fn = new Function('require', 'module', 'exports', 'React', transformed);
        fn((spec) => requireModule(filePath, spec), mod, mod.exports, React);
        return mod.exports;
      }

      // Virtual Full-Stack /api/* Sandbox Router
      const apiFiles = Object.keys(workspaceFiles).filter((p) => /^api\\/[^/]+\\.(ts|js)$/i.test(p));
      if (apiFiles.length > 0) {
        const memDb = {};
        const sandboxDb = {
          get(key) {
            try {
              const raw = window.localStorage.getItem('__nexto_db_' + key);
              return raw ? JSON.parse(raw) : (key in memDb ? memDb[key] : null);
            } catch {
              return key in memDb ? memDb[key] : null;
            }
          },
          set(key, val) {
            memDb[key] = val;
            try {
              window.localStorage.setItem('__nexto_db_' + key, JSON.stringify(val));
            } catch {
              // sandboxed opaque origin fallback uses memDb
            }
          },
        };

        const nativeFetch = window.fetch.bind(window);
        window.fetch = async function (input, init) {
          const urlStr = typeof input === 'string' ? input : (input && input.url ? input.url : '');
          if (urlStr.startsWith('/api/')) {
            const parsedUrl = new URL(urlStr, 'https://sandbox.local');
            const seg = parsedUrl.pathname.replace(/^\\/api\\//, '').split('/')[0];
            const routePath = ['api/' + seg + '.ts', 'api/' + seg + '.js'].find((p) => workspaceFiles[p] !== undefined);
            if (routePath) {
              try {
                const mod = loadWorkspaceModule(routePath);
                const method = String((init && init.method) || 'GET').toUpperCase();
                const handler = mod[method] || mod.default;
                if (typeof handler === 'function') {
                  let parsedBody = {};
                  if (init && typeof init.body === 'string') {
                    try { parsedBody = JSON.parse(init.body); } catch { parsedBody = { raw: init.body }; }
                  }
                  const query = {};
                  parsedUrl.searchParams.forEach((v, k) => { query[k] = v; });
                  const result = await handler({ method, path: parsedUrl.pathname, query, body: parsedBody, db: sandboxDb });
                  const status = Number(result && result.status) || 200;
                  const payload = result && 'body' in result ? result.body : result;
                  console.info('[API ' + status + '] ' + method + ' ' + parsedUrl.pathname);
                  return new Response(JSON.stringify(payload ?? {}), {
                    status,
                    headers: { 'Content-Type': 'application/json' },
                  });
                }
              } catch (apiErr) {
                console.error('Virtual API Error (' + routePath + '):', apiErr);
                return new Response(JSON.stringify({ error: String(apiErr) }), {
                  status: 500,
                  headers: { 'Content-Type': 'application/json' },
                });
              }
            }
          }
          return nativeFetch(input, init);
        };
      }

      async function bootPreview() {
        try {
          // Dynamically preload external npm packages via esm.sh
          const pkgEntries = Object.entries(packageUrlMap).filter(([spec]) => !externalDeps[spec]);
          if (pkgEntries.length > 0) {
            await Promise.all(
              pkgEntries.map(async ([spec, url]) => {
                try {
                  const mod = await import(url);
                  externalDeps[spec] = mod;
                } catch (pkgErr) {
                  console.warn('Could not load npm package "' + spec + '" from CDN:', pkgErr);
                }
              }),
            );
          }

          const exported = loadWorkspaceModule(entryPath);
          const AppComponent = exported.default || exported.App;
          if (typeof AppComponent === 'function') {
            const root = ReactDOM.createRoot(document.getElementById('root'));
            root.render(React.createElement(AppComponent));
          }
        } catch (err) {
          showPreviewError(err);
        }
      }

      bootPreview();
    </script>
  </body>
</html>`;
  }

  // Fallback / Static HTML + CSS + JS preview
  const htmlPath = paths.find((p) => p.toLowerCase() === 'index.html')
    || paths.find((p) => p.toLowerCase().endsWith('.html'));

  if (!htmlPath) {
    const firstFile = paths[0] ? escapeHtml(paths[0]) : '';
    return `<!DOCTYPE html>
<html>
  <head><meta charset="utf-8" />${CONSOLE_BRIDGE_SCRIPT}</head>
  <body style="font-family:system-ui,sans-serif;background:#0f172a;color:#e2e8f0;padding:32px;">
    <h2 style="margin-top:0;">Preview Ready</h2>
    <p style="color:#94a3b8;">Add an <code>index.html</code> or <code>src/App.tsx</code> file to render a live web preview.${firstFile ? ` Currently viewing <code>${firstFile}</code>.` : ''}</p>
  </body>
</html>`;
  }

  let html = files[htmlPath];

  html = html.replace(
    /<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*>/gi,
    (fullTag, href) => {
      if (/^https?:\/\//i.test(href)) return fullTag;
      const resolved = findMatchingModulePath(files, htmlPath, href);
      if (resolved && files[resolved] !== undefined) {
        return `<style>${escapeStyleTag(files[resolved])}</style>`;
      }
      return fullTag;
    },
  );

  html = html.replace(
    /<script\b([^>]*)src=["']([^"']+)["']([^>]*)><\/script>/gi,
    (fullTag, before, src, after) => {
      if (/^https?:\/\//i.test(src)) return fullTag;
      const resolved = findMatchingModulePath(files, htmlPath, src);
      if (resolved && files[resolved] !== undefined) {
        return `<script${before}${after}>${escapeScriptTag(files[resolved])}</script>`;
      }
      return fullTag;
    },
  );

  if (/<head[^>]*>/i.test(html)) {
    html = html.replace(/<head[^>]*>/i, (match) => `${match}\n${CONSOLE_BRIDGE_SCRIPT}`);
  } else {
    html = `${CONSOLE_BRIDGE_SCRIPT}\n${html}`;
  }

  return html;
}
