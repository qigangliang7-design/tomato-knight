import React, { useEffect, useState } from "react";

export type DialogConfig =
  | {
      kind: "confirm";
      title: string;
      message: string;
      confirmText?: string;
      cancelText?: string;
      danger?: boolean;
      onConfirm: () => void | Promise<void>;
    }
  | {
      kind: "alert";
      title: string;
      message: string;
      confirmText?: string;
    }
  | {
      kind: "prompt";
      title: string;
      message?: string;
      label: string;
      placeholder?: string;
      maxLength?: number;
      confirmText?: string;
      onSubmit: (value: string) => void | Promise<void>;
    };

export function AppDialog({
  dialog,
  busy,
  onClose,
}: {
  dialog: DialogConfig | null;
  busy?: boolean;
  onClose: () => void;
}) {
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setValue("");
    setError("");
    setSubmitting(false);
  }, [dialog]);

  if (!dialog) return null;
  const locked = Boolean(busy || submitting);

  const handleConfirm = async () => {
    if (locked) return;
    if (dialog.kind === "alert") {
      onClose();
      return;
    }
    if (dialog.kind === "prompt") {
      const trimmed = value.trim();
      if (!trimmed) {
        setError("请先填写内容");
        return;
      }
      setSubmitting(true);
      try {
        await dialog.onSubmit(trimmed);
        onClose();
      } finally {
        setSubmitting(false);
      }
      return;
    }
    setSubmitting(true);
    try {
      await dialog.onConfirm();
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="modal-shade"
      role="dialog"
      aria-modal="true"
      aria-label={dialog.title}
      onClick={(e) => {
        if (e.target === e.currentTarget && !locked) onClose();
      }}
    >
      <section className="modal">
        <div className="section-head">
          <h2>{dialog.title}</h2>
          <button
            type="button"
            aria-label="关闭"
            disabled={locked}
            onClick={onClose}
          >
            ×
          </button>
        </div>
        {dialog.message && (
          <p className="dialog-message" style={{ whiteSpace: "pre-line" }}>
            {dialog.message}
          </p>
        )}
        {dialog.kind === "prompt" ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleConfirm();
            }}
          >
            <label>
              {dialog.label}
              <input
                autoFocus
                value={value}
                maxLength={dialog.maxLength ?? 200}
                placeholder={dialog.placeholder || ""}
                disabled={locked}
                onChange={(e) => {
                  setValue(e.target.value);
                  if (error) setError("");
                }}
              />
            </label>
            {error && (
              <p role="alert" className="notice">
                {error}
              </p>
            )}
            <div className="actions spaced">
              <button type="button" disabled={locked} onClick={onClose}>
                取消
              </button>
              <button type="submit" className="primary" disabled={locked}>
                {locked ? "正在处理…" : dialog.confirmText || "确认"}
              </button>
            </div>
          </form>
        ) : (
          <div className="actions spaced">
            {dialog.kind === "confirm" && (
              <button type="button" disabled={locked} onClick={onClose}>
                {dialog.cancelText || "取消"}
              </button>
            )}
            <button
              type="button"
              className="primary"
              disabled={locked}
              onClick={() => void handleConfirm()}
            >
              {locked
                ? "正在处理…"
                : dialog.confirmText ||
                  (dialog.kind === "alert" ? "知道了" : "确认")}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}

function shiftDate(ymd: string, deltaDays: number) {
  const d = new Date(ymd + "T12:00:00+08:00");
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

export function CopyTasksDialog({
  open,
  targetDate,
  busy,
  onClose,
  onConfirm,
}: {
  open: boolean;
  targetDate: string;
  busy?: boolean;
  onClose: () => void;
  onConfirm: (fromDate: string) => Promise<boolean>;
}) {
  const [fromDate, setFromDate] = useState(() => shiftDate(targetDate, -1));
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setFromDate(shiftDate(targetDate, -1));
      setError("");
      setSubmitting(false);
    }
  }, [open, targetDate]);

  if (!open) return null;
  const locked = Boolean(busy || submitting);

  return (
    <div
      className="modal-shade"
      role="dialog"
      aria-modal="true"
      aria-label="复制某天任务"
      onClick={(e) => {
        if (e.target === e.currentTarget && !locked) onClose();
      }}
    >
      <section className="modal">
        <div className="section-head">
          <h2>复制某天任务</h2>
          <button
            type="button"
            aria-label="关闭"
            disabled={locked}
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <p className="muted">
          把所选日期的未取消任务复制到 <strong>{targetDate}</strong>。
        </p>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (locked) return;
            if (!fromDate) {
              setError("请选择要复制的日期");
              return;
            }
            if (fromDate === targetDate) {
              setError("请选择和目标日期不同的日期");
              return;
            }
            setSubmitting(true);
            setError("");
            try {
              const ok = await onConfirm(fromDate);
              if (ok) onClose();
            } finally {
              setSubmitting(false);
            }
          }}
        >
          <label>
            复制来源日期
            <input
              type="date"
              required
              value={fromDate}
              disabled={locked}
              onChange={(e) => {
                setFromDate(e.target.value);
                if (error) setError("");
              }}
            />
          </label>
          {error && (
            <p role="alert" className="notice">
              {error}
            </p>
          )}
          <div className="actions spaced">
            <button type="button" disabled={locked} onClick={onClose}>
              取消
            </button>
            <button type="submit" className="primary" disabled={locked}>
              {locked ? "正在复制…" : `复制到 ${targetDate}`}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
