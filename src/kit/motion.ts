// The app's motion and haptics, in one place. PLAN.md §3.2; .claude/skills/animate-expo.
//
// · Press: down fast on a timing curve, back up on a real spring with a small
//   overshoot. A physics spring is interruptible: tap again mid-bounce and it
//   carries its velocity instead of restarting. (House decision: the release
//   bounces. See .claude/skills/README.md.)
// · Reduced motion: no scale, no overshoot, no slide. Opacity fades stay, because
//   they explain a change without moving anything.
// · Haptics: one per semantic event, never the only feedback (many phones have them off).
import { Easing, FadeIn, FadeOut, LinearTransition, ReduceMotion, type WithSpringConfig } from "react-native-reanimated";
import * as Haptics from "expo-haptics";
import { ease } from "./theme";

/** Press-in: 4% smaller in 100ms (skill: 100–150ms press budget). Full-width cards and rows 2%. */
export const press = { scale: 0.96, scaleLarge: 0.98, duration: 100, easing: Easing.bezier(...ease.out) };

/** Springs, in Reanimated 4's perceptual form (duration + dampingRatio). */
export const spring = {
  /** Press release. dampingRatio 0.42 overshoots ~23% of the travel: from 0.96 that is ~1% past full
   *  size (a 300pt button grows ~3pt), then settles. The "slightly bouncy" feel; tune these two
   *  numbers on a device (lower ratio = bouncier). At 0.55 the overshoot was 0.4%: invisible. */
  press: { duration: 420, dampingRatio: 0.42, reduceMotion: ReduceMotion.System } satisfies WithSpringConfig,
  /** Settles with no overshoot. */
  settle: { duration: 400, dampingRatio: 1, reduceMotion: ReduceMotion.System } satisfies WithSpringConfig,
};

// Layout-animation builders live at module scope: built once, not on every render.
const EASE_OUT = Easing.bezier(...ease.out);
/** Content the person was waiting on (a card replacing its skeleton). Opacity only. */
export const enterContent = FadeIn.duration(180).easing(EASE_OUT).reduceMotion(ReduceMotion.Never);
export const exitContent = FadeOut.duration(140).easing(EASE_OUT).reduceMotion(ReduceMotion.Never);
/** Siblings glide into place when something above them appears, grows or goes. */
export const reflow = LinearTransition.duration(220).easing(Easing.bezier(...ease.inOut)).reduceMotion(ReduceMotion.System);

const fire = (p: Promise<unknown>) => { void p.catch(() => {}); };
/** Haptics. Each swallows its own failure: a phone without a taptic engine must never break a press. */
export const haptic = {
  /** A commit: the primary button. */
  tap: () => fire(Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)),
  /** A value ticked: a tab, chip, radio, checkbox, date, rating or stepper. */
  select: () => fire(Haptics.selectionAsync()),
  /** An operation finished. Fired by notify(), so every confirmation toast has one. */
  success: () => fire(Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)),
  error: () => fire(Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)),
};
export type HapticKind = "tap" | "select";
