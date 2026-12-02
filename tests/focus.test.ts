import { test } from "node:test";
import assert from "node:assert/strict";
import {
  focusElapsedSeconds,
  summarizeTaskFocus,
  taskFocusSeconds,
  durationLabel,
} from "../shared/focus.js";
const at = Date.parse("2026-11-03T10:00:00Z");
const base = {
  kind: "focus",
  duration_seconds: 900,
  remaining_seconds: 900,
  status: "running",
  deadline_at: new Date(at + 810000).toISOString(),
};
test("运行中的90秒专注立即可见，倒计时结束后不继续累计", () => {
  assert.equal(focusElapsedSeconds(base, at), 90);
  assert.equal(focusElapsedSeconds(base, at + 3600000), 900);
  assert.equal(durationLabel(90), "1分30秒");
});
test("累计多段计时、保留重置前时间、排除休息且暂停不增加", () => {
  const records = [
    { ...base, status: "abandoned", remaining_seconds: 600 },
    { ...base, status: "finished", remaining_seconds: 300 },
    { ...base, status: "paused", remaining_seconds: 780 },
    { ...base, kind: "break", status: "finished", remaining_seconds: 0 },
  ];
  const summary = summarizeTaskFocus(records, at);
  assert.equal(summary.focus_seconds, 1020);
  assert.equal(summary.focus_status, "paused");
  assert.equal(taskFocusSeconds(summary, at + 3600000), 1020);
});
test("家长端从服务器快照逐秒更新，达到截止时间停止", () => {
  const summary = summarizeTaskFocus([base], at);
  assert.equal(taskFocusSeconds(summary, at + 10000), 100);
  assert.equal(taskFocusSeconds(summary, at + 3600000), 900);
  assert.equal(taskFocusSeconds(summary, at - 10000), 90);
  assert.equal(summarizeTaskFocus([], at).focus_seconds, 0);
});
