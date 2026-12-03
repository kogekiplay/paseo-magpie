import { memo, useState } from "react";
import { ActivityIndicator, Pressable, Text, View, type TextStyle } from "react-native";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { isFocusVisible } from "./format.ts";

export type ControlTheme = PluginScreenProps["theme"];

export const toolbarHeight = 38;
export const touchControlHeight = 44;
export const compactControlHeight = 34;
export const compactControlInset = (touchControlHeight - compactControlHeight) / 2;
export const toolbarRadius = 11;
export const footerHeight = 34;
export const footerRadius = 8;

const numeric: TextStyle = { fontVariant: ["tabular-nums"] };

export interface ControlProps {
  label: string;
  onPress: () => void;
  theme: ControlTheme;
  selected?: boolean;
  disabled?: boolean;
  icon?: string;
  iconPosition?: "left" | "right";
  segment?: boolean;
  variant?: "refresh" | "pagination" | "page" | "pageSize" | "disclosure" | "viewTab" | "step";
  display?: string;
  expanded?: boolean;
  size?: "touch" | "compact";
  surface?: "surface0" | "surface1";
  busy?: boolean;
}

export const Control = memo(function Control({
  label, onPress, theme, selected, disabled, icon, iconPosition = "right",
  segment, variant, display, expanded, size, surface = "surface1", busy,
}: ControlProps) {
  const colors = theme.colors;
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);

  if (variant === "step") {
    const restBg = surface === "surface0" ? colors.surface0 : colors.surface1;
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled }}
        disabled={disabled}
        // With 32x32 visual size and 8px gap between siblings, 3px left/right hitSlop leaves
        // a 2px non-overlapping buffer while giving 44px vertical touch target height.
        hitSlop={{ top: 6, bottom: 6, left: 3, right: 3 }}
        onFocus={(event) => setFocused(isFocusVisible(event))}
        onBlur={() => setFocused(false)}
        onHoverIn={() => setHovered(true)}
        onHoverOut={() => setHovered(false)}
        onPress={onPress}
        style={({ pressed }) => ({
          minWidth: 32, minHeight: 32, alignItems: "center", justifyContent: "center",
          borderRadius: 6, borderWidth: 1,
          borderColor: focused && !disabled ? colors.accent : colors.border,
          backgroundColor: pressed || (hovered && !disabled) ? colors.surface2 : restBg,
          opacity: disabled ? 0.4 : 1,
        })}
      >
        {icon ? <Icon icon={icon} size={13} color={colors.foregroundMuted} /> : null}
      </Pressable>
    );
  }

  const active = selected && (variant === "page" || variant === "viewTab");
  const pagination = variant === "pagination" || variant === "page" || variant === "pageSize";
  const disclosure = variant === "disclosure";
  const quiet = variant === "pagination" || variant === "page" || disclosure;
  const height = size === "touch" ? touchControlHeight : size === "compact" ? compactControlHeight
    : variant === "refresh" ? toolbarHeight
    : pagination ? footerHeight : segment ? toolbarHeight - 6 : 36;
  const radius = size === "compact" || pagination || quiet ? footerRadius
    : variant === "refresh" ? toolbarRadius : toolbarRadius - 4;
  const textColor = active ? colors.accentForeground
    : disclosure || (!selected && segment) ? colors.foregroundMuted : colors.foreground;

  const iconNode = busy ? (
    <ActivityIndicator size="small" color={textColor} />
  ) : icon ? (
    <View pointerEvents="none" aria-hidden style={{ flexShrink: 0 }}>
      <Icon icon={icon} color={textColor} size={disclosure ? 13 : 16} />
    </View>
  ) : null;
  const textNode = !icon || display ? (
    <Text numberOfLines={1} style={[pagination && numeric, {
      flexShrink: 1, color: textColor, fontSize: 13, fontWeight: selected ? "600" : "500",
    }]}>
      {display ?? label}
    </Text>
  ) : null;

  return (
    <Pressable
      accessibilityRole={variant === "viewTab" ? "tab" : "button"}
      accessibilityLabel={label}
      accessibilityState={{ disabled: disabled || busy, busy }}
      aria-selected={selected}
      aria-expanded={expanded}
      disabled={disabled || busy}
      onPress={onPress}
      onFocus={(event) => setFocused(isFocusVisible(event))}
      onBlur={() => setFocused(false)}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      hitSlop={size === "touch" ? 0
        : size === "compact" ? { top: compactControlInset, bottom: compactControlInset, left: 0, right: 0 }
        : segment ? { top: 4, bottom: 4, left: 0, right: 0 }
        : pagination ? { top: 5, bottom: 5, left: 0, right: 0 } : 4}
      style={({ pressed }) => ({
        minHeight: height, minWidth: size === "compact" && !display ? touchControlHeight : height, maxWidth: "100%",
        alignItems: "center", justifyContent: "center",
        flexDirection: "row", gap: 6,
        paddingHorizontal: variant === "viewTab" && size === "compact" ? 7
          : disclosure ? 8 : variant === "pageSize" ? 10 : (icon && !display) || pagination ? 0 : 10,
        borderRadius: radius, borderWidth: 1,
        borderColor: (focused && !disabled) || active ? colors.accent
          : quiet ? "transparent" : selected || !segment ? colors.border : colors.surface1,
        backgroundColor: active ? colors.accent : selected ? colors.surface0
          : pressed || (hovered && !disabled && !disclosure) ? colors.surface2 : quiet ? "transparent" : colors.surface1,
        opacity: disabled ? 0.48 : pressed ? 0.8 : 1,
      })}
    >
      {iconPosition === "left" ? <>{iconNode}{textNode}</> : <>{textNode}{iconNode}</>}
    </Pressable>
  );
});
