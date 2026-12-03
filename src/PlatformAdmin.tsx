import React,{useEffect,useRef,useState} from 'react';

async function adminApi(path:string,body?:unknown) {
  const r=await fetch('/api/admin'+path,{
    method:body===undefined?'GET':'POST',
    credentials:'same-origin',
    headers:body===undefined?{}:{'Content-Type':'application/json','X-Growth-Client':'1'},
    body:body===undefined?undefined:JSON.stringify(body),
  });
  const data=await r.json();
  if(!r.ok)throw Object.assign(new Error(data.error || '请求失败'),{status:r.status});
  return data;
}

const showTime=(value:string)=>new Date(value).toLocaleString('zh-CN',{hour12:false});

function randomInitialPassword() {
  const chars='abcdefghjkmnpqrstuvwxyz23456789';
  const buf=new Uint8Array(10);
  crypto.getRandomValues(buf);
  const s=Array.from(buf,b=>chars[b%chars.length]).join('');
  return `${s.slice(0,4)}-${s.slice(4,8)}-${s.slice(8)}`;
}

type ManagedFamily = {
  id:number;
  nickname:string;
  status:'active'|'suspended';
  created_at:string;
  parent_username:string|null;
  must_change_password:boolean;
};
type FamilyList = {
  items:ManagedFamily[];
  total:number;
  activeCount:number;
  suspendedCount:number;
  maxFamilies:number|null;
  nextOffset:number|null;
};
type ResetTarget = {
  familyId:number;
  familyNickname:string;
  familyStatus:'active'|'suspended';
  parentId:number;
  username:string;
};
type IssuedReset = {
  id:string;
  token:string;
  expiresAt:string;
  familyId:number;
  parentId:number;
  username:string;
  familyNickname:string;
};
type CreatedFamilyNotice = {
  id:number;
  username:string;
  password:string;
};
type AuditEntry = {id:string;admin_id:string|null;action:string;entity_id:string|null;created_at:string};
type AuditList = {items:AuditEntry[];total:number;nextOffset:number|null};
type BackupStatus = {
  status:'ok'|'stale'|'failed'|'unconfigured'|'error';
  configured:boolean;
  success:boolean;
  checkedAt:string|null;
  stale:boolean;
  message:string;
};

const auditEntityLabel=(action:string)=>
  action==='暂停家庭' || action==='恢复家庭' || action==='后台创建家庭' || action==='删除家庭' ? '家庭编号' :
  action==='生成密码重置凭据' || action==='完成密码重置' ? '家长编号' : '邀请编号';

export function PlatformAdmin() {
  const [user,setUser]=useState<string|null>(null);
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [tab,setTab]=useState<'families'|'audit'>('families');
  const [auditTick,setAuditTick]=useState(0);
  const [familyStats,setFamilyStats]=useState<{total:number;active:number;suspended:number;max:number|null}|null>(null);
  const [auditTotal,setAuditTotal]=useState<number|null>(null);
  const [backupStatus,setBackupStatus]=useState<BackupStatus|null>(null);
  const version=useRef(0);

  const loadBackupStatus=async()=>{
    try {
      const data:BackupStatus=await adminApi('/backup-status');
      setBackupStatus(data);
    }catch(e:any){
      if(e.status===401)handleExpired();
      else setBackupStatus({
        status:'error',
        configured:false,
        success:false,
        checkedAt:null,
        stale:false,
        message:'暂时无法读取备份状态，请稍后重试',
      });
    }
  };

  useEffect(()=>{
    if(!user){setBackupStatus(null);return;}
    void loadBackupStatus();
  },[user]);

  useEffect(()=>{
    let live=true;
    const refresh=async()=>{
      const sequence=++version.current;
      try {
        const s=await adminApi('/session');
        if(live && sequence===version.current)setUser(s.username);
      }catch(e:any){
        if(live && sequence===version.current){
          setUser(null);
          if(e.status!==401)setError(e.message);
        }
      }finally{if(live)setLoading(false);}
    };
    void refresh();
    const timer=setInterval(refresh,30000);
    return()=>{live=false;version.current++;clearInterval(timer);};
  },[]);

  async function login(e:React.FormEvent<HTMLFormElement>) {
    e.preventDefault();const form=e.currentTarget;
    setBusy(true);setError('');const sequence=++version.current;
    try {
      const b=Object.fromEntries(new FormData(form));
      const s=await adminApi('/login',b);
      if(sequence===version.current){setUser(s.username);setTab('families');}
      form.reset();
    }catch(e:any){if(sequence===version.current)setError(e.message);}
    finally{setBusy(false);}
  }

  async function logout() {
    setBusy(true);setError('');version.current++;
    try {await adminApi('/logout',{});setUser(null);}
    catch(e:any){setError(e.message);}
    finally{setBusy(false);}
  }

  const handleExpired=()=>{
    version.current++;
    setUser(null);
    setError('管理员登录已过期，请重新登录');
  };

  if(loading) {
    return <main className="entry">
      <div className="entry-art knight-art admin-knight-art">
        <img src="/tomato-knight.png" alt="番茄小骑士" className="knight-emblem" />
      </div>
      <h1>番茄小骑士 · 平台管理后台</h1>
      <p className="muted">正在确认管理员身份…</p>
    </main>;
  }

  if(!user) {
    return <main className="entry">
      <div className="entry-art knight-art admin-knight-art">
        <img src="/tomato-knight.png" alt="番茄小骑士" className="knight-emblem" />
      </div>
      <p className="eyebrow">TOMATO KNIGHT ADMIN</p>
      <h1>平台管理后台</h1>
      <p className="muted">请使用独立的平台管理员账号登录，家庭账号不能登录此处。</p>
      <section className="auth-card">
        <form onSubmit={login}>
          <label>管理员账号<input name="username" required maxLength={40} autoComplete="username" /></label>
          <label>管理员密码<input name="password" type="password" required maxLength={128} autoComplete="current-password" /></label>
          <button className="primary full" disabled={busy}>{busy?'正在登录…':'登录管理后台'}</button>
        </form>
      </section>
      {error && <p role="alert" className="notice">{error}</p>}
      <p><a href="/">返回番茄小骑士首页</a></p>
    </main>;
  }

  return <div className="admin-shell">
    <header className="admin-topbar">
      <div className="admin-brand">
        <span className="brand-mark knight-mark">
          <img src="/tomato-knight.png" alt="番茄小骑士" />
        </span>
        <div>
          <h1>番茄小骑士 · 平台管理后台</h1>
          <p className="muted">仅管理家庭名额、账号状态与密码找回，不查看任何家庭业务明细</p>
        </div>
      </div>
      <div className="admin-user-bar">
        <span className="pill">管理员：{user}</span>
        <a className="button quiet" href="/">回到首页</a>
        <button disabled={busy} onClick={()=>void logout()}>退出后台</button>
      </div>
    </header>

    <section className="admin-stats" aria-label="后台概览">
      <div className="stat-tile">
        <span>已建家庭</span>
        <strong>{familyStats ? (familyStats.max === null ? `${familyStats.total} 个（不限）` : `${familyStats.total} / ${familyStats.max}`) : '—'}</strong>
      </div>
      <div className="stat-tile">
        <span>启用中 / 已暂停</span>
        <strong>{familyStats ? `${familyStats.active} 启用 · ${familyStats.suspended} 暂停` : '—'}</strong>
      </div>
      <div className="stat-tile">
        <span>安全操作日志</span>
        <strong>{auditTotal !== null ? `${auditTotal} 条` : '—'}</strong>
      </div>
      <div className="stat-tile">
        <span>服务器备份状态</span>
        <strong>
          {!backupStatus
            ? '读取中…'
            : backupStatus.status === 'ok'
              ? `正常 · ${backupStatus.checkedAt ? showTime(backupStatus.checkedAt) : ''}`
              : backupStatus.status === 'stale'
                ? `已过期 · ${backupStatus.checkedAt ? showTime(backupStatus.checkedAt) : ''}`
                : backupStatus.status === 'failed'
                  ? '最近备份失败'
                  : backupStatus.status === 'unconfigured'
                    ? '未启用'
                    : '状态异常'}
        </strong>
      </div>
    </section>

    {backupStatus && backupStatus.status !== 'ok' && (
      <p role="status" className="notice">
        备份提醒：{backupStatus.message}
        {backupStatus.checkedAt ? `（最近检查：${showTime(backupStatus.checkedAt)}）` : ''}
      </p>
    )}

    <nav className="admin-tabs" aria-label="后台导航">
      <button
        type="button"
        className={tab==='families'?'active':''}
        onClick={()=>setTab('families')}
      >
        家庭管理
      </button>
      <button
        type="button"
        className={tab==='audit'?'active':''}
        onClick={()=>{setTab('audit');setAuditTick(n=>n+1);}}
      >
        操作日志
      </button>
    </nav>

    {error && <p role="alert" className="notice">{error}</p>}

    <main>
      <div style={{display:tab==='families'?'block':'none'}}>
        <FamilyManager
          onExpired={handleExpired}
          onAuditChanged={()=>setAuditTick(n=>n+1)}
          onStats={setFamilyStats}
        />
      </div>
      <div style={{display:tab==='audit'?'block':'none'}}>
        <AuditLog
          onExpired={handleExpired}
          refreshSignal={auditTick}
          onTotal={setAuditTotal}
        />
      </div>
    </main>
  </div>;
}

function FamilyManager({
  onExpired,
  onAuditChanged,
  onStats,
}:{
  onExpired:()=>void;
  onAuditChanged:()=>void;
  onStats:(s:{total:number;active:number;suspended:number;max:number|null})=>void;
}) {
  const [list,setList]=useState<FamilyList|null>(null);
  const [offset,setOffset]=useState(0);
  const [busy,setBusy]=useState(true);
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  const [createOpen,setCreateOpen]=useState(false);
  const [newUsername,setNewUsername]=useState('');
  const [newPassword,setNewPassword]=useState('');
  const [createdNotice,setCreatedNotice]=useState<CreatedFamilyNotice|null>(null);
  const [resetTarget,setResetTarget]=useState<ResetTarget|null>(null);
  const [issuedReset,setIssuedReset]=useState<IssuedReset|null>(null);
  const [deleteTarget,setDeleteTarget]=useState<ManagedFamily|null>(null);
  const generation=useRef(0),pending=useRef(false),expire=useRef(onExpired),auditChanged=useRef(onAuditChanged),reportStats=useRef(onStats);
  expire.current=onExpired;auditChanged.current=onAuditChanged;reportStats.current=onStats;

  const resetLink=issuedReset?`${window.location.origin}/#reset-password=${issuedReset.token}`:'';
  const welcomeText=createdNotice
    ? `欢迎试用番茄小骑士！\n网址：${window.location.origin}/\n家长账号：${createdNotice.username}\n初始密码：${createdNotice.password}\n（首次登录后会引导你修改新密码并填写孩子昵称）`
    : '';

  function failed(e:any,run:number) {
    if(run!==generation.current)return;
    if(e.status===401)expire.current();else setError(e.message || '请求失败，请重试');
  }
  async function refresh(page:number,run:number) {
    try {
      const data:FamilyList=await adminApi(`/families?limit=20&offset=${page}`);
      if(run===generation.current){
        setList(data);setOffset(page);
        reportStats.current({
          total:data.total,
          active:data.activeCount ?? data.items.filter(x=>x.status==='active').length,
          suspended:data.suspendedCount ?? data.items.filter(x=>x.status==='suspended').length,
          max:data.maxFamilies ?? null,
        });
      }
    }catch(e){if(run===generation.current)setList(null);failed(e,run);}
  }
  useEffect(()=>{
    const run=++generation.current;pending.current=true;
    void refresh(0,run).finally(()=>{if(run===generation.current){pending.current=false;setBusy(false);}});
    return()=>{generation.current++;};
  },[]);

  async function load(page:number) {
    if(pending.current)return;
    const run=generation.current;pending.current=true;setBusy(true);setError('');setMessage('');setResetTarget(null);
    await refresh(page,run);
    if(run===generation.current){pending.current=false;setBusy(false);}
  }

  async function createFamily(e:React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if(pending.current)return;
    const username=newUsername.trim();
    const password=newPassword;
    if(username.length<2 || username.length>40){setError('家长账号须为 2～40 位字符');return;}
    if(password.length<8 || password.length>128){setError('初始密码须为 8～128 位字符');return;}
    const run=generation.current;pending.current=true;setBusy(true);setError('');setMessage('');
    try {
      const created=await adminApi('/families',{username,password});
      if(run!==generation.current)return;
      setCreateOpen(false);
      setNewUsername('');
      setNewPassword('');
      setCreatedNotice({id:created.id,username,password});
      setMessage(`已创建“${username} 的家庭”（编号 #${created.id}）`);
      auditChanged.current();
      await refresh(0,run);
    }catch(err){failed(err,run);}
    finally{if(run===generation.current){pending.current=false;setBusy(false);}}
  }

  async function change(item:ManagedFamily) {
    if(pending.current)return;
    const label=item.parent_username?`${item.parent_username} 的家庭`:item.nickname;
    const status=item.status==='active'?'suspended':'active',action=status==='suspended'?'暂停':'恢复';
    const explanation=status==='suspended'?'暂停后该家庭暂时无法使用，原有数据会保留。':'恢复后该家庭可重新使用，仍有效且未退出的原登录可继续使用。';
    if(!window.confirm(`确认${action}“${label}”（编号 ${item.id}）？${explanation}`))return;
    const run=generation.current;pending.current=true;setBusy(true);setError('');setMessage('');setResetTarget(null);
    try {
      const result=await adminApi(`/families/${item.id}/status`,{status});
      if(run!==generation.current)return;
      setMessage(result.changed?`“${label}”已${action}`:`“${label}”已处于${status==='active'?'启用':'暂停'}状态`);
      auditChanged.current();
      await refresh(offset,run);
    }catch(e){failed(e,run);}
    finally{if(run===generation.current){pending.current=false;setBusy(false);}}
  }

  async function prepareReset(item:ManagedFamily) {
    if(pending.current)return;
    const run=generation.current;pending.current=true;setBusy(true);setError('');setMessage('');setResetTarget(null);setIssuedReset(null);
    try {
      const target=await adminApi(`/families/${item.id}/password-reset-target`);
      if(run!==generation.current)return;
      setResetTarget(target);
    }catch(e){failed(e,run);}
    finally{if(run===generation.current){pending.current=false;setBusy(false);}}
  }

  async function confirmReset() {
    if(pending.current || !resetTarget)return;
    const target=resetTarget,run=generation.current;
    pending.current=true;setBusy(true);setError('');setMessage('');
    try {
      const result=await adminApi(`/families/${target.familyId}/password-resets`,{parentId:target.parentId,username:target.username});
      if(run!==generation.current)return;
      setIssuedReset({...result,familyNickname:target.familyNickname});
      setResetTarget(null);
      auditChanged.current();
      await refresh(offset,run);
    }catch(e){failed(e,run);}
    finally{if(run===generation.current){pending.current=false;setBusy(false);}}
  }

  async function confirmDelete() {
    if(pending.current || !deleteTarget)return;
    const item=deleteTarget,run=generation.current;
    const label=item.parent_username?`${item.parent_username} 的家庭`:item.nickname;
    pending.current=true;setBusy(true);setError('');setMessage('');
    try {
      await adminApi(`/families/${item.id}/delete`,{});
      if(run!==generation.current)return;
      setDeleteTarget(null);
      if(resetTarget?.familyId===item.id)setResetTarget(null);
      if(issuedReset?.familyId===item.id)setIssuedReset(null);
      setMessage(`已删除“${label}”（编号 #${item.id}）`);
      auditChanged.current();
      await refresh(0,run);
    }catch(e){failed(e,run);}
    finally{if(run===generation.current){pending.current=false;setBusy(false);}}
  }

  async function copyText(text:string,okMsg:string) {
    if(!text)return;setMessage('');
    const run=generation.current;
    try {await navigator.clipboard.writeText(text);if(run===generation.current)setMessage(okMsg);}
    catch {if(run===generation.current)setMessage('自动复制失败，请手动选中上方内容复制。');}
  }

  return <section className="surface" aria-label="家庭管理">
    <div className="section-head">
      <div>
        <h2>家庭管理</h2>
        <p className="muted">新建家庭后，朋友首次用初始密码登录会强制修改新密码并填写孩子昵称。</p>
      </div>
      <div className="actions">
        <button disabled={busy} onClick={()=>void load(offset)}>刷新列表</button>
        <button
          className="primary"
          disabled={busy || (list!==null && list.maxFamilies!==null && list.total>=list.maxFamilies)}
          onClick={()=>{
            setError('');setMessage('');
            setNewUsername('');
            setNewPassword(randomInitialPassword());
            setCreateOpen(true);
          }}
        >
          ＋ 新建家庭
        </button>
      </div>
    </div>

    {createdNotice && <section className="admin-highlight-card" aria-label="新家庭账号信息">
      <div className="section-head">
        <h3>🎉 已创建「{createdNotice.username} 的家庭」（编号 #{createdNotice.id}）</h3>
        <button className="quiet" onClick={()=>{setCreatedNotice(null);setMessage('');}}>已发送，关闭明文</button>
      </div>
      <p className="muted">初始密码仅在本次创建后显示一次，请及时复制发给对方；关闭或刷新页面后无法再次查看。</p>
      <textarea readOnly rows={5} value={welcomeText} onFocus={e=>e.currentTarget.select()} />
      <div className="actions spaced">
        <button className="primary" onClick={()=>void copyText(welcomeText,'欢迎语与初始账号已复制，可直接粘贴发给朋友')}>
          一键复制发给朋友
        </button>
      </div>
    </section>}

    {resetTarget && <section className="admin-highlight-card" aria-label="核对密码重置目标">
      <h3>核对密码重置目标</h3>
      <p>目标家庭：<strong>{resetTarget.username} 的家庭</strong>（编号 #{resetTarget.familyId}，{resetTarget.familyStatus==='active'?'启用':'已暂停'}）</p>
      <p>家长账号：<code>{resetTarget.username}</code>（家长编号：{resetTarget.parentId}） · 孩子昵称：{resetTarget.familyNickname}</p>
      <p className="muted">生成后将作废该账号此前未使用的重置链接；完成重置后会退出该家长所有旧登录，不查看或回传原密码。</p>
      <div className="actions spaced">
        <button className="primary" disabled={busy} onClick={()=>void confirmReset()}>确认生成重置链接</button>
        <button disabled={busy} onClick={()=>{setResetTarget(null);setError('');}}>取消</button>
      </div>
    </section>}

    {issuedReset && <section className="admin-highlight-card" aria-label="一次性密码重置链接">
      <div className="section-head">
        <h3>一次性密码重置链接</h3>
        <button className="quiet" onClick={()=>{setIssuedReset(null);setMessage('');}}>已复制，关闭链接</button>
      </div>
      <p>目标账号：<strong>{issuedReset.username}</strong>（家庭 #{issuedReset.familyId}） · 到期时间：{showTime(issuedReset.expiresAt)}</p>
      <p className="muted">此链接仅在本次生成后显示一次，请及时复制私发给目标家长；关闭、刷新或退出后无法再次查看。</p>
      <label>一次性重置链接<input readOnly value={resetLink} onFocus={e=>e.currentTarget.select()} /></label>
      <div className="actions spaced">
        <button className="primary" disabled={busy} onClick={()=>void copyText(resetLink,'重置链接已复制')}>复制重置链接</button>
      </div>
    </section>}

    {message && <p role="status" className="notice">{message}</p>}
    {error && <p role="alert" className="notice">{error}</p>}

    {!list ? <p className="muted spaced">{busy?'正在加载家庭列表…':'家庭列表未加载，请点击刷新重试。'}</p> : <>
      {!list.items.length ? <p className="empty">暂无家庭</p> : <div className="admin-family-list">
        {list.items.map(item=><article className="admin-family-row" key={item.id}>
          <div className="admin-family-info">
            <div className="admin-family-title">
              <strong>{item.parent_username ? `${item.parent_username} 的家庭` : item.nickname}</strong>
              <span className={`admin-badge ${item.status==='active'?'badge-active':'badge-paused'}`}>
                {item.status==='active'?'启用':'已暂停'}
              </span>
              {item.must_change_password && <span className="admin-badge badge-pending">待首次改密</span>}
            </div>
            <p className="muted">
              家庭编号 #{item.id}
              {item.parent_username && <> · 家长账号：{item.parent_username}</>}
              {' · '}孩子昵称：{item.must_change_password ? '待首次登录填写' : item.nickname}
              {' · '}创建：{showTime(item.created_at)}
            </p>
          </div>
          <div className="actions">
            <button disabled={busy} onClick={()=>void prepareReset(item)}>重置密码</button>
            <button disabled={busy} onClick={()=>void change(item)}>{item.status==='active'?'暂停家庭':'恢复家庭'}</button>
            {item.id!==1 && <button className="danger-outline" disabled={busy} onClick={()=>{setError('');setDeleteTarget(item);}}>删除</button>}
          </div>
        </article>)}
      </div>}
      <div className="admin-pager">
        <span className="muted">共 {list.total} 个家庭{list.maxFamilies !== null ? `（上限 ${list.maxFamilies} 个）` : '（不限名额）'}</span>
        <div className="actions">
          <button disabled={busy || offset===0} onClick={()=>void load(Math.max(0,offset-20))}>上一页</button>
          <span>第 {Math.floor(offset/20)+1} 页</span>
          <button disabled={busy || list.nextOffset===null} onClick={()=>void load(list.nextOffset!)}>下一页</button>
        </div>
      </div>
    </>}

    {createOpen && (
      <div className="modal-shade" role="dialog" aria-modal="true" aria-label="新建家庭" onClick={e=>{if(e.target===e.currentTarget && !busy)setCreateOpen(false);}}>
        <section className="modal">
          <div className="section-head">
            <h2>新建试用家庭</h2>
            <button aria-label="关闭" disabled={busy} onClick={()=>setCreateOpen(false)}>×</button>
          </div>
          <p className="muted">创建后将账号和初始密码发给对方；对方首次登录会被引导修改新密码并填写孩子昵称。</p>
          <form onSubmit={createFamily}>
            <label>
              家长账号（建议填爸爸/朋友姓名或常用账号）
              <input
                required
                minLength={2}
                maxLength={40}
                value={newUsername}
                disabled={busy}
                onChange={e=>setNewUsername(e.target.value)}
                placeholder="例如：张三 或 zhangsan"
              />
            </label>
            <label>
              初始密码（至少 8 位）
              <div className="actions">
                <input
                  required
                  minLength={8}
                  maxLength={128}
                  value={newPassword}
                  disabled={busy}
                  onChange={e=>setNewPassword(e.target.value)}
                  placeholder="至少 8 位字符"
                />
                <button type="button" disabled={busy} onClick={()=>setNewPassword(randomInitialPassword())}>随机生成</button>
              </div>
            </label>
            <div className="actions spaced">
              <button type="button" disabled={busy} onClick={()=>setCreateOpen(false)}>取消</button>
              <button type="submit" className="primary" disabled={busy}>{busy?'正在创建…':'确认创建家庭'}</button>
            </div>
          </form>
        </section>
      </div>
    )}

    {deleteTarget && (
      <div className="modal-shade" role="dialog" aria-modal="true" aria-label="确认删除家庭" onClick={e=>{if(e.target===e.currentTarget && !busy)setDeleteTarget(null);}}>
        <section className="modal">
          <div className="section-head">
            <h2>确认删除家庭</h2>
            <button aria-label="关闭" disabled={busy} onClick={()=>setDeleteTarget(null)}>×</button>
          </div>
          <p>
            即将永久删除 <strong>{deleteTarget.parent_username ? `${deleteTarget.parent_username} 的家庭` : deleteTarget.nickname}</strong>（编号 #{deleteTarget.id}）。
          </p>
          <p className="muted spaced">
            删除后该家庭的家长账号、儿童配对、任务、积分流水和储蓄记录将被全部清空且无法恢复。请确认后再操作。
          </p>
          <div className="actions spaced">
            <button type="button" disabled={busy} onClick={()=>setDeleteTarget(null)}>取消</button>
            <button type="button" className="danger" disabled={busy} onClick={()=>void confirmDelete()}>
              {busy?'正在删除…':'确认永久删除'}
            </button>
          </div>
        </section>
      </div>
    )}
  </section>;
}

function AuditLog({
  onExpired,
  refreshSignal=0,
  onTotal,
}:{
  onExpired:()=>void;
  refreshSignal?:number;
  onTotal:(n:number)=>void;
}) {
  const [list,setList]=useState<AuditList|null>(null);
  const [offset,setOffset]=useState(0);
  const [busy,setBusy]=useState(true);
  const [error,setError]=useState('');
  const generation=useRef(0),pending=useRef(false),expire=useRef(onExpired),reportTotal=useRef(onTotal);
  expire.current=onExpired;reportTotal.current=onTotal;

  async function load(page:number) {
    if(pending.current)return;
    pending.current=true;const run=++generation.current;setBusy(true);setError('');
    try {
      const data:AuditList=await adminApi(`/audit?limit=20&offset=${page}`);
      if(run===generation.current){setList(data);setOffset(page);reportTotal.current(data.total);}
    }catch(e:any){
      if(run!==generation.current)return;
      setList(null);
      if(e.status===401)expire.current();else setError(e.message || '日志加载失败，请重试');
    }finally{if(run===generation.current){pending.current=false;setBusy(false);}}
  }
  useEffect(()=>{void load(0);return()=>{generation.current++;pending.current=false;};},[refreshSignal]);

  return <section className="surface" aria-label="操作日志">
    <div className="section-head">
      <div>
        <h2>操作日志</h2>
        <p className="muted">按时间从新到旧记录关键安全操作，不保存密码或明文令牌。</p>
      </div>
      <button disabled={busy} onClick={()=>void load(0)}>刷新操作日志</button>
    </div>
    {error && <p role="alert" className="notice">{error}</p>}
    {!list ? <p className="muted spaced">{busy?'正在加载操作日志…':'操作日志未加载，请点击刷新重试。'}</p> : <>
      {!list.items.length ? <p className="empty">暂无操作日志</p> : <div className="admin-audit-list">
        {list.items.map(item=><div className="admin-audit-row" key={item.id}>
          <div className="admin-audit-main">
            <strong>{item.action}</strong>
            {item.entity_id!==null && <span className="pill">{auditEntityLabel(item.action)}：{item.entity_id}</span>}
          </div>
          <p className="muted">
            {showTime(item.created_at)} · {item.admin_id===null?'非管理员操作':`管理员：${item.admin_id.slice(0,8)}…`} · 日志 #{item.id.slice(0,8)}
          </p>
        </div>)}
      </div>}
      <div className="admin-pager">
        <span className="muted">共 {list.total} 条操作日志</span>
        <div className="actions">
          <button disabled={busy || offset===0} onClick={()=>void load(Math.max(0,offset-20))}>上一页</button>
          <span>第 {Math.floor(offset/20)+1} 页</span>
          <button disabled={busy || list.nextOffset===null || list.nextOffset>10000} onClick={()=>void load(list.nextOffset!)}>下一页</button>
        </div>
      </div>
      {list.nextOffset!==null && list.nextOffset>10000 && <p className="muted">已到可浏览范围，请刷新查看最新记录。</p>}
    </>}
  </section>;
}
