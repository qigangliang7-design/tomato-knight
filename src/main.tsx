import { rewardRequestError } from "../shared/redemption";
import { Savings, SavingsSettingsCard, InvitationPreview } from "./Savings";
import {
  focusElapsedSeconds,
  focusRemainingSeconds,
  taskFocusSeconds,
  durationLabel,
} from "../shared/focus";
import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { readCache, writeCache, clearCache } from "./storage";
import { familyOffline, type OfflineIdentity } from "./family-offline";
import { PlatformAdmin } from "./PlatformAdmin";
import { FamilyEntry } from "./PasswordReset";
import { BatchTasksModal, type BatchTaskDraft } from "./BatchTasksModal";
import { REWARD_ICONS, RewardIcon, resolveRewardIcon } from "./RewardIcons";
import { MonthAccordion } from "./MonthGroups";
import { AppDialog, CopyTasksDialog, type DialogConfig } from "./Dialogs";
const FAMILY_MODE = (import.meta as any).env.VITE_FAMILY_MODE === "1";
import "./style.css";
type Row = Record<string, any>;
type State = {
  role: "parent" | "child";
  savings?: Row;
  preview?: boolean;
  sessionId: string;
  parentId?: number;
  familyId?: number;
  familyRole?: "owner" | "member";
  parents?: Row[];
  family: Row;
  todayPoints: number;
  date: string;
  serverTime: string;
  tasks: Row[];
  rewards: Row[];
  redemptions: Row[];
  focus: Row | null;
  ledger: Row[];
  audit?: Row[];
  devices?: Row[];
  focusHistory?: Row[];
};
type Pending = { path: string; body: Row; sessionId: string; error?: string };
const today = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
const stamp = (s: string) =>
  new Date(s).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
const dateLabel = (s: string) =>
  new Date(s + "T12:00:00+08:00").toLocaleDateString("zh-CN", {
    month: "long",
    day: "numeric",
    weekday: "long",
  });
async function api(path: string, body?: Row, extraHeaders: Record<string,string> = {}) {
  const r = await fetch("/api" + path, {
    method: body ? "POST" : "GET",
    credentials: "same-origin",
    headers: body
      ? { "Content-Type": "application/json", "X-Growth-Client": "1", ...extraHeaders }
      : extraHeaders,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json();
  if (!r.ok)
    throw Object.assign(new Error(data.error || "请求失败"), {
      status: r.status,
    });
  return data;
}
function App() {
  const [state, setState] = useState<State | null>(null),
    [loading, setLoading] = useState(true),
    [initialized, setInitialized] = useState(true),
    [authMode, setAuthMode] = useState("login");
  const [preview, setPreview] = useState(false);
  const [trialRegistration, setTrialRegistration] = useState(false);
  const [tab, setTab] = useState("tasks"),
    [selected, setSelected] = useState(""),
    [date, setDate] = useState(today()),
    [message, setMessage] = useState(""),
    [online, setOnline] = useState(navigator.onLine),
    [pending, setPending] = useState<Pending[]>([]),
    [busy, setBusy] = useState(false),
    [editing, setEditing] = useState<Row | null>(null),
    [batchOpen, setBatchOpen] = useState(false),
    [copyOpen, setCopyOpen] = useState(false),
    [dialog, setDialog] = useState<DialogConfig | null>(null),
    [childExitOpen, setChildExitOpen] = useState(false),
    [childExitError, setChildExitError] = useState(""),
    [childExitBusy, setChildExitBusy] = useState(false),
    [mustChangePassword, setMustChangePassword] = useState(false),
    [onboardBusy, setOnboardBusy] = useState(false),
    [onboardError, setOnboardError] = useState(""),
    [rewardEdit, setRewardEdit] = useState<Row | null>(null),
    [pairCode, setPairCode] = useState(""),
    [tick, setTick] = useState(Date.now()),
    [duration, setDuration] = useState(15),
    [offset, setOffset] = useState(0),
    [backup, setBackup] = useState<Row | null>(null);
  const stateRef = useRef(state),
    pendingRef = useRef(pending),
    dateRef = useRef(date),
    flushing = useRef(false),
    actionLock = useRef(false),
    requestSeq = useRef(0),
    noticeFocus = useRef("");
  stateRef.current = state;
  pendingRef.current = pending;
  dateRef.current = date;
  const offline = useRef(familyOffline());
  const identity = useRef<OfflineIdentity | null>(null);
  const identityEpoch = useRef(0);
  function clearIdentity() {
    identityEpoch.current++;
    requestSeq.current++;
    offline.current.detach(); identity.current = null;
    stateRef.current = null; setState(null);
    pendingRef.current = []; setPending([]);
    setEditing(null); setBatchOpen(false); setCopyOpen(false); setDialog(null); setChildExitOpen(false); setChildExitError(""); setMustChangePassword(false); setOnboardError(""); setRewardEdit(null); setPairCode(""); setBackup(null);
  }
  function identityHeaders(): Record<string,string> {
    return FAMILY_MODE && identity.current ? {
      "X-Growth-Family": String(identity.current.familyId),
      "X-Growth-Session": identity.current.sessionId,
    } : {};
  }
  async function verifyIdentity() {
    const epoch = identityEpoch.current;
    const raw = await api("/session");
    if (epoch !== identityEpoch.current)
      throw Object.assign(new Error("身份检查已更新"), { stale: true });
    const next: OfflineIdentity = {familyId:raw.familyId,sessionId:raw.sessionId,role:raw.role,parentId:raw.parentId ?? null};
    const needOnboarding = raw.role === "parent" && Boolean(raw.mustChangePassword);
    if (JSON.stringify(identity.current) !== JSON.stringify(next)) {
      clearIdentity(); offline.current.bind(next); identity.current = next;
      const bundle = await offline.current.restore();
      if (identity.current?.sessionId !== next.sessionId) throw new Error("登录身份已变化");
      if (!needOnboarding && bundle.state) {stateRef.current = bundle.state as State; setState(bundle.state as State);}
      const queue = bundle.pending.map(p => ({...p,sessionId:next.sessionId}));
      pendingRef.current = queue; setPending(queue);
    }
    setMustChangePassword(needOnboarding);
    return { ...next, mustChangePassword: needOnboarding };
  }
  const persistPending = async (p: Pending[]) => {
    if (!FAMILY_MODE) await writeCache("pending", p);
    pendingRef.current = p;
    setPending(p);
  };
  async function pull() {
    if (FAMILY_MODE) {
      try {
        const next = await verifyIdentity();
        if (next.mustChangePassword) return;
      }
      catch (e:any) {
        if (e.stale) return;
        if (e.status === 401 || e.status === 403) clearIdentity();
        else if (!e.status) setOnline(false);
        setMessage(e.message); return;
      }
    }
    if (pendingRef.current.length || flushing.current) return;
    const seq = ++requestSeq.current;
    try {
      const s: State = await api("/state?date=" + dateRef.current, undefined, identityHeaders());
      if (seq !== requestSeq.current || pendingRef.current.length) return;
      if (FAMILY_MODE) {
        if (s.sessionId !== identity.current?.sessionId || s.familyId !== identity.current?.familyId) {
          clearIdentity(); return;
        }
        await offline.current.saveState(s);
        if (seq !== requestSeq.current) return;
      }
      if (stateRef.current && stateRef.current.sessionId !== s.sessionId)
        if (!FAMILY_MODE) await clearCache();
      setOffset(new Date(s.serverTime).getTime() - Date.now());
      stateRef.current = s;
      setState(s);
      if (!FAMILY_MODE) await writeCache("state", s);
      setOnline(true);
    } catch (e: any) {
      if (seq !== requestSeq.current) return;
      if (e.status === 401 || (FAMILY_MODE && e.status === 403)) {
        if (FAMILY_MODE) clearIdentity();
        setState(null);
        stateRef.current = null;
        if (!FAMILY_MODE) await clearCache();
      } else if (!e.status) setOnline(false);
      else setMessage(e.message);
    }
  }
  async function flush() {
    if (FAMILY_MODE) {
      if (flushing.current || !navigator.onLine || !identity.current) return;
      flushing.current = true;
      let epoch = identityEpoch.current;
      try {
        const next = await verifyIdentity();
        epoch = identityEpoch.current;
        if (next.mustChangePassword) return;
        await offline.current.replay(async () => {
          const raw = await api("/session");
          return {familyId:raw.familyId,sessionId:raw.sessionId,role:raw.role,parentId:raw.parentId ?? null};
        }, async (op,headers) => {await api(op.path,op.body,headers);});
        const bundle = await offline.current.restore();
        await persistPending(bundle.pending.map(p => ({...p,sessionId:identity.current!.sessionId})));
        setOnline(true);
      } catch (e:any) {
        if (e.stale || epoch !== identityEpoch.current) return;
        if (e.status === 401 || e.status === 403) clearIdentity();
        else {
          setMessage(e.message);
          if (!e.status) setOnline(false);
          if (pendingRef.current.length) await persistPending(pendingRef.current.map(p=>({...p,error:e.message})));
        }
      } finally {flushing.current=false;}
      if (!pendingRef.current.length) await pull();
      return;
    }
    if (flushing.current || !navigator.onLine || !pendingRef.current.length)
      return;
    flushing.current = true;
    try {
      while (pendingRef.current.length) {
        const p = pendingRef.current[0];
        if (p.error) break;
        if (p.sessionId !== stateRef.current?.sessionId) {
          p.error = "设备登录身份已变化，请家长处理暂存操作";
          await persistPending([...pendingRef.current]);
          break;
        }
        try {
          const result = await api(p.path, p.body);
          if (result.awarded !== undefined)
            setMessage(
              result.awarded > 0
                ? `完成啦！本次获得 ${result.awarded} 分。`
                : "完成啦！今日积分额度已用完，进步一样值得鼓掌。",
            );
          await persistPending(pendingRef.current.slice(1));
          setOnline(true);
        } catch (e: any) {
          if (e.status) {
            p.error =
              e.status === 401
                ? "设备登录已失效，请家长处理暂存操作"
                : e.message;
            await persistPending([...pendingRef.current]);
          } else setOnline(false);
          break;
        }
      }
    } finally {
      flushing.current = false;
    }
    if (!pendingRef.current.length) await pull();
  }
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        if (FAMILY_MODE) {
          const status = await api("/status");
          setTrialRegistration(!!status.trialRegistration);
          setInitialized(status.initialized);
          if (!status.initialized) {setAuthMode("setup"); return;}
          await pull();
          if (pendingRef.current.length) await flush();
          return;
        }
        const cache = await readCache<State>("state"),
          queued = (await readCache<Pending[]>("pending")) || [];
        if (!active) return;
        if (cache) {
          stateRef.current = cache;
          setState(cache);
        }
        pendingRef.current = queued;
        setPending(queued);
        try {
          const status = await api("/status");
          setInitialized(status.initialized);
          setPreview(!!status.preview);
          if (status.preview && !cache && !queued.length) {
            await api("/preview/session", { role: "child" });
            setTab("savings");
          }
          if (!status.initialized) setAuthMode("setup");
          if (queued.length) await flush();
          else await pull();
        } catch {
          setOnline(false);
          if (!cache) setMessage("请先联网完成首次登录或设备配对。");
        }
      } catch {
        setMessage(FAMILY_MODE ? "请联网确认登录身份后再使用。" : "无法使用本地存储，请关闭无痕浏览并允许此网站保存数据。");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (!FAMILY_MODE) return;
    const channel = new BroadcastChannel("growth-identity");
    channel.onmessage = () => {clearIdentity(); void pull();};
    return () => channel.close();
  }, []);
  function announceIdentity() {
    if (!FAMILY_MODE) return;
    const channel = new BroadcastChannel("growth-identity");
    channel.postMessage("changed"); channel.close();
  }
  useEffect(() => {
    if (!state) return;
    const events = new EventSource("/api/events");
    events.onmessage = () => void pull();
    const poll = setInterval(() => {
      void flush();
      void pull();
    }, 10000);
    const resume = () => {
      setOnline(navigator.onLine);
      if (document.visibilityState === "visible") {
        void flush();
        void pull();
      }
    };
    window.addEventListener("online", resume);
    window.addEventListener("offline", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      events.close();
      clearInterval(poll);
      window.removeEventListener("online", resume);
      window.removeEventListener("offline", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [state?.sessionId]);
  useEffect(() => {
    void pull();
  }, [date]);
  useEffect(() => {
    if (!FAMILY_MODE && tab === "settings" && state?.role === "parent")
      api("/backup-status")
        .then(setBackup)
        .catch(() => setBackup({ message: "暂时无法读取备份状态" }));
  }, [tab, state?.role]);
  useEffect(() => {
    if (tab === "savings" && state?.savings?.enabled === false) {
      setTab("tasks");
    }
  }, [tab, state?.savings?.enabled]);
  useEffect(() => {
    const timer = setInterval(() => setTick(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (pendingRef.current.length) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, []);
  async function act(
    path: string,
    data: Row = {},
    opts: { offline?: boolean; optimistic?: (s: State) => State } = {},
  ) {
    if (actionLock.current) return false;
    actionLock.current = true;
    setBusy(true);
    try {
      const body = { ...data, request_id: crypto.randomUUID() };
      if (opts.offline) {
        if (!stateRef.current) throw new Error("请先登录");
        if (pendingRef.current.some((p) => p.error))
          throw new Error("请先处理待同步操作");
        if (FAMILY_MODE) await offline.current.enqueue({path,body});
        await persistPending([
          ...pendingRef.current,
          { path, body, sessionId: stateRef.current.sessionId },
        ]);
        if (opts.optimistic) {
          const s = opts.optimistic(stateRef.current);
          stateRef.current = s;
          setState(s);
          if (FAMILY_MODE) await offline.current.saveState(s);
          else await writeCache("state", s);
        }
        setMessage(
          "已在本机保存，正在同步；离线完成的积分按服务器收到当天计入。",
        );
        await flush();
        return true;
      }
      if (!navigator.onLine || pendingRef.current.length)
        throw new Error("请联网并完成同步后再操作");
      const result = await api(path, body, identityHeaders());
      await pull();
      setMessage(
        result.awarded !== undefined
          ? `完成啦！本次获得 ${result.awarded} 分。`
          : "已保存",
      );
      return true;
    } catch (e: any) {
      setMessage(e.message || "操作未完成，请重试");
      return false;
    } finally {
      actionLock.current = false;
      setBusy(false);
    }
  }
  async function authenticate(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    try {
      const b = Object.fromEntries(new FormData(e.currentTarget));
      if (authMode === "register" && b.password !== b.confirm_password)
        throw new Error("两次密码不一致，请重新确认。");
      const {confirm_password, acceptedTrial, ...fields} = b;
      await api("/" + authMode, authMode === "register" ? {...fields,acceptedTrial:acceptedTrial === "on"} : b);
      announceIdentity();
      if (FAMILY_MODE) clearIdentity(); else await clearCache();
      pendingRef.current = [];
      setPending([]);
      await pull();
      setMessage("");
    } catch (e: any) {
      setMessage(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function logout() {
    if (pending.length) {
      setMessage("请先同步暂存操作后再退出。");
      return;
    }
    try {
      await api("/logout", {});
      announceIdentity();
      if (FAMILY_MODE) clearIdentity(); else await clearCache();
      setState(null);
      stateRef.current = null;
      setTab("tasks");
      setInitialized(true);
      setAuthMode("login");
    } catch (e: any) {
      setMessage(e.message);
    }
  }
  function discard() {
    setDialog({
      kind: "confirm",
      title: "放弃未同步操作",
      message:
        "确认放弃这批尚未同步的操作？已在服务器保存的记录不会删除。请先让家长检查任务与记录。",
      confirmText: "确认放弃",
      onConfirm: async () => {
        if (FAMILY_MODE) await offline.current.archivePending();
        else await writeCache("discarded-" + Date.now(), pendingRef.current);
        await persistPending([]);
        await pull();
        setMessage("已保留本机冲突副本，重新加载了服务器记录。");
      },
    });
  }
  const f = state?.focus,
    now = tick + offset,
    remaining = f
      ? f.status === "running"
        ? Math.max(
            0,
            Math.ceil((new Date(f.deadline_at).getTime() - now) / 1000),
          )
        : f.remaining_seconds
      : duration * 60;
  useEffect(() => {
    if (
      f &&
      f.status === "running" &&
      remaining === 0 &&
      noticeFocus.current !== f.id
    ) {
      noticeFocus.current = f.id;
      setMessage("这一段结束了，可以休息一下。任务是否完成由你决定。");
      try {
        const ctx = new AudioContext(),
          osc = ctx.createOscillator(),
          gain = ctx.createGain();
        osc.frequency.value = 660;
        gain.gain.setValueAtTime(0.08, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.7);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.7);
        osc.onended = () => void ctx.close();
      } catch {
        /* Visual notification remains available when audio is unavailable. */
      }
    }
  }, [f?.id, f?.status, remaining]);
  const task = f?.task_id
    ? state?.tasks.find((t) => t.id === f.task_id)
    : state?.tasks.find((t) => t.id === selected) ||
      state?.tasks.find((t) => t.status === "todo") ||
      state?.tasks[0];
  async function focusAction(action: string) {
    if (!f) return false;
    const at = new Date(Date.now() + offset).toISOString();
    return act(
      "/focus/" + f.id,
      { action, version: f.version, occurred_at: at },
      {
        offline: true,
        optimistic: (s) => ({
          ...s,
          focus:
            action === "finish" || action === "abandon"
              ? null
              : {
                  ...f,
                  status: action === "pause" ? "paused" : "running",
                  remaining_seconds: remaining,
                  deadline_at:
                    action === "resume"
                      ? new Date(
                          Date.now() + offset + remaining * 1000,
                        ).toISOString()
                      : null,
                  version: f.version + 1,
                },
        }),
      },
    );
  }
  async function start(kind = "focus") {
    if (stateRef.current?.focus) {
      setMessage("请先结束或重置当前阶段。");
      return;
    }
    if (kind === "focus" && (!task || task.status !== "todo")) {
      setMessage("先选择一个还没完成的小任务。");
      return;
    }
    const time = new Date(Date.now() + offset).toISOString(),
      secs = kind === "break" ? 180 : duration * 60;
    const nf = {
      id: crypto.randomUUID(),
      task_id: kind === "focus" ? task?.id : null,
      kind,
      duration_seconds: secs,
      remaining_seconds: secs,
      started_at: time,
      deadline_at: new Date(Date.now() + offset + secs * 1000).toISOString(),
      status: "running",
      version: 1,
    };
    await act(
      "/focus",
      {
        id: nf.id,
        task_id: nf.task_id,
        kind,
        duration_seconds: secs,
        started_at: time,
      },
      { offline: true, optimistic: (s) => ({ ...s, focus: nf }) },
    );
  }
  function complete() {
    if (!task) return;
    const target = task;
    setDialog({
      kind: "confirm",
      title: "确认完成任务",
      message: `“${target.title}”已经完成了吗？`,
      confirmText: "确认完成",
      onConfirm: async () => {
        await act(
          "/tasks/" + target.id + "/complete",
          { version: target.version, client_occurred_at: new Date().toISOString() },
          {
            offline: true,
            optimistic: (s) => ({
              ...s,
              tasks: s.tasks.map((t) =>
                t.id === target.id
                  ? { ...t, status: "completed", pending: true }
                  : t,
              ),
              focus: s.focus?.task_id === target.id ? null : s.focus,
            }),
          },
        );
      },
    });
  }
  function correction(t: Row) {
    setDialog({
      kind: "prompt",
      title: "纠正误完成",
      message: `将“${t.title}”恢复为未完成，并退回本次积分（会保留记录）。`,
      label: "纠正原因",
      placeholder: "例如：不小心点错了",
      maxLength: 300,
      confirmText: "确认纠正",
      onSubmit: async (reason) => {
        await act("/tasks/" + t.id + "/undo", { reason });
      },
    });
  }
  async function previewRole(role: string) {
    if (pendingRef.current.length) {
      setMessage("先等待暂存操作同步完成，再切换预览身份。");
      return;
    }
    await api("/preview/session", { role });
    await clearCache();
    stateRef.current = null;
    setTab("savings");
    await pull();
    setMessage("");
  }
  const previewBar =
    preview || state?.preview ? (
      <div className="preview-toolbar">
        <strong>本地效果预览</strong>
        <span>测试数据 · 不连接线上</span>
        <div className="actions">
          <button onClick={() => previewRole("child")}>看儿童端</button>
          <button onClick={() => previewRole("father")}>看家长端</button>
          {state && (
            <>
              <button onClick={() => act("/preview/mature")}>
                模拟定期到期
              </button>
              <button
                onClick={async () => {
                  if (await act("/preview/timer-end")) setTab("tasks");
                }}
              >
                模拟计时结束
              </button>
              <button onClick={() => setTab("invites")}>试用邀请方案</button>
            </>
          )}
        </div>
      </div>
    ) : null;
  if (loading)
    return (
      <main className="entry">
        <div className="brand">🍅 番茄小骑士</div>
        <p>正在准备今天的小计划…</p>
      </main>
    );
  if (mustChangePassword) {
    return (
      <main className="entry">
        <div className="entry-art knight-art">
          <img src="/tomato-knight.png" alt="番茄小骑士" className="knight-emblem" />
        </div>
        <p className="eyebrow">WELCOME · 首次登录设置</p>
        <h1>欢迎加入番茄小骑士！</h1>
        <p className="muted">
          为了账号安全，请先填写孩子的昵称，并设置你的专属新密码（至少 8 位）。
        </p>
        <section className="auth-card">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (onboardBusy) return;
              const form = e.currentTarget;
              const fd = new FormData(form);
              const nickname = String(fd.get("nickname") || "").trim();
              const password = String(fd.get("password") || "");
              const confirmPwd = String(fd.get("confirm") || "");
              if (!nickname) { setOnboardError("请填写孩子的昵称"); return; }
              if (password.length < 8 || password.length > 128) { setOnboardError("新密码须为 8～128 位字符"); return; }
              if (password !== confirmPwd) { setOnboardError("两次输入的新密码不一致"); return; }
              setOnboardBusy(true);
              setOnboardError("");
              try {
                await api("/parent/complete-onboarding", { nickname, password }, identityHeaders());
                form.reset();
                setMustChangePassword(false);
                await pull();
              } catch (err: any) {
                setOnboardError(err.message || "设置失败，请重试");
              } finally {
                setOnboardBusy(false);
              }
            }}
            noValidate
          >
            <label>
              孩子的昵称
              <input
                name="nickname"
                required
                maxLength={30}
                disabled={onboardBusy}
                placeholder="例如：小豆、乐乐"
              />
            </label>
            <label>
              设置新密码（至少 8 位，不能与初始密码相同）
              <input
                name="password"
                type="password"
                required
                minLength={8}
                maxLength={128}
                autoComplete="new-password"
                disabled={onboardBusy}
              />
            </label>
            <label>
              确认新密码
              <input
                name="confirm"
                type="password"
                required
                minLength={8}
                maxLength={128}
                autoComplete="new-password"
                disabled={onboardBusy}
              />
            </label>
            {onboardError && <p role="alert" className="notice">{onboardError}</p>}
            <button className="primary full" disabled={onboardBusy}>
              {onboardBusy ? "正在保存…" : "完成设置，进入家长管理"}
            </button>
          </form>
        </section>
        <p>
          <button className="quiet" disabled={onboardBusy} onClick={() => void logout()}>
            退出登录
          </button>
        </p>
      </main>
    );
  }
  if (!state)
    return (
      <main className="entry">
        <div className="entry-art knight-art">
          <img src="/tomato-knight.png" alt="番茄小骑士" className="knight-emblem" />
        </div>
        <p className="eyebrow">TOMATO KNIGHT</p>
        <h1>番茄小骑士，专注出发！</h1>
        <p className="muted">陪孩子安排时间，每一步都勇敢从容。</p>
        {previewBar}
        <div className="auth-card">
          <div className="segmented">
            {initialized ? (
              <>
                <button
                  className={authMode === "login" ? "selected" : ""}
                  onClick={() => setAuthMode("login")}
                >
                  家长登录
                </button>
                <button
                  className={authMode === "pair" ? "selected" : ""}
                  onClick={() => setAuthMode("pair")}
                >
                  儿童设备配对
                </button>
              </>
            ) : (
              <h2>建立我们的番茄小骑士</h2>
            )}
          </div>
          {FAMILY_MODE && initialized && trialRegistration && (
            <button className="quiet" type="button" disabled={busy} onClick={() => {setAuthMode(authMode === "register" ? "login" : "register");setMessage("");}}>
              {authMode === "register" ? "返回家长登录" : "有邀请码？创建试用家庭"}
            </button>
          )}
          <form onSubmit={authenticate}>
            {authMode === "register" && <>
              <h2>创建试用家庭</h2>
              <label>试用邀请码<input name="code" required maxLength={128} autoComplete="off" placeholder="输入管理员发给你的邀请码" /></label>
              <label>孩子的昵称<input name="nickname" required maxLength={30} placeholder="小朋友" /></label>
            </>}
            {authMode === "setup" && (
              <>
                <label>
                  初始化口令
                  <input
                    name="token"
                    type="password"
                    required
                    autoComplete="off"
                  />
                </label>
                <label>
                  孩子的昵称
                  <input
                    name="nickname"
                    required
                    maxLength={30}
                    placeholder="小朋友"
                  />
                </label>
              </>
            )}
            {authMode === "pair" ? (
              <>
                <p className="muted">请家长在手机“设置”里生成配对码。</p>
                <label>
                  配对码
                  <input
                    name="code"
                    required
                    autoComplete="off"
                    placeholder="输入10位配对码"
                  />
                </label>
                <input name="name" type="hidden" value="儿童 iPad" />
              </>
            ) : (
              <>
                <label>
                  家长账号
                  <input
                    name="username"
                    autoComplete="username"
                    required
                    minLength={2}
                    maxLength={40}
                  />
                </label>
                <label>
                  密码
                  <input
                    name="password"
                    type="password"
                    autoComplete={
                      authMode === "setup" || authMode === "register" ? "new-password" : "current-password"
                    }
                    required
                    minLength={authMode === "setup" || authMode === "register" ? 10 : 1}
                    maxLength={128}
                  />
                </label>
                {(authMode === "setup" || authMode === "register") && (
                  <small>密码至少10个字符，请妥善保存。</small>
                )}
              </>
            )}
            {authMode === "register" && <>
              <label>确认密码<input name="confirm_password" type="password" required minLength={10} maxLength={128} autoComplete="new-password" /></label>
              <section className="spaced" aria-label="试用说明">
                <strong>试用说明</strong>
                <p>当前免费试用，暂不设置结束日期。每个家庭的数据独立保存，使用一个家长账号管理一个孩子，爸爸妈妈可在各自设备登录同一账号。</p>
                <p>请妥善保管账号，不必填写孩子的学校、住址等信息。忘记账号密码、遇到问题，或需要停止试用、处理家庭数据，请联系邀请你的管理员。</p>
                <label style={{display:"flex",alignItems:"center",gap:8}}><input name="acceptedTrial" type="checkbox" required style={{width:"auto"}} />我已阅读并同意试用说明</label>
              </section>
            </>}
            <button className="primary full" disabled={busy}>
              {busy
                ? "正在连接…"
                : authMode === "pair"
                  ? "连接番茄小骑士"
                  : authMode === "setup" || authMode === "register"
                    ? "创建家庭"
                    : "进入家长管理"}
            </button>
          </form>
          {message && (
            <p role="alert" className="notice">
              {message}
            </p>
          )}
        </div>
        <p className="footnote">儿童设备配对后，只能使用儿童功能。</p>
      </main>
    );
  const parent = state.role === "parent",
    balance = state.family.balance;
  return (
    <div className={"app " + (parent ? "parent" : "child")}>
      {previewBar}
      <header>
        <a className="brand" href="#" onClick={(e) => e.preventDefault()}>
          <span className="brand-mark knight-mark">
            <img src="/tomato-knight.png" alt="番茄小骑士" />
          </span>
          <span>
            番茄小骑士<small>{parent ? "家长管理" : "专注出发，慢慢来也会很棒"}</small>
          </span>
        </a>
        <div className="header-right">
          <span
            className={"sync " + (!online || pending.length ? "waiting" : "")}
          >
            {pending.some((p) => p.error)
              ? "需要家长处理"
              : pending.length
                ? `${pending.length} 项待同步`
                : online
                  ? "已同步"
                  : "离线 · 本机保存"}
          </span>
          <button
            className="quiet"
            onClick={() => {
              if (parent) void logout();
              else {
                setChildExitError("");
                setChildExitOpen(true);
              }
            }}
          >
            退出
          </button>
        </div>
      </header>
      <nav>
        {((parent
          ? [
              ["tasks", "今日计划"],
              ["rewards", "奖励兑换"],
              ["records", "成长记录"],
              ...(state.savings?.enabled !== false ? [["savings", "时间储蓄罐"]] : []),
              ["settings", "设置"],
            ]
          : [
              ["tasks", "今日任务"],
              ["rewards", "我的奖励"],
              ...(state.savings?.enabled !== false ? [["savings", "时间储蓄罐"]] : []),
            ]) as Array<[string, string]>
        ).map(([key, title]) => (
          <button
            key={key}
            onClick={() => {
              setTab(key);
              setBatchOpen(false);
              setEditing(null);
              setRewardEdit(null);
              window.scrollTo({ top: 0, behavior: "smooth" });
            }}
            aria-current={tab === key ? "page" : undefined}
            className={tab === key ? "active" : ""}
          >
            {title}
          </button>
        ))}
      </nav>
      <main>
        {message && (
          <div className="notice" role="status">
            <span>{message}</span>
            <button
              className="quiet"
              aria-label="关闭提示"
              onClick={() => setMessage("")}
            >
              ×
            </button>
          </div>
        )}
        {tab === "savings" && state.savings && state.savings.enabled !== false && (
          <Savings
            data={state.savings}
            parent={parent}
            busy={busy}
            act={act}
            now={now}
            openDialog={setDialog}
          />
        )}
        {tab === "invites" && state.preview && <InvitationPreview />}
        {pending.some((p) => p.error) && (
          <section className="error-panel">
            <h3>有操作需要家长确认</h3>
            {pending
              .filter((p) => p.error)
              .map((p) => (
                <p key={p.body.request_id}>{p.error}</p>
              ))}
            <p>
              暂存操作未全部提交。请检查家长端记录，再决定是否放弃本机尚未同步的操作。
            </p>
            <button onClick={discard}>检查后放弃待同步操作</button>
          </section>
        )}
        {tab !== "savings" && tab !== "invites" && !(parent && tab === "settings") && (
          <div className="page-heading">
            <div>
              <p className="eyebrow">{dateLabel(parent ? date : state.date)}</p>
              <h1>
                {parent
                  ? `${state.family.nickname}的成长管理`
                  : `${state.family.nickname}，今天也一点点进步`}
              </h1>
              <p className="muted">
                {parent
                  ? "安排每日任务、核对奖励兑换与专注记录。"
                  : "先做一件小事，再给自己一个鼓掌。"}
              </p>
            </div>
            <div className="points">
              <div>
                <span>今日获得</span>
                <strong>
                  {state.todayPoints}
                  <small> 分</small>
                </strong>
              </div>
              <div>
                <span>{balance < 0 ? "待抵扣" : "可用积分"}</span>
                <strong>
                  {Math.abs(balance)}
                  <small> 分</small>
                </strong>
              </div>
            </div>
          </div>
        )}
        {tab === "tasks" &&
          (parent ? (
            <section className="surface">
              <div className="section-head">
                <h2>任务计划</h2>
                <div className="actions">
                  <input
                    aria-label="任务日期"
                    type="date"
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                  />
                  <button onClick={() => setCopyOpen(true)}>
                    复制某天任务
                  </button>
                  <button onClick={() => setBatchOpen(true)}>
                    批量添加任务
                  </button>
                  <button className="primary" onClick={() => setEditing({})}>
                    ＋ 添加任务
                  </button>
                </div>
              </div>
              {state.tasks.length === 0 ? (
                <div className="empty">
                  <span>📋</span>
                  <h3>今天还没有安排</h3>
                  <p>从一个小任务开始吧。</p>
                </div>
              ) : (
                state.tasks.map((t) => (
                  <div className="manage-row" key={t.id}>
                    <span className="task-icon">{t.icon}</span>
                    <div className="grow">
                      <strong>{t.title}</strong>
                      <p className="muted">
                        {t.suggested_start_time &&
                          t.suggested_start_time + " · "}
                        {t.estimated_seconds / 60}分钟 · {t.points}分 ·{" "}
                        {t.status === "completed" ? "已完成" : "待完成"}
                      </p>
                      <p className="task-focus" data-testid="task-focus">
                        已专注{" "}
                        <strong>
                          {durationLabel(taskFocusSeconds(t, now))}
                        </strong>
                        {" · "}
                        {t.focus_status === "running"
                          ? taskFocusSeconds(t, now) <
                            t.focus_seconds + t.focus_remaining_seconds
                            ? "正在专注"
                            : "本段已结束"
                          : t.focus_status === "paused"
                            ? "已暂停"
                            : t.focus_status === "finished"
                              ? "计时已结束"
                              : "未开始计时"}
                      </p>
                      {t.description && <p>{t.description}</p>}
                    </div>
                    <div className="actions">
                      {t.status === "completed" ? (
                        <button onClick={() => correction(t)}>
                          纠正误完成
                        </button>
                      ) : (
                        <>
                          <button onClick={() => setEditing(t)}>编辑</button>
                          <button
                            className="quiet"
                            onClick={() =>
                              setDialog({
                                kind: "confirm",
                                title: "取消任务",
                                message: `确认取消“${t.title}”？`,
                                confirmText: "确认取消",
                                onConfirm: async () => {
                                  await act("/tasks/" + t.id + "/cancel", {
                                    version: t.version,
                                  });
                                },
                              })
                            }
                          >
                            取消
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))
              )}
            </section>
          ) : (
            <div className="child-layout">
              <section className="surface task-list">
                <div className="section-head">
                  <h2>我的小计划</h2>
                  <span className="pill">
                    {state.tasks.filter((t) => t.status === "completed").length}{" "}
                    / {state.tasks.length} 完成
                  </span>
                </div>
                {!state.tasks.length ? (
                  <div className="empty">
                    <span>☀️</span>
                    <h3>今天还没有小任务</h3>
                    <p>和家长一起安排吧。</p>
                  </div>
                ) : (
                  state.tasks.map((t) => (
                    <button
                      className={
                        "task-card " +
                        (t.id === task?.id ? "chosen " : "") +
                        (t.status === "completed" ? "done" : "")
                      }
                      key={t.id}
                      onClick={() => {
                        if (f) {
                          setMessage("先结束当前计时，再换一个小任务。");
                          return;
                        }
                        setSelected(t.id);
                      }}
                    >
                      <span className="task-icon">{t.icon}</span>
                      <span className="grow">
                        <strong>{t.title}</strong>
                        <small>
                          {t.status === "completed"
                            ? t.pending
                              ? "完成待同步"
                              : "已经完成啦"
                            : `${t.suggested_start_time ? t.suggested_start_time + " · " : ""}预计 ${t.estimated_seconds / 60} 分钟 · ${t.points} 分`}
                        </small>
                      </span>
                      <span className="task-check">
                        {t.status === "completed" ? "✓" : "○"}
                      </span>
                    </button>
                  ))
                )}
                <div className="encouragement">
                  🌿　走神了也没关系，回来就好。
                </div>
              </section>
              <section className="surface focus-panel">
                <p className="eyebrow">
                  {f?.kind === "break" ? "休息一下" : "现在做这一件"}
                </p>
                <h2>
                  {f?.kind === "break"
                    ? "喝口水，伸个懒腰"
                    : task?.title ||
                      (f?.task_id
                        ? "计划有调整，请重置这一段"
                        : "准备好再开始")}
                </h2>
                {task?.description && f?.kind !== "break" && (
                  <p className="muted">{task.description}</p>
                )}
                <div
                  className={
                    "clock-ring " + (remaining === 0 ? "finished" : "")
                  }
                  style={
                    {
                      "--progress": `${f ? 100 * (1 - remaining / f.duration_seconds) : 0}%`,
                    } as React.CSSProperties
                  }
                >
                  <div>
                    <strong className="clock">
                      {String(Math.floor(remaining / 60)).padStart(2, "0")}
                      <span>:</span>
                      {String(remaining % 60).padStart(2, "0")}
                    </strong>
                    <p>
                      {f
                        ? remaining === 0
                          ? "这一段结束啦"
                          : f.status === "paused"
                            ? "暂停一下也可以"
                            : f.kind === "break"
                              ? "好好休息"
                              : "专心做一小步"
                        : "准备好了就开始"}
                    </p>
                  </div>
                </div>
                {!f && (
                  <label className="duration">
                    这一段{" "}
                    <select
                      value={duration}
                      onChange={(e) => setDuration(Number(e.target.value))}
                    >
                      {[5, 10, 15, 20, 25, 30].map((n) => (
                        <option key={n} value={n}>
                          {n}分钟
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {f && remaining === 0 && (
                  <div className="timer-finish-card">
                    <strong>
                      {f.kind === "focus"
                        ? "这一段结束啦！你又完成了一小步。"
                        : "休息结束啦，准备好了吗？"}
                    </strong>
                    <p>看看现在的状态，接下来由你选择。</p>
                    <div className="term-buttons">
                      <button
                        disabled={busy || task?.status !== "todo"}
                        onClick={async () => {
                          if (await focusAction("finish")) await start();
                        }}
                      >
                        继续一小段
                      </button>
                      <button
                        disabled={busy}
                        onClick={async () => {
                          if (await focusAction("finish")) await start("break");
                        }}
                      >
                        休息 3 分钟
                      </button>
                    </div>
                    <p className="fine">
                      休息也很重要，不用为了存时间一直计时。
                    </p>
                  </div>
                )}
                <div className="focus-actions">
                  {!f ? (
                    <button
                      className="primary"
                      disabled={busy || task?.status !== "todo"}
                      onClick={() => start()}
                    >
                      ▶ 开始专注
                    </button>
                  ) : remaining > 0 ? (
                    <button
                      className="primary"
                      disabled={busy || (f.kind === "focus" && !task)}
                      onClick={() =>
                        focusAction(f.status === "running" ? "pause" : "resume")
                      }
                    >
                      {f.status === "running"
                        ? "Ⅱ 暂停"
                        : f.kind === "break"
                          ? "▶ 继续休息"
                          : "▶ 继续"}
                    </button>
                  ) : (
                    <button
                      className="primary"
                      disabled={busy}
                      onClick={() => focusAction("finish")}
                    >
                      结束这一段
                    </button>
                  )}
                  <button
                    disabled={
                      busy ||
                      !task ||
                      task.status === "completed" ||
                      f?.kind === "break"
                    }
                    onClick={complete}
                  >
                    ✓ 我完成了
                  </button>
                </div>
                <div className="actions center">
                  {f ? (
                    <button
                      className="quiet"
                      onClick={() =>
                        setDialog({
                          kind: "confirm",
                          title: "重置计时",
                          message: "结束并重置当前阶段？已有计时记录会保留。",
                          confirmText: "确认重置",
                          onConfirm: async () => {
                            await focusAction("abandon");
                          },
                        })
                      }
                    >
                      重置计时
                    </button>
                  ) : (
                    <button className="quiet" onClick={() => start("break")}>
                      休息3分钟
                    </button>
                  )}
                </div>
                <p className="muted">提前完成也可以，不用等到计时结束。</p>
                <p className="fine">
                  休眠回来会校正时间；锁屏提示音可能无法播放。
                </p>
              </section>
            </div>
          ))}
        {tab === "rewards" && (
          <>
            <section className="surface">
              <div className="section-head">
                <div>
                  <h2>{parent ? "奖励清单" : "和家人在一起的小期待"}</h2>
                  <p className="muted">申请后由家长确认，确认时才扣积分。</p>
                </div>
                {parent && (
                  <button className="primary" onClick={() => setRewardEdit({})}>
                    ＋ 添加奖励
                  </button>
                )}
              </div>
              <div className="reward-grid">
                {state.rewards.map((r) => {
                  const bal = Number(state.family.balance);
                  const cost = Number(r.cost);
                  const shortfall = Math.max(0, cost - bal);
                  const pct = Math.min(100, Math.round((bal / Math.max(1, cost)) * 100));
                  const isPending = state.redemptions.some(
                    (x) => x.reward_id === r.id && x.status === "pending",
                  );
                  const canRedeem = !parent && r.active && shortfall === 0 && !isPending;
                  return (
                  <article className={`reward-card${canRedeem ? " reward-ready" : ""}`} key={r.id}>
                    <RewardIcon icon={r.icon} cost={Number(r.cost)} />
                    <h3>{r.title}</h3>
                    <p className="muted">
                      {r.description || "一起约好享受这段时光"}
                    </p>
                    <strong className="reward-price">
                      {r.cost} <small>积分</small>
                      {!r.active && " · 已下架"}
                    </strong>
                    {!parent && (
                      <div className="reward-progress">
                        <div className="reward-progress-head">
                          <span>
                            {shortfall > 0
                              ? `还差 ${shortfall} 积分`
                              : "积分已够，可以兑换！"}
                          </span>
                          <strong>
                            {Math.min(bal, cost)} / {cost} 分
                          </strong>
                        </div>
                        <div
                          className="reward-progress-track"
                          role="progressbar"
                          aria-valuenow={Math.min(bal, cost)}
                          aria-valuemin={0}
                          aria-valuemax={cost}
                          aria-label={`${r.title}积分进度`}
                        >
                          <div
                            className="reward-progress-fill"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    )}
                    {parent ? (
                      <button onClick={() => setRewardEdit(r)}>编辑奖励</button>
                    ) : (
                      <button
                        className={canRedeem ? "primary" : ""}
                        disabled={busy || isPending || shortfall > 0 || !r.active}
                        onClick={() => {
                          const error = rewardRequestError(bal, cost);
                          if (error) {
                            setDialog({
                              kind: "alert",
                              title: "积分还不够哦",
                              message: error,
                            });
                            return;
                          }
                          setDialog({
                            kind: "confirm",
                            title: `申请兑换“${r.title}”`,
                            message: `需要家长确认后扣 ${r.cost} 分。`,
                            confirmText: "发送申请",
                            onConfirm: async () => {
                              await act("/rewards/" + r.id + "/request");
                            },
                          });
                        }}
                      >
                        {isPending
                          ? "等待家长确认"
                          : !r.active
                            ? "已下架"
                            : shortfall > 0
                              ? `还差 ${shortfall} 积分`
                              : "我想兑换"}
                      </button>
                    )}
                  </article>
                  );
                })}
                {!state.rewards.length && (
                  <p className="empty">家长还没有添加奖励，一起商量一个吧。</p>
                )}
              </div>
            </section>
            <section className="surface spaced">
              <h2>兑换记录</h2>
              {(() => {
                const pendingRedemptions = state.redemptions.filter((r) => r.status === "pending");
                const historyRedemptions = state.redemptions.filter((r) => r.status !== "pending");
                const renderRow = (r: Row) => (
                  <div className="manage-row" key={r.id}>
                    <div className="grow">
                      <strong>
                        {r.title} · {r.cost}分
                      </strong>
                      <p className="muted">
                        {stamp(r.created_at)} ·{" "}
                        {
                          {
                            pending: "等待确认",
                            confirmed: "已兑换",
                            rejected: "未兑换",
                            refunded: "积分已退回",
                          }[r.status as string]
                        }
                      </p>
                    </div>
                    {parent && r.status === "pending" && (
                      <div className="actions">
                        <button
                          className="primary"
                          disabled={busy}
                          onClick={() =>
                            setDialog({
                              kind: "confirm",
                              title: `确认兑换“${r.title}”`,
                              message: `当前 ${balance} 分，扣 ${r.cost} 分，兑换后 ${balance - r.cost} 分。`,
                              confirmText: "确认兑换",
                              onConfirm: async () => {
                                await act("/redemptions/" + r.id + "/confirm");
                              },
                            })
                          }
                        >
                          确认兑换
                        </button>
                        <button
                          onClick={() =>
                            setDialog({
                              kind: "confirm",
                              title: "暂不兑换",
                              message: "不兑换这次申请？不会扣分。",
                              confirmText: "确认不兑换",
                              onConfirm: async () => {
                                await act("/redemptions/" + r.id + "/reject");
                              },
                            })
                          }
                        >
                          不兑换
                        </button>
                      </div>
                    )}
                    {parent && r.status === "confirmed" && (
                      <button
                        onClick={() =>
                          setDialog({
                            kind: "prompt",
                            title: "退回积分",
                            message: `退回“${r.title}”扣除的 ${r.cost} 分（会保留记录）。`,
                            label: "退回原因",
                            placeholder: "例如：临时改期未兑换",
                            maxLength: 300,
                            confirmText: "确认退回",
                            onSubmit: async (reason) => {
                              await act("/redemptions/" + r.id + "/refund", {
                                reason,
                              });
                            },
                          })
                        }
                      >
                        退回积分
                      </button>
                    )}
                  </div>
                );
                return (
                  <>
                    {pendingRedemptions.map(renderRow)}
                    {historyRedemptions.length > 0 && (
                      <MonthAccordion
                        items={historyRedemptions}
                        getDate={(r) => r.created_at}
                        renderItem={renderRow}
                      />
                    )}
                  </>
                );
              })()}
              {!state.redemptions.length && (
                <p className="muted spaced">还没有兑换记录。</p>
              )}
            </section>
          </>
        )}
        {tab === "records" && parent && (
          <>
            <section className="surface spaced">
              <h2>⭐ 额外奖励</h2>
              <p className="muted">
                不占每日任务积分上限。写下值得鼓励的事，让孩子知道为什么获得奖励。
              </p>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const form = e.currentTarget;
                  const fd = new FormData(form);
                  const amount = Number(fd.get("amount"));
                  const reason = String(fd.get("reason") || "").trim();
                  if (!reason) return;
                  setDialog({
                    kind: "confirm",
                    title: "确认额外奖励",
                    message: `奖励 ${amount} 分：${reason}？`,
                    confirmText: "确认奖励",
                    onConfirm: async () => {
                      if (await act("/bonus", { amount, reason })) form.reset();
                    },
                  });
                }}
              >
                <label>
                  奖励积分
                  <input
                    name="amount"
                    type="number"
                    min={1}
                    max={200}
                    defaultValue={2}
                    required
                  />
                </label>
                <label>
                  奖励原因
                  <input
                    name="reason"
                    maxLength={200}
                    placeholder="例如：遇到难题没有放弃"
                    required
                  />
                </label>
                <button className="primary spaced" disabled={busy}>
                  确认奖励积分
                </button>
              </form>
            </section>
            <section className="surface">
              <div className="section-head">
                <h2>积分流水</h2>
                <a className="button" href="/api/export" download>
                  导出全部数据
                </a>
              </div>
              <div className="actions">
                <a
                  className="button"
                  href="/api/export.csv?type=ledger"
                  download
                >
                  积分表格
                </a>
                <a
                  className="button"
                  href="/api/export.csv?type=tasks"
                  download
                >
                  任务表格
                </a>
                <a
                  className="button"
                  href="/api/export.csv?type=redemptions"
                  download
                >
                  兑换表格
                </a>
              </div>
              <p className="muted">
                这里显示最近100条（按月折叠），完整历史可导出。误操作纠正会保留原记录。
              </p>
              {state.ledger.length > 0 && (
                <MonthAccordion
                  items={state.ledger}
                  getDate={(l) => l.business_date || l.created_at}
                  summaryExtra={(items) => {
                    const sum = items.reduce((acc, x) => acc + Number(x.amount || 0), 0);
                    return `净变动 ${sum > 0 ? "+" : ""}${sum} 分`;
                  }}
                  renderItem={(l) => (
                    <div className="manage-row" key={l.id}>
                      <div className="grow">
                        <strong>{l.description}</strong>
                        <p className="muted">
                          {stamp(l.created_at)} · 计分日期 {l.business_date}
                        </p>
                      </div>
                      <strong className={l.amount >= 0 ? "positive" : "negative"}>
                        {l.amount > 0 ? "+" : ""}
                        {l.amount}分
                      </strong>
                      {l.kind === "bonus" &&
                        (l.reversed ? (
                          <span className="muted">已撤销</span>
                        ) : (
                          <button
                            disabled={busy}
                            onClick={() =>
                              setDialog({
                                kind: "prompt",
                                title: "撤销额外奖励",
                                message: `撤销这笔 ${l.amount} 分额外奖励（会保留原记录）。`,
                                label: "撤销原因",
                                placeholder: "例如：录重了",
                                maxLength: 200,
                                confirmText: "确认撤销",
                                onSubmit: async (reason) => {
                                  await act(`/bonus/${l.source_id}/revoke`, {
                                    reason,
                                  });
                                },
                              })
                            }
                          >
                            撤销奖励
                          </button>
                        ))}
                    </div>
                  )}
                />
              )}
            </section>
            <section className="surface spaced">
              <h2>专注与休息记录</h2>
              <p className="muted">记录计时器运行情况（按月折叠），不代表实际专注程度。</p>
              {!!state.focusHistory?.length && (
                <MonthAccordion
                  items={state.focusHistory}
                  getDate={(f) => f.started_at}
                  renderItem={(f) => (
                    <div className="manage-row" key={f.id}>
                      <span>
                        {stamp(f.started_at)} ·{" "}
                        {f.kind === "break" ? "休息" : f.task_title || "专注任务"}
                      </span>
                      <span>
                        {durationLabel(focusElapsedSeconds(f, now))} ·{" "}
                        {
                          {
                            running: "进行中",
                            paused: "已暂停",
                            finished: "已结束",
                            abandoned: "已重置",
                          }[
                            f.status === "running" &&
                            focusRemainingSeconds(f, now) === 0
                              ? "finished"
                              : (f.status as string)
                          ]
                        }
                      </span>
                    </div>
                  )}
                />
              )}
            </section>
            <section className="surface spaced">
              <h2>操作记录</h2>
              {!!state.audit?.length && (
                <MonthAccordion
                  items={state.audit}
                  getDate={(a) => a.created_at}
                  renderItem={(a) => (
                    <details key={a.id} className="audit">
                      <summary>
                        {stamp(a.created_at)} · {a.actor_name || "历史操作"} ·{" "}
                        {a.action}
                      </summary>
                      <pre>{JSON.stringify(a.details, null, 2)}</pre>
                    </details>
                  )}
                />
              )}
            </section>
          </>
        )}
        {tab === "settings" && parent && (
          <div className="settings-grid">
            <section className="surface">
              <h2>连接儿童 iPad</h2>
              <p className="muted">
                在 iPad 打开同一网址，选择“儿童设备配对”。
              </p>
              <button
                className="primary spaced"
                onClick={async () => {
                  try {
                    const r = await api(
                      "/pairing-code",
                      { request_id: crypto.randomUUID() },
                      identityHeaders(),
                    );
                    setPairCode(r.code);
                  } catch (e: any) {
                    setMessage(e.message);
                  }
                }}
              >
                生成配对码
              </button>
              {pairCode && <p className="pair-code">{pairCode}</p>}
              <p className="muted spaced">
                配对码没有时间限制，使用一次后失效；重新生成会替换旧码，已配对的设备不受影响。
              </p>
              {(() => {
                const activeDevices = (state.devices || []).filter((d) => !d.revoked);
                const revokedDevices = (state.devices || []).filter((d) => d.revoked);
                return (
                  <>
                    {activeDevices.map((d) => (
                      <div className="manage-row" key={d.id}>
                        <div className="grow">
                          <strong>{d.name}</strong>
                          <p className="muted">
                            已连接{d.created_at ? ` · ${stamp(d.created_at)}` : ""}
                          </p>
                        </div>
                        <button
                          onClick={() =>
                            setDialog({
                              kind: "confirm",
                              title: "撤销儿童设备",
                              message: "撤销这台儿童设备？它需要重新配对才能使用。",
                              confirmText: "确认撤销",
                              onConfirm: async () => {
                                await act("/devices/" + d.id + "/revoke");
                              },
                            })
                          }
                        >
                          撤销
                        </button>
                      </div>
                    ))}
                    {revokedDevices.length > 0 && (
                      <details className="month-group spaced">
                        <summary className="month-summary">
                          <strong>历史连接记录（已撤销）</strong>
                          <span className="muted">共 {revokedDevices.length} 条</span>
                        </summary>
                        <div className="month-body">
                          {revokedDevices.map((d) => (
                            <div className="manage-row" key={d.id}>
                              <div className="grow">
                                <span>{d.name}</span>
                                <p className="muted">
                                  已撤销{d.created_at ? ` · 连接于 ${stamp(d.created_at)}` : ""}
                                </p>
                              </div>
                            </div>
                          ))}
                        </div>
                      </details>
                    )}
                  </>
                );
              })()}
            </section>
            <section className="surface">
              <h2>家庭设置</h2>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const fd = new FormData(e.currentTarget);
                  await act("/settings", {
                    nickname: fd.get("nickname"),
                    daily_cap: Number(fd.get("daily_cap")),
                  });
                }}
              >
                <label>
                  孩子昵称
                  <input
                    name="nickname"
                    defaultValue={state.family.nickname}
                    required
                    maxLength={30}
                  />
                </label>
                <label>
                  每日任务积分上限
                  <input
                    name="daily_cap"
                    type="number"
                    defaultValue={state.family.daily_cap}
                    required
                    min={0}
                    max={200}
                  />
                </label>
                <p className="muted">
                  达到上限仍可完成任务，不再累计当日任务积分。
                </p>
                <button className="primary spaced" disabled={busy}>
                  保存设置
                </button>
              </form>
            </section>
            <SavingsSettingsCard
              family={state.family}
              savings={state.savings}
              busy={busy}
              act={act}
            />
          </div>
        )}
      </main>
      <footer>
        {parent
          ? "番茄小骑士 · 家长管理端"
          : "🍅 小小的进步，也值得给自己鼓掌！"}
        {parent && (
          <span>
            每日任务积分上限 {state.family.daily_cap} 分 · 专注时间与任务积分分开计算
          </span>
        )}
      </footer>
      {childExitOpen && !parent && (
        <div
          className="modal-shade"
          role="dialog"
          aria-modal="true"
          aria-label="家长验证退出"
          onClick={(e) => {
            if (e.target === e.currentTarget && !childExitBusy)
              setChildExitOpen(false);
          }}
        >
          <section className="modal">
            <div className="section-head">
              <h2>🛡️ 番茄小骑士提醒</h2>
              <button
                aria-label="关闭"
                disabled={childExitBusy}
                onClick={() => setChildExitOpen(false)}
              >
                ×
              </button>
            </div>
            <p className="muted">
              退出后这台设备会断开连接，需要爸爸妈妈重新配对才能继续使用哦！请把设备交给爸爸或妈妈，输入家长账号密码确认退出。
            </p>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (childExitBusy) return;
                const form = e.currentTarget;
                const pwd = String(new FormData(form).get("password") || "");
                if (!pwd) {
                  setChildExitError("请爸爸妈妈输入家长密码哦");
                  return;
                }
                setChildExitBusy(true);
                setChildExitError("");
                try {
                  await api("/child/verify-exit", { password: pwd });
                  form.reset();
                  announceIdentity();
                  if (FAMILY_MODE) clearIdentity();
                  else await clearCache();
                  setState(null);
                  stateRef.current = null;
                  setTab("tasks");
                  setInitialized(true);
                } catch (err: any) {
                  setChildExitError(err.message || "验证失败，请重试");
                } finally {
                  setChildExitBusy(false);
                }
              }}
            >
              <label>
                家长密码
                <input
                  name="password"
                  type="password"
                  required
                  maxLength={128}
                  autoComplete="current-password"
                  disabled={childExitBusy}
                  placeholder="请由爸爸或妈妈输入家长密码"
                />
              </label>
              {childExitError && (
                <p role="alert" className="notice">
                  {childExitError}
                </p>
              )}
              <div className="actions spaced">
                <button
                  type="button"
                  className="primary"
                  disabled={childExitBusy}
                  onClick={() => setChildExitOpen(false)}
                >
                  继续留在番茄小骑士
                </button>
                <button
                  type="submit"
                  className="quiet"
                  disabled={childExitBusy}
                >
                  {childExitBusy ? "正在验证…" : "家长验证并退出"}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
      {editing && (
        <div className="modal-shade">
          <section
            role="dialog"
            aria-modal="true"
            aria-label="编辑任务"
            className="modal"
          >
            <div className="section-head">
              <h2>{editing.id ? "编辑任务" : "添加小任务"}</h2>
              <button aria-label="关闭" onClick={() => setEditing(null)}>
                ×
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const fd = new FormData(e.currentTarget);
                const b = {
                  ...Object.fromEntries(fd),
                  suggested_start_time: editing.suggested_start_time || "",
                  estimated_seconds: editing.estimated_seconds || 900,
                  points: Number(fd.get("points")),
                  sort_order: Number(fd.get("sort_order")),
                  version: editing.version,
                };
                if (
                  await act(
                    editing.id ? "/tasks/" + editing.id + "/edit" : "/tasks",
                    b,
                  )
                )
                  setEditing(null);
              }}
            >
              <label>
                任务名称
                <input
                  name="title"
                  required
                  maxLength={80}
                  defaultValue={editing.title || ""}
                  placeholder="例如：数学第1面"
                />
              </label>
              <div className="form-grid">
                <label>
                  类别
                  <select
                    name="category"
                    defaultValue={editing.category || "学习"}
                  >
                    {["学习", "生活", "自理", "其他"].map((x) => (
                      <option key={x}>{x}</option>
                    ))}
                  </select>
                </label>
                <label>
                  图标
                  <select name="icon" defaultValue={editing.icon || "📚"}>
                    {["📚", "🧮", "🔤", "🎨", "🏃", "🎹", "🪥", "🎒", "⭐"].map((x) => (
                      <option key={x}>{x}</option>
                    ))}
                  </select>
                </label>
                <label>
                  日期
                  <input
                    name="scheduled_date"
                    type="date"
                    required
                    defaultValue={editing.scheduled_date || date}
                  />
                </label>
                <label>
                  完成积分
                  <input
                    name="points"
                    type="number"
                    required
                    min={0}
                    max={200}
                    defaultValue={editing.points ?? 2}
                  />
                </label>
              </div>
              <label>
                排序（小的在前）
                <input
                  name="sort_order"
                  type="number"
                  min={0}
                  max={999}
                  defaultValue={editing.sort_order ?? state.tasks.length}
                />
              </label>
              <label>
                给孩子的小提示
                <textarea
                  name="description"
                  maxLength={500}
                  defaultValue={editing.description || ""}
                />
              </label>
              <button className="primary full" disabled={busy}>
                保存任务
              </button>
            </form>
          </section>
        </div>
      )}
      {rewardEdit && (
        <div className="modal-shade">
          <section
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-label="编辑奖励"
          >
            <div className="section-head">
              <h2>{rewardEdit.id ? "编辑奖励" : "添加奖励"}</h2>
              <button aria-label="关闭" onClick={() => setRewardEdit(null)}>
                ×
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const fd = new FormData(e.currentTarget);
                if (
                  await act(
                    rewardEdit.id
                      ? "/rewards/" + rewardEdit.id + "/edit"
                      : "/rewards",
                    {
                      title: fd.get("title"),
                      description: fd.get("description"),
                      cost: Number(fd.get("cost")),
                      active: fd.get("active") === "on",
                      icon: String(fd.get("icon") || ""),
                      version: rewardEdit.version,
                    },
                  )
                )
                  setRewardEdit(null);
              }}
            >
              <label>
                奖励名称
                <input
                  name="title"
                  required
                  maxLength={80}
                  defaultValue={rewardEdit.title || ""}
                />
              </label>
              <div className="reward-icon-field">
                <span className="field-label">礼品图标</span>
                <input
                  type="hidden"
                  name="icon"
                  value={resolveRewardIcon(rewardEdit.icon, Number(rewardEdit.cost || 30))}
                />
                <div className="reward-icon-picker" role="radiogroup" aria-label="选择礼品图标">
                  {REWARD_ICONS.map((opt) => {
                    const selected =
                      resolveRewardIcon(rewardEdit.icon, Number(rewardEdit.cost || 30)) === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        className={`reward-icon-option${selected ? " selected" : ""}`}
                        onClick={() => setRewardEdit({ ...rewardEdit, icon: opt.id })}
                      >
                        <RewardIcon icon={opt.id} />
                        <span>{opt.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <label>
                所需积分
                <input
                  name="cost"
                  type="number"
                  required
                  min={1}
                  max={100000}
                  defaultValue={rewardEdit.cost || 30}
                />
              </label>
              <label>
                说明
                <textarea
                  name="description"
                  maxLength={500}
                  defaultValue={rewardEdit.description || ""}
                />
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  name="active"
                  defaultChecked={rewardEdit.active ?? true}
                />
                显示在孩子的奖励列表
              </label>
              <button className="primary full" disabled={busy}>
                保存奖励
              </button>
            </form>
          </section>
        </div>
      )}
      {batchOpen && (
        <BatchTasksModal
          defaultDate={date}
          busy={busy}
          onClose={() => setBatchOpen(false)}
          onConfirm={async (scheduledDate: string, items: BatchTaskDraft[]) => {
            const baseOrder = state.tasks.length;
            let added = 0;
            for (let i = 0; i < items.length; i++) {
              const item = items[i];
              const ok = await act("/tasks", {
                title: item.title.trim(),
                category: item.category,
                icon: item.icon,
                description: item.description,
                scheduled_date: scheduledDate,
                suggested_start_time: "",
                estimated_seconds: 900,
                points: item.points,
                sort_order: baseOrder + i,
              });
              if (!ok) return false;
              added++;
            }
            setMessage(`已批量添加 ${added} 条任务`);
            return true;
          }}
        />
      )}
      <CopyTasksDialog
        open={copyOpen}
        targetDate={date}
        busy={busy}
        onClose={() => setCopyOpen(false)}
        onConfirm={async (from) => act("/tasks/copy", { from, to: date })}
      />
      <AppDialog
        dialog={dialog}
        busy={busy}
        onClose={() => setDialog(null)}
      />
    </div>
  );
}
createRoot(document.getElementById("root")!).render(
  FAMILY_MODE && location.pathname === "/admin"
    ? <PlatformAdmin />
    : FAMILY_MODE
      ? <FamilyEntry><App /></FamilyEntry>
      : <App />
);
if ("serviceWorker" in navigator)
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
