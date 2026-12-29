import type { ReactNode } from "react";
import type { ThemeMode, typeScale } from "./tokens/index.js";
import type { IconName, iconSizes } from "./tokens/icons.js";
import type { logoSizes } from "./logo.js";

export type { IconName } from "./tokens/icons.js";

export type ContentProps = { children?: ReactNode };
export type ThemeProviderProps = ContentProps & { mode: ThemeMode };
export type TextProps = ContentProps & { variant?: keyof typeof typeScale };

export type LogoProps = {
  variant?: "full" | "emblem" | "wordmark" | "lockup";
  size?: keyof typeof logoSizes;
  accessibilityLabel?: string;
};

export type IconProps = {
  name: IconName;
  size?: keyof typeof iconSizes | number;
  color?: string;
  strokeWidth?: number;
  accessibilityLabel?: string;
};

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
  type?: "text" | "email" | "password" | "tel" | "url" | "search" | "number" | "date";
  autoComplete?: string;
  value?: string;
  defaultValue?: string;
  onChangeText?: (value: string) => void;
};

export type BadgeProps = ContentProps & { variant?: "primary" | "accent" | "neutral" };
export type AlertProps = ContentProps & {
  variant?: "info" | "success" | "error" | "warning";
  accessibilityLabel?: string;
};

export type PillProps = ContentProps & {
  selected?: boolean;
  disabled?: boolean;
  onPress?: () => void;
  accessibilityLabel?: string;
};

export type TabsProps = {
  items: readonly { id: string; label: string; badge?: string; panelId?: string }[];
  value: string;
  onChange: (id: string) => void;
  accessibilityLabel?: string;
  idPrefix?: string;
};

export type ModalProps = ContentProps & {
  open: boolean;
  onClose: () => void;
  title: string;
  closeLabel?: string;
};

export type AvatarProps = {
  name: string;
  src?: string;
  size?: "sm" | "md" | "lg";
  accessibilityLabel?: string;
};

export type EmptyStateProps = {
  title: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
  icon?: ReactNode;
};

export type RatingBadgeProps = {
  rating: number | string;
  label?: string;
  tier?: string;
  provisional?: boolean;
  accessibilityLabel?: string;
};

export type ProgressProps = { label: string; value?: number };

export type HudCalloutProps = {
  label: string;
  /** Map unavailable measurements to undefined. */
  value?: number | string;
  /** Displayed only when value is present. */
  unit?: string;
  status?: string;
};

export type LeaderboardRowProps = {
  rank: number;
  name: string;
  avatarSrc?: string;
  metric: number | string;
  delta?: string;
  badge?: string;
  isCurrentUser?: boolean;
  onPress?: () => void;
};
