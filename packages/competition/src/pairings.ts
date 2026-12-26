export function roundRobin(players: string[], week: number): [string, string][] {
  const rotation: (string | undefined)[] = [...players].sort();
  if (rotation.length % 2) rotation.push(undefined);
  if (rotation.length < 2) return [];
  for (let i = 0; i < (week - 1) % (rotation.length - 1); i++) rotation.splice(1, 0, rotation.pop());
  const pairs: [string, string][] = [];
  for (let i = 0; i < rotation.length / 2; i++) {
    const a = rotation[i];
    const b = rotation[rotation.length - 1 - i];
    if (a && b) pairs.push([a, b]);
  }
  return pairs;
}
