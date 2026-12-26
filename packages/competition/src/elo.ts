export const algorithmVersion = "courtside-singles-elo-v1";

export function seedRating(band: number | null | undefined) {
  switch (band) {
    case 3: return 1300;
    case 3.5: return 1400;
    case 4.5: return 1600;
    default: return 1500;
  }
}

export function confidence(ratedMatches: number) {
  return ratedMatches < 5 ? "provisional" : "established";
}

export function applyElo(ratingA: number, ratingB: number, aWon: boolean): [number, number] {
  const expected = 1 / (1 + 10 ** ((ratingB - ratingA) / 400));
  const delta = 32 * (Number(aWon) - expected);
  return [ratingA + delta, ratingB - delta];
}
