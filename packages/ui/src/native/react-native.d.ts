declare module "react-native" {
  import type { ComponentType, ReactNode, RefAttributes } from "react";

  type Style = {
    alignItems?: "center" | "baseline";
    alignSelf?: "flex-start" | "center";
    backgroundColor?: string;
    borderColor?: string;
    borderRadius?: number;
    borderStartWidth?: number;
    borderTopLeftRadius?: number;
    borderTopRightRadius?: number;
    borderWidth?: number;
    color?: string;
    flex?: number;
    flexDirection?: "row" | "column";
    flexWrap?: "wrap";
    fontFamily?: string;
    fontSize?: number;
    fontWeight?: "400" | "600" | "700" | "800";
    gap?: number;
    height?: number;
    justifyContent?: "center" | "flex-end" | "space-between";
    letterSpacing?: number;
    left?: number;
    lineHeight?: number;
    maxWidth?: number;
    minHeight?: number;
    minWidth?: number;
    opacity?: number;
    overflow?: "hidden";
    padding?: number;
    paddingHorizontal?: number;
    paddingVertical?: number;
    position?: "absolute";
    textAlign?: "center";
    tintColor?: string;
    top?: number;
    transform?: { rotate: string }[];
    width?: number | "100%";
  };
  type AccessibilityProps = {
    accessible?: boolean;
    accessibilityHint?: string;
    accessibilityLabel?: string;
    accessibilityLiveRegion?: "assertive" | "polite";
    accessibilityRole?: "alert" | "button" | "header" | "image" | "tab" | "tablist";
    accessibilityState?: { busy?: boolean; disabled?: boolean; selected?: boolean };
    accessibilityElementsHidden?: boolean;
    accessibilityViewIsModal?: boolean;
    importantForAccessibility?: "no-hide-descendants";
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
  export const TextInput: ComponentType<AccessibilityProps & RefAttributes<unknown> & {
    autoCapitalize?: "none";
    autoComplete?: string;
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
  export const Image: ComponentType<AccessibilityProps & { source: { uri: string }; style?: Style }>;
  export const Modal: ComponentType<{
    visible?: boolean;
    transparent?: boolean;
    presentationStyle?: "overFullScreen";
    onRequestClose?: () => void;
    children?: ReactNode;
  }>;
}
