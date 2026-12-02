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
import { registerFamilyState } from "../server/family-state.js";
import { familyEventPoll } from "../server/family-events.js";

test("完整状态和实时通知按家庭隔离，失效连接停止发送", async () => {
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
    registerFamilyState(app,db);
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
    const get=(session=parents[0],date='')=>app.inject({method:'GET',url:'/api/state?family_id=999'+date,headers:{cookie:session}});
    for(let i=0;i<2;i++) {
      const r=await get(parents[i]); assert.equal(r.statusCode,200,r.body);
      const s=r.json();
      assert.equal(s.family.id,i+1); assert.equal(s.familyId,i+1);
      assert.equal(s.familyRole,'owner');
      for(const key of ['tasks','rewards','redemptions','ledger','audit','focusHistory']) {
        assert.equal(s[key].length,1,key);
        assert.equal(s[key][0].family_id,i+1,key);
      }
      assert.equal(s.tasks[0].focus_seconds,900);
      assert.equal(s.parents.length,1); assert.equal(s.parents[0].username,`parent${i+1}`);
      assert.equal(s.devices.length,1);
      assert.equal(s.savings.term.family_id,i+1);
      assert.equal(s.savings.pending[0].family_id,i+1);
      assert.equal(s.savings.history[0].family_id,i+1);
      assert.equal(s.savings.reviews[0].id,s.focusHistory[0].id);
      assert.doesNotMatch(r.body,/SECRET-|token_hash|password_hash/);
      const child=(await get(children[i],'&date=2099-01-01')).json();
      assert.notEqual(child.date,'2099-01-01');
      assert.equal(child.tasks.length,1);
      for(const key of ['parents','audit','devices','focusHistory']) assert.equal(child[key],undefined);
      assert.equal(child.savings.reviews,undefined);
    }
    assert.equal((await get('')).statusCode,401);
    const makePoll=(session:string)=>{
      const frames:string[]=[]; let ended=0;
      const req={cookies:{growth_session:session.split('=')[1]}} as any;
      const poll=familyEventPoll(db,req,f=>frames.push(f),()=>{ended++});
      return {poll,frames,get ended(){return ended;}};
    };
    const first=makePoll(parents[0]), second=makePoll(children[1]);
    await first.poll.tick(); await second.poll.tick();
    assert.deepEqual(first.frames,['data: 0\n\n']);
    assert.deepEqual(second.frames,['data: 0\n\n']);
    await p.exec('UPDATE families SET revision=revision+1 WHERE id=1');
    await first.poll.tick(); await second.poll.tick();
    assert.equal(first.frames.at(-1),'data: 1\n\n');
    assert.equal(second.frames.at(-1),': keepalive\n\n');
    // Maturity notification affects only its own family and updates state revision.
    await p.exec("UPDATE savings_terms SET matures_at=now()-interval '1 second' WHERE family_id=1");
    await first.poll.tick(); await second.poll.tick();
    assert.equal(first.frames.at(-1),'data: 2\n\n');
    assert.equal(second.frames.at(-1),': keepalive\n\n');
    assert.equal((await get()).json().family.revision,2);
    assert.equal((await get()).json().savings.term.status,'matured');
    await p.exec("UPDATE families SET status='suspended' WHERE id=1");
    const length=first.frames.length;
    await first.poll.tick(); await first.poll.tick();
    assert.equal(first.ended,1); assert.equal(first.frames.length,length);
    assert.equal((await get()).statusCode,403);
    await second.poll.tick(); assert.equal(second.ended,0);
    await p.exec("UPDATE sessions SET revoked=true WHERE family_id=2 AND role='child'");
    await second.poll.tick(); assert.equal(second.ended,1);
    const expired=makePoll(parents[1]);
    await p.exec("UPDATE sessions SET expires_at=now()-interval '1 second' WHERE family_id=2 AND role='parent'");
    await expired.poll.tick(); assert.equal(expired.ended,1); assert.equal(expired.frames.length,0);
    await p.exec("UPDATE families SET status='active' WHERE id=1");
    const disconnected=makePoll(parents[0]); disconnected.poll.stop();
    await disconnected.poll.tick(); assert.equal(disconnected.frames.length,0);
  } finally { await app.close(); await db.close(); }
});
