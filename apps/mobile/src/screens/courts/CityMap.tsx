import { useEffect, useRef, useState } from "react";
import { Image, Pressable, ScrollView, Text as Label, View } from "react-native";
import { Badge, Text, useTheme } from "@courtside/ui/native";
import { minTouchTarget, radii, spacing } from "@courtside/ui/tokens";
import dayMap from "../../../assets/maps/chicago-day.png";
import nightMap from "../../../assets/maps/chicago-night.png";
import type { PublicCourt } from "../../api/public-courts";
import { brandColors, inter } from "../../design/brand";
import { isDark } from "../../design/glass";
import { aspect, bounds, neighborhoods } from "./chicago-map";
import { availability, badges, courtCount, fresh, words } from "./court-facts";

const zooms = [1, 2.5, 5];
const maxHeight = 520;

/** Fraction of the basemap's width and height for a coordinate. */
export const project = (lat: number, lng: number) => ({
  x: (lng - bounds.west) / (bounds.east - bounds.west), y: (bounds.north - lat) / (bounds.north - bounds.south),
});

export function CityMap({ courts, selected, onSelect }: {
  courts: PublicCourt[]; selected?: PublicCourt; onSelect: (id: string) => void;
}) {
  const theme = useTheme();
  const dark = isDark(theme.background);
  const colors = brandColors(dark ? "dark" : "light");
  const [width, setWidth] = useState(358);
  const [level, setLevel] = useState(0);
  const across = useRef<ScrollView>(null);
  const down = useRef<ScrollView>(null);
  const center = useRef({ x: 0.66, y: 0.4 });
  const height = Math.min(maxHeight, Math.round(width * aspect));
  const mapWidth = width * zooms[level]!;
  const mapHeight = mapWidth * aspect;

  const recenter = () => {
    across.current?.scrollTo({ x: Math.max(0, center.current.x * mapWidth - width / 2), animated: false });
    down.current?.scrollTo({ y: Math.max(0, center.current.y * mapHeight - height / 2), animated: false });
  };
  useEffect(recenter, [level, width]);
  const zoom = (next: number) => {
    if (selected) center.current = project(selected.lat, selected.lng);
    setLevel(next);
  };

  return (
    <View onLayout={({ nativeEvent }) => { if (nativeEvent.layout.width) setWidth(nativeEvent.layout.width); }}
      style={{ borderRadius: radii.card, overflow: "hidden", borderWidth: 1, borderColor: colors.line }}>
      <ScrollView ref={down} nestedScrollEnabled style={{ height }} scrollEventThrottle={64} onContentSizeChange={recenter}
        onMomentumScrollEnd={({ nativeEvent }) => { center.current.y = (nativeEvent.contentOffset.y + height / 2) / mapHeight; }}
        onScrollEndDrag={({ nativeEvent }) => { center.current.y = (nativeEvent.contentOffset.y + height / 2) / mapHeight; }}>
        <ScrollView ref={across} horizontal nestedScrollEnabled scrollEventThrottle={64}
          onMomentumScrollEnd={({ nativeEvent }) => { center.current.x = (nativeEvent.contentOffset.x + width / 2) / mapWidth; }}
          onScrollEndDrag={({ nativeEvent }) => { center.current.x = (nativeEvent.contentOffset.x + width / 2) / mapWidth; }}>
          <View accessibilityLabel="Map of Chicago public tennis courts" style={{ width: mapWidth, height: mapHeight }}>
            <Image source={dark ? nightMap : dayMap} resizeMode="stretch" style={{ width: mapWidth, height: mapHeight }} />
            {level > 0 && neighborhoods.map(([name, x, y]) => (
              <View key={name} pointerEvents="none" style={{ position: "absolute", left: x * mapWidth - 60, top: y * mapHeight - 7, width: 120, alignItems: "center" }}>
                <Label style={[inter(700), { fontSize: 10, lineHeight: 14, color: colors.sub, textTransform: "uppercase" }]}>{name}</Label>
              </View>
            ))}
            {courts.map((court, index) => {
              const { x, y } = project(court.lat, court.lng);
              // Parks that round to the same coarse point are fanned out so each keeps its own pin.
              const earlier = courts.slice(0, index).filter((other) => other.lat === court.lat && other.lng === court.lng).length;
              const spread = earlier ? minTouchTarget / 2 : 0, angle = earlier * (Math.PI / 3);
              const left = x * mapWidth + spread * Math.cos(angle), top = y * mapHeight + spread * Math.sin(angle);
              const state = availability(court);
              const active = court.id === selected?.id;
              const size = active ? 20 : level ? 16 : 11;
              return (
                <Pressable key={court.id} accessibilityRole="button" accessibilityState={{ selected: active }}
                  accessibilityLabel={["Map pin", court.parkName, courtCount(court.courtCount), state.label].filter(Boolean).join(", ")}
                  onPress={() => onSelect(court.id)}
                  style={{ position: "absolute", left: left - minTouchTarget / 2, top: top - minTouchTarget / 2,
                    width: minTouchTarget, height: minTouchTarget,
                    alignItems: "center", justifyContent: "center", zIndex: active ? 2 : 1 }}>
                  <View style={{ width: size, height: size, borderRadius: size / 2, borderWidth: active ? 4 : 2,
                    borderColor: active ? colors.ink : colors.surface,
                    backgroundColor: state.kind === "full" ? colors.punch : state.kind === "open" ? "#2F8F62" : colors.clay }} />
                  {level > 0 && state.short && <View pointerEvents="none" style={{ position: "absolute", top: 32, width: 72, alignItems: "center" }}>
                    <Label style={[inter(700), { fontSize: 10, lineHeight: 14, color: colors.ink, backgroundColor: colors.surface,
                      paddingHorizontal: 4, borderRadius: 4, overflow: "hidden" }]}>{state.short}</Label>
                  </View>}
                </Pressable>
              );
            })}
          </View>
        </ScrollView>
      </ScrollView>
      <View style={{ position: "absolute", top: spacing.sm, right: spacing.sm, gap: spacing.xs }}>
        {([["+", "Zoom in", 1], ["−", "Zoom out", -1]] as const).map(([glyph, label, step]) => {
          const disabled = level + step < 0 || level + step >= zooms.length;
          return (
            <Pressable key={label} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled}
              onPress={() => zoom(level + step)}
              style={{ width: minTouchTarget, height: minTouchTarget, alignItems: "center", justifyContent: "center", borderRadius: radii.control,
                borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface, opacity: disabled ? 0.45 : 1 }}>
              <Text variant="subheading">{glyph}</Text>
            </Pressable>
          );
        })}
      </View>
      {selected && (
        <View style={{ padding: spacing.md, gap: spacing.xs, borderTopWidth: 1, borderColor: colors.line, backgroundColor: colors.surface }}>
          <Text variant="label">{selected.parkName}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.xs }}>
            {[courtCount(selected.courtCount), availability(selected).label, ...badges(selected),
              fresh(selected) && words(fresh(selected)!.surfaceCondition)].filter((item): item is string => !!item)
              .map((item) => <Badge key={item} variant="neutral">{item}</Badge>)}
          </View>
        </View>
      )}
    </View>
  );
}
