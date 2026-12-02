import React, { useState } from "react";

export type BatchTaskCategory = "学习" | "生活" | "自理" | "其他";
export type BatchTaskDraft = {
  key: string;
  title: string;
  category: BatchTaskCategory;
  icon: string;
  points: number;
  description: string;
};

const CATEGORIES: BatchTaskCategory[] = ["学习", "生活", "自理", "其他"];
const ICONS = ["📚", "🧮", "🔤", "🎨", "🏃", "🎹", "🪥", "🎒", "⭐"];

const SUBJECT_MAP: Record<string, { label: string; icon: string }> = {
  语: { label: "语文", icon: "📚" },
  语文: { label: "语文", icon: "📚" },
  数: { label: "数学", icon: "🧮" },
  数学: { label: "数学", icon: "🧮" },
  英: { label: "英语", icon: "🔤" },
  英语: { label: "英语", icon: "🔤" },
  科学: { label: "科学", icon: "⭐" },
  道法: { label: "道法", icon: "📚" },
  体育: { label: "体育", icon: "🏃" },
};

const WEEK_NOISE = /^(?:第?\d+周[一二三四五六日天\d]*|\d+-\d+|周[一二三四五六日天])[\s：:，,、-]*/;

function matchSubjectHeader(text: string): { subject: { label: string; icon: string }; rest: string } | null {
  const s = text.trim();
  const bracket = s.match(/^[\[【(（]\s*(语文|数学|英语|科学|道法|体育|语|数|英)\s*[\]】)）]\s*(.*)$/);
  if (bracket) {
    const rest = bracket[2].trim().replace(WEEK_NOISE, "").trim();
    return { subject: SUBJECT_MAP[bracket[1]], rest };
  }
  const weekSub = s.match(/^(?:第?\d+周[一二三四五六日天\d]*|\d+-\d+)\s*(语文|数学|英语|科学|道法|体育|语|数|英)(?:[\s：:]+|(?=\d+[.、)）])|$)(.*)$/);
  if (weekSub) {
    return { subject: SUBJECT_MAP[weekSub[1]], rest: (weekSub[2] || "").trim() };
  }
  const plain = s.match(/^(语文|数学|英语|科学|道法|体育)\s*[：:]\s*(.*)$/);
  if (plain) {
    return { subject: SUBJECT_MAP[plain[1]], rest: plain[2].trim() };
  }
  return null;
}

function splitClauseByComma(clause: string): string[] {
  // Split comma-separated parallel tasks like "读15.16课各3次,预习17课" while preserving parentheses & number lists.
  const out: string[] = [];
  let buf = "";
  let depth = 0;
  for (let i = 0; i < clause.length; i++) {
    const ch = clause[i];
    if (ch === "(" || ch === "（") depth++;
    else if ((ch === ")" || ch === "）") && depth > 0) depth--;
    if (depth === 0 && (ch === "," || ch === "，")) {
      const left = buf.trim();
      const right = clause.slice(i + 1).trim();
      if (left.length >= 3 && right.length >= 3 && !/^\d/.test(right)) {
        out.push(left);
        buf = "";
        continue;
      }
    }
    buf += ch;
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
}

export function parseBatchLines(
  raw: string,
  defaults: { category: BatchTaskCategory; icon: string; points: number },
): BatchTaskDraft[] {
  const results: BatchTaskDraft[] = [];
  let currentSubject: { label: string; icon: string } | null = null;

  // Insert line breaks before inline subject tags like "；【数学】" or inline numbered items like "。2.完成"
  const normalized = raw
    .replace(/\r\n/g, "\n")
    .replace(/[；;]\s*/g, "\n")
    .replace(/(?=[\[【(（]\s*(?:语文|数学|英语|科学|道法|体育|语|数|英)\s*[\]】)）])/g, "\n")
    .replace(/(?<=[。！!？?])\s*/g, "\n");

  for (const rawLine of normalized.split("\n")) {
    let line = rawLine.trim();
    if (!line) continue;

    // Structured pipe format: "整理书包 | 自理 | 1分"
    if (/[|｜]/.test(line)) {
      line = line.replace(/^(?:\d+[.、)）]\s*|[-*•·]\s*)/, "").trim();
      const parts = line.split(/[|｜]/).map((s) => s.trim()).filter(Boolean);
      let title = parts[0] || "";
      let category: BatchTaskCategory = defaults.category;
      let points = defaults.points;
      let description = "";
      for (const part of parts.slice(1)) {
        if ((CATEGORIES as string[]).includes(part)) {
          category = part as BatchTaskCategory;
          continue;
        }
        const m = part.match(/^(\d+)\s*分?$/);
        if (m) {
          points = Math.min(200, Math.max(0, Number(m[1])));
          continue;
        }
        description = description ? `${description} ${part}` : part;
      }
      if (title) {
        results.push({
          key: `${results.length}-${Math.random().toString(36).slice(2, 8)}`,
          title: title.slice(0, 80),
          category,
          icon: defaults.icon,
          points,
          description: description.slice(0, 500),
        });
      }
      continue;
    }

    const header = matchSubjectHeader(line);
    if (header) {
      currentSubject = header.subject;
      line = header.rest;
      if (!line) continue;
    }

    // Split multiple numbered items on the same line (e.g., "1、xxx 2.yyy"), avoiding "15.16课".
    const segments = line
      .replace(/(?<!\d)\s+(?=\d+[.、)）]\s*[^\d])/g, "\n")
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);

    for (const seg of segments) {
      const cleaned = seg
        .replace(/^(?:\d+[.、)）]\s*|[(（]\d+[)）]\s*|[①②③④⑤⑥⑦⑧⑨⑩]\s*|[-*•·]\s*)/, "")
        .replace(/[。：:；;]+$/, "")
        .trim();
      if (!cleaned) continue;

      const clauses = currentSubject ? splitClauseByComma(cleaned) : [cleaned];
      for (const clause of clauses) {
        let title = clause.replace(/[。：:；;]+$/, "").trim();
        if (!title) continue;
        let points = defaults.points;
        const m = title.match(/^(.*?)\s+(\d+)\s*分$/);
        if (m && m[1].trim()) {
          title = m[1].trim();
          points = Math.min(200, Math.max(0, Number(m[2])));
        }
        const prefixed =
          currentSubject && !title.startsWith(currentSubject.label)
            ? `${currentSubject.label}：${title}`
            : title;
        results.push({
          key: `${results.length}-${Math.random().toString(36).slice(2, 8)}`,
          title: prefixed.slice(0, 80),
          category: currentSubject ? "学习" : defaults.category,
          icon: currentSubject ? currentSubject.icon : defaults.icon,
          points,
          description: "",
        });
        if (results.length >= 30) return results;
      }
    }
  }

  return results;
}

export function BatchTasksModal({
  defaultDate,
  busy,
  onClose,
  onConfirm,
}: {
  defaultDate: string;
  busy: boolean;
  onClose: () => void;
  onConfirm: (scheduledDate: string, items: BatchTaskDraft[]) => Promise<boolean>;
}) {
  const [scheduledDate, setScheduledDate] = useState(defaultDate);
  const [category, setCategory] = useState<BatchTaskCategory>("学习");
  const [icon, setIcon] = useState("📚");
  const [points, setPoints] = useState(2);
  const [rawText, setRawText] = useState("");
  const [drafts, setDrafts] = useState<BatchTaskDraft[] | null>(null);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  function preview() {
    const parsed = parseBatchLines(rawText, { category, icon, points });
    if (!parsed.length) {
      setError("请先输入至少一条任务（每行一条）。");
      return;
    }
    setError("");
    setDrafts(parsed);
  }

  function updateDraft(key: string, patch: Partial<BatchTaskDraft>) {
    setDrafts((prev) =>
      prev ? prev.map((d) => (d.key === key ? { ...d, ...patch } : d)) : prev,
    );
  }

  function removeDraft(key: string) {
    setDrafts((prev) => (prev ? prev.filter((d) => d.key !== key) : prev));
  }

  async function submit() {
    if (!drafts || !drafts.length || submitting || busy) return;
    if (drafts.some((d) => !d.title.trim())) {
      setError("任务名称不能为空，请补充或删除空行。");
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      const ok = await onConfirm(scheduledDate, drafts);
      if (ok) onClose();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="modal-shade" role="dialog" aria-modal="true" aria-label="批量添加任务" onClick={(e) => { if (e.target === e.currentTarget && !submitting) onClose(); }}>
      <section className="modal modal-wide">
        <div className="section-head">
          <h2>批量添加任务</h2>
          <button aria-label="关闭" disabled={submitting} onClick={onClose}>
            ×
          </button>
        </div>

        <div className="batch-defaults">
          <label className="batch-date-field">
            日期
            <input
              type="date"
              value={scheduledDate}
              disabled={submitting}
              onChange={(e) => setScheduledDate(e.target.value)}
            />
          </label>
          <div className="batch-defaults-row">
            <label>
              默认类别
              <select
                value={category}
                disabled={submitting || drafts !== null}
                onChange={(e) => setCategory(e.target.value as BatchTaskCategory)}
              >
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>
            <label>
              默认图标
              <select
                value={icon}
                disabled={submitting || drafts !== null}
                onChange={(e) => setIcon(e.target.value)}
              >
                {ICONS.map((i) => (
                  <option key={i} value={i}>
                    {i}
                  </option>
                ))}
              </select>
            </label>
            <label>
              默认积分
              <input
                type="number"
                min={0}
                max={200}
                value={points}
                disabled={submitting || drafts !== null}
                onChange={(e) => setPoints(Math.min(200, Math.max(0, Number(e.target.value) || 0)))}
              />
            </label>
          </div>
        </div>

        {drafts === null ? (
          <>
            <label>
              批量任务内容（每行一条，最多 30 条）
              <textarea
                rows={6}
                value={rawText}
                onChange={(e) => setRawText(e.target.value)}
                placeholder={
                  "每行一条，例如：\n数学第1面\n英语听读 3分\n整理书包 | 自理 | 1分"
                }
              />
            </label>
            <p className="muted">
              点击“预览任务清单”先核对解析结果，确认后才会写入数据库。
            </p>
            {error && (
              <p role="alert" className="notice">
                {error}
              </p>
            )}
            <div className="actions spaced">
              <button type="button" onClick={onClose}>
                取消
              </button>
              <button type="button" className="primary" onClick={preview}>
                预览任务清单
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="muted spaced">
              共解析出 <strong>{drafts.length}</strong> 条任务（日期：{scheduledDate}），可逐条修改或删除，确认无误后再写入：
            </p>
            <div className="batch-preview-list">
              {drafts.map((item, idx) => (
                <div className="batch-preview-card" key={item.key}>
                  <div className="batch-preview-top">
                    <span className="batch-idx">{idx + 1}</span>
                    <input
                      aria-label={`任务 ${idx + 1} 名称`}
                      value={item.title}
                      maxLength={80}
                      disabled={submitting}
                      onChange={(e) => updateDraft(item.key, { title: e.target.value })}
                    />
                  </div>
                  <div className="batch-preview-meta">
                    <select
                      aria-label={`任务 ${idx + 1} 类别`}
                      value={item.category}
                      disabled={submitting}
                      onChange={(e) =>
                        updateDraft(item.key, { category: e.target.value as BatchTaskCategory })
                      }
                    >
                      {CATEGORIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label={`任务 ${idx + 1} 图标`}
                      value={item.icon}
                      disabled={submitting}
                      onChange={(e) => updateDraft(item.key, { icon: e.target.value })}
                    >
                      {ICONS.map((i) => (
                        <option key={i} value={i}>
                          {i}
                        </option>
                      ))}
                    </select>
                    <label className="batch-pts">
                      <input
                        aria-label={`任务 ${idx + 1} 积分`}
                        type="number"
                        min={0}
                        max={200}
                        value={item.points}
                        disabled={submitting}
                        onChange={(e) =>
                          updateDraft(item.key, {
                            points: Math.min(200, Math.max(0, Number(e.target.value) || 0)),
                          })
                        }
                      />
                      <span>分</span>
                    </label>
                    <button
                      type="button"
                      className="quiet"
                      disabled={submitting}
                      onClick={() => removeDraft(item.key)}
                    >
                      删除
                    </button>
                  </div>
                </div>
              ))}
              {!drafts.length && <p className="muted">已全部删除，请返回重新输入。</p>}
            </div>
            {error && (
              <p role="alert" className="notice">
                {error}
              </p>
            )}
            <div className="actions spaced">
              <button
                type="button"
                disabled={submitting}
                onClick={() => {
                  setDrafts(null);
                  setError("");
                }}
              >
                返回修改文本
              </button>
              <button
                type="button"
                className="primary"
                disabled={submitting || busy || !drafts.length}
                onClick={() => void submit()}
              >
                {submitting ? "正在写入…" : `确认批量写入（${drafts.length} 条）`}
              </button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
