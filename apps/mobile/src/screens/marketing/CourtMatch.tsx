import { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { minTouchTarget, radii, spacing, type ThemeMode } from "@courtside/ui/tokens";
import { brandColors, cardWash, fixed, inter } from "../../design/brand";
import { Reveal, Widget } from "../../design/motion";
import { courtMatch } from "./content";

type Filters = { surface: string; style: string; utr: string; elo: string };
const none: Filters = { surface: "", style: "", utr: "", elo: "" };
const inRange = (value: string, [low, high]: readonly [number, number]) =>
  value.trim() === "" || (Number(value) >= low && Number(value) <= high);

/** The reference page's illustrative Public Courts preview. Filtering stays on the device. */
export function CourtMatch({ mode }: { mode: ThemeMode }) {
  const colors = brandColors(mode);
  const wash = cardWash(mode);
  const [form, setForm] = useState<Filters>(none);
  const utr = Number(form.utr), elo = Number(form.elo);
  const invalid = (form.utr.trim() !== "" && !(utr >= 1 && utr <= 16.5)) || (form.elo.trim() !== "" && !(Number.isInteger(elo) && elo >= 1));
  const shown = invalid ? [] : courtMatch.sessions.filter((item) => (!form.surface || item.surface === form.surface)
    && (!form.style || item.style === form.style) && inRange(form.utr, item.utr) && inRange(form.elo, item.elo));
  const choices = (label: string, options: readonly (readonly [string, string])[], selected: string, onSelect: (value: string) => void) => (
    <View style={{ gap: 5 }}>
      <Text style={[inter(700), { fontSize: 13, color: colors.onPine }]}>{label}</Text>
      <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
        {options.map(([value, name]) => {
          const active = selected === value;
          return (
            <Pressable key={name} accessibilityRole="radio" accessibilityState={{ checked: active }} aria-checked={active}
              onPress={() => onSelect(value)}
              style={{ minHeight: minTouchTarget, justifyContent: "center", paddingHorizontal: spacing.md, borderWidth: 1, borderRadius: radii.control,
                borderColor: active ? colors.bg : colors.studioLine, backgroundColor: active ? colors.bg : "transparent" }}>
              <Text style={[inter(700), { fontSize: 13, color: active ? colors.ink : colors.onPine }]}>{name}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
  const note = [inter(), { fontSize: 13, lineHeight: 19, color: colors.sub }];
  const kicker = [inter(800), { fontSize: 11, letterSpacing: 1.5, textTransform: "uppercase" as const, color: colors.ink }];
  const tag = (label: string, fill?: { background: string; text: string; border: string }) => (
    <View key={label} style={{ borderWidth: 1, borderColor: fill?.border ?? colors.line, backgroundColor: fill?.background, borderRadius: 5,
      paddingHorizontal: 8, paddingVertical: 3 }}>
      <Text style={[inter(700), { fontSize: 11, color: fill?.text ?? colors.ink }]}>{label}</Text>
    </View>
  );
  const field = (label: string, value: string, onChange: (value: string) => void) => (
    <View style={{ flex: 1, gap: 5 }}>
      <Text style={[inter(700), { fontSize: 13, color: colors.onPine }]}>{label}</Text>
      <TextInput accessibilityLabel={label} placeholder="Optional" placeholderTextColor={colors.sub} keyboardType="decimal-pad"
        value={value} onChangeText={onChange}
        style={[inter(), { width: "100%", minWidth: 0, minHeight: 48, paddingHorizontal: 10, borderWidth: 1, borderColor: colors.border,
          borderRadius: radii.control, fontSize: 15, color: colors.ink, backgroundColor: colors.bg }]} />
    </View>
  );
  const action = (label: string, onPress: () => void, primary: boolean) => (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
      style={{ minHeight: minTouchTarget, justifyContent: "center", paddingHorizontal: spacing.lg, borderRadius: radii.control, borderWidth: 1,
        borderColor: primary ? fixed.lime : colors.studioLine, backgroundColor: primary ? fixed.lime : "transparent" }}>
      <Text style={[inter(700), { fontSize: 14, color: primary ? fixed.night : colors.onPine }]}>{label}</Text>
    </Pressable>
  );
  return (
    <View style={{ marginTop: 32, paddingTop: 28, gap: 14, borderTopWidth: 1, borderColor: colors.line }}>
      <View style={{ gap: spacing.md, marginBottom: 10 }}>
        <Text style={kicker}>Chicago / Public park courts</Text>
        <Text accessibilityRole="header" {...{ "aria-level": 3 }}
          style={[inter(800), { fontSize: 35, lineHeight: 37, letterSpacing: -2, color: colors.ink }]}>
          Public Courts &{"\n"}<Text style={{ color: colors.punch }}>matchmaking.</Text>
        </Text>
        <Text style={[inter(), { fontSize: 15, lineHeight: 22, color: colors.sub }]}>{courtMatch.intro}</Text>
      </View>
      <Widget highlight={colors.clay} style={[{ padding: spacing.lg, gap: 14, borderRadius: radii.card, backgroundColor: colors.pine }, wash]}>
        <View>
          <Text style={[kicker, { color: fixed.lime }]}>Match finder</Text>
          <Text accessibilityRole="header" {...{ "aria-level": 4 }}
            style={[inter(800), { fontSize: 22, lineHeight: 27, letterSpacing: -1, marginVertical: 4, color: colors.onPine }]}>Find your next hit.</Text>
          <Text style={[inter(), { fontSize: 14, lineHeight: 20, color: colors.onPine }]}>Change the surface, playstyle or ratings to see matching sessions as you go.</Text>
        </View>
        {choices("Surface", courtMatch.surfaces, form.surface, (surface) => setForm({ ...form, surface }))}
        {choices("Playstyle", courtMatch.styles, form.style, (style) => setForm({ ...form, style }))}
        <View style={{ flexDirection: "row", gap: 14 }}>
          {field("Your UTR", form.utr, (utr) => setForm({ ...form, utr }))}
          {field("Your Elo", form.elo, (elo) => setForm({ ...form, elo }))}
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
          {action("Find matches", () => setForm({ ...form }), true)}
          {action("Reset", () => setForm(none), false)}
        </View>
      </Widget>
      <View>
        <View accessibilityLiveRegion="polite" aria-live="polite" style={{ marginBottom: 9 }}>
          <Text style={[kicker, { color: colors.sub }]}>{invalid ? "Check your rating: UTR must be 1–16.5 and Elo must be a positive whole number."
            : shown.length ? `Showing ${shown.length} sample session${shown.length === 1 ? "" : "s"}.`
              : "No sample sessions match these filters. Change a filter or reset to see all sessions."}</Text>
        </View>
        <View accessibilityLabel="Sample court sessions" style={{ gap: spacing.sm }}>
          {shown.map((item) => (
            <Reveal key={`${item.court}-${item.style}`}><Widget highlight={colors.clay}
              style={[{ padding: spacing.md, gap: 5, borderRadius: radii.card, backgroundColor: colors.surface }, wash]}>
              <View style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: spacing.md }}>
                <Text style={[inter(800), { flex: 1, fontSize: 16, color: colors.ink }]}>{item.court}</Text>
                {tag(item.capacity, item.capacity.endsWith("Full")
                  ? { background: colors.bg, text: colors.ink, border: colors.line }
                  : { background: fixed.cream, text: "#1B4332", border: "transparent" })}
              </View>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>{item.tags.map((label) => tag(label))}</View>
              <Text style={note}>{item.detail}</Text>
            </Widget></Reveal>
          ))}
        </View>
        <Text style={[note, { marginTop: 10 }]}>{courtMatch.sampleNote}</Text>
      </View>
    </View>
  );
}
