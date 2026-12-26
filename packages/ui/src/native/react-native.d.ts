declare module "react-native" {
  import type { ComponentType, ReactNode, RefAttributes } from "react";

  type Style = {
    alignItems?: "center" | "baseline";
    alignSelf?: "flex-start" | "center";
    backgroundColor?: string;
    borderBottomWidth?: number;
    borderColor?: string;
    borderRadius?: number;
    borderRightWidth?: number;
    borderStartWidth?: number;
    borderTopLeftRadius?: number;
    borderTopRightRadius?: number;
    borderWidth?: number;
    color?: string;
    flex?: number;
    flexDirection?: "row";
    flexWrap?: "wrap";
    fontFamily?: string;
    fontSize?: number;
    fontWeight?: "400" | "600" | "700";
    gap?: number;
    height?: number;
    justifyContent?: "center" | "flex-end" | "space-between";
    lineHeight?: number;
    maxWidth?: number;
    minHeight?: number;
    minWidth?: number;
    opacity?: number;
    padding?: number;
    paddingHorizontal?: number;
    paddingVertical?: number;
    textAlign?: "center";
    textDecorationLine?: "underline";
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
    setAccessibilityFocus(reactTag: number): void;
  };
  export function findNodeHandle(component: unknown): number | null;
  export const Platform: { OS: string };
  export const View: ComponentType<ContainerProps & { testID?: string }>;
  export const Text: ComponentType<ContainerProps & RefAttributes<unknown>>;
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
    onShow?: () => void;
    onDismiss?: () => void;
    onRequestClose?: () => void;
    children?: ReactNode;
  }>;
}
