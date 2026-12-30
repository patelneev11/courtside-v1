import { Pressable, View } from "react-native";
import { Icon, Text, useTheme } from "@courtside/ui/native";
import { minTouchTarget, radii, spacing } from "@courtside/ui/tokens";

export const activeTermsVersion = () => process.env.EXPO_PUBLIC_TERMS_VERSION?.trim();

export function TermsAcceptance({ version, accepted, onChange }: { version?: string; accepted: boolean; onChange: (accepted: boolean) => void }) {
  const theme = useTheme();
  return <>
    {!!version && <Text variant="caption">Terms of Service and Privacy Policy, version {version}.</Text>}
    <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: accepted }} aria-checked={accepted}
      accessibilityLabel="I accept the Terms and Privacy Policy" onPress={() => onChange(!accepted)}
      style={{ minHeight: minTouchTarget, flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
      <View style={{ width: 24, height: 24, borderWidth: 2, borderRadius: radii.control, borderColor: theme.primary, alignItems: "center", justifyContent: "center" }}>
        {accepted && <Icon name="check" size={16} color={theme.primary} />}
      </View>
      <Text>I accept the Terms and Privacy Policy</Text>
    </Pressable>
  </>;
}
