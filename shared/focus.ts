// Count only timer-running time. Pauses and time after the deadline never accrue.
export function focusRemainingSeconds(
  f: Record<string, any>,
  at: number,
): number {
  const duration = Number(f.duration_seconds);
  const remaining =
    f.status === "running"
      ? Math.ceil((new Date(f.deadline_at).getTime() - at) / 1000)
      : Number(f.remaining_seconds);
  return Math.max(
    0,
    Math.min(duration, Number.isFinite(remaining) ? remaining : duration),
  );
}
export function focusElapsedSeconds(
  f: Record<string, any>,
  at: number,
): number {
  return Math.max(0, Number(f.duration_seconds) - focusRemainingSeconds(f, at));
}
export function summarizeTaskFocus(records: Record<string, any>[], at: number) {
  const focus = records.filter((f) => f.kind === "focus");
  const active = focus.find(
    (f) => f.status === "running" || f.status === "paused",
  );
  return {
    focus_seconds: focus.reduce(
      (total, f) => total + focusElapsedSeconds(f, at),
      0,
    ),
    focus_status: active?.status || (focus.length ? "finished" : "not_started"),
    focus_remaining_seconds: active ? focusRemainingSeconds(active, at) : 0,
    focus_measured_at: new Date(at).toISOString(),
  };
}
export function taskFocusSeconds(
  task: Record<string, any>,
  at: number,
): number {
  const delta =
    task.focus_status === "running"
      ? Math.min(
          Number(task.focus_remaining_seconds || 0),
          Math.max(
            0,
            Math.floor(
              (at - new Date(task.focus_measured_at).getTime()) / 1000,
            ),
          ),
        )
      : 0;
  return Number(task.focus_seconds || 0) + delta;
}
export function durationLabel(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  return `${Math.floor(total / 60)}分${String(total % 60).padStart(2, "0")}秒`;
}
