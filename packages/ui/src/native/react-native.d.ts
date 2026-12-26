declare module "react-native" {
  import type { ComponentType, ReactNode } from "react";

  type Style = {
    alignItems?: "center";
    alignSelf?: "flex-start";
    backgroundColor?: string;
    borderColor?: string;
    borderRadius?: number;
    borderStartWidth?: number;
    borderWidth?: number;
    color?: string;
    flex?: number;
    flexDirection?: "row";
    fontFamily?: string;
    fontSize?: number;
    fontWeight?: "400" | "600" | "700";
    gap?: number;
    justifyContent?: "center";
    lineHeight?: number;
    minHeight?: number;
    minWidth?: number;
    opacity?: number;
    padding?: number;
    paddingHorizontal?: number;
    paddingVertical?: number;
  };
  type AccessibilityProps = {
    accessible?: boolean;
    accessibilityHint?: string;
    accessibilityLabel?: string;
    accessibilityLiveRegion?: "assertive" | "polite";
    accessibilityRole?: "alert" | "button" | "header";
    accessibilityState?: { busy?: boolean; disabled?: boolean };
  };
  type ContainerProps = AccessibilityProps & { children?: ReactNode; style?: Style };

  export const AccessibilityInfo: {
    announceForAccessibility(announcement: string): void;
    announceForAccessibilityWithOptions?: (announcement: string, options: { queue?: boolean }) => void;
  };
  export const Platform: { OS: string };
  export const View: ComponentType<ContainerProps>;
  export const Text: ComponentType<ContainerProps>;
  export const Pressable: ComponentType<Omit<ContainerProps, "style"> & {
    disabled?: boolean;
    onPress?: () => void;
    style?: (state: { pressed: boolean }) => Style;
  }>;
  export const TextInput: ComponentType<AccessibilityProps & {
    autoCapitalize?: "none";
    defaultValue?: string;
    editable?: boolean;
    keyboardType?: "default" | "email-address" | "numeric" | "phone-pad" | "url";
    onChangeText?: (value: string) => void;
    placeholder?: string;
    placeholderTextColor?: string;
    secureTextEntry?: boolean;
    style?: Style;
    value?: string;
  }>;
  export const ActivityIndicator: ComponentType<AccessibilityProps & { color?: string }>;
}
