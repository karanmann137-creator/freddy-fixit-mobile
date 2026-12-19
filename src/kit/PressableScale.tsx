// Every tappable thing in the app goes through this (Button uses the same hook),
// so the press feels the same everywhere: down on press-in, a small spring back
// on release, and a haptic where one belongs. See ./motion.ts.
//
// A drop-in for Pressable: same props, and `style` / `children` may still be
// functions of `{ pressed }`. Don't set `transform` in `style`: the scale owns it.
import React, { useState } from "react";
import { Pressable, type GestureResponderEvent, type PressableProps, type StyleProp, type ViewStyle } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { useTheme } from "./theme";
import { haptic as hapticFx, press, spring, type HapticKind } from "./motion";

/** The press scale, for a component that animates its own wrapper (Button). */
export function usePressScale(size: "normal" | "large" = "normal") {
  const { reduceMotion } = useTheme();
  const scale = useSharedValue(1);
  const anim = useAnimatedStyle(() => ({ transform: [{ scale: scale.get() }] }));
  const to = size === "large" ? press.scaleLarge : press.scale;
  return {
    anim,
    pressIn: () => { if (!reduceMotion) scale.set(withTiming(to, { duration: press.duration, easing: press.easing })); },
    pressOut: () => { scale.set(reduceMotion ? 1 : withSpring(1, spring.press)); },
  };
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

type State = { pressed: boolean; hovered: boolean };
type Props = Omit<PressableProps, "style" | "children"> & {
  style?: StyleProp<ViewStyle> | ((s: State) => StyleProp<ViewStyle>);
  children?: React.ReactNode | ((s: State) => React.ReactNode);
  /** "select" for a value ticking (tab, chip, radio, checkbox, date, rating); "tap" for a commit. */
  haptic?: HapticKind;
  /** Full-width cards and rows scale less, so the edge doesn't visibly pull in. */
  size?: "normal" | "large";
};

export function PressableScale({ style, children, haptic, size = "normal", onPressIn, onPressOut, onPress, pressRetentionOffset, ...rest }: Props) {
  const { t } = useTheme();
  const { anim, pressIn, pressOut } = usePressScale(size);
  const [pressed, setPressed] = useState(false); // two renders per press, never per frame
  const s: State = { pressed, hovered: false };
  return (
    <AnimatedPressable
      {...rest}
      // A finger drifting a little shouldn't cancel a press the person meant.
      pressRetentionOffset={pressRetentionOffset ?? t.s4}
      onPressIn={(e: GestureResponderEvent) => { setPressed(true); pressIn(); onPressIn?.(e); }}
      onPressOut={(e: GestureResponderEvent) => { setPressed(false); pressOut(); onPressOut?.(e); }}
      onPress={(e: GestureResponderEvent) => { if (haptic) hapticFx[haptic](); onPress?.(e); }}
      style={[typeof style === "function" ? style(s) : style, anim]}
    >
      {typeof children === "function" ? children(s) : children}
    </AnimatedPressable>
  );
}
