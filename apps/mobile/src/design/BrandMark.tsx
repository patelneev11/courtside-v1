import { Image, Text, View } from "react-native";
import type { ThemeMode } from "@courtside/ui/tokens";
import emblem from "../../assets/marketing/emblem.png";
import { brandColors, serif } from "./brand";

export function BrandMark({ mode }: { mode: ThemeMode }) {
  const colors = brandColors(mode);
  return (
    <View accessible accessibilityRole="image" accessibilityLabel="Courtside" style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
      <Image source={emblem} tintColor={colors.clay} style={{ width: 36, height: 35 }} />
      <Text style={[serif, { fontSize: 24, color: mode === "light" ? colors.pine : colors.ink }]}>courtside</Text>
    </View>
  );
}
