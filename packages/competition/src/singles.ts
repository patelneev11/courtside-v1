export type SetScore = { playerAGames: number; playerBGames: number };

export function validScore(sets: SetScore[]) {
  let a = 0;
  let b = 0;
  for (const { playerAGames, playerBGames } of sets) {
    const high = Math.max(playerAGames, playerBGames);
    const low = Math.min(playerAGames, playerBGames);
    if ((high !== 6 || low > 4) && (high !== 7 || (low !== 5 && low !== 6))) return;
    if (a === 2 || b === 2) return;
    if (playerAGames > playerBGames) a++;
    else b++;
  }
  if (a === 2 || b === 2) return a === 2 ? "a" : "b";
}

export function standingDelta(sets: SetScore[], playerA: boolean, won: boolean) {
  const result = { wins: Number(won), losses: Number(!won), points: Number(won), setsWon: 0, setsLost: 0, gamesWon: 0, gamesLost: 0 };
  for (const { playerAGames, playerBGames } of sets) {
    const [own, other] = playerA ? [playerAGames, playerBGames] : [playerBGames, playerAGames];
    result.setsWon += Number(own > other);
    result.setsLost += Number(own < other);
    result.gamesWon += own;
    result.gamesLost += other;
  }
  return result;
}
