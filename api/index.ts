import type { IncomingMessage, ServerResponse } from 'http';
import app from '../server.js';
import { ensureRemoteDbSynced, flushPendingDbSaves, isTransientDbError } from '../server/db.js';

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    if (req.url) {
      const parsed = new URL(req.url, 'http://localhost');
      const rewrittenPath = parsed.searchParams.get('__path');
      if (rewrittenPath !== null) {
        parsed.searchParams.delete('__path');
        const qs = parsed.searchParams.toString();
        const cleanPath = rewrittenPath.replace(/^\/+/, '');
        req.url = cleanPath ? `/api/${cleanPath}${qs ? `?${qs}` : ''}` : `/api${qs ? `?${qs}` : ''}`;
      } else if (!parsed.pathname.startsWith('/api')) {
        const qs = parsed.searchParams.toString();
        const cleanPath = parsed.pathname.replace(/^\/+/, '');
        req.url = cleanPath ? `/api/${cleanPath}${qs ? `?${qs}` : ''}` : `/api${qs ? `?${qs}` : ''}`;
      }
    }

    const reqPath = (req.url || '').split('?')[0];
    const isReadMethod = req.method === 'GET' || req.method === 'HEAD';
    if (reqPath !== '/api/health') {
      await ensureRemoteDbSynced(false, isReadMethod);
    }

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };

      res.once('finish', done);
      res.once('close', done);

      const expressApp = app as unknown as (
        rq: IncomingMessage,
        rs: ServerResponse,
        next: (err?: unknown) => void
      ) => void;

      expressApp(req, res, (err?: unknown) => {
        if (err) {
          if (!settled) {
            settled = true;
            reject(err);
          }
          return;
        }
        done();
      });
    });

    await flushPendingDbSaves().catch(() => {});
  } catch (err) {
    console.error('[G-PLUS] Serverless invocation error:', err);
    if (!res.headersSent && !res.writableEnded) {
      res.statusCode = isTransientDbError(err) ? 503 : 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(
        JSON.stringify({
          error:
            err instanceof Error
              ? `ไม่สามารถเชื่อมต่อฐานข้อมูลหรือระบบหลังบ้านได้ (${err.message})`
              : 'ไม่สามารถเชื่อมต่อระบบหลังบ้านได้',
        })
      );
    }
  }
}
