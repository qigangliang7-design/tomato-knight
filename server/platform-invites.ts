import {z} from 'zod';
import type {FastifyInstance} from 'fastify';
import type {Database} from './db.js';
import {platformAuth} from './platform-auth.js';
import {trialInvites} from './trial-invites.js';
export function registerPlatformInvites(app:FastifyInstance,db:Database) {
  const auth=platformAuth(db),service=trialInvites(db);
  app.get('/api/admin/invites',async req=>{
    const a=await auth.authenticate(req);
    const b=z.object({limit:z.coerce.number().int().min(1).max(100).default(50),offset:z.coerce.number().int().min(0).max(10000).default(0)}).parse(req.query);
    return service.list(a.id,a.session_id,b.limit,b.offset);
  });
  app.post('/api/admin/invites',{config:{rateLimit:{max:10,timeWindow:'1 minute'}}},async req=>{
    const a=await auth.authenticate(req);
    const b=z.object({note:z.string().trim().max(200).default('')}).parse(req.body);
    // Plain code appears only in this response; lists and audit omit it.
    return service.issue(a.id,b.note,a.session_id);
  });
  app.post('/api/admin/invites/:id/revoke',async req=>{
    const a=await auth.authenticate(req),id=z.string().uuid().parse((req.params as any).id);
    await service.revoke(a.id,id,a.session_id);return {ok:true};
  });
}
