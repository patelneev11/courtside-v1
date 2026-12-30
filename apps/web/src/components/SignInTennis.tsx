import { useEffect, useRef, useState, type MouseEvent } from "react";
import styles from "./sign-in.module.css";

type Point = [number, number];
type Pose = Record<"head" | "chest" | "hip" | "farKnee" | "farFoot" | "nearKnee" | "nearFoot" |
  "farElbow" | "farHand" | "nearElbow" | "nearHand" | "racquet" | "ball", Point>;

function motion(scene: SVGSVGElement) {
  const $ = (name: string) => scene.querySelector(`[data-part="${name}"]`)!;
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  const poses = {
    ready: {
      head: [268, 188], chest: [258, 240], hip: [242, 310],
      farKnee: [212, 366], farFoot: [186, 430], nearKnee: [290, 362], nearFoot: [306, 430],
      farElbow: [300, 276], farHand: [330, 270], nearElbow: [262, 298], nearHand: [316, 286],
      racquet: [376, 250], ball: [332, 262]
    },
    sit: {
      head: [112, 258], chest: [104, 306], hip: [100, 368],
      farKnee: [152, 366], farFoot: [150, 430], nearKnee: [168, 372], nearFoot: [186, 430],
      farElbow: [128, 340], farHand: [154, 356], nearElbow: [122, 348], nearHand: [160, 364],
      racquet: [226, 404], ball: [72, 431]
    },
    backswing: {
      head: [262, 190], chest: [252, 242], hip: [240, 312],
      farKnee: [210, 366], farFoot: [184, 430], nearKnee: [292, 362], nearFoot: [308, 430],
      farElbow: [304, 258], farHand: [346, 254], nearElbow: [214, 272], nearHand: [186, 286],
      racquet: [122, 270], ball: [430, 270]
    },
    contact: {
      head: [278, 190], chest: [266, 242], hip: [248, 312],
      farKnee: [214, 366], farFoot: [186, 430], nearKnee: [304, 362], nearFoot: [318, 430],
      farElbow: [236, 276], farHand: [204, 262], nearElbow: [312, 280], nearHand: [346, 272],
      racquet: [414, 258], ball: [424, 260]
    },
    swing: {
      head: [280, 188], chest: [268, 240], hip: [250, 310],
      farKnee: [216, 366], farFoot: [186, 430], nearKnee: [302, 362], nearFoot: [318, 430],
      farElbow: [234, 280], farHand: [220, 300], nearElbow: [320, 222], nearHand: [288, 190],
      racquet: [224, 158], ball: [610, 250]
    },
    toss: {
      head: [250, 178], chest: [246, 232], hip: [250, 306],
      farKnee: [232, 366], farFoot: [196, 430], nearKnee: [296, 360], nearFoot: [292, 430],
      farElbow: [292, 182], farHand: [308, 126], nearElbow: [184, 232], nearHand: [180, 180],
      racquet: [208, 112], ball: [316, 58]
    },
    strike: {
      head: [266, 164], chest: [260, 218], hip: [250, 290],
      farKnee: [228, 352], farFoot: [208, 414], nearKnee: [284, 350], nearFoot: [278, 418],
      farElbow: [302, 262], farHand: [276, 286], nearElbow: [300, 158], nearHand: [320, 104],
      racquet: [344, 48], ball: [352, 40]
    },
    follow: {
      head: [300, 204], chest: [286, 252], hip: [256, 314],
      farKnee: [212, 362], farFoot: [164, 404], nearKnee: [314, 368], nearFoot: [320, 430],
      farElbow: [246, 282], farHand: [272, 304], nearElbow: [304, 312], nearHand: [252, 340],
      racquet: [190, 366], ball: [590, 318]
    }
  } satisfies Record<string, Pose>;

  type PoseName = keyof typeof poses;
  const mix = (a: Point, b: Point, t: number): Point => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const n = (v: number) => v.toFixed(1);

  // A tapered, round-ended muscle segment.
  function limb([x1, y1]: Point, r1: number, [x2, y2]: Point, r2: number) {
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const length = Math.hypot(x2 - x1, y2 - y1) || 1;
    const spread = Math.acos(Math.max(-1, Math.min(1, (r1 - r2) / length)));
    const at = (x: number, y: number, r: number, a: number) => `${n(x + r * Math.cos(a))} ${n(y + r * Math.sin(a))}`;
    return `M${at(x1, y1, r1, angle + spread)}A${r1} ${r1} 0 ${spread < Math.PI / 2 ? 1 : 0} 1 ${at(x1, y1, r1, angle - spread)}` +
      `L${at(x2, y2, r2, angle - spread)}A${r2} ${r2} 0 ${spread > Math.PI / 2 ? 1 : 0} 1 ${at(x2, y2, r2, angle + spread)}Z`;
  }
  const shoe = ([x, y]: Point) => `M${n(x - 16)} ${n(y - 8)}Q${n(x)} ${n(y - 16)} ${n(x + 14)} ${n(y - 4)}L${n(x + 34)} ${n(y + 3)}Q${n(x + 36)} ${n(y + 12)} ${n(x + 24)} ${n(y + 12)}H${n(x - 16)}Z`;

  let current = { ...poses.ready };
  let frame = 0;

  function draw(p: Pose) {
    const shoulder = mix(p.chest, p.head, .12);
    const leg = (knee: Point, foot: Point) => limb(p.hip, 25, knee, 14) + limb(knee, 17, foot, 7) + shoe(foot);
    const arm = (elbow: Point, hand: Point) => limb(shoulder, 16, elbow, 9) + limb(elbow, 11, hand, 6) + limb(hand, 8, hand, 8);
    $("farLeg").setAttribute("d", leg(p.farKnee, p.farFoot));
    $("nearLeg").setAttribute("d", leg(p.nearKnee, p.nearFoot));
    $("farArm").setAttribute("d", arm(p.farElbow, p.farHand));
    $("nearArm").setAttribute("d", arm(p.nearElbow, p.nearHand));
    $("torso").setAttribute("d", limb(p.chest, 36, p.hip, 23) + limb(p.chest, 13, p.head, 11));
    $("shorts").setAttribute("d", limb(p.hip, 27, mix(p.hip, p.nearKnee, .42), 20) + limb(p.hip, 27, mix(p.hip, p.farKnee, .42), 20));
    $("head").setAttribute("transform", `translate(${n(p.head[0])} ${n(p.head[1])})`);
    const [hx, hy] = p.nearHand, [rx, ry] = p.racquet;
    const angle = Math.atan2(ry - hy, rx - hx);
    const reach = Math.hypot(rx - hx, ry - hy);
    const throat = mix(p.nearHand, p.racquet, Math.max(0, reach - 41) / (reach || 1));
    $("handle").setAttribute("d", limb(p.nearHand, 6, throat, 5));
    $("face").setAttribute("transform", `translate(${n(rx)} ${n(ry)}) rotate(${n(angle * 180 / Math.PI + 90)})`);
    $("ball").setAttribute("cx", n(p.ball[0]));
    $("ball").setAttribute("cy", n(p.ball[1]));
    $("shadow").setAttribute("cx", n((p.farFoot[0] + p.nearFoot[0]) / 2 + 6));
  }

  // Resolves true when the pose is reached, false if another pose interrupted it.
  let settle: (completed: boolean) => void = () => {};
  function pose(name: PoseName, duration = 380, arc = 0, ball = poses[name].ball) {
    cancelAnimationFrame(frame);
    settle(false);
    const from = { ...current }, to = { ...poses[name], ball };
    scene.dataset.pose = name;
    if (!reduced || reduced.matches || !duration) {
      current = { ...to };
      draw(current);
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      settle = resolve;
      const start = performance.now();
      const step = (now: number) => {
        const t = Math.min(1, Math.max(0, (now - start) / duration));
        const eased = t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
        for (const key of Object.keys(to) as (keyof Pose)[]) current[key] = mix(from[key], to[key], eased);
        current.ball = mix(from.ball, to.ball, t);
        current.ball[1] -= arc * 4 * t * (1 - t);
        draw(current);
        if (t < 1) frame = requestAnimationFrame(step);
        else resolve(true);
      };
      frame = requestAnimationFrame(step);
    });
  }

  // [pose, duration, ball arc height, ball position]
  const rally: [PoseName, number, number?, Point?][] = [
    ["ready", 260], ["toss", 480, 40], ["strike", 190], ["follow", 260, 30],
    ["ready", 340, 60, [620, 250]], ["backswing", 420, 90], ["contact", 180], ["swing", 260, 40],
    ["ready", 360, 60, [620, 260]], ["backswing", 420, 90], ["contact", 180], ["swing", 260, 40],
    ["ready", 420, 120]
  ];
  const setState = (state: string) => { scene.dataset.state = state; };

  // Runs until another pose() call interrupts it.
  async function play() {
    setState("playing");
    if (!reduced || reduced.matches) return pose("ready");
    for (;;) {
      for (const step of rally) {
        if (!(await pose(...step)) || reduced?.matches) return;
      }
    }
  }
  function sit(animate: boolean) {
    setState("sitting");
    pose("sit", animate ? 420 : 0);
  }

  function stop() {
    cancelAnimationFrame(frame);
    settle(false);
  }

  async function react(point: Point) {
    setState("playing");
    scene.dataset.hits = String(Number(scene.dataset.hits || 0) + 1);
    if (!reduced || reduced.matches) return pose(scene.dataset.pose === "contact" ? "ready" : "contact");
    current.ball = point;
    draw(current);
    const overhead = point[1] < 200;
    if (!(await pose(overhead ? "toss" : "backswing", 160, 0, point))) return;
    if (!(await pose(overhead ? "strike" : "contact", 120))) return;
    if (!(await pose(overhead ? "follow" : "swing", 220, 30))) return;
    play();
  }
  return { play, sit, hit: react, reduced, stop, pause: () => { stop(); setState("paused"); } };
}

export function SignInTennis({ sitting, disabled }: { sitting: boolean; disabled: boolean }) {
  const scene = useRef<SVGSVGElement>(null);
  const player = useRef<ReturnType<typeof motion>>(null);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    const animation = motion(scene.current!);
    player.current = animation;
    return () => {
      animation.stop();
      player.current = null;
    };
  }, []);

  useEffect(() => {
    const animation = player.current!;
    const rest = () => {
      if (sitting) animation.sit(!paused);
      else if (paused) animation.pause();
      else void animation.play();
    };
    rest();
    animation.reduced?.addEventListener("change", rest);
    return () => {
      animation.reduced?.removeEventListener("change", rest);
    };
  }, [paused, sitting]);

  function hit(event: MouseEvent<HTMLButtonElement>) {
    const matrix = scene.current?.getScreenCTM?.();
    const point = event.detail && matrix
      ? new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse()) : null;
    void player.current?.hit(point ? [point.x, point.y] : [430, 270]);
  }

  return <section className={styles.hero} aria-label="Courtside" data-motion-paused={paused}>
    <p className={styles.kicker}>Courts · Lessons · Classes</p>
    <p className={styles.headline}>Your court is waiting.</p>
    <button className={styles["rally-control"]} type="button" onClick={() => setPaused(!paused)}>
      {paused ? "Play rally animation" : "Pause rally animation"}
    </button>
    <div className={styles.stage}>
      <button type="button" className={styles.court} aria-label="Hit a ball" disabled={disabled || sitting || paused} onClick={hit}>
        <svg ref={scene} aria-hidden="true" viewBox="0 0 640 460" preserveAspectRatio="xMidYMax meet">
        <g className={styles["court-line"]}>
          <path d="M40 452 L215 270 H425 L600 452 Z"/>
          <path d="M92 452 L236 270 M548 452 L404 270"/>
          <path d="M160 328 H480 M320 328 V452"/>
          <path d="M150 338 H490" strokeWidth="5"/>
        </g>
        <g className={styles["bench"]}>
          <rect className={styles["leg"]} x="52" y="392" width="9" height="46" rx="3"/>
          <rect className={styles["leg"]} x="150" y="392" width="9" height="46" rx="3"/>
          <rect className={styles["leg"]} x="56" y="318" width="7" height="70" rx="3"/>
          <rect x="44" y="316" width="30" height="34" rx="6"/>
          <rect x="40" y="384" width="132" height="13" rx="6"/>
        </g>
        <ellipse data-part="shadow" cx="252" cy="438" rx="92" ry="11" fill="rgba(0,0,0,.28)"/>
        <path data-part="trail" className={styles["trail"]}/>
        <g data-part="player">
          <path data-part="farLeg" className={styles["body-far"]}/>
          <path data-part="farArm" className={styles["body-far"]}/>
          <path data-part="nearLeg" className={styles["body-near"]}/>
          <path data-part="torso" className={styles["body-near"]}/>
          <path data-part="shorts" className={styles["kit"]}/>
          <g data-part="head">
            <circle className={styles["body-near"]} r="25"/>
            <path className={styles["kit"]} d="M-25 -8 C-20 -32 18 -34 26 -12 L44 -8 L26 -2 C8 -12 -10 -12 -25 -8 Z"/>
          </g>
          <g data-part="racquet">
            <path data-part="handle" className={styles["kit"]}/>
            <g data-part="face">
              <ellipse className={styles["racquet-frame"]} rx="33" ry="43"/>
              <path className={styles["racquet-strings"]} d="M-20 -30 V30 M-10 -39 V39 M0 -42 V42 M10 -39 V39 M20 -30 V30 M-25 -26 H25 M-30 -13 H30 M-32 0 H32 M-30 13 H30 M-25 26 H25"/>
            </g>
          </g>
          <path data-part="nearArm" className={styles["body-near"]}/>
        </g>
        <circle data-part="ball" className={styles["ball"]} r="10"/>
      </svg>
      </button>
    </div>
  </section>;
}
