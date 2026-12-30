import type { Server as IOServer } from 'socket.io';
import type { DB } from '../db';
import type { SpecAgent } from '../services/aiSpec';
import { createAccess, Mailer } from './access';
import { createClientRouter } from './client';
import { createContent } from './content';
import { createDeveloperRouter, DeveloperDeps } from './developer';
import { createFiles } from './files';
import { createRuns } from './runs';
import { Audit, createStore } from './store';

export type { Mailer } from './access';
export { recoverSpecRuns } from './runs';

/** מגבלות קצב, לשינוי בבדיקות */
export interface SpecRateLimits { ai?: number; clientAuth?: number; clientWrite?: number; clientUpload?: number }
interface CoreConfig {
  db: DB; io: () => IOServer | undefined; audit: Audit; uploadDir: string; jwtSecret: string; production: boolean; clientBaseUrl: string | null;
  agent: () => SpecAgent | null | undefined; mailer: () => Mailer | null | undefined; limits: SpecRateLimits;
}

/** סוכן האפיון: מרעיון לאפיון מאושר, עם הלקוח. הנתיבים של הצוות והנתיבים של הלקוח הם שני נתבים נפרדים. */
export function createSpecAgent(cfg: CoreConfig) {
  const store = createStore(cfg.db, cfg.io, cfg.audit);
  const content = createContent(store);
  const files = createFiles(cfg.db, cfg.uploadDir);
  const runs = createRuns(store, content, files, cfg.agent);
  const access = createAccess(cfg.db, { jwtSecret: cfg.jwtSecret, baseUrl: cfg.clientBaseUrl, mailer: cfg.mailer });
  return {
    clientRouter: createClientRouter({
      store, files, runs, access, production: cfg.production, limits: { auth: cfg.limits.clientAuth, write: cfg.limits.clientWrite, upload: cfg.limits.clientUpload },
    }),
    developerRouter: (deps: Pick<DeveloperDeps, 'me' | 'visibleProject' | 'aiLimiter' | 'uploadLimiter' | 'rawFile'>) =>
      createDeveloperRouter({ store, content, files, runs, access, agent: cfg.agent, mailEnabled: () => !!cfg.mailer(), ...deps }),
    idle: runs.idle,
  };
}
