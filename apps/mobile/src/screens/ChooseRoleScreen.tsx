import { useRef, useState, type KeyboardEvent } from "react";
import { Platform, Pressable, View } from "react-native";
import { Button, Card, Text, useTheme } from "@courtside/ui/native";
import { minTouchTarget, radii, spacing } from "@courtside/ui/tokens";
import type { SignUpRole } from "../api/auth";
import { RouteHeading } from "./RouteHeading";

const roles = [
  { value: "player", label: "I'm a player", description: "Book courts, lessons and classes." },
  { value: "coach", label: "I'm a coach", description: "Set up your profile to teach on Courtside." },
] as const;

export function ChooseRoleScreen({ onChoose, onBack }: { onChoose: (role: SignUpRole) => void; onBack: () => void }) {
  const theme = useTheme();
  const [role, setRole] = useState<SignUpRole>();
  const roleInputs = useRef<(View | null)[]>([]);

  function handleRoleKeyDown(event: KeyboardEvent, index: number) {
    if (event.key === " " || event.key === "Spacebar") {
      event.preventDefault();
      setRole(roles[index].value);
      return;
    }
    const direction = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
    if (!direction) return;
    event.preventDefault();
    const next = (index + direction + roles.length) % roles.length;
    setRole(roles[next].value);
    roleInputs.current[next]?.focus();
  }

  return (
    <View style={{ gap: spacing.lg }}>
      <RouteHeading>Choose role</RouteHeading>
      <Card>
        <View style={{ gap: spacing.md }}>
          <Text variant="label">How will you use Courtside?</Text>
          <View accessibilityRole="radiogroup" accessibilityLabel="How will you use Courtside?" style={{ gap: spacing.sm }}>
            {roles.map(({ value, label, description }, index) => (
              <Pressable
                key={value}
                ref={(input) => { roleInputs.current[index] = input; }}
                accessibilityRole="radio"
                accessibilityLabel={`${label}. ${description} ${index + 1} of 2`}
                aria-checked={role === value}
                accessibilityState={{ checked: role === value, selected: role === value }}
                {...(Platform.OS === "web" ? {
                  tabIndex: (role ? role === value : index === 0) ? 0 : -1,
                  onKeyDown: (event: KeyboardEvent) => handleRoleKeyDown(event, index),
                } : {})}
                onPress={() => setRole(value)}
                style={{
                  minWidth: minTouchTarget, minHeight: minTouchTarget, justifyContent: "center",
                  paddingHorizontal: spacing.md, paddingVertical: spacing.sm,
                  borderRadius: radii.control, borderWidth: role === value ? 2 : 1,
                  borderColor: role === value ? theme.primary : theme.border, backgroundColor: theme.background,
                }}
              >
                <Text variant="label">{role === value ? `◉ ${label} · Selected` : `○ ${label}`}</Text>
                <Text variant="caption">{description}</Text>
              </Pressable>
            ))}
          </View>
          <Button size="lg" disabled={!role} onPress={() => { if (role) onChoose(role); }}>Continue</Button>
        </View>
      </Card>
      <Button variant="ghost" onPress={onBack}>Back to Welcome</Button>
    </View>
  );
}
