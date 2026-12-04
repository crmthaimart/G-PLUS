import type { IncomingMessage, ServerResponse } from 'http';
import app from '../server.ts';
import { loadDb } from '../server/db.ts';

export default function handler(req: IncomingMessage, res: ServerResponse) {
  loadDb();
  return app(
    req as unknown as Parameters<typeof app>[0],
    res as unknown as Parameters<typeof app>[1]
  );
}
