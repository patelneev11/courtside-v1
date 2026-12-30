import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { Animated, Easing, Platform, Pressable, Text, View, type GestureResponderEvent } from "react-native";
import { motion } from "@courtside/ui/tokens";
import { inter } from "../design/brand";

type Point = [number, number];
type Joint = "head" | "chest" | "hip" | "farKnee" | "farFoot" | "nearKnee" | "nearFoot" | "farElbow" | "farHand"
  | "nearElbow" | "nearHand" | "racquet" | "ball";
type Pose = Record<Joint, Point>;
export type CourtHandle = { serve: () => Promise<void> };

/** Joint positions in the sign-in reference's 640×460 scene. "far" limbs sit behind the torso, "near" limbs in front. */
const poses = {
  ready: {
    head: [268, 188], chest: [258, 240], hip: [242, 310],
    farKnee: [212, 366], farFoot: [186, 430], nearKnee: [290, 362], nearFoot: [306, 430],
    farElbow: [300, 276], farHand: [330, 270], nearElbow: [262, 298], nearHand: [316, 286],
    racquet: [376, 250], ball: [332, 262],
  },
  sit: {
    head: [112, 258], chest: [104, 306], hip: [100, 368],
    farKnee: [152, 366], farFoot: [150, 430], nearKnee: [168, 372], nearFoot: [186, 430],
    farElbow: [128, 340], farHand: [154, 356], nearElbow: [122, 348], nearHand: [160, 364],
    racquet: [226, 404], ball: [72, 431],
  },
  backswing: {
    head: [262, 190], chest: [252, 242], hip: [240, 312],
    farKnee: [210, 366], farFoot: [184, 430], nearKnee: [292, 362], nearFoot: [308, 430],
    farElbow: [304, 258], farHand: [346, 254], nearElbow: [214, 272], nearHand: [186, 286],
    racquet: [122, 270], ball: [430, 270],
  },
  contact: {
    head: [278, 190], chest: [266, 242], hip: [248, 312],
    farKnee: [214, 366], farFoot: [186, 430], nearKnee: [304, 362], nearFoot: [318, 430],
    farElbow: [236, 276], farHand: [204, 262], nearElbow: [312, 280], nearHand: [346, 272],
    racquet: [414, 258], ball: [424, 260],
  },
  swing: {
    head: [280, 188], chest: [268, 240], hip: [250, 310],
    farKnee: [216, 366], farFoot: [186, 430], nearKnee: [302, 362], nearFoot: [318, 430],
    farElbow: [234, 280], farHand: [220, 300], nearElbow: [320, 222], nearHand: [288, 190],
    racquet: [224, 158], ball: [610, 250],
  },
  toss: {
    head: [250, 178], chest: [246, 232], hip: [250, 306],
    farKnee: [232, 366], farFoot: [196, 430], nearKnee: [296, 360], nearFoot: [292, 430],
    farElbow: [292, 182], farHand: [308, 126], nearElbow: [184, 232], nearHand: [180, 180],
    racquet: [208, 112], ball: [316, 58],
  },
  strike: {
    head: [266, 164], chest: [260, 218], hip: [250, 290],
    farKnee: [228, 352], farFoot: [208, 414], nearKnee: [284, 350], nearFoot: [278, 418],
    farElbow: [302, 262], farHand: [276, 286], nearElbow: [300, 158], nearHand: [320, 104],
    racquet: [344, 48], ball: [352, 40],
  },
  follow: {
    head: [300, 204], chest: [286, 252], hip: [256, 314],
    farKnee: [212, 362], farFoot: [164, 404], nearKnee: [314, 368], nearFoot: [320, 430],
    farElbow: [246, 282], farHand: [272, 304], nearElbow: [304, 312], nearHand: [252, 340],
    racquet: [190, 366], ball: [590, 318],
  },
} satisfies Record<string, Pose>;
type PoseName = keyof typeof poses;

/** [pose, duration, ball arc height, ball position] */
const rally: [PoseName, number, number?, Point?][] = [
  ["ready", 260], ["toss", 480, 40], ["strike", 190], ["follow", 260, 30],
  ["ready", 340, 60, [620, 250]], ["backswing", 420, 90], ["contact", 180], ["swing", 260, 40],
  ["ready", 360, 60, [620, 260]], ["backswing", 420, 90], ["contact", 180], ["swing", 260, 40],
  ["ready", 420, 120],
];

const mix = (a: Point, b: Point, t: number): Point => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const near = "#F4F4F2", far = "#B9C9C0", kit = "#E06D44", lime = "#D9F24B";

function engine(draw: (pose: Pose) => void) {
  let current: Pose = poses.ready;
  let frame = 0;
  let settle: (reached: boolean) => void = () => {};
  let still = false;
  function stop() {
    cancelAnimationFrame(frame);
    settle(false);
  }
  /** Resolves true when the pose is reached, false if another pose interrupted it. */
  function pose(name: PoseName, duration = 380, arc = 0, ball: Point = poses[name].ball): Promise<boolean> {
    stop();
    const from = current, to: Pose = { ...poses[name], ball };
    if (still || !duration) {
      draw(current = to);
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      settle = resolve;
      const start = Date.now();
      const step = () => {
        const t = Math.min(1, (Date.now() - start) / duration);
        const eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
        const next = {} as Pose;
        for (const key of Object.keys(to) as Joint[]) next[key] = mix(from[key], to[key], eased);
        next.ball = mix(from.ball, to.ball, t);
        next.ball[1] -= arc * 4 * t * (1 - t);
        draw(current = next);
        if (t < 1) frame = requestAnimationFrame(step);
        else resolve(true);
      };
      frame = requestAnimationFrame(step);
    });
  }
  /** Rallies until another pose interrupts it. */
  async function play() {
    if (still) return void pose("ready");
    for (;;) {
      for (const step of rally) if (!(await pose(...step))) return;
    }
  }
  async function react(point: Point) {
    if (still) return void pose(current.racquet[0] === poses.contact.racquet[0] ? "ready" : "contact");
    draw(current = { ...current, ball: point });
    const overhead = point[1] < 200;
    if (!(await pose(overhead ? "toss" : "backswing", 160, 0, point))) return;
    if (!(await pose(overhead ? "strike" : "contact", 120))) return;
    if (!(await pose(overhead ? "follow" : "swing", 220, 30))) return;
    void play();
  }
  return { pose, play, react, stop, setStill: (value: boolean) => { still = value; } };
}

/** A round-ended segment tapering from one radius to another. */
function limb(key: string, a: Point, ra: number, b: Point, rb: number, color: string, s: number) {
  const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / Math.max(5, Math.min(ra, rb))));
  return Array.from({ length: steps + 1 }, (_, i) => {
    const [x, y] = mix(a, b, i / steps), r = ra + (rb - ra) * (i / steps);
    return <View key={key + i} style={{ position: "absolute", left: (x - r) * s, top: (y - r) * s, width: 2 * r * s, height: 2 * r * s,
      borderRadius: r * s, backgroundColor: color }} />;
  });
}

function line(key: string | number, a: Point, b: Point, width: number, color: string, s: number) {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const [x, y] = mix(a, b, 0.5);
  return <View key={key} style={{ position: "absolute", left: (x - length / 2) * s, top: (y - width / 2) * s, width: length * s,
    height: width * s, backgroundColor: color, transform: [{ rotate: `${Math.atan2(b[1] - a[1], b[0] - a[0])}rad` }] }} />;
}

function box(x: number, y: number, width: number, height: number, radius: number, color: string, s: number) {
  return <View style={{ position: "absolute", left: x * s, top: y * s, width: width * s, height: height * s, borderRadius: radius * s,
    backgroundColor: color }} />;
}

const court: [Point, Point, number?][] = [
  [[40, 452], [215, 270]], [[215, 270], [425, 270]], [[425, 270], [600, 452]], [[600, 452], [40, 452]],
  [[92, 452], [236, 270]], [[548, 452], [404, 270]], [[160, 328], [480, 328]], [[320, 328], [320, 452]], [[150, 338], [490, 338], 5],
];

const strings: [Point, Point][] = [
  ...[[-20, 30], [-10, 39], [0, 42], [10, 39], [20, 30]].map(([x, h]) => [[x, -h!], [x, h!]] as [Point, Point]),
  ...[[-26, 25], [-13, 30], [0, 32], [13, 30], [26, 25]].map(([y, w]) => [[-w!, y], [w!, y]] as [Point, Point]),
];

function Racquet({ pose, s }: { pose: Pose; s: number }) {
  const hand = pose.nearHand, [rx, ry] = pose.racquet;
  const angle = Math.atan2(ry - hand[1], rx - hand[0]);
  const reach = Math.hypot(rx - hand[0], ry - hand[1]);
  const throat = mix(hand, pose.racquet, Math.max(0, reach - 41) / (reach || 1));
  return <>
    {limb("handle", hand, 6, throat, 5, kit, s)}
    <View style={{ position: "absolute", left: rx * s, top: ry * s, transform: [{ rotate: `${angle + Math.PI / 2}rad` }] }}>
      <View style={{ position: "absolute", left: -37.5 * s, top: -37.5 * s, width: 75 * s, height: 75 * s, borderRadius: 37.5 * s,
        borderWidth: 9 * s, borderColor: kit, backgroundColor: "rgba(244, 244, 242, 0.14)", transform: [{ scaleY: 95 / 75 }] }} />
      {strings.map(([a, b], i) => line(i, a, b, 1.4, "rgba(244, 244, 242, 0.75)", s))}
    </View>
  </>;
}

function Player({ pose, s }: { pose: Pose; s: number }) {
  const shoulder = mix(pose.chest, pose.head, 0.12);
  const leg = (id: string, knee: Point, foot: Point, color: string) => <>
    {limb(id + "thigh", pose.hip, 25, knee, 14, color, s)}
    {limb(id + "shin", knee, 17, foot, 7, color, s)}
    {box(foot[0] - 16, foot[1] - 10, 52, 22, 11, color, s)}
  </>;
  const arm = (id: string, elbow: Point, hand: Point, color: string) => <>
    {limb(id + "upper", shoulder, 16, elbow, 9, color, s)}
    {limb(id + "fore", elbow, 11, hand, 6, color, s)}
    {limb(id + "hand", hand, 8, hand, 8, color, s)}
  </>;
  const [hx, hy] = pose.head;
  return <>
    {leg("far", pose.farKnee, pose.farFoot, far)}
    {arm("farArm", pose.farElbow, pose.farHand, far)}
    {leg("near", pose.nearKnee, pose.nearFoot, near)}
    {limb("torso", pose.chest, 36, pose.hip, 23, near, s)}
    {limb("neck", pose.chest, 13, pose.head, 11, near, s)}
    {limb("shortsNear", pose.hip, 27, mix(pose.hip, pose.nearKnee, 0.42), 20, kit, s)}
    {limb("shortsFar", pose.hip, 27, mix(pose.hip, pose.farKnee, 0.42), 20, kit, s)}
    {box(hx - 25, hy - 25, 50, 50, 25, near, s)}
    <View style={{ position: "absolute", left: (hx - 26) * s, top: (hy - 27) * s, width: 52 * s, height: 19 * s,
      borderTopLeftRadius: 24 * s, borderTopRightRadius: 24 * s, backgroundColor: kit }} />
    {box(hx + 12, hy - 14, 34, 7, 3, kit, s)}
    <Racquet pose={pose} s={s} />
    {arm("nearArm", pose.nearElbow, pose.nearHand, near)}
  </>;
}

/** The serve's ball trail: a curve drawn over the first 70% of its half second, then faded out. */
function Trail({ progress, s }: { progress: number; s: number }) {
  const at = (t: number): Point => mix(mix([352, 40], [470, 120], t), mix([470, 120], [590, 318], t), t);
  const drawn = Math.min(1, progress / 0.7);
  return <View style={{ opacity: progress < 0.7 ? 0.8 : 0.7 * (1 - progress) / 0.3 }}>
    {Array.from({ length: Math.round(drawn * 20) }, (_, i) => line(i, at(i / 20), at((i + 1) / 20), 5, lime, s))}
  </View>;
}

/** The sign-in court: a player rallying, serving on submit and sitting out while a password is kept private. */
export function CourtScene({ resting, still, busy, ref }: { resting: boolean; still: boolean; busy: boolean; ref?: Ref<CourtHandle> }) {
  const [size, setSize] = useState({ width: 390, height: 150 });
  const [pose, setPose] = useState<Pose>(poses.ready);
  const [trail, setTrail] = useState(0);
  const [ace, setAce] = useState(false);
  const [scene] = useState(() => engine(setPose));
  const pop = useRef(new Animated.Value(0)).current;
  const serving = useRef(false);

  useEffect(() => {
    scene.setStill(still);
    if (serving.current) return;
    if (resting) void scene.pose("sit", 420);
    else void scene.play();
    return scene.stop;
  }, [scene, resting, still]);

  useImperativeHandle(ref, () => ({
    async serve() {
      serving.current = true;
      let trailFrame = 0;
      if (still) await scene.pose("strike");
      else {
        await scene.pose("toss", 220, 30);
        await scene.pose("strike", 120);
        const start = Date.now();
        const step = () => {
          const t = Math.min(1, (Date.now() - start) / 500);
          setTrail(t);
          if (t < 1) trailFrame = requestAnimationFrame(step);
        };
        step();
        await scene.pose("follow", 200);
      }
      setAce(true);
      if (still) pop.setValue(1);
      else Animated.spring(pop, { ...motion.spring.snappy, toValue: 1, useNativeDriver: Platform.OS !== "web" }).start();
      await new Promise((resolve) => setTimeout(resolve, still ? 250 : 650));
      cancelAnimationFrame(trailFrame);
      serving.current = false;
    },
  }), [scene, still, pop]);

  const s = Math.min(size.width / 640, size.height / 460);
  const left = (size.width - 640 * s) / 2, top = size.height - 460 * s;

  function hit({ nativeEvent }: GestureResponderEvent) {
    if (busy || resting) return;
    const event = nativeEvent as { offsetX?: number; offsetY?: number; locationX?: number; locationY?: number; detail?: number };
    const x = event.offsetX ?? event.locationX, y = event.offsetY ?? event.locationY;
    // A keyboard press has no position, so the ball comes to the forehand.
    void scene.react(x === undefined || y === undefined || (Platform.OS === "web" && !event.detail)
      ? [430, 270] : [(x - left) / s, (y - top) / s]);
  }

  const description = resting ? "Tennis player sitting down" : "Tennis player serving";
  return (
    <View style={{ flex: 1 }} onLayout={({ nativeEvent }) => setSize(nativeEvent.layout)}>
      <Pressable accessibilityRole="button" accessibilityLabel="Hit a ball" onPress={hit} style={{ flex: 1 }}>
        <View pointerEvents="none" accessible accessibilityRole="image" accessibilityLabel={description}
          style={{ position: "absolute", left, top, width: 640 * s, height: 460 * s }}>
          {court.map(([a, b, width = 2.5], i) => line(i, a, b, width, "rgba(244, 244, 242, 0.38)", s))}
          {box(52, 392, 9, 46, 3, "#9DB0A6", s)}
          {box(150, 392, 9, 46, 3, "#9DB0A6", s)}
          {box(56, 318, 7, 70, 3, "#9DB0A6", s)}
          {box(44, 316, 30, 34, 6, "#EFECE6", s)}
          {box(40, 384, 132, 13, 6, "#EFECE6", s)}
          {box((pose.farFoot[0] + pose.nearFoot[0]) / 2 + 6 - 92, 427, 184, 22, 11, "rgba(0, 0, 0, 0.28)", s)}
          {trail > 0 && trail < 1 && <Trail progress={trail} s={s} />}
          <Player pose={pose} s={s} />
          {box(pose.ball[0] - 10, pose.ball[1] - 10, 20, 20, 10, lime, s)}
        </View>
      </Pressable>
      {ace && <Animated.View pointerEvents="none" style={{ position: "absolute", right: "8%", top: 0, opacity: pop,
        transform: [{ scale: pop.interpolate({ inputRange: [0, 1], outputRange: [0.6, 1], easing: Easing.linear }) }, { rotate: "-6deg" }] }}>
        <Text style={[inter(800), { fontSize: 36, color: lime, letterSpacing: -1 }]}>ACE!</Text>
      </Animated.View>}
    </View>
  );
}
