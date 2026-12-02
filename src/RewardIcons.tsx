import React from "react";

export type RewardIconOption = { id: string; label: string; bg: string };

export const REWARD_ICONS: RewardIconOption[] = [
  { id: "racecar", label: "酷炫赛车", bg: "#fdebe6" },
  { id: "lego", label: "乐高积木", bg: "#fef4db" },
  { id: "minecraft", label: "方块世界", bg: "#e5f3e2" },
  { id: "zelda", label: "勇者盾牌", bg: "#e6f2ef" },
  { id: "robot", label: "机甲机器人", bg: "#e7effa" },
  { id: "dino", label: "小恐龙", bg: "#eaf4e4" },
  { id: "rocket", label: "太空火箭", bg: "#ece9fb" },
  { id: "game", label: "游戏时光", bg: "#e8eef8" },
  { id: "icecream", label: "冰淇淋", bg: "#fcecf2" },
  { id: "bike", label: "户外骑行", bg: "#e9f5ee" },
  { id: "book", label: "绘本故事", bg: "#faf1e1" },
  { id: "gift", label: "惊喜礼盒", bg: "#fdf0e6" },
];

export function resolveRewardIcon(icon?: string | null, cost = 30): string {
  if (icon && REWARD_ICONS.some((x) => x.id === icon)) return icon;
  return cost <= 30 ? "lego" : cost <= 60 ? "racecar" : "gift";
}

function IconSvg({ id }: { id: string }) {
  switch (id) {
    case "racecar":
      return (
        <svg viewBox="0 0 64 64" width="44" height="44" aria-hidden="true">
          <path d="M10 38h44l-3-10-12-2-7-8H21l-5 8-6 3z" fill="#e5533d" />
          <path d="M23 21h9l5 6H19z" fill="#bfe8ff" />
          <rect x="26" y="29" width="12" height="4" rx="2" fill="#ffd447" />
          <circle cx="20" cy="40" r="7" fill="#2d3748" />
          <circle cx="20" cy="40" r="3" fill="#e2e8f0" />
          <circle cx="46" cy="40" r="7" fill="#2d3748" />
          <circle cx="46" cy="40" r="3" fill="#e2e8f0" />
          <path d="M6 34h5v3H6z" fill="#ffd447" />
        </svg>
      );
    case "lego":
      return (
        <svg viewBox="0 0 64 64" width="44" height="44" aria-hidden="true">
          <rect x="12" y="30" width="40" height="20" rx="4" fill="#f5b82e" />
          <rect x="17" y="24" width="10" height="7" rx="2" fill="#f5b82e" />
          <rect x="37" y="24" width="10" height="7" rx="2" fill="#f5b82e" />
          <rect x="22" y="16" width="20" height="14" rx="3" fill="#e5533d" />
          <rect x="25" y="11" width="6" height="5" rx="1.5" fill="#e5533d" />
          <rect x="33" y="11" width="6" height="5" rx="1.5" fill="#e5533d" />
        </svg>
      );
    case "minecraft":
      return (
        <svg viewBox="0 0 64 64" width="44" height="44" aria-hidden="true">
          <rect x="12" y="12" width="40" height="40" rx="5" fill="#8b5a2b" />
          <path d="M12 17a5 5 0 0 1 5-5h30a5 5 0 0 1 5 5v9H12z" fill="#5aa444" />
          <rect x="18" y="24" width="8" height="6" fill="#5aa444" />
          <rect x="34" y="24" width="10" height="8" fill="#5aa444" />
          <rect x="20" y="34" width="6" height="6" fill="#704721" />
          <rect x="36" y="38" width="8" height="6" fill="#704721" />
          <rect x="28" y="42" width="6" height="6" fill="#9c6a3a" />
        </svg>
      );
    case "zelda":
      return (
        <svg viewBox="0 0 64 64" width="44" height="44" aria-hidden="true">
          <path d="M32 8 52 16v15c0 13-8.5 21.5-20 26C20.5 52.5 12 44 12 31V16z" fill="#2b6cb0" stroke="#e2b73b" strokeWidth="3.5" />
          <polygon points="32,18 37,27 27,27" fill="#ffd447" />
          <polygon points="26,28 31,37 21,37" fill="#ffd447" />
          <polygon points="38,28 43,37 33,37" fill="#ffd447" />
          <circle cx="32" cy="44" r="3.5" fill="#e5533d" />
        </svg>
      );
    case "robot":
      return (
        <svg viewBox="0 0 64 64" width="44" height="44" aria-hidden="true">
          <line x1="32" y1="10" x2="32" y2="18" stroke="#4a7c59" strokeWidth="3" strokeLinecap="round" />
          <circle cx="32" cy="9" r="3.5" fill="#e5533d" />
          <rect x="16" y="18" width="32" height="24" rx="8" fill="#5a9bd5" />
          <circle cx="25" cy="29" r="4" fill="#fff" />
          <circle cx="39" cy="29" r="4" fill="#fff" />
          <circle cx="25" cy="29" r="2" fill="#1e293b" />
          <circle cx="39" cy="29" r="2" fill="#1e293b" />
          <rect x="25" y="36" width="14" height="3" rx="1.5" fill="#ffd447" />
          <rect x="22" y="44" width="20" height="10" rx="4" fill="#3b78b3" />
        </svg>
      );
    case "dino":
      return (
        <svg viewBox="0 0 64 64" width="44" height="44" aria-hidden="true">
          <path d="M18 46c0-14 6-26 18-26 7 0 12 4 12 10 0 4-3 7-7 7h-4v13H18z" fill="#5aa444" />
          <path d="M18 36c-5 2-8 6-8 10h10z" fill="#5aa444" />
          <circle cx="39" cy="26" r="2.5" fill="#1e293b" />
          <path d="M24 22l-4-3 2 5M29 19l-3-4 1 5" stroke="#ffd447" strokeWidth="2.5" strokeLinecap="round" />
          <rect x="22" y="48" width="6" height="6" rx="2" fill="#468535" />
          <rect x="31" y="48" width="6" height="6" rx="2" fill="#468535" />
        </svg>
      );
    case "rocket":
      return (
        <svg viewBox="0 0 64 64" width="44" height="44" aria-hidden="true">
          <path d="M32 8c9 8 12 18 12 30H20c0-12 3-22 12-30z" fill="#f8fafc" stroke="#396c54" strokeWidth="2.5" />
          <path d="M32 8c5 4 8 9 9.5 14h-19C24 17 27 12 32 8z" fill="#e5533d" />
          <circle cx="32" cy="29" r="5" fill="#63b3ed" />
          <path d="M20 34l-7 8h7zM44 34l7 8h-7z" fill="#e5533d" />
          <path d="M27 42l5 12 5-12z" fill="#ffd447" />
        </svg>
      );
    case "game":
      return (
        <svg viewBox="0 0 64 64" width="44" height="44" aria-hidden="true">
          <rect x="10" y="20" width="44" height="26" rx="12" fill="#4f6d9a" />
          <path d="M22 28v10M17 33h10" stroke="#fff" strokeWidth="3.5" strokeLinecap="round" />
          <circle cx="42" cy="30" r="3" fill="#ffd447" />
          <circle cx="47" cy="35" r="3" fill="#e5533d" />
        </svg>
      );
    case "icecream":
      return (
        <svg viewBox="0 0 64 64" width="44" height="44" aria-hidden="true">
          <polygon points="22,34 42,34 32,56" fill="#e2a856" />
          <circle cx="26" cy="28" r="9" fill="#f687b3" />
          <circle cx="38" cy="28" r="9" fill="#fef08a" />
          <circle cx="32" cy="19" r="9" fill="#fc8181" />
          <circle cx="32" cy="11" r="3" fill="#e53e3e" />
        </svg>
      );
    case "bike":
      return (
        <svg viewBox="0 0 64 64" width="44" height="44" aria-hidden="true">
          <circle cx="18" cy="42" r="9" fill="none" stroke="#396c54" strokeWidth="3.5" />
          <circle cx="46" cy="42" r="9" fill="none" stroke="#396c54" strokeWidth="3.5" />
          <path d="M18 42 29 26h10l7 16M29 26l4 16H18M38 22h6" fill="none" stroke="#e5533d" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="48" cy="15" r="5" fill="#ffd447" />
        </svg>
      );
    case "book":
      return (
        <svg viewBox="0 0 64 64" width="44" height="44" aria-hidden="true">
          <rect x="14" y="12" width="36" height="40" rx="5" fill="#4a8966" />
          <rect x="19" y="12" width="4" height="40" fill="#2f5e44" />
          <polygon points="36,21 38,26 43,26 39,29 40,34 36,31 32,34 33,29 29,26 34,26" fill="#ffd447" />
          <rect x="28" y="39" width="16" height="3" rx="1.5" fill="#fff" />
        </svg>
      );
    default:
      return (
        <svg viewBox="0 0 64 64" width="44" height="44" aria-hidden="true">
          <rect x="14" y="24" width="36" height="28" rx="4" fill="#f5b82e" />
          <rect x="11" y="18" width="42" height="9" rx="3" fill="#e5533d" />
          <rect x="29" y="18" width="6" height="34" fill="#e5533d" />
          <path d="M32 18c-5-8-12-5-9 0M32 18c5-8 12-5 9 0" fill="none" stroke="#e5533d" strokeWidth="3.5" strokeLinecap="round" />
        </svg>
      );
  }
}

export function RewardIcon({ icon, cost }: { icon?: string | null; cost?: number }) {
  const id = resolveRewardIcon(icon, cost);
  const meta = REWARD_ICONS.find((x) => x.id === id) || REWARD_ICONS[REWARD_ICONS.length - 1];
  return (
    <div className="reward-art reward-svg-art" style={{ background: meta.bg }} title={meta.label}>
      <IconSvg id={id} />
    </div>
  );
}
