import React from "react";

const monthFmt = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
});

export function monthKeyOf(dateValue: string | Date | undefined | null): string {
  if (!dateValue) return "未知月份";
  const s = typeof dateValue === "string" ? dateValue : dateValue.toISOString();
  if (/^\d{4}-\d{2}/.test(s)) return `${s.slice(0, 4)}年${s.slice(5, 7)}月`;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return "未知月份";
  const parts = monthFmt.formatToParts(d);
  const y = parts.find((p) => p.type === "year")?.value || "";
  const m = parts.find((p) => p.type === "month")?.value || "";
  return y && m ? `${y}年${m}月` : "未知月份";
}

export function groupByMonth<T>(
  items: T[],
  getDate: (item: T) => string | undefined | null,
): Array<{ month: string; items: T[] }> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const key = monthKeyOf(getDate(item));
    const list = map.get(key);
    if (list) list.push(item);
    else map.set(key, [item]);
  }
  return Array.from(map.entries()).map(([month, groupItems]) => ({
    month,
    items: groupItems,
  }));
}

export function MonthAccordion<T>({
  items,
  getDate,
  summaryExtra,
  renderItem,
}: {
  items: T[];
  getDate: (item: T) => string | undefined | null;
  summaryExtra?: (groupItems: T[]) => string;
  renderItem: (item: T) => React.ReactNode;
}) {
  const groups = groupByMonth(items, getDate);
  return (
    <div className="month-groups">
      {groups.map((g) => (
        <details className="month-group" key={g.month}>
          <summary className="month-summary">
            <strong>{g.month}</strong>
            <span className="muted">
              共 {g.items.length} 条
              {summaryExtra ? ` · ${summaryExtra(g.items)}` : ""}
            </span>
          </summary>
          <div className="month-body">{g.items.map(renderItem)}</div>
        </details>
      ))}
    </div>
  );
}
