type Point = readonly [x: number, y: number];
type Stroke = readonly [from: Point, to: Point];

export function iconStrokes(path: string): Stroke[] {
  const strokes: Stroke[] = [];
  let point: Point = [0, 0];
  let origin = point;
  for (const match of path.matchAll(/([MLQCZ])([^MLQCZ]*)/g)) {
    const [x, y, a, b, c, d] = match[2].trim().split(/\s+/).map(Number);
    const next: Point = [x, y];
    switch (match[1]) {
      case "M":
        point = origin = next;
        break;
      case "L":
        strokes.push([point, next]);
        point = next;
        break;
      case "Z":
        strokes.push([point, origin]);
        point = origin;
        break;
      case "Q":
      case "C": {
        const cubic = match[1] === "C";
        const [startX, startY] = point;
        const end: Point = cubic ? [c, d] : [a, b];
        for (let index = 1; index <= 6; index++) {
          const t = index / 6;
          const u = 1 - t;
          const sample = (start: number, first: number, second: number, last: number) => cubic
            ? u ** 3 * start + 3 * u ** 2 * t * first + 3 * u * t ** 2 * second + t ** 3 * last
            : u ** 2 * start + 2 * u * t * first + t ** 2 * last;
          const target: Point = [sample(startX, x, a, end[0]), sample(startY, y, b, end[1])];
          strokes.push([point, target]);
          point = target;
        }
        break;
      }
    }
  }
  return strokes;
}
