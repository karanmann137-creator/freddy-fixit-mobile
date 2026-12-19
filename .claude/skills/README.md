# Vendored agent skills

Third-party skills, read in full before they were added. Each keeps its upstream LICENSE.
The repo's CLAUDE.md, PLAN.md and `scripts/check-rules.mjs` win wherever a skill disagrees.

| Skill | Upstream | Commit | Use for |
|---|---|---|---|
| `animate-expo` | emilkowalski/skills `skills/animate-expo` (also shipped by expo/skills as `expo-animation`) | 82d613b | press feedback, springs, haptics, layout/entering motion, gestures |
| `react-native-best-practices` | callstackincubator/agent-skills (2 of its references) | 59e9d17 | list virtualisation, keeping animation on the UI thread |

## House decisions that override `animate-expo`
- **The press release springs.** The skill says press feedback is timing-only. This app's brand
  (web `--ff-ease-spring`) and the owner's brief ("responsive and slightly bouncy") want a small
  overshoot on release. Press-in stays a fast timing curve; only the release uses `spring.press`
  in `src/kit/motion.ts`. Overshoot still drops to none under reduced motion.
- Every pressable goes through `kit/PressableScale` (or `Button`, which uses it), not a raw `Pressable`.
