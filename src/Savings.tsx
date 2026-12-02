import React from "react";
import { MonthAccordion } from "./MonthGroups";
import type { DialogConfig } from "./Dialogs";

type Row = Record<string, any>;
const mins = (seconds: number) =>
  Math.floor(Number(seconds) / 60).toLocaleString("zh-CN");
const exact = (seconds: number) =>
  `${seconds < 0 ? "−" : ""}${Math.floor(Math.abs(Number(seconds)) / 60)}分${Math.abs(Number(seconds)) % 60 ? `${Math.abs(Number(seconds)) % 60}秒` : ""}`;
const when = (date: string) =>
  new Date(date).toLocaleString("zh-CN", {
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Shanghai",
  });

function termTotalDays(t: Row, fallback: number) {
  if (!t?.started_at || !t?.matures_at) return fallback;
  const days = Math.round(
    (new Date(t.matures_at).getTime() - new Date(t.started_at).getTime()) /
      86400000,
  );
  return Math.max(1, days || fallback);
}

export function Savings({
  data,
  parent,
  busy,
  act,
  now,
  openDialog,
}: {
  data: Row;
  parent: boolean;
  busy: boolean;
  act: (path: string, body?: Row) => Promise<boolean>;
  now: number;
  openDialog: (dialog: DialogConfig) => void;
}) {
  const terms: Row[] = Array.isArray(data.terms)
    ? data.terms
    : data.term
      ? [data.term]
      : [];
  const [gameMinutes, setGameMinutes] = React.useState<5 | 10 | 15>(5);
  const [depositMinutes, setDepositMinutes] = React.useState<30 | 60 | 90>(30);
  const [childConfirm, setChildConfirm] = React.useState<{
    title: string;
    message: string;
    cta: string;
    payload: Row;
  } | null>(null);

  const rewardLabel = String(data.rewardLabel || "游戏时间");
  const exchangeRatio = Number(data.exchangeRatio ?? 6);
  const termEnabled = data.termEnabled !== false;
  const termDays = Number(data.termDays ?? 30);
  const autoCredit = Boolean(data.autoCredit);

  const labels: Row = {
    redeem: `兑换${rewardLabel}`,
    deposit: "存入定期",
    renew: `本息全部续存 ${termDays} 天`,
    withdraw: "取回定期",
  };

  const pending = data.pending.length > 0;
  const availSeconds = Number(data.seconds || 0);
  const weeklyLimit = Number(data.weeklyLimit ?? 30);
  const weeklyRemaining = Number(data.weeklyRemaining ?? 0);

  const gameNeedFocusMin = gameMinutes * exchangeRatio;
  const gameNeedSeconds = gameNeedFocusMin * 60;
  const gameShortfallMin = Math.max(
    0,
    Math.ceil((gameNeedSeconds - availSeconds) / 60),
  );
  const canRedeemGame =
    weeklyLimit > 0 &&
    availSeconds >= gameNeedSeconds &&
    weeklyRemaining >= gameMinutes;

  const depositNeedSeconds = depositMinutes * 60;
  const depositShortfallMin = Math.max(
    0,
    Math.ceil((depositNeedSeconds - availSeconds) / 60),
  );
  const canDeposit =
    termEnabled && terms.length < 3 && availSeconds >= depositNeedSeconds;

  const reviews = (data.reviews || []).filter((r: Row) => r.factor === null);
  const reviewed = (data.reviews || []).filter((r: Row) => r.factor !== null);
  const showTermSection = termEnabled || terms.length > 0;

  const childRequest = (
    kind: "redeem" | "deposit" | "renew" | "withdraw",
    extra: { minutes?: 30 | 60 | 90; game_minutes?: 5 | 10 | 15; term?: Row } = {},
  ) => {
    if (kind === "redeem") {
      const gm = extra.game_minutes || gameMinutes;
      const needMin = gm * exchangeRatio;
      const needSec = needMin * 60;
      if (weeklyLimit === 0) {
        openDialog({
          kind: "alert",
          title: "当前暂不可兑换",
          message: `本周${rewardLabel}上限已设为 0 分钟，当前专注时间会保留在储蓄罐里。`,
        });
        return;
      }
      if (weeklyRemaining < gm) {
        openDialog({
          kind: "alert",
          title: "本周额度不够啦",
          message: `本周剩余${rewardLabel}额度不足（仅剩 ${weeklyRemaining} 分钟）。`,
        });
        return;
      }
      if (availSeconds < needSec) {
        openDialog({
          kind: "alert",
          title: "专注时间还不够哦",
          message: `兑换 ${gm} 分钟${rewardLabel}需要 ${needMin} 分钟可用专注时间，目前还差 ${Math.ceil((needSec - availSeconds) / 60)} 分钟。`,
        });
        return;
      }
      openDialog({
        kind: "confirm",
        title: `申请兑换 ${gm} 分钟${rewardLabel}`,
        message: `需要爸爸妈妈确认，确认后扣除 ${needMin} 分钟可用专注时间。`,
        confirmText: "发送申请",
        onConfirm: async () => {
          await act("/savings/request", { kind: "redeem", game_minutes: gm });
        },
      });
      return;
    }
    if (kind === "deposit") {
      const dm = extra.minutes || depositMinutes;
      setChildConfirm({
        title: "🛡️ 番茄小骑士为你点赞！",
        message: `真棒！你决定把 ${dm} 分钟专注时间存进 ${termDays} 天定期，耐心等待 ${termDays} 天后，它会悄悄翻倍变成 ${dm * 2} 分钟哦！准备好存入了吗？`,
        cta: `确认存入 ${dm} 分钟`,
        payload: { kind: "deposit", minutes: dm },
      });
      return;
    }
    if (kind === "renew" && extra.term) {
      setChildConfirm({
        title: "🌟 让时间继续长大！",
        message: `你真有耐心！把到期后的 ${mins(extra.term.principal * 2)} 分钟全部再存 ${termDays} 天，下次到期会变成 ${mins(extra.term.principal * 4)} 分钟哦！`,
        cta: `确认全部再存 ${termDays} 天`,
        payload: { kind: "renew", term_id: extra.term.id },
      });
      return;
    }
    if (kind === "withdraw" && extra.term) {
      const days = termTotalDays(extra.term, termDays);
      setChildConfirm({
        title: "🎉 恭喜到期翻倍啦！",
        message: `这笔定期已经存满 ${days} 天，翻倍变成了 ${mins(extra.term.principal * 2)} 分钟！确认直接取回到可用专注余额吗？`,
        cta: `确认取回 ${mins(extra.term.principal * 2)} 分钟`,
        payload: { kind: "withdraw", term_id: extra.term.id },
      });
    }
  };

  const parentDirect = (
    kind: "redeem" | "deposit" | "renew" | "withdraw",
    extra: { minutes?: 30 | 60 | 90; game_minutes?: 5 | 10 | 15; term?: Row } = {},
  ) => {
    let title = "";
    let confirmMsg = "";
    const payload: Row = { kind };
    if (kind === "redeem") {
      const gm = extra.game_minutes || gameMinutes;
      const needMin = gm * exchangeRatio;
      payload.game_minutes = gm;
      title = `帮孩子兑换 ${gm} 分钟${rewardLabel}`;
      confirmMsg = `将立即扣除 ${needMin} 分钟可用专注时间，并计入本周${rewardLabel}额度。`;
    } else if (kind === "deposit") {
      const dm = extra.minutes || depositMinutes;
      payload.minutes = dm;
      title = `帮孩子存入 ${dm} 分钟定期`;
      confirmMsg = `将立即冻结 ${dm} 分钟可用专注时间，满 ${termDays} 天后翻倍为 ${dm * 2} 分钟。`;
    } else if (kind === "renew" && extra.term) {
      payload.term_id = extra.term.id;
      title = `帮孩子续存 ${termDays} 天`;
      confirmMsg = `续存后本金为 ${mins(extra.term.principal * 2)} 分钟，满期可得 ${mins(extra.term.principal * 4)} 分钟。`;
    } else if (kind === "withdraw" && extra.term) {
      payload.term_id = extra.term.id;
      const isMatured = extra.term.status === "matured";
      title = isMatured ? "帮孩子取回到期定期" : "提前取出进行中的定期";
      confirmMsg = isMatured
        ? `将退回 ${mins(extra.term.principal * 2)} 分钟本息到可用专注余额。`
        : `将退回本期本金 ${exact(extra.term.principal)} 到可用专注余额，不发放本期翻倍奖励。`;
    }
    if (confirmMsg) {
      openDialog({
        kind: "confirm",
        title,
        message: confirmMsg,
        confirmText: "确认操作",
        onConfirm: async () => {
          await act("/savings/parent-action", payload);
        },
      });
    }
  };

  const review = (r: Row, factor: number) => {
    const actionLabel = ["本次不存入", "存入一半", "全额存入"][factor];
    if (r.factor !== null) {
      openDialog({
        kind: "prompt",
        title: "纠正专注复评",
        message: `这段专注 ${exact(r.elapsed)}，将调整为「${actionLabel}」（原记录会保留）。`,
        label: "纠正原因",
        placeholder: "例如：核对后确认专注情况",
        confirmText: "确认纠正",
        onSubmit: async (reason) => {
          await act(`/savings/review/${r.id}`, {
            factor,
            version: r.review_version || 0,
            reason,
          });
        },
      });
      return;
    }
    openDialog({
      kind: "confirm",
      title: "确认专注复评",
      message: `这段专注 ${exact(r.elapsed)}，确定「${actionLabel}」？`,
      confirmText: actionLabel,
      onConfirm: async () => {
        await act(`/savings/review/${r.id}`, {
          factor,
          version: r.review_version || 0,
          reason: "",
        });
      },
    });
  };

  const renderPendingLabel = (r: Row) => {
    const p = Number(r.principal || 1800);
    if (r.kind === "redeem") {
      const rm = Number(r.reward_minutes || Math.max(1, Math.round(p / 360)));
      return `兑换 ${rm} 分钟${rewardLabel}`;
    }
    if (r.kind === "deposit") return `存入 ${Math.floor(p / 60)} 分钟定期`;
    return labels[r.kind];
  };

  const historySection = (
    <section className="surface savings-history">
      <h2>储蓄小记</h2>
      {!data.history.length ? (
        <p className="muted">第一笔时间存入后，记录就会出现在这里。</p>
      ) : (
        <MonthAccordion
          items={data.history}
          getDate={(h: Row) => h.created_at}
          renderItem={(h: Row) => (
            <div className="manage-row" key={h.id}>
              <div className="grow">
                <strong>{h.description}</strong>
                <p className="muted">
                  {h.actor} · {when(h.created_at)}
                </p>
              </div>
              <span className={Number(h.seconds) < 0 ? "negative" : "positive"}>
                {h.kind === "renew"
                  ? "续存 "
                  : Number(h.seconds) > 0
                    ? "+"
                    : ""}
                {exact(Number(h.seconds))}
              </span>
            </div>
          )}
        />
      )}
    </section>
  );

  // ================= PARENT MANAGEMENT VIEW =================
  if (parent) {
    const todoCount = data.pending.length + reviews.length;
    return (
      <div className="savings-page parent-savings">
        <div className="savings-heading">
          <div>
            <span className="eyebrow">家长管理 · 专注时间储蓄罐</span>
            <h1>孩子时间储蓄管理</h1>
            <p className="muted">
              当前规则：{exchangeRatio * 5} 分钟专注 = 5 分钟{rewardLabel} ·{" "}
              {autoCredit ? "专注结束自动入账" : "家长复评后入账"}
              {termEnabled ? ` · ${termDays} 天定期翻倍` : " · 定期玩法已关闭"}
            </p>
          </div>
          <span className="pill">
            {todoCount > 0 ? `${todoCount} 项待处理` : "当前无待处理"}
          </span>
        </div>

        <section className="parent-savings-stats" aria-label="孩子储蓄概览">
          <div className="stat-tile">
            <span>可用专注时间</span>
            <strong>{mins(availSeconds)} 分钟</strong>
          </div>
          <div className="stat-tile">
            <span>本周剩余{rewardLabel}</span>
            <strong>
              {weeklyRemaining} / {weeklyLimit} 分钟
            </strong>
          </div>
          <div className="stat-tile">
            <span>进行中定期</span>
            <strong>{terms.length} / 3 笔</strong>
          </div>
          <div className="stat-tile">
            <span>{autoCredit ? "入账方式" : "待复评专注"}</span>
            <strong>{autoCredit ? "自动入账" : `${reviews.length} 段`}</strong>
          </div>
        </section>

        {data.pending.map((r: Row) => {
          const reqTerm = r.term_id
            ? terms.find((t) => t.id === r.term_id)
            : terms[0];
          const reqLabel = renderPendingLabel(r);
          const p = Number(r.principal || 1800);
          return (
            <section className="surface savings-pending" key={r.id}>
              <div>
                <span className="eyebrow">孩子的待审批申请</span>
                <h3>{reqLabel}</h3>
                <p className="muted">
                  {r.kind === "redeem"
                    ? `确认后扣除 ${Math.floor(p / 60)} 分钟可用专注，并计入本周${rewardLabel}额度。`
                    : r.kind === "deposit"
                      ? `确认后冻结 ${Math.floor(p / 60)} 分钟专注时间，满 ${termDays} 天翻倍。`
                      : r.kind === "withdraw" && reqTerm?.status === "active"
                        ? `提前取回本期本金 ${exact(reqTerm.principal)}，不给本期奖励。`
                        : "确认后才会改变储蓄罐余额。"}
                </p>
              </div>
              <div className="actions">
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() =>
                    openDialog({
                      kind: "confirm",
                      title: "确认批准申请",
                      message: `确认批准孩子的「${reqLabel}」？`,
                      confirmText: "确认批准",
                      onConfirm: async () => {
                        await act(`/savings/requests/${r.id}/approve`);
                      },
                    })
                  }
                >
                  确认批准
                </button>
                <button
                  disabled={busy}
                  onClick={() =>
                    openDialog({
                      kind: "confirm",
                      title: "暂不批准申请",
                      message: `暂不批准孩子的「${reqLabel}」？不会扣除余额。`,
                      confirmText: "暂不批准",
                      onConfirm: async () => {
                        await act(`/savings/requests/${r.id}/reject`);
                      },
                    })
                  }
                >
                  暂不批准
                </button>
              </div>
            </section>
          );
        })}

        {reviews.length > 0 && (
          <section className="surface savings-reviews">
            <div className="section-head">
              <h2>待复评专注记录</h2>
              <span className="pill">{reviews.length} 段待确认</span>
            </div>
            <p className="muted">
              核对孩子实际专注情况后入账。暂停和休息不计入。
            </p>
            {reviews.map((r: Row) => (
              <div className="review-row" key={r.id}>
                <div>
                  <strong>{r.title || "专注任务"}</strong>
                  <p className="muted">
                    {when(r.started_at)} · 实际计时 {exact(r.elapsed)}
                  </p>
                </div>
                <div className="actions">
                  {[2, 1, 0].map((f) => (
                    <button key={f} disabled={busy} onClick={() => review(r, f)}>
                      {["本次不存入", "一半存入", "全额存入"][f]}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </section>
        )}

        <div className="savings-layout">
          <section className="surface">
            <div className="section-head">
              <h2>帮孩子兑换{rewardLabel}</h2>
              <span className="pill">
                {exchangeRatio * 5}分专注 = 5分{rewardLabel}
              </span>
            </div>
            <p className="muted">
              选择时长后需二次确认，系统会自动校验专注余额与本周额度。可在「设置」修改兑换比例与名称。
            </p>
            {weeklyLimit === 0 ? (
              <p className="term-message">
                本周{rewardLabel}上限已设为 0 分钟（当前仅储蓄不兑换），可在「设置」中调整。
              </p>
            ) : (
              <>
                <div
                  className="term-options"
                  role="group"
                  aria-label={`选择兑换${rewardLabel}时长`}
                >
                  {([5, 10, 15] as const).map((gm) => (
                    <button
                      key={gm}
                      type="button"
                      className={`term-option${gameMinutes === gm ? " selected" : ""}`}
                      disabled={busy || pending}
                      onClick={() => setGameMinutes(gm)}
                    >
                      <span>{gm} 分钟</span>
                      <small>扣 {gm * exchangeRatio} 分钟专注</small>
                    </button>
                  ))}
                </div>
                <button
                  className="primary full"
                  disabled={busy || pending || !canRedeemGame}
                  onClick={() =>
                    parentDirect("redeem", { game_minutes: gameMinutes })
                  }
                >
                  {pending
                    ? "请先处理上方待审批申请"
                    : weeklyRemaining < gameMinutes
                      ? `本周剩余额度不足（剩 ${weeklyRemaining} 分钟）`
                      : availSeconds < gameNeedSeconds
                        ? `可用专注不足（还差 ${gameShortfallMin} 分钟）`
                        : `帮孩子兑换 ${gameMinutes} 分钟${rewardLabel}`}
                </button>
                <div className="weekly-allowance spaced">
                  <span>本周已用 / 上限</span>
                  <strong>
                    {Math.max(0, weeklyLimit - weeklyRemaining)} / {weeklyLimit}{" "}
                    分钟
                  </strong>
                </div>
                <progress
                  max={Math.max(1, weeklyLimit)}
                  value={Math.max(0, weeklyLimit - weeklyRemaining)}
                  aria-label={`本周已兑换${rewardLabel}分钟`}
                />
              </>
            )}
          </section>

          {showTermSection && (
            <section className="surface savings-term">
              <div className="section-head">
                <h2>帮孩子管理 {termDays} 天定期</h2>
                <span className="pill">{terms.length} / 3 笔定期</span>
              </div>
              <p className="muted">
                {termEnabled
                  ? `满 ${termDays} 天本金翻倍，最多同时 3 笔；家长可直接帮存入、续存、取回或提前取出。`
                  : "定期新存已在设置中关闭，现有定期照常到期，可正常取回或提前取出。"}
              </p>
              {termEnabled &&
                (terms.length < 3 ? (
                  <>
                    <div
                      className="term-options"
                      role="group"
                      aria-label="选择定期存入时长"
                    >
                      {([30, 60, 90] as const).map((m) => (
                        <button
                          key={m}
                          type="button"
                          className={`term-option${depositMinutes === m ? " selected" : ""}`}
                          disabled={busy || pending}
                          onClick={() => setDepositMinutes(m)}
                        >
                          <span>存 {m} 分钟</span>
                          <small>到期得 {m * 2} 分钟</small>
                        </button>
                      ))}
                    </div>
                    <button
                      className="primary full"
                      disabled={busy || pending || !canDeposit}
                      onClick={() =>
                        parentDirect("deposit", { minutes: depositMinutes })
                      }
                    >
                      {pending
                        ? "请先处理上方待审批申请"
                        : availSeconds < depositNeedSeconds
                          ? `可用专注不足（还差 ${depositShortfallMin} 分钟）`
                          : `帮孩子存入 ${depositMinutes} 分钟定期`}
                    </button>
                  </>
                ) : (
                  <p className="term-message">
                    已达 3 笔定期上限，取回任一笔后可再新建。
                  </p>
                ))}
              {terms.length > 0 && (
                <div className="term-list">
                  {terms.map((t, idx) => {
                    const isMatured = t.status === "matured";
                    const totalDays = termTotalDays(t, termDays);
                    const daysLeft = Math.max(
                      0,
                      Math.ceil(
                        (new Date(t.matures_at).getTime() - now) / 86400000,
                      ),
                    );
                    const daysDone = Math.max(
                      0,
                      Math.min(
                        totalDays,
                        (now - new Date(t.started_at).getTime()) / 86400000,
                      ),
                    );
                    return (
                      <article className="term-item" key={t.id}>
                        <div className="term-item-head">
                          <strong>
                            第 {idx + 1} 笔 · {mins(t.principal)} →{" "}
                            {mins(t.principal * 2)} 分钟
                          </strong>
                          <span className="pill">
                            {isMatured ? "已到期" : `${daysLeft} 天后到期`}
                          </span>
                        </div>
                        {isMatured ? (
                          <div className="term-buttons">
                            {termEnabled && (
                              <button
                                className="primary"
                                disabled={busy || pending}
                                onClick={() => parentDirect("renew", { term: t })}
                              >
                                帮续存 {termDays} 天
                              </button>
                            )}
                            <button
                              className={!termEnabled ? "primary" : ""}
                              disabled={busy || pending}
                              onClick={() =>
                                parentDirect("withdraw", { term: t })
                              }
                            >
                              帮取回 {mins(t.principal * 2)} 分钟
                            </button>
                          </div>
                        ) : (
                          <>
                            <progress
                              max={totalDays}
                              value={daysDone}
                              aria-label={`第 ${idx + 1} 笔定期已存天数`}
                            />
                            <p className="fine">
                              到期时间：{when(t.matures_at)}（共 {totalDays} 天）
                            </p>
                            <button
                              className="quiet"
                              disabled={busy || pending}
                              onClick={() =>
                                parentDirect("withdraw", { term: t })
                              }
                            >
                              提前取出（退回本金 {exact(t.principal)}）
                            </button>
                          </>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          )}
        </div>

        {reviewed.length > 0 && (
          <section className="surface">
            <details className="month-group">
              <summary className="month-summary">
                <strong>已入账专注记录（可纠正）</strong>
                <span className="muted">共 {reviewed.length} 条</span>
              </summary>
              <div className="month-body">
                {reviewed.map((r: Row) => (
                  <div className="review-row" key={r.id}>
                    <div>
                      <strong>{r.title || "专注任务"}</strong>
                      <p className="muted">
                        {when(r.started_at)} · {r.reviewer} · 已存入{" "}
                        {exact(Number(r.seconds))}
                      </p>
                    </div>
                    <div className="actions">
                      {[2, 1, 0].map((f) => (
                        <button
                          key={f}
                          disabled={busy || r.factor === f}
                          onClick={() => review(r, f)}
                        >
                          {["改为不存入", "改为一半", "改为全额"][f]}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </details>
          </section>
        )}

        {historySection}
      </div>
    );
  }

  // ================= CHILD VIEW (iPad Landscape Friendly) =================
  return (
    <div className="savings-page">
      <div className="savings-heading">
        <div>
          <span className="eyebrow">一点专注，一点积累</span>
          <h1>专注时间储蓄罐</h1>
          <p>把认真做事的时间存起来，看看等待带来的小惊喜。</p>
        </div>
        <span className="pill">与任务积分分开计算</span>
      </div>

      {data.pending.map((r: Row) => (
        <section className="surface savings-pending" key={r.id}>
          <div>
            <span className="eyebrow">等待爸爸妈妈确认</span>
            <h3>{renderPendingLabel(r)}</h3>
            <p className="muted">爸爸妈妈确认后会自动更新储蓄罐余额。</p>
          </div>
          <span className="pill">处理中</span>
        </section>
      ))}

      <div className="savings-layout">
        <section className="surface savings-wallet">
          <div className="jar-art" aria-hidden="true">
            <div className="jar-lid" />
            <div className="jar-glass">
              <span className="jar-spark">✦</span>
              <span className="jar-coin c1">◷</span>
              <span className="jar-coin c2">◷</span>
              <span className="jar-coin c3">◷</span>
              <div className="jar-label">慢慢积累</div>
            </div>
          </div>
          <p className="eyebrow">可用专注时间</p>
          <div className="savings-number">
            {mins(availSeconds)}
            <span>分钟</span>
          </div>
          <p className="muted">
            {data.pendingReviews
              ? `${data.pendingReviews} 段专注等待爸妈复评`
              : "每一小段认真，都值得被看见"}
          </p>
          {weeklyLimit === 0 ? (
            <p className="fine">
              本周暂不开放兑换{rewardLabel}，专注时间会好好存着哦。
            </p>
          ) : (
            <>
              <div
                className="term-options"
                role="group"
                aria-label={`选择兑换${rewardLabel}时长`}
              >
                {([5, 10, 15] as const).map((gm) => (
                  <button
                    key={gm}
                    type="button"
                    className={`term-option${gameMinutes === gm ? " selected" : ""}`}
                    disabled={busy || pending}
                    onClick={() => setGameMinutes(gm)}
                  >
                    <span>
                      {gm} 分钟{rewardLabel}
                    </span>
                    <small>需 {gm * exchangeRatio} 分专注</small>
                  </button>
                ))}
              </div>
              <button
                className="primary full"
                disabled={busy || pending || !canRedeemGame}
                onClick={() =>
                  childRequest("redeem", { game_minutes: gameMinutes })
                }
              >
                {pending
                  ? "等待爸妈确认上一笔申请"
                  : weeklyRemaining < gameMinutes
                    ? weeklyRemaining < 5
                      ? `本周${rewardLabel}额度已用完`
                      : `本周剩余额度不足（剩 ${weeklyRemaining} 分钟）`
                    : availSeconds < gameNeedSeconds
                      ? `还差 ${gameShortfallMin} 分钟专注时间`
                      : `申请兑换 ${gameMinutes} 分钟${rewardLabel}`}
              </button>
              {availSeconds < gameNeedSeconds &&
                weeklyRemaining >= gameMinutes && (
                  <p className="fine">
                    兑换 {gameMinutes} 分钟{rewardLabel}需要 {gameNeedFocusMin}{" "}
                    分钟专注时间，还差 {gameShortfallMin} 分钟哦！
                  </p>
                )}
              {weeklyRemaining < 5 && (
                <p className="fine">本周额度已用完，下周一恢复；余额会保留。</p>
              )}
              <div className="weekly-allowance">
                <span>本周还可兑换</span>
                <strong>
                  {weeklyRemaining} / {weeklyLimit} 分钟
                </strong>
              </div>
              <progress
                max={Math.max(1, weeklyLimit)}
                value={Math.max(0, weeklyLimit - weeklyRemaining)}
                aria-label={`本周已兑换${rewardLabel}分钟`}
              />
            </>
          )}
        </section>

        {showTermSection && (
          <section className="surface savings-term">
            <div className="section-head">
              <h2>我的 {termDays} 天定期</h2>
              <span className="pill">{terms.length} / 3 笔定期</span>
            </div>
            <p className="muted">
              {termEnabled
                ? `可选 30 / 60 / 90 分钟存入，存满 ${termDays} 天本期本金翻一倍，最多同时存 3 笔。`
                : "爸爸妈妈暂时关闭了新存定期，你已经存好的定期会照常到期哦。"}
            </p>
            {termEnabled &&
              (terms.length < 3 ? (
                <>
                  <div
                    className="term-options"
                    role="group"
                    aria-label="选择定期存入时长"
                  >
                    {([30, 60, 90] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        className={`term-option${depositMinutes === m ? " selected" : ""}`}
                        disabled={busy || pending}
                        onClick={() => setDepositMinutes(m)}
                      >
                        <span>{m} 分钟</span>
                        <small>到期得 {m * 2} 分钟</small>
                      </button>
                    ))}
                  </div>
                  <div className="term-growth">
                    <div>
                      <small>本次存入</small>
                      <strong>
                        {depositMinutes}
                        <em>分钟</em>
                      </strong>
                    </div>
                    <span className="growth-arrow">
                      →<small>{termDays} 天</small>
                    </span>
                    <div>
                      <small>到期得到</small>
                      <strong>
                        {depositMinutes * 2}
                        <em>分钟</em>
                      </strong>
                    </div>
                  </div>
                  <button
                    className="primary full"
                    disabled={busy || !canDeposit}
                    onClick={() =>
                      childRequest("deposit", { minutes: depositMinutes })
                    }
                  >
                    {availSeconds < depositNeedSeconds
                      ? `还差 ${depositShortfallMin} 分钟专注时间`
                      : `存入 ${depositMinutes} 分钟定期`}
                  </button>
                </>
              ) : (
                <p className="term-message">
                  当前已存满 3 笔定期，等任一笔到期取出后再新建。
                </p>
              ))}
            {terms.length > 0 && (
              <div className="term-list">
                {terms.map((t, idx) => {
                  const isMatured = t.status === "matured";
                  const totalDays = termTotalDays(t, termDays);
                  const daysLeft = Math.max(
                    0,
                    Math.ceil(
                      (new Date(t.matures_at).getTime() - now) / 86400000,
                    ),
                  );
                  const daysDone = Math.max(
                    0,
                    Math.min(
                      totalDays,
                      (now - new Date(t.started_at).getTime()) / 86400000,
                    ),
                  );
                  return (
                    <article className="term-item" key={t.id}>
                      <div className="term-item-head">
                        <strong>
                          第 {idx + 1} 笔 · {mins(t.principal)} →{" "}
                          {mins(t.principal * 2)} 分钟
                        </strong>
                        <span className="pill">
                          {isMatured ? "已到期" : `${daysLeft} 天后到期`}
                        </span>
                      </div>
                      {isMatured ? (
                        <>
                          <p className="term-message">
                            等到了！这笔时间已经翻倍，可以取回
                            {termEnabled ? `或全部再存 ${termDays} 天` : ""}。
                          </p>
                          <div className="term-buttons">
                            {termEnabled && (
                              <button
                                className="primary"
                                disabled={busy}
                                onClick={() =>
                                  childRequest("renew", { term: t })
                                }
                              >
                                全部再存 {termDays} 天
                              </button>
                            )}
                            <button
                              className={!termEnabled ? "primary" : ""}
                              disabled={busy}
                              onClick={() =>
                                childRequest("withdraw", { term: t })
                              }
                            >
                              取回可用余额
                            </button>
                          </div>
                          {termEnabled && (
                            <p className="fine">
                              续存后：{mins(t.principal * 2)} →{" "}
                              {mins(t.principal * 4)} 分钟
                            </p>
                          )}
                        </>
                      ) : (
                        <>
                          <progress
                            max={totalDays}
                            value={daysDone}
                            aria-label={`第 ${idx + 1} 笔定期已存天数`}
                          />
                          <p className="fine">
                            到期时间：{when(t.matures_at)} · 不自动续存
                          </p>
                          <p className="fine">
                            需要提前取出时，可以找爸妈商量。
                          </p>
                        </>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        )}
      </div>

      {historySection}
      {childConfirm && (
        <div
          className="modal-shade"
          role="dialog"
          aria-modal="true"
          aria-label={childConfirm.title}
          onClick={(e) => {
            if (e.target === e.currentTarget && !busy) setChildConfirm(null);
          }}
        >
          <section className="modal">
            <div className="section-head">
              <h2>{childConfirm.title}</h2>
              <button
                aria-label="关闭"
                disabled={busy}
                onClick={() => setChildConfirm(null)}
              >
                ×
              </button>
            </div>
            <p className="term-message">{childConfirm.message}</p>
            <div className="actions spaced">
              <button
                type="button"
                disabled={busy}
                onClick={() => setChildConfirm(null)}
              >
                再想想
              </button>
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={async () => {
                  const ok = await act(
                    "/savings/child-term",
                    childConfirm.payload,
                  );
                  if (ok) setChildConfirm(null);
                }}
              >
                {busy ? "正在处理…" : childConfirm.cta}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

export function SavingsSettingsCard({
  family,
  savings,
  busy,
  act,
}: {
  family: Row;
  savings?: Row;
  busy: boolean;
  act: (path: string, body?: Row) => Promise<boolean>;
}) {
  const [enabled, setEnabled] = React.useState(
    family.savings_enabled !== false,
  );
  const [rewardLabel, setRewardLabel] = React.useState(
    String(family.savings_reward_label || "游戏时间"),
  );
  const [ratio, setRatio] = React.useState(
    Number(family.savings_exchange_ratio ?? 6),
  );
  const [weeklyLimit, setWeeklyLimit] = React.useState(
    Number(family.weekly_game_limit ?? 30),
  );
  const [autoCredit, setAutoCredit] = React.useState(
    Boolean(family.savings_auto_credit),
  );
  const [termEnabled, setTermEnabled] = React.useState(
    family.savings_term_enabled !== false,
  );
  const [termDays, setTermDays] = React.useState(
    Number(family.savings_term_days ?? 30),
  );

  React.useEffect(() => {
    setEnabled(family.savings_enabled !== false);
    setRewardLabel(String(family.savings_reward_label || "游戏时间"));
    setRatio(Number(family.savings_exchange_ratio ?? 6));
    setWeeklyLimit(Number(family.weekly_game_limit ?? 30));
    setAutoCredit(Boolean(family.savings_auto_credit));
    setTermEnabled(family.savings_term_enabled !== false);
    setTermDays(Number(family.savings_term_days ?? 30));
  }, [
    family.savings_enabled,
    family.savings_reward_label,
    family.savings_exchange_ratio,
    family.weekly_game_limit,
    family.savings_auto_credit,
    family.savings_term_enabled,
    family.savings_term_days,
  ]);

  const pendingCount =
    Number(savings?.pending?.length || 0) + Number(savings?.pendingReviews || 0);
  const turningOff = family.savings_enabled !== false && !enabled;

  return (
    <section className="surface">
      <h2>时间储蓄罐设置</h2>
      <p className="muted">
        根据自家习惯开启或关闭时间储蓄罐，并自定义兑换名称、比例与定期规则。
      </p>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          await act("/settings", {
            nickname: family.nickname,
            daily_cap: Number(family.daily_cap),
            savings_enabled: enabled,
            savings_reward_label: rewardLabel.trim() || "游戏时间",
            savings_exchange_ratio: ratio,
            weekly_game_limit: weeklyLimit,
            savings_auto_credit: autoCredit,
            savings_term_enabled: termEnabled,
            savings_term_days: termDays,
          });
        }}
      >
        <label className="check">
          <input
            type="checkbox"
            checked={enabled}
            disabled={busy}
            onChange={(e) => setEnabled(e.target.checked)}
          />
          开启「时间储蓄罐」功能
        </label>
        {!enabled && (
          <p className="muted spaced">
            关闭后将隐藏家长端与儿童端的「时间储蓄罐」入口。已有余额和定期会安全保留，关闭期间的新专注不计入储蓄罐，随时可重新开启。
          </p>
        )}
        {turningOff && pendingCount > 0 && (
          <p className="notice spaced" role="status">
            提示：当前还有 {pendingCount} 项待处理申请或待复评专注，关闭后会暂时隐藏，重新开启后可继续处理。
          </p>
        )}
        {enabled && (
          <>
            <label>
              兑换项目名称（最多 12 字）
              <input
                value={rewardLabel}
                maxLength={12}
                required
                disabled={busy}
                onChange={(e) => setRewardLabel(e.target.value)}
                placeholder="例如：游戏时间、动画片时间"
              />
            </label>
            <div className="actions" style={{ marginTop: 6, marginBottom: 8 }}>
              {["游戏时间", "动画片时间", "平板时间", "自由玩耍"].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className="quiet"
                  disabled={busy}
                  onClick={() => setRewardLabel(preset)}
                >
                  {preset}
                </button>
              ))}
            </div>
            <label>
              专注兑换比例
              <select
                value={ratio}
                disabled={busy}
                onChange={(e) => setRatio(Number(e.target.value))}
              >
                {[3, 4, 5, 6, 8, 10].map((r) => (
                  <option key={r} value={r}>
                    {r} : 1（每 {r * 5} 分钟专注 = 5 分钟{rewardLabel.trim() || "游戏时间"}）
                  </option>
                ))}
              </select>
            </label>
            <label>
              每周可兑换上限（分钟，0 表示仅储蓄不兑换）
              <input
                type="number"
                min={0}
                max={300}
                step={5}
                required
                value={weeklyLimit}
                disabled={busy}
                onChange={(e) =>
                  setWeeklyLimit(
                    Math.min(300, Math.max(0, Number(e.target.value) || 0)),
                  )
                }
              />
            </label>
            <label>
              专注入账方式
              <select
                value={autoCredit ? "auto" : "manual"}
                disabled={busy}
                onChange={(e) => setAutoCredit(e.target.value === "auto")}
              >
                <option value="manual">家长复评后入账（需逐段确认）</option>
                <option value="auto">专注结束自动全额入账（家长仍可事后纠正）</option>
              </select>
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={termEnabled}
                disabled={busy}
                onChange={(e) => setTermEnabled(e.target.checked)}
              />
              开启定期翻倍玩法
            </label>
            {termEnabled ? (
              <label>
                定期存期（存满后本金翻倍）
                <select
                  value={termDays}
                  disabled={busy}
                  onChange={(e) => setTermDays(Number(e.target.value))}
                >
                  <option value={7}>7 天翻倍（适合低龄孩子快速体验）</option>
                  <option value={14}>14 天翻倍</option>
                  <option value={30}>30 天翻倍（默认）</option>
                </select>
              </label>
            ) : (
              <p className="muted">
                关闭定期后只保留活期储蓄与兑换；已有在途定期仍按原到期日正常翻倍并可取回。
              </p>
            )}
          </>
        )}
        <button className="primary spaced" disabled={busy}>
          保存储蓄罐设置
        </button>
      </form>
    </section>
  );
}

export function InvitationPreview() {
  return (
    <section className="surface invitation-preview">
      <span className="pill">方案预览 · 尚未开放注册</span>
      <h1>邀请朋友一起试用</h1>
      <p>
        你发邀请码，朋友创建自己的家庭。每个家庭都有自己的任务、积分和储蓄罐。
      </p>
    </section>
  );
}
