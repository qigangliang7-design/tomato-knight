import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, extname } from "node:path";
import { database } from "../server/db.js";
import { buildFamilyApp } from "../server/family-app.js";
import { createHash, randomUUID } from "node:crypto";
import { createInitialPlatformAdmin } from "../server/platform-auth.js";
if(process.env.DATABASE_URL || process.env.NODE_ENV==='production')throw new Error('仅限本地测试');
const dir=await mkdtemp(join(tmpdir(),'family-browser-'));
process.env.DATA_DIR=dir;
const db=await database(undefined,{multiFamily:true});
if(process.env.ADMIN_BROWSER_TEST==='1')await createInitialPlatformAdmin(db,'browser-admin','browser-admin-password');
const registrationTest=process.env.TRIAL_BROWSER_TEST==='1';
if(registrationTest) {
  const admin=randomUUID();
  await db.query("INSERT INTO platform_admins(id,username,password_hash) VALUES($1,'fixture-admin','unused-test-hash')",[admin]);
  await db.query('INSERT INTO trial_invites(id,code_hash,created_by) VALUES($1,$2,$3)',[randomUUID(),createHash('sha256').update('BROWSER-ONLY-INVITE').digest('hex'),admin]);
}
const app=await buildFamilyApp(db,{setupToken:'browser-test-only',origin:'http://127.0.0.1:3123',trialRegistration:registrationTest});
const root=resolve('.data/family-web-build');
app.get('/*',async(req,reply)=>{
  if(req.url.startsWith('/api') || req.method!=='GET')return reply.code(404).send({error:'不存在'});
  const path=req.url.split('?')[0], file=resolve(root,path==='/' || path==='/admin'?'index.html':'.'+path);
  if(!file.startsWith(root+'/'))return reply.code(404).send();
  try {return reply.type(({'.html':'text/html','.js':'text/javascript','.css':'text/css','.png':'image/png'} as Record<string,string>)[extname(file)] || 'application/octet-stream').send(await readFile(file));}
  catch {return reply.code(404).send();}
});
await app.listen({host:'127.0.0.1',port:3123});
for(const signal of ['SIGTERM','SIGINT'])process.once(signal,async()=>{await app.close();await db.close();await rm(dir,{recursive:true,force:true});process.exit(0);});
