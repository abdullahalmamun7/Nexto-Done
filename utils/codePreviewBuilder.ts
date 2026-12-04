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
})();
</script>
`;

function resolveRelativePath(fromFile: string, rel: string): string {
  const cleanRel = rel.split('?')[0].split('#')[0];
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
  const base = resolveRelativePath(fromFile, specifier);
  const candidates = [
    base,
    `${base}.tsx`,
    `${base}.ts`,
    `${base}.jsx`,
    `${base}.js`,
    `${base}.css`,
    `${base}/index.tsx`,
    `${base}/index.ts`,
    `${base}/index.jsx`,
    `${base}/index.js`,
  ];
  for (const c of candidates) {
    if (files[c] !== undefined) return c;
  }
  return null;
}

function escapeScriptTag(code: string): string {
  return code.replace(/<\/script/gi, '<\\/script');
}

export function buildPreviewSrcDoc(files: Record<string, string>): string {
  const paths = Object.keys(files);

  // Detect React/TSX/JSX project entry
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
      if (/\.(tsx?|jsx?|json|css)$/i.test(p)) {
        moduleFiles[p] = files[p];
      }
    }

    const serializedFiles = JSON.stringify(moduleFiles).replace(/<\/script/gi, '<\\/script');
    const serializedEntry = JSON.stringify(reactEntry);

    return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Nexto Code Preview</title>
    <script src="https://cdn.tailwindcss.com"></script>
    <style>${cssText}</style>
    ${CONSOLE_BRIDGE_SCRIPT}
    <script type="importmap">
      {
        "imports": {
          "react": "https://esm.sh/react@19.0.0",
          "react/": "https://esm.sh/react@19.0.0/",
          "react-dom": "https://esm.sh/react-dom@19.0.0",
          "react-dom/": "https://esm.sh/react-dom@19.0.0/",
          "react-dom/client": "https://esm.sh/react-dom@19.0.0/client",
          "lucide-react": "https://esm.sh/lucide-react@0.575.0?external=react",
          "recharts": "https://esm.sh/recharts@2.15.0?external=react,react-dom",
          "framer-motion": "https://esm.sh/framer-motion@12.0.0?external=react,react-dom",
          "motion/react": "https://esm.sh/motion@12.34.3/react?external=react,react-dom"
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
        if (!spec.startsWith('.')) return null;
        const clean = spec.split('?')[0].split('#')[0];
        const baseParts = fromFile.split('/');
        baseParts.pop();
        for (const seg of clean.split('/')) {
          if (seg === '.' || seg === '') continue;
          if (seg === '..') baseParts.pop();
          else baseParts.push(seg);
        }
        const base = baseParts.join('/');
        const candidates = [
          base,
          base + '.tsx',
          base + '.ts',
          base + '.jsx',
          base + '.js',
          base + '.css',
          base + '.json',
          base + '/index.tsx',
          base + '/index.ts',
          base + '/index.jsx',
          base + '/index.js',
        ];
        return candidates.find((c) => workspaceFiles[c] !== undefined) || null;
      }

      const moduleCache = {};
      const externalDeps = {
        react: Object.assign({ default: React }, React),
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

      try {
        const exported = loadWorkspaceModule(entryPath);
        const AppComponent = exported.default || exported.App;
        if (typeof AppComponent === 'function') {
          const root = ReactDOM.createRoot(document.getElementById('root'));
          root.render(React.createElement(AppComponent));
        }
      } catch (err) {
        showPreviewError(err);
      }
    </script>
  </body>
</html>`;
  }

  // Fallback / Static HTML + CSS + JS preview
  const htmlPath = paths.find((p) => p.toLowerCase() === 'index.html')
    || paths.find((p) => p.toLowerCase().endsWith('.html'));

  if (!htmlPath) {
    const firstFile = paths[0] || '';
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

  // Inline local <link rel="stylesheet" href="...">
  html = html.replace(
    /<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*>/gi,
    (fullTag, href) => {
      if (/^https?:\/\//i.test(href)) return fullTag;
      const resolved = findMatchingModulePath(files, htmlPath, href);
      if (resolved && files[resolved] !== undefined) {
        return `<style>${files[resolved]}</style>`;
      }
      return fullTag;
    },
  );

  // Inline local <script src="..."></script>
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
