import { createApp } from '../server/app.ts';

const app = createApp();

export default function handler(req: any, res: any) {
  // 1. Detect and restore the original intended request path
  const matchedPath = req.headers['x-matched-path'] || req.headers['x-forwarded-uri'];
  const queryPath = req.query?.path;

  if (typeof matchedPath === 'string' && matchedPath.startsWith('/api')) {
    req.url = matchedPath;
  } else if (queryPath) {
    const subpath = Array.isArray(queryPath) ? queryPath.join('/') : String(queryPath);
    const cleanSubpath = subpath.replace(/^\/+/, '');
    try {
      const urlObj = new URL(req.url, 'http://localhost');
      urlObj.searchParams.delete('path');
      const remainingQuery = urlObj.search;
      req.url = `/api/${cleanSubpath}${remainingQuery}`;
    } catch {
      req.url = `/api/${cleanSubpath}`;
    }
  } else if (!req.url || req.url === '/' || req.url === '/api' || req.url === '/api/') {
    req.url = '/api/health';
  }

  return app(req, res);
}
