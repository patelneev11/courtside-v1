import { useRef, useState, type ReactNode } from "react";
import { Image, Linking, Platform, Pressable, ScrollView, Text, View, type StyleProp, type TextStyle, type ViewStyle } from "react-native";
import { Icon } from "@courtside/ui/native";
import { minTouchTarget, radii, spacing, type IconName, type ThemeMode } from "@courtside/ui/tokens";
import heroCourt from "../../../assets/marketing/hero-court.png";
import backhand from "../../../assets/marketing/stroke-backhand.png";
import forehand from "../../../assets/marketing/stroke-forehand.png";
import serve from "../../../assets/marketing/stroke-serve.png";
import { cardWash, clayWash, heroWash, brandColors, fixed, inter, mono, serif } from "../../design/brand";
import { CourtMatch } from "./CourtMatch";
import { BrandMark } from "../../design/BrandMark";
import { Widget } from "../../design/motion";
import { RouteHeading } from "../RouteHeading";
import * as content from "./content";

const strokeArt = [serve, forehand, backhand];
type Colors = ReturnType<typeof brandColors>;
type Anchor = "book" | "play" | "challenge" | "ai" | "portal" | "pricing";

function Body({ color, style, children }: { color: string; style?: StyleProp<TextStyle>; children: ReactNode }) {
  return <Text style={[inter(400), { fontSize: 16, lineHeight: 24, color }, style]}>{children}</Text>;
}

function Label({ color, style, children }: { color: string; style?: StyleProp<TextStyle>; children: ReactNode }) {
  return <Text style={[inter(800), { fontSize: 12, lineHeight: 16, letterSpacing: 1.5, textTransform: "uppercase", color }, style]}>{children}</Text>;
}

function Heading({ level, color, style, children }: { level: 2 | 3; color: string; style?: StyleProp<TextStyle>; children: ReactNode }) {
  return <Text accessibilityRole="header" {...{ "aria-level": level }}
    style={[inter(800), { fontSize: level === 2 ? 44 : 22, lineHeight: level === 2 ? 44 : 26, letterSpacing: level === 2 ? -2 : -0.6, color }, style]}>{children}</Text>;
}

function SectionHead({ kicker, title, highlight, body, color, sub, accent }: {
  kicker: string; title: string; highlight: string; body: string; color: string; sub: string; accent: string;
}) {
  return (
    <View style={{ gap: spacing.md, marginBottom: spacing.sm }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <View style={{ width: 24, height: 2, backgroundColor: accent }} />
        <Label color={color}>{kicker}</Label>
      </View>
      <Heading level={2} color={color}>{title} <Text style={{ color: accent }}>{highlight}</Text></Heading>
      <Body color={sub}>{body}</Body>
    </View>
  );
}

function Cta({ label, onPress, colors, variant = "primary", background, color, style }: {
  label: string; onPress: () => void; colors: Colors; variant?: "primary" | "outline"; background?: string; color?: string; style?: StyleProp<ViewStyle>;
}) {
  const primary = variant === "primary";
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
      style={({ pressed }) => [{
        minHeight: 48, minWidth: minTouchTarget, paddingHorizontal: spacing.lg, borderRadius: radii.control, borderWidth: 1,
        alignItems: "center", justifyContent: "center", opacity: pressed ? 0.8 : 1,
        backgroundColor: background ?? (primary ? colors.clay : "transparent"), borderColor: primary ? background ?? colors.clay : colors.border,
      }, style]}>
      <Text style={[inter(700), { fontSize: 14, color: color ?? (primary ? colors.onClay : colors.ink) }]}>{label}</Text>
    </Pressable>
  );
}

function Pills({ label, options, icons, selected, onSelect, color, activeBg, activeText, line }: {
  label: string; options: readonly string[]; icons?: readonly IconName[]; selected: number; onSelect: (index: number) => void;
  color: string; activeBg: string; activeText: string; line: string;
}) {
  return (
    <View accessibilityRole="tablist" accessibilityLabel={label} style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
      {options.map((option, index) => {
        const active = index === selected;
        return (
          <Pressable key={option} accessibilityRole="tab" accessibilityState={{ selected: active }} aria-selected={active}
            onPress={() => onSelect(index)}
            style={{ minHeight: minTouchTarget, minWidth: minTouchTarget, paddingHorizontal: spacing.lg, borderRadius: radii.pill, borderWidth: 1,
              flexDirection: "row", gap: 6, justifyContent: "center", alignItems: "center", borderColor: active ? activeBg : line, backgroundColor: active ? activeBg : "transparent" }}>
            {icons && <Icon name={icons[index]!} size={16} color={active ? activeText : color} />}
            <Text style={[inter(700), { fontSize: 13, color: active ? activeText : color }]}>{option}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function Listing({ title, detail, side, colors, wash }: { title: string; detail: string; side: string; colors: Colors; wash: ViewStyle }) {
  return (
    <Widget highlight={colors.clay} style={{ flexDirection: "row", alignItems: "center", gap: spacing.md, padding: spacing.md, backgroundColor: colors.surface, borderRadius: radii.card, ...wash }}>
      <View style={{ flex: 1 }}>
        <Heading level={3} color={colors.ink} style={{ fontSize: 16, lineHeight: 21 }}>{title}</Heading>
        <Body color={colors.sub} style={{ fontSize: 14, lineHeight: 20 }}>{detail}</Body>
      </View>
      <Text style={[inter(800), { fontSize: 12, color: colors.ink }]}>{side}</Text>
    </Widget>
  );
}

function Bullet({ text, soon, color, accent }: { text: string; soon?: boolean; color: string; accent: string }) {
  return (
    <View style={{ flexDirection: "row", gap: 10 }}>
      <Text style={[inter(800), { color: accent }]}>+</Text>
      <Body color={color} style={{ flex: 1, fontSize: 15, lineHeight: 22 }}>
        {text}{soon && <Text style={[inter(800), { fontSize: 10, letterSpacing: 1, color: accent }]}>  SOON</Text>}
      </Body>
    </View>
  );
}

function Card({ background, border, highlight, wash, children, style }: {
  background: string; border?: string; highlight: string; wash: ViewStyle; children: ReactNode; style?: ViewStyle;
}) {
  return <Widget highlight={highlight} style={[{ backgroundColor: background, borderRadius: radii.card, padding: spacing.lg, gap: spacing.md },
    border ? { borderColor: border } : undefined, wash, style]}>{children}</Widget>;
}

function Faq({ colors }: { colors: Colors }) {
  const [open, setOpen] = useState<string[]>([]);
  return (
    <View style={{ marginTop: 35, paddingTop: 28, gap: spacing.lg, borderTopWidth: 1, borderColor: colors.line }}>
      <View style={{ gap: spacing.md }}>
        <Label color={colors.ink}>Membership</Label>
        <Heading level={3} color={colors.ink} style={{ fontSize: 30, lineHeight: 32 }}>Pricing FAQs.</Heading>
      </View>
      <View style={{ borderTopWidth: 1, borderColor: colors.line }}>
        {content.faq.map(([question, answer]) => {
          const expanded = open.includes(question);
          return (
            <View key={question} style={{ borderBottomWidth: 1, borderColor: colors.line }}>
              <Pressable accessibilityRole="button" accessibilityLabel={question} accessibilityState={{ expanded }} aria-expanded={expanded}
                onPress={() => setOpen(expanded ? open.filter((item) => item !== question) : [...open, question])}
                style={{ minHeight: 56, paddingVertical: 13, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.md }}>
                <Text style={[inter(700), { flex: 1, fontSize: 16, color: colors.ink }]}>{question}</Text>
                <View style={{ width: 32, height: 32, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: colors.line, borderRadius: radii.control }}>
                  <Text style={[inter(400), { fontSize: 20, lineHeight: 24, color: colors.punch }]}>{expanded ? "−" : "+"}</Text>
                </View>
              </Pressable>
              {expanded && <Body color={colors.sub} style={{ fontSize: 14, paddingBottom: 17 }}>{answer}</Body>}
            </View>
          );
        })}
      </View>
    </View>
  );
}

export function MarketingScreen({ mode, onToggleMode, focusOnWeb, loading, sessionCheckFailed, onRetry, onSignUp, onSignIn }: {
  mode: ThemeMode; onToggleMode: () => void; focusOnWeb: boolean; loading: boolean; sessionCheckFailed: boolean;
  onRetry: () => void; onSignUp: () => void; onSignIn: () => void;
}) {
  const colors = brandColors(mode);
  const wash = cardWash(mode);
  const scroll = useRef<ScrollView>(null);
  const anchors = useRef<Partial<Record<Anchor, number>>>({});
  const [category, setCategory] = useState(0);
  const [format, setFormat] = useState(0);
  const [elo, setElo] = useState(0);
  const [kudos, setKudos] = useState(false);
  const [stroke, setStroke] = useState(0);
  const [frame, setFrame] = useState(1);
  const [desk, setDesk] = useState(0);
  const [annual, setAnnual] = useState(0);
  const [creditsOpen, setCreditsOpen] = useState(false);
  const go = (anchor?: Anchor) => scroll.current?.scrollTo({ y: anchor ? anchors.current[anchor] ?? 0 : 0, animated: false });
  const anchor = (name: Anchor) => ({ onLayout: (event: { nativeEvent: { layout: { y: number } } }) => { anchors.current[name] = event.nativeEvent.layout.y; } });
  const section: ViewStyle = { paddingHorizontal: 18, paddingVertical: 48, gap: spacing.lg };
  const booking = content.booking[category];
  const fixture = content.fixtures[format];
  const swing = content.strokes[stroke];
  const onStudio = { color: fixed.chalk, activeBg: fixed.chalk, activeText: fixed.night, line: colors.studioLine };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <View {...(Platform.OS === "web" ? { role: "banner" as const } : {})}
        style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: spacing.sm, paddingHorizontal: 14, paddingVertical: spacing.sm, minHeight: 64,
          borderBottomWidth: 1, borderColor: colors.line }}>
        <Pressable accessibilityRole="button" accessibilityLabel="Courtside home" onPress={() => go()} style={{ minHeight: minTouchTarget, justifyContent: "center" }}>
          <BrandMark mode={mode} />
        </Pressable>
        <View style={{ flexDirection: "row", gap: spacing.sm }}>
          <Pressable accessibilityRole="switch" accessibilityLabel="Night session" accessibilityState={{ checked: mode === "dark" }}
            aria-checked={mode === "dark"} onPress={onToggleMode}
            style={{ minHeight: minTouchTarget, minWidth: minTouchTarget, paddingHorizontal: spacing.md, borderRadius: radii.pill, borderWidth: 1,
              borderColor: colors.border, justifyContent: "center", alignItems: "center" }}>
            <Text style={[inter(700), { fontSize: 12, color: colors.ink }]}>{mode === "dark" ? "Night" : "Day"}</Text>
          </Pressable>
          <Cta label="Get on court" onPress={onSignIn} colors={colors} style={{ minHeight: minTouchTarget, paddingHorizontal: spacing.md }} />
        </View>
      </View>
      <ScrollView ref={scroll}>
        <View {...(Platform.OS === "web" ? { role: "main" as const } : {})} style={{ width: "100%", maxWidth: 560, alignSelf: "center" }}>
          <View style={heroWash(mode)}>
          <View style={[section, { paddingTop: 32, paddingBottom: 16 }]}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              <View style={{ width: 24, height: 2, backgroundColor: colors.clay }} />
              <Label color={colors.ink}>The club for your whole game</Label>
            </View>
            <RouteHeading focusOnWeb={focusOnWeb}>
              <Text style={[inter(800), { fontSize: 66, lineHeight: 60, letterSpacing: -4, color: colors.ink }]}>
                {"Tennis\nlives\n"}<Text style={{ color: colors.punch }}>here.</Text>
              </Text>
            </RouteHeading>
            <Body color={colors.sub}>Book your court. Find your competition. See what’s really happening in your swing.</Body>
            <View accessibilityLiveRegion="polite">{loading && <Body color={colors.sub}>Loading…</Body>}</View>
            {sessionCheckFailed && !loading && <View style={{ gap: spacing.sm }}>
              <View accessibilityRole="alert"><Body color={colors.punch}>We couldn't check your session. Try again.</Body></View>
              <Cta label="Try again" variant="outline" onPress={onRetry} colors={colors} />
            </View>}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
              <Cta label="Explore Courtside" onPress={() => go("book")} colors={colors} style={{ flexGrow: 1 }} />
              <Cta label="Try AI Coach" variant="outline" onPress={() => go("ai")} colors={colors} style={{ flexGrow: 1 }} />
            </View>
            {!loading && <Cta label="Create account" variant="outline" onPress={onSignUp} colors={colors} />}
            <View accessible accessibilityRole="image" accessibilityLabel="Clay tennis court illustration with sample match telemetry"
              style={{ borderRadius: radii.card, overflow: "hidden", aspectRatio: 1.06, backgroundColor: "#192F26" }}>
              <Image source={heroCourt} resizeMode="cover" style={{ position: "absolute", width: "100%", height: "100%" }} />
              <View style={{ position: "absolute", top: 12, left: 12, right: 12, flexDirection: "row", justifyContent: "space-between" }}>
                {["● Court 01", "Clay series"].map((pill) => <View key={pill} style={{ borderWidth: 1, borderColor: "#C8D5B8", backgroundColor: "#192F26", borderRadius: radii.pill, paddingHorizontal: 11, paddingVertical: 7 }}>
                  <Label color={fixed.chalk}>{pill}</Label>
                </View>)}
              </View>
              {[["Serve speed", "108 mph", { top: "25%", right: "7%" }], ["Courtside Elo", "1,486", { bottom: "17%", left: "6%" }]].map(([name, value, position]) => (
                <View key={name as string} style={[{ position: "absolute", paddingHorizontal: 10, paddingVertical: 7, backgroundColor: "#172A22", borderWidth: 1, borderColor: "#C8D5B8", borderRadius: radii.control }, position as ViewStyle]}>
                  <Label color={fixed.chalk} style={{ fontSize: 10 }}>{name as string}</Label>
                  <Text style={[mono, { fontSize: 17, color: fixed.lime }]}>{value as string}</Text>
                </View>
              ))}
              <View style={{ position: "absolute", bottom: 12, left: 12, right: 12, flexDirection: "row", justifyContent: "space-between" }}>
                <Label color={fixed.chalk} style={{ fontSize: 10 }}>The Courtside club</Label>
                <Label color={fixed.chalk} style={{ fontSize: 10 }}>01 / On court</Label>
              </View>
            </View>
            <View style={{ flexDirection: "row", flexWrap: "wrap", borderTopWidth: 1, borderBottomWidth: 1, borderColor: colors.line }}>
              {([["Book a session", "book"], ["Play a match", "play"], ["Analyze your swing", "ai"], ["Coach your roster", "portal"]] as const).map(([label, target]) => (
                <Pressable key={target} accessibilityRole="link" accessibilityLabel={label} onPress={() => go(target)}
                  style={{ width: "50%", minHeight: 47, justifyContent: "center" }}>
                  <Text style={[inter(700), { fontSize: 13, color: colors.ink }]}>{label}</Text>
                </Pressable>
              ))}
            </View>
          </View>

          </View>

          <View {...anchor("book")} style={section}>
            <SectionHead kicker="01 / Book" title="Make it a" highlight="court day." color={colors.ink} sub={colors.sub} accent={colors.punch}
              body="Find an open court, book a lesson with a local coach, or join a class with a code from your coach." />
            <Pills label="Booking categories" options={content.booking.map((item) => item.title)} selected={category} onSelect={setCategory}
              color={colors.ink} activeBg={colors.ink} activeText={colors.bg} line={colors.border} />
            <Card highlight={colors.clay} wash={wash} background={booking.color} style={{ minHeight: 220, justifyContent: "space-between" }}>
              <Label color={fixed.chalk}>Sample availability / {booking.title}</Label>
              <View style={{ gap: spacing.sm }}>
                <Heading level={3} color={fixed.chalk} style={{ fontSize: 30, lineHeight: 32 }}>{booking.headline}</Heading>
                <Body color={fixed.chalk}>{booking.description}</Body>
              </View>
            </Card>
            <View style={{ gap: spacing.sm }}>
              {booking.rows.map(([title, detail, side]) => <Listing key={title} title={title} detail={detail} side={side} colors={colors} wash={wash} />)}
            </View>
            <CourtMatch mode={mode} />
          </View>

          <View {...anchor("play")} style={[section, { backgroundColor: colors.pine }, clayWash(mode)]}>
            <SectionHead kicker="02 / Play & Courtside Elo" title="Make it" highlight="a match." color={colors.onPine} sub={fixed.cream} accent={fixed.lime}
              body="Join a flex league or take on a Gauntlet challenge. Track your Courtside Elo as your eligible singles results are verified." />
            <Card highlight={colors.clay} wash={wash} background={colors.studio}>
              <Label color={fixed.chalk}>Competition desk</Label>
              <Pills label="Competition formats" options={content.fixtures.map((item) => item.title)} icons={["trophy", "racquet"]} selected={format} onSelect={setFormat} {...onStudio} />
              <View style={{ borderWidth: 1, borderColor: colors.studioLine, borderRadius: radii.control, padding: spacing.lg, gap: spacing.sm }}>
                <Label color={fixed.chalk}>{fixture.label}</Label>
                <Heading level={3} color={fixed.chalk}>{fixture.headline}</Heading>
                <Body color={fixed.cream}>{fixture.body}</Body>
                <Text style={[inter(700), { fontSize: 13, color: fixed.lime, borderTopWidth: 1, borderColor: colors.studioLine, paddingTop: spacing.md }]}>{fixture.note}</Text>
              </View>
            </Card>
            <Card highlight={colors.clay} wash={wash} background={fixed.lime}>
              <Label color={fixed.deepLime}>Player card / Courtside Elo</Label>
              <Pills label="Courtside Elo views" options={["Overview", "History"]} selected={elo} onSelect={setElo}
                color={fixed.deepLime} activeBg={fixed.deepLime} activeText={fixed.lime} line="#536F54" />
              {elo === 0 ? <>
                <Text style={[mono, { fontSize: 42, color: fixed.deepLime }]}>1,486 <Text style={{ fontSize: 16 }}>+28</Text></Text>
                <View accessible accessibilityRole="image" accessibilityLabel="Sample rating trend rising over five rated matches"
                  style={{ flexDirection: "row", alignItems: "flex-end", gap: 6, height: 56 }}>
                  {content.eloTrend.map((value, index) => <View key={index} style={{ flex: 1, height: value - 1428, backgroundColor: fixed.deepLime, borderRadius: 3 }} />)}
                </View>
                <Body color={fixed.deepLime}>Established · Five rated matches</Body>
              </> : <>
                {content.eloHistory.map(([label, change]) => <View key={label} style={{ flexDirection: "row", justifyContent: "space-between", borderBottomWidth: 1, borderColor: "#536F54", paddingVertical: 6 }}>
                  <Body color={fixed.deepLime}>{label}</Body><Text style={[mono, { color: fixed.deepLime }]}>{change}</Text>
                </View>)}
                <Body color={fixed.deepLime}>Sample rated results, most recent first.</Body>
              </>}
            </Card>
          </View>

          <View {...anchor("challenge")} style={[section, { backgroundColor: colors.surface }]}>
            <SectionHead kicker="03 / Challenge" title="Every session" highlight="counts." color={colors.ink} sub={colors.sub} accent={colors.punch}
              body="Log matches, drills and practice from your phone or watch. Your feed, your club and your court leaderboards run on Courtside’s own logging, so you choose who sees what." />
            <Card highlight={colors.clay} wash={wash} background={colors.bg}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                <Heading level={3} color={colors.ink} style={{ fontSize: 20 }}>Your feed</Heading>
                <Label color={colors.punch}>Sample feed</Label>
              </View>
              {content.feed.map(([title, detail], index) => <View key={title} style={{ gap: spacing.xs, borderTopWidth: index ? 1 : 0, borderColor: colors.line, paddingTop: index ? spacing.md : 0 }}>
                <Heading level={3} color={colors.ink} style={{ fontSize: 16, lineHeight: 21 }}>{title}</Heading>
                <Body color={colors.sub} style={{ fontSize: 14, lineHeight: 20 }}>{detail}</Body>
                {index === 0 && <>
                  <Text style={[inter(400), { fontSize: 13, color: colors.sub }]}>
                    <Text style={[mono, { fontSize: 18, color: colors.ink }]}>1:20</Text> time   <Text style={[mono, { fontSize: 18, color: colors.ink }]}>142</Text> avg bpm   <Text style={[mono, { fontSize: 18, color: colors.ink }]}>86</Text> serves
                  </Text>
                  <Pressable accessibilityRole="button" accessibilityState={{ selected: kudos }} aria-pressed={kudos} onPress={() => setKudos(!kudos)}
                    style={{ alignSelf: "flex-start", minHeight: minTouchTarget, justifyContent: "center", paddingHorizontal: spacing.lg, borderRadius: radii.pill, borderWidth: 1,
                      borderColor: colors.border, backgroundColor: kudos ? colors.ink : "transparent" }}>
                    <Text style={[inter(700), { fontSize: 13, color: kudos ? colors.bg : colors.ink }]}>Kudos · {kudos ? 13 : 12}</Text>
                  </Pressable>
                </>}
              </View>)}
            </Card>
            <Card highlight={colors.clay} wash={wash} background={colors.bg}>
              <Label color={colors.punch}>This week’s challenge</Label>
              <Heading level={3} color={colors.ink} style={{ fontSize: 24 }}>8 hours on court</Heading>
              <View accessible accessibilityRole="image" accessibilityLabel="6 of 8 hours done" style={{ height: 12, borderRadius: radii.pill, backgroundColor: colors.surface }}>
                <View style={{ width: "75%", height: "100%", borderRadius: radii.pill, backgroundColor: colors.clay }} />
              </View>
              <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                <Body color={colors.ink} style={{ fontSize: 14 }}><Text style={mono}>6 / 8</Text> hours</Body>
                <Body color={colors.ink} style={{ fontSize: 14 }}><Text style={mono}>4</Text>-week streak</Body>
              </View>
            </Card>
            <Card highlight={colors.clay} wash={wash} background={colors.bg}>
              <Label color={colors.punch}>King of the Court · Court 03</Label>
              {content.board.map(([rank, name, wins]) => <View key={rank} style={{ flexDirection: "row", gap: spacing.md }}>
                <Text style={[mono, { color: colors.punch, width: 22 }]}>{rank}</Text>
                <Text style={[inter(700), { color: colors.ink, flex: 1 }]}>{name}</Text>
                <Text style={[mono, { color: colors.ink, fontSize: 14 }]}>{wins}</Text>
              </View>)}
            </Card>
            <Card highlight={colors.clay} wash={wash} background={colors.pine}>
              <Label color={fixed.lime}>Season Wrapped</Label>
              <Heading level={3} color={colors.onPine} style={{ fontSize: 24, lineHeight: 27 }}>Your season, in one card worth sharing.</Heading>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.xl }}>
                {content.wrapped.map(([value, name]) => <View key={name}>
                  <Text style={[mono, { fontSize: 36, color: fixed.lime }]}>{value}</Text>
                  <Text style={[inter(400), { fontSize: 13, color: colors.onPine }]}>{name}</Text>
                </View>)}
              </View>
              <Label color={fixed.lime}>Sample season</Label>
            </Card>
          </View>

          <View {...anchor("ai")} style={section}>
            <SectionHead kicker="04 / AI Coach" title="See the swing" highlight="you don’t feel." color={colors.ink} sub={colors.sub} accent={colors.punch}
              body="Break down an uploaded swing with biomechanical overlays, then turn the feedback into drills you can take back on court." />
            <Widget highlight={colors.clay} style={[{ borderRadius: radii.card, overflow: "hidden", backgroundColor: colors.studio }, wash]}>
              <View accessible accessibilityRole="image" accessibilityLabel="Photographic tennis stroke reference with illustrative joint tracking" style={{ aspectRatio: 1.15, backgroundColor: "#101F1B" }}>
                <Image source={strokeArt[stroke]} resizeMode="contain" style={{ position: "absolute", width: "100%", height: "100%" }} />
                <View style={{ position: "absolute", top: 10, left: 10, right: 10, flexDirection: "row", justifyContent: "space-between" }}>
                  <Label color={fixed.chalk} style={{ fontSize: 10 }}>● Motion lab</Label>
                  <Label color={fixed.chalk} style={{ fontSize: 10 }}>Stroke reference</Label>
                </View>
                <View style={{ position: "absolute", bottom: 10, left: 10, right: 10, flexDirection: "row", justifyContent: "space-between" }}>
                  <Label color={fixed.chalk} style={{ fontSize: 10 }}>0{frame + 1} / {content.frames[frame]}</Label>
                  <Label color={fixed.chalk} style={{ fontSize: 10 }}>Simulated tracking</Label>
                </View>
              </View>
              <View style={{ padding: spacing.lg, gap: spacing.md, borderTopWidth: 1, borderColor: colors.studioLine }}>
                <Label color={fixed.chalk}>Interactive swing lab</Label>
                <Heading level={3} color={fixed.chalk} style={{ fontSize: 30, lineHeight: 32 }}>Pick a stroke.</Heading>
                <Pills label="Swing type" options={content.strokes.map((item) => item.name)} selected={stroke}
                  onSelect={(index) => { setStroke(index); setFrame(1); }} {...onStudio} />
                <Body color={fixed.cream} style={{ fontSize: 14 }}>{swing.copy}</Body>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
                  {content.metricLabels.map((name, index) => <View key={name} style={{ flexBasis: "47%", flexGrow: 1, padding: spacing.sm, borderWidth: 1, borderColor: colors.studioLine, borderRadius: radii.control }}>
                    <Text style={[mono, { fontSize: 20, color: fixed.lime }]}>{swing.values[frame][index].toLocaleString("en-US")}{content.units[index]}</Text>
                    <Text style={[inter(400), { fontSize: 12, color: fixed.chalk }]}>{name}</Text>
                  </View>)}
                </View>
                <View style={{ flexDirection: "row", gap: spacing.xs }}>
                  {content.frames.map((name, index) => <Pressable key={name} accessibilityRole="button" aria-pressed={index === frame}
                    accessibilityState={{ selected: index === frame }} onPress={() => setFrame(index)}
                    style={{ flexGrow: 1, minHeight: minTouchTarget, alignItems: "center", justifyContent: "center", borderRadius: radii.control, borderWidth: 1,
                      borderColor: colors.studioLine, backgroundColor: index === frame ? fixed.lime : "transparent" }}>
                    <Text style={[inter(700), { fontSize: 12, color: index === frame ? fixed.night : fixed.chalk }]}>{name}</Text>
                  </Pressable>)}
                </View>
              </View>
            </Widget>
            <Pressable accessibilityRole="button" accessibilityState={{ expanded: creditsOpen }} aria-expanded={creditsOpen}
              onPress={() => setCreditsOpen(!creditsOpen)} style={{ minHeight: minTouchTarget, justifyContent: "center", alignSelf: "flex-start" }}>
              <Body color={colors.sub} style={{ fontSize: 13 }}>Photo credits</Body>
            </Pressable>
            {creditsOpen && <View style={{ gap: spacing.sm }}>
              <Body color={colors.sub} style={{ fontSize: 13 }}>Photos via Wikimedia Commons; cropped, masked and color-graded. Tracking and telemetry are illustrative, not measurements of the pictured athletes.</Body>
              {content.credits.map(([title, author, url]) => <Pressable key={url} accessibilityRole="link" onPress={() => { void Linking.openURL(url); }} style={{ minHeight: minTouchTarget, justifyContent: "center" }}>
                <Body color={colors.sub} style={{ fontSize: 13, textDecorationLine: "underline" }}>{title} — {author}</Body>
              </Pressable>)}
              <Pressable accessibilityRole="link" onPress={() => { void Linking.openURL(content.licenseUrl); }} style={{ minHeight: minTouchTarget, justifyContent: "center" }}>
                <Body color={colors.sub} style={{ fontSize: 13, textDecorationLine: "underline" }}>The original photos and adapted cutouts are licensed under CC BY-SA 2.0.</Body>
              </Pressable>
            </View>}
          </View>

          <View {...anchor("portal")} style={[section, { backgroundColor: colors.surface }]}>
            <SectionHead kicker="05 / Coach Portal" title="More time" highlight="to coach." color={colors.ink} sub={colors.sub} accent={colors.punch}
              body="Run group clinics, review students’ swings, and track lesson payments. One place for the work that happens off court." />
            <Card highlight={colors.clay} wash={wash} background={colors.bg} border={colors.border}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                <Heading level={3} color={colors.ink} style={{ fontSize: 20 }}>Coach desk</Heading>
                <Label color={colors.punch}>Sample workspace</Label>
              </View>
              <Pills label="Coach workspace" options={content.coachDesk.map((item) => item.title)} selected={desk} onSelect={setDesk}
                color={colors.ink} activeBg={colors.ink} activeText={colors.bg} line={colors.border} />
              {content.coachDesk[desk].rows.map(([title, detail, side]) => <Listing key={title} title={title} detail={detail} side={side} colors={colors} wash={wash} />)}
            </Card>
          </View>

          <View {...anchor("pricing")} style={section}>
            <SectionHead kicker="06 / Pricing" title="Pick your" highlight="level." color={colors.ink} sub={colors.sub} accent={colors.punch}
              body="Start free and pay as you book. Move up when you want more coaching, lower fees and the full toolkit." />
            <Pills label="Billing period" options={["Monthly", "Annual · save up to 37%"]} selected={annual} onSelect={setAnnual}
              color={colors.ink} activeBg={colors.ink} activeText={colors.bg} line={colors.border} />
            {content.plans.map((plan) => {
              const slam = plan.tone === "slam";
              const ink = slam ? colors.onPine : colors.ink;
              const accent = slam ? fixed.lime : colors.punch;
              return <Card highlight={colors.clay} wash={wash} key={plan.name} background={slam ? colors.pine : plan.tone === "free" ? colors.bg : colors.surface} border={plan.tone === "free" ? colors.line : undefined}>
                <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                  <Heading level={3} color={ink} style={{ fontSize: 12, lineHeight: 16, letterSpacing: 1.5, textTransform: "uppercase" }}>{plan.name}</Heading>
                  <Label color={accent} style={{ fontSize: 10 }}>{plan.badge}</Label>
                </View>
                <Text style={[mono, { fontSize: 40, color: ink }]}>{plan.price[annual]}<Text style={[inter(400), { fontSize: 15 }]}> {plan.per[annual]}</Text></Text>
                <Body color={slam ? fixed.cream : colors.sub} style={{ fontSize: 14 }}>{plan.fee}</Body>
                {plan.items.map((item) => typeof item === "string"
                  ? <Bullet key={item} text={item} color={ink} accent={accent} />
                  : <Bullet key={item.soon} text={item.soon} soon color={ink} accent={accent} />)}
                <Cta label={plan.cta} onPress={() => go()} colors={colors} variant={plan.tone === "free" ? "outline" : "primary"}
                  background={slam ? fixed.lime : undefined} color={slam ? fixed.night : undefined} />
              </Card>;
            })}
            <Heading level={3} color={colors.ink} style={{ fontSize: 28, lineHeight: 32, marginTop: spacing.xl }}>For coaches</Heading>
            {content.coachPlans.map((plan) => <Card highlight={colors.clay} wash={wash} key={plan.name} background={colors.surface}>
              <Label color={colors.punch}>{plan.name}</Label>
              <Text style={[mono, { fontSize: 40, color: colors.ink }]}>{plan.price}<Text style={[inter(400), { fontSize: 15 }]}> / month</Text></Text>
              <Body color={colors.sub} style={{ fontSize: 13 }}>{plan.fine}</Body>
              {plan.items.map((item) => <Bullet key={item} text={item} color={colors.ink} accent={colors.punch} />)}
            </Card>)}
            <Body color={colors.sub} style={{ fontSize: 13 }}>Prices in USD. Stripe processing fees apply to bookings and lessons. Features marked Soon arrive after launch.</Body>
            <Faq colors={colors} />
          </View>

          <View style={[section, { backgroundColor: colors.wash, alignItems: "center" }, clayWash(mode)]}>
            <Label color={colors.ink}>See you on court</Label>
            <Heading level={2} color={colors.ink} style={{ textAlign: "center" }}>Your court. <Text style={{ color: colors.punch }}>Your call.</Text></Heading>
            <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: spacing.sm }}>
              <Cta label="Explore booking" onPress={() => go("book")} colors={colors} />
              <Cta label="For coaches" variant="outline" onPress={() => go("portal")} colors={colors} />
            </View>
          </View>
          <View style={{ padding: 18, gap: spacing.sm, borderTopWidth: 1, borderColor: colors.line }}>
            <Text style={[serif, { fontSize: 23, color: mode === "light" ? colors.pine : colors.ink }]}>courtside</Text>
            <View accessibilityLabel="Footer" style={{ flexDirection: "row", flexWrap: "wrap" }}>
              {([["Book", "book"], ["Play", "play"], ["Challenge", "challenge"], ["AI Coach", "ai"], ["Coach Portal", "portal"], ["Pricing", "pricing"]] as const).map(([label, target]) => (
                <Pressable key={target} accessibilityRole="link" accessibilityLabel={label} onPress={() => go(target)}
                  style={{ minHeight: minTouchTarget, minWidth: minTouchTarget, paddingHorizontal: spacing.sm, justifyContent: "center" }}>
                  <Text style={[inter(600), { fontSize: 14, color: colors.ink }]}>{label}</Text>
                </Pressable>
              ))}
            </View>
            <Body color={colors.sub} style={{ fontSize: 13 }}>Interactive prototype · sample data only</Body>
          </View>
        </View>
      </ScrollView>
    </View>
  );
}
