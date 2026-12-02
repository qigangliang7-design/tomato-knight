import React,{useEffect,useRef,useState} from 'react';

const HASH_PREFIX='#reset-password=';

export function extractResetToken():string|null {
  if(!window.location.hash.startsWith(HASH_PREFIX))return null;
  const token=window.location.hash.slice(HASH_PREFIX.length).trim();
  window.history.replaceState(null,'',window.location.pathname+window.location.search);
  return token;
}

export function FamilyEntry({children}:{children:React.ReactNode}) {
  const [reset,setReset]=useState<{token:string;seq:number}|null>(()=>{
    const token=extractResetToken();
    return token===null?null:{token,seq:1};
  });
  useEffect(()=>{
    const onHash=()=>{
      const token=extractResetToken();
      if(token!==null)setReset(prev=>({token,seq:(prev?.seq || 0)+1}));
    };
    window.addEventListener('hashchange',onHash);
    return()=>window.removeEventListener('hashchange',onHash);
  },[]);
  return reset!==null?<PasswordReset key={reset.seq} token={reset.token} />:<>{children}</>;
}

export function PasswordReset({token}:{token:string}) {
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [done,setDone]=useState(false);
  const live=useRef(true);
  useEffect(()=>{live.current=true;return()=>{live.current=false;};},[]);

  async function submit(e:React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if(busy || done)return;
    const form=e.currentTarget;
    const data=new FormData(form);
    const password=String(data.get('password') || '');
    const confirm=String(data.get('confirm') || '');
    if(password.length<8 || password.length>128){setError('新密码需为 8 至 128 位字符');return;}
    if(password!==confirm){setError('两次输入的新密码不一致');return;}
    setBusy(true);setError('');
    try {
      const r=await fetch('/api/password-reset',{
        method:'POST',
        credentials:'same-origin',
        headers:{'Content-Type':'application/json','X-Growth-Client':'1'},
        body:JSON.stringify({token,password}),
      });
      const body=await r.json();
      if(!live.current)return;
      if(!r.ok){setError(body.error || '密码重置失败，请重试');return;}
      form.reset();
      setDone(true);
    }catch{
      if(live.current)setError('网络异常，请稍后重试');
    }finally{
      if(live.current)setBusy(false);
    }
  }

  return <main className="entry">
    <h1>重置家长密码</h1>
    <section className="auth-card" aria-label="密码重置">
      {!token ? <>
        <p role="alert" className="notice">重置链接无效或已失效，请联系管理员重新生成。</p>
        <p><a href="/">返回家长登录</a></p>
      </> : done ? <>
        <p role="status">密码已重置成功！该家长账号的所有旧登录已自动退出，请使用新密码重新登录。</p>
        <p><a className="primary" href="/">前往家长登录</a></p>
      </> : <>
        <p>请为你的家庭家长账号设置新密码（8 至 128 位字符）。重置成功后不会自动登录，原设备上的旧登录会自动退出。</p>
        <form onSubmit={submit} noValidate>
          <label>新密码<input name="password" type="password" required minLength={8} maxLength={128} autoComplete="new-password" disabled={busy} /></label>
          <label>确认新密码<input name="confirm" type="password" required minLength={8} maxLength={128} autoComplete="new-password" disabled={busy} /></label>
          <button className="primary full" disabled={busy}>{busy?'正在提交…':'确认重置密码'}</button>
        </form>
        {error && <p role="alert" className="notice">{error}</p>}
        <p><a href="/">返回家长登录</a></p>
      </>}
    </section>
  </main>;
}
