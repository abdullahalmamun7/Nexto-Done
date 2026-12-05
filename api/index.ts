import type { Express } from 'express';
import { createApp } from '../server/app.js';

let cachedApp: Express | null = null;

function getApp(): Express {
  if (!cachedApp) {
    cachedApp = createApp();
  }
  return cachedApp;
}

export default function handler(req: any, res: any) {
  try {
    const queryPath = req.query?.path;
    const forwardedUri = req.headers?.['x-forwarded-uri'];
    const matchedPath = req.headers?.['x-matched-path'];

    if (queryPath) {
      const subpath = Array.isArray(queryPath) ? queryPath.join('/') : String(queryPath);
      const cleanSubpath = subpath.replace(/^\/+/, '');
      try {
        const urlObj = new URL(req.url || '/api', 'http://localhost');
        urlObj.searchParams.delete('path');
        const remainingQuery = urlObj.search;
        req.url = `/api/${cleanSubpath}${remainingQuery}`;
      } catch {
        req.url = `/api/${cleanSubpath}`;
      }
    } else if (typeof forwardedUri === 'string' && forwardedUri.startsWith('/api')) {
      req.url = forwardedUri;
    } else if (
      typeof matchedPath === 'string' &&
      matchedPath.startsWith('/api/') &&
      matchedPath !== '/api/index'
    ) {
      req.url = matchedPath;
    } else if (!req.url || req.url === '/' || req.url === '/api' || req.url === '/api/') {
      req.url = '/api/health';
    }

    const app = getApp();
    return app(req, res);
  } catch (err) {
    console.error('Serverless API initialization/dispatch error:', err);
    if (!res.headersSent) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Internal server error',
      });
    }
  }
}
