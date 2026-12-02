import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import Fastify from "fastify";
import cookie from "@fastify/cookie";
import { PGlite } from "@electric-sql/pglite";
import { z } from "zod";
import type { Database } from "../server/db.js";
import { familyAuth } from "../server/family-auth.js";
import { registerFamilyExports } from "../server/family-export.js";

test("CSV及完整导出只含本家庭数据，儿童和暂停家庭不可导出", async () => {
  const p = new PGlite();
  const db: Database = { query: (s,v) => p.query(s,v), transaction: fn => p.transaction(fn), close: () => p.close() };
  const app = Fastify();
  try {
    await p.exec(await readFile(new URL("../server/schema.sql",import.meta.url),"utf8"));
    for(const name of ["001_pairing_no_expiry","002_parents_bonus","003_savings","004_multi_family"])
      await p.exec(await readFile(new URL(`../server/migrations/${name}.sql`,import.meta.url),"utf8"));
    await p.exec("INSERT INTO families(nickname) VALUES('朋友家庭'); INSERT INTO savings_wallet(family_id) VALUES(2)");
    await app.register(cookie);
    app.setErrorHandler((e: any,_req,reply) => reply.code(e instanceof z.ZodError ? 400 : e.statusCode || 500).send({error:e.message}));
    registerFamilyExports(app,db);
    const auth=familyAuth(db), parents: string[]=[], children: string[]=[];
    for(const family of [1,2]) {
      const parent=(await p.query<{id:number}>("INSERT INTO parents(family_id,family_role,username,password_hash) VALUES($1,'owner',$2,'SECRET-PASSWORD-HASH') RETURNING id",[family,`parent${family}`])).rows[0].id;
      parents.push('growth_session='+await db.transaction(q=>auth.createSession(q,family,'parent','家长',parent)));
      children.push('growth_session='+await db.transaction(q=>auth.createSession(q,family,'child','iPad',null)));
      const task=randomUUID(), reward=randomUUID(), focus=randomUUID(), term=randomUUID();
      const label=family===1 ? '=家庭一,"测试"\n下一行' : '家庭二私有记录';
      await p.query("INSERT INTO tasks(id,family_id,title,category,icon,scheduled_date,estimated_seconds,points) VALUES($1,$2,$3,'学习','书',current_date,900,2)",[task,family,label]);
      await p.query("INSERT INTO completions(id,family_id,task_id,awarded_points,award_date) VALUES($1,$2,$3,2,current_date)",[randomUUID(),family,task]);
      await p.query("INSERT INTO rewards(id,family_id,title,cost) VALUES($1,$2,$3,30)",[reward,family,label]);
      await p.query("INSERT INTO redemptions(id,family_id,reward_id,title,cost,reward_version,status) VALUES($1,$2,$3,$4,30,1,'pending')",[randomUUID(),family,reward,label]);
      await p.query("INSERT INTO ledger(id,family_id,amount,kind,source_id,business_date,description) VALUES($1,$2,-2,'test',$3,current_date,$4)",[randomUUID(),family,task,label]);
      await p.query("INSERT INTO focus_sessions(id,family_id,task_id,kind,status,duration_seconds,remaining_seconds) VALUES($1,$2,$3,'focus','finished',900,0)",[focus,family,task]);
      await p.query("INSERT INTO focus_reviews(focus_id,family_id,factor,seconds,reviewer) VALUES($1,$2,2,900,'爸爸')",[focus,family]);
      await p.query("INSERT INTO savings_terms(id,family_id,principal,status,started_at,matures_at) VALUES($1,$2,1800,'active',now(),now()+interval '30 days')",[term,family]);
      await p.query("INSERT INTO savings_requests(id,family_id,kind,term_id) VALUES($1,$2,'withdraw',$3)",[randomUUID(),family,term]);
      await p.query("INSERT INTO savings_history(id,family_id,kind,description,actor) VALUES($1,$2,'test',$3,'爸爸')",[randomUUID(),family,label]);
      await p.query("INSERT INTO audit_logs(id,family_id,action,entity_id,details) VALUES($1,$2,'test',$3,'{}')",[randomUUID(),family,task]);
      await p.query("INSERT INTO pairing_codes(family_id,code_hash) VALUES($1,$2)",[family,`SECRET-PAIRING-${family}`]);
    }
    const get=(url:string, session=parents[0])=>app.inject({method:'GET',url,headers:{cookie:session}});
    const tables=['families','tasks','completions','rewards','redemptions','ledger','focus_sessions','audit_logs','savings_wallet','savings_terms','savings_history','savings_requests','focus_reviews'];
    for(let i=0;i<2;i++) {
      const response=await get('/api/export?family_id=999&table=parents',parents[i]);
      assert.equal(response.statusCode,200,response.body);
      assert.equal(response.headers['cache-control'],'no-store');
      assert.match(String(response.headers['content-disposition']),/attachment/);
      const data=response.json();
      assert.equal(data.format,'little-growth-export-v1');
      assert.deepEqual(Object.keys(data).sort(),['format','exportedAt',...tables].sort());
      for(const table of tables) {
        assert.equal(data[table].length,1,table);
        assert.equal(data[table][0][table==='families'?'id':'family_id'],i+1,table);
      }
      assert.doesNotMatch(response.body,/SECRET-|token_hash|password_hash/);
      for(const type of ['tasks','ledger','redemptions']) {
        const csv=await get(`/api/export.csv?type=${type}&family_id=${2-i}`,parents[i]);
        assert.equal(csv.statusCode,200,csv.body);
        assert.match(String(csv.headers['content-type']),/text\/csv/);
        assert.equal(csv.headers['cache-control'],'no-store');
        if(i===0) {
          assert.doesNotMatch(csv.body,/家庭二/);
          assert.ok(csv.body.includes('"\'=家庭一,""测试""\n下一行"'));
          if(type==='ledger') assert.ok(csv.body.includes('"-2"'));
        } else { assert.match(csv.body,/家庭二/); assert.doesNotMatch(csv.body,/家庭一/); }
      }
    }
    for(const path of ['/api/export','/api/export.csv?type=tasks']) {
      assert.equal((await get(path,children[0])).statusCode,403);
      assert.equal((await get(path,'')).statusCode,401);
    }
    assert.equal((await get('/api/export.csv?type=parents')).statusCode,400);
    await p.exec("UPDATE families SET status='suspended' WHERE id=1");
    for(const path of ['/api/export','/api/export.csv?type=ledger']) {
      assert.equal((await get(path)).statusCode,403);
      assert.equal((await get(path,parents[1])).statusCode,200);
    }
  } finally { await app.close(); await db.close(); }
});
