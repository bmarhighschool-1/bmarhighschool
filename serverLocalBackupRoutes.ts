import fs from 'node:fs';
import path from 'node:path';
import type { Express, Request, Response } from 'express';
import { handleLocalBackupCf } from './functions/_lib/localBackupCf.js';

interface NodeLocalBackupRouteDeps {
  app: Express;
  runtimeDir: string;
  readPortalSnapshot: () => Record<string, any>;
  writePortalSnapshot: (next: Record<string, any>) => void;
  verifyPortalToken: (req: Request) => {
    uid: string;
    userId: string;
    role: string;
    recordId: string;
  } | null;
  verifyStaffOrAdmin: (req: Request) => Promise<{
    uid: string;
    email: string;
    role: string;
    isPrimarySuperAdmin: boolean;
  } | null>;
  readPortalCredentials: () => Record<string, any>;
  verifyPortalPassword: (password: string, salt: string, storedHash: string) => Promise<boolean>;
  buildNodeRuntimeEnv: () => Record<string, unknown>;
}

function createFileKvShim(kvFilePath: string) {
  const readStore = (): Record<string, string> => {
    try {
      if (!fs.existsSync(kvFilePath)) return {};
      const parsed = JSON.parse(fs.readFileSync(kvFilePath, 'utf8'));
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  };
  const writeStore = (obj: Record<string, string>) => {
    fs.mkdirSync(path.dirname(kvFilePath), { recursive: true });
    fs.writeFileSync(kvFilePath, JSON.stringify(obj), { mode: 0o600 });
  };

  return {
    async get(key: string): Promise<string | null> {
      const store = readStore();
      return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null;
    },
    async put(key: string, value: string): Promise<void> {
      const store = readStore();
      store[key] = value;
      writeStore(store);
    },
    async delete(key: string): Promise<void> {
      const store = readStore();
      delete store[key];
      writeStore(store);
    },
  };
}

export function registerLocalBackupRoutes(deps: NodeLocalBackupRouteDeps): void {
  const {
    app,
    runtimeDir,
    readPortalSnapshot,
    writePortalSnapshot,
    verifyPortalToken,
    verifyStaffOrAdmin,
    readPortalCredentials,
    verifyPortalPassword,
    buildNodeRuntimeEnv,
  } = deps;

  const kvShim = createFileKvShim(path.resolve(runtimeDir, 'local-backup-meta.json'));

  const dispatchToSharedHandler = async (req: Request, res: Response) => {
    const proto = req.protocol || 'http';
    const host = req.get('host') || '127.0.0.1:3000';
    const fullUrl = `${proto}://${host}${req.originalUrl}`;
    const route = req.path.replace(/^\/api/, '') || '/';
    const method = req.method.toUpperCase();

    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === 'string') headers.set(k, v);
      else if (Array.isArray(v)) headers.set(k, v.join(', '));
    }

    const bodyText =
      method !== 'GET' && method !== 'HEAD' && req.body && Object.keys(req.body).length > 0
        ? JSON.stringify(req.body)
        : undefined;

    const webRequest = new globalThis.Request(fullUrl, {
      method,
      headers,
      body: bodyText,
    });

    const runtimeEnv = {
      ...buildNodeRuntimeEnv(),
      SCHOOL_KV: kvShim,
    };

    const cfResp = await handleLocalBackupCf({
      request: webRequest,
      env: runtimeEnv,
      route,
      method,
      snap: readPortalSnapshot(),
      writeSnap: (next: Record<string, any>) => {
        writePortalSnapshot(next);
      },
      verifyPortalToken: async () => verifyPortalToken(req),
      verifyAdminOrSuper: async () => {
        const staff = await verifyStaffOrAdmin(req);
        if (!staff) return null;
        if (staff.isPrimarySuperAdmin || staff.role === 'super_admin' || staff.role === 'school_admin') {
          return staff;
        }
        return null;
      },
      readPortalCredentials: async () => readPortalCredentials(),
      verifyPortalPassword: (pwd: string, salt: string, hash: string) =>
        verifyPortalPassword(pwd, salt, hash),
    });

    if (!cfResp) {
      res.status(404).json({ error: `Route not found: ${method} ${req.originalUrl}` });
      return;
    }

    res.status(cfResp.status);
    cfResp.headers.forEach((value: string, key: string) => {
      if (key.toLowerCase() !== 'content-length') {
        res.setHeader(key, value);
      }
    });
    const arrayBuf = await cfResp.arrayBuffer();
    res.send(Buffer.from(arrayBuf));
  };

  app.all('/api/admin/local-backup/*', (req: Request, res: Response) => {
    void dispatchToSharedHandler(req, res).catch((err) => {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Local backup API error',
      });
    });
  });
}
