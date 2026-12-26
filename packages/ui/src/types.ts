import type { ReactNode } from "react";
import type { ThemeMode, typeScale } from "./tokens/index.js";

export type ContentProps = { children?: ReactNode };
export type ThemeProviderProps = ContentProps & { mode: ThemeMode };
export type TextProps = ContentProps & { variant?: keyof typeof typeScale };

export type ButtonProps = ContentProps & {
  variant?: "primary" | "secondary" | "ghost";
  size?: "md" | "lg";
  loading?: boolean;
  disabled?: boolean;
  accessibilityLabel?: string;
  onPress?: () => void;
};

export type InputProps = {
  label: string;
  name?: string;
  placeholder?: string;
  helperText?: string;
  error?: string;
  required?: boolean;
  disabled?: boolean;
  type?: "text" | "email" | "password" | "tel" | "url" | "search" | "number";
  value?: string;
  defaultValue?: string;
  onChangeText?: (value: string) => void;
};

export type BadgeProps = ContentProps & { variant?: "primary" | "accent" | "neutral" };
export type AlertProps = ContentProps & {
  variant?: "info" | "success" | "error" | "warning";
  accessibilityLabel?: string;
};
