export function rewardRequestError(
  balance: number,
  cost: number,
): string | null {
  return balance < cost
    ? `积分还不够哦！当前有 ${balance} 分，兑换需要 ${cost} 分，还差 ${cost - balance} 分。`
    : null;
}

export function gameRequestError(
  seconds: number,
  weeklyRemaining: number,
  ratio = 6,
  rewardLabel = "游戏时间",
  weeklyLimit = 30,
  gameMinutes = 5,
): string | null {
  const needFocusMinutes = gameMinutes * ratio;
  const needSeconds = needFocusMinutes * 60;
  if (seconds < needSeconds) {
    const minutes = Math.floor(seconds / 60);
    return `可用专注时间还不够哦！当前有 ${minutes} 分钟，需要 ${needFocusMinutes} 分钟才能兑换 ${gameMinutes} 分钟${rewardLabel}。待复评和定期中的时间暂不可用。`;
  }
  if (weeklyRemaining < gameMinutes)
    return `本周额外${rewardLabel}已兑换满 ${weeklyLimit} 分钟，下周一可以再申请，储蓄余额会保留。`;
  return null;
}
