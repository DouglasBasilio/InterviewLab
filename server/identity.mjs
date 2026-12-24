import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Identifies this server process to local tooling (e.g. the Windows stop script) without exposing any path. */
export const APP_ROOT_ID = crypto.createHash('sha256').update(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..').toLowerCase()).digest('hex').slice(0, 16);
export const APP_INSTANCE = { pid: process.pid, root: APP_ROOT_ID };
