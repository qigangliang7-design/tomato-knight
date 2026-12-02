import {z} from 'zod';
import type {FastifyInstance} from 'fastify';
import type {Database} from './db.js';
import {platformAuth} from './platform-auth.js';

export function registerPlatformAudit(app:FastifyInstance,db:Database) {
  const auth=platformAuth(db);
  app.get('/api/admin/audit',async req=>{
    await auth.authenticate(req);
    const {limit,offset}=z.object({
      limit:z.coerce.number().int().min(1).max(100).default(50),
      offset:z.coerce.number().int().min(0).max(10000).default(0),
    }).parse(req.query);
    // Never expose raw details/notes, arbitrary future actions or session IDs.
    // Page and count share one snapshot, including empty/out-of-range pages.
    const row=(await db.query(`WITH audit_page AS (
      SELECT id,admin_id,
        CASE WHEN action IN ('初始化平台管理员','平台管理员登录','平台管理员退出',
          '创建试用邀请','撤销试用邀请','使用试用邀请','后台创建家庭','删除家庭','暂停家庭','恢复家庭',
          '生成密码重置凭据','完成密码重置')
          THEN action ELSE '其他操作' END AS action,
        CASE
          WHEN action IN ('后台创建家庭','删除家庭','暂停家庭','恢复家庭','生成密码重置凭据','完成密码重置') AND entity_id ~ '^[1-9][0-9]{0,9}$' THEN entity_id
          WHEN action IN ('创建试用邀请','撤销试用邀请','使用试用邀请')
            AND entity_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN entity_id
          ELSE NULL END AS entity_id,
        created_at
      FROM platform_audit ORDER BY created_at DESC,id DESC LIMIT $1 OFFSET $2
    ) SELECT (SELECT count(*)::int FROM platform_audit) AS total,
      COALESCE((SELECT json_agg(audit_page ORDER BY created_at DESC,id DESC) FROM audit_page),'[]'::json) AS items`,[limit,offset])).rows[0];
    return {items:row.items,total:row.total,nextOffset:offset+row.items.length<row.total?offset+row.items.length:null};
  });
}
