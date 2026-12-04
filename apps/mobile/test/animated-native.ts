/** The parts of the native animation API used by chat's creature. */
export function animatedNative() {
  const animation = () => ({ start: () => {}, stop: () => {} });
  return {
    Animated: {
      View: "AnimatedView",
      Value: class {
        value: number;

        constructor(value: number) {
          this.value = value;
        }

        setValue(value: number) {
          this.value = value;
        }

        interpolate(config: object) {
          return config;
        }
      },
      timing: animation,
      loop: animation,
    },
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
    AccessibilityInfo: {
      addEventListener: () => ({ remove: () => {} }),
      isReduceMotionEnabled: async () => true,
    },
    Easing: {
      linear: (value: number) => value,
      bezier: () => (value: number) => value,
    },
  };
}
