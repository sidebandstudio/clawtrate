import { memo } from "react";
import { View } from "react-native";
import Animated, {
  clamp,
  useAnimatedStyle,
  useDerivedValue,
  type SharedValue,
} from "react-native-reanimated";
import Svg, {
  Circle,
  Defs,
  LinearGradient,
  Path,
  RadialGradient,
  Rect,
  Stop,
} from "react-native-svg";

const fill = { position: "absolute", inset: 0 } as const;

// Each sky is drawn once. A drag only composites the layers on the UI thread.
function Sky({ colours }: { colours: [string, string, string, string, string] }) {
  return (
    <Svg width="100%" height="100%" viewBox="0 0 910 224" preserveAspectRatio="none">
      <Defs>
        <LinearGradient id="sky" x2="0%" y2="100%">
          <Stop stopColor={colours[0]} />
          <Stop offset="0.48" stopColor={colours[1]} />
          <Stop offset="0.75" stopColor={colours[2]} />
          <Stop offset="0.75" stopColor={colours[3]} />
          <Stop offset="1" stopColor={colours[4]} />
        </LinearGradient>
      </Defs>
      <Rect width={910} height={224} fill="url(#sky)" />
    </Svg>
  );
}

const stars = Array.from({ length: 42 }, (_, i) => (
  <Circle
    key={i}
    cx={(i * 337 + 27) % 910}
    cy={(i * i * 23 + 11) % 135}
    r={i % 4 === 0 ? 1.6 : 1}
    fill="#fff9d9"
  />
));

export const RoutineHarbour = memo(function RoutineHarbour({
  position,
  width,
  still,
}: {
  position: SharedValue<number>;
  width: number;
  still: number | null;
}) {
  const height = Math.min((width * 224) / 910, 180);
  const hour = useDerivedValue(() => (still ?? position.get()) / 60);
  const distance = useDerivedValue(() => Math.abs(hour.get() - 12));
  const dark = useDerivedValue(() => clamp((distance.get() - 6.5) / 1.5, 0, 1));
  const morning = useAnimatedStyle(() => ({ opacity: clamp(distance.get() / 4, 0, 1) }));
  const twilight = useAnimatedStyle(() => ({ opacity: clamp((distance.get() - 4) / 2.5, 0, 1) }));
  const night = useAnimatedStyle(() => ({ opacity: dark.get() }));
  const sunX = useDerivedValue(() => (hour.get() - 12) * width * 0.037);
  const moonX = useDerivedValue(
    () => (hour.get() < 12 ? hour.get() - 22 : hour.get()) * width * 0.018,
  );
  const sun = useAnimatedStyle(() => ({
    opacity: Math.max(0, 1 - dark.get() * 2),
    transform: [
      { translateX: sunX.get() },
      { translateY: height * (0.21 + 0.01 * distance.get() ** 2) },
    ],
  }));
  const moon = useAnimatedStyle(() => ({
    opacity: dark.get(),
    transform: [
      { translateX: moonX.get() },
      { translateY: height * (0.21 + 0.02 * (12 - distance.get()) ** 2) },
    ],
  }));
  const reflection = useAnimatedStyle(() => ({
    opacity: Math.abs(1 - dark.get() * 2),
    transform: [{ translateX: dark.get() > 0.5 ? moonX.get() : sunX.get() }],
  }));
  const boat = useAnimatedStyle(() => ({
    transform: [{ translateX: width * (hour.get() / 60 - 0.28) }],
  }));
  return (
    <View style={{ height, overflow: "hidden" }}>
      <Sky colours={["#288aca", "#7fcff1", "#d6f2fb", "#37bad0", "#11698f"]} />
      <Animated.View style={[fill, morning]}>
        <Sky colours={["#5793d3", "#d3bfc0", "#ffefb7", "#58b1c1", "#266685"]} />
      </Animated.View>
      <Animated.View style={[fill, twilight]}>
        <Sky colours={["#302d63", "#b95b88", "#ff995e", "#63679a", "#2d406f"]} />
      </Animated.View>
      <Animated.View style={[fill, night]}>
        <Sky colours={["#09122b", "#1f2e59", "#465689", "#304a70", "#122545"]} />
        <Svg style={fill} width="100%" height="100%" viewBox="0 0 910 224">
          {stars}
        </Svg>
      </Animated.View>
      <View
        style={{
          position: "absolute",
          width: "100%",
          height: "75%",
          overflow: "hidden",
          alignItems: "center",
        }}
      >
        <Animated.View style={[{ position: "absolute", top: -height / 2 }, sun]}>
          <Svg width={height} height={height} viewBox="-112 -112 224 224">
            <Defs>
              <RadialGradient id="glow" cx="50%" cy="50%" rx="50%" ry="50%">
                <Stop stopColor="#fff4b0" stopOpacity={0.9} />
                <Stop offset="1" stopColor="#ffde94" stopOpacity={0} />
              </RadialGradient>
              <LinearGradient id="sun" x2="0%" y2="100%">
                <Stop stopColor="#ffffea" />
                <Stop offset="1" stopColor="#ffe499" />
              </LinearGradient>
            </Defs>
            <Circle r={112} fill="url(#glow)" />
            <Circle r={64} fill="#fff4cf" opacity={0.1} />
            <Circle r={46} fill="#fff4cf" opacity={0.16} />
            <Circle r={33} fill="url(#sun)" />
          </Svg>
        </Animated.View>
        <Animated.View style={[{ position: "absolute", top: -height / 4 }, moon]}>
          <Svg width={height / 2} height={height / 2} viewBox="-56 -56 112 112">
            <Circle r={44} fill="#bbceff" opacity={0.09} />
            <Circle r={33} fill="#bbceff" opacity={0.12} />
            <Circle r={23} fill="#fffde6" />
            <Circle cx={-7} cy={4} r={6} fill="#d2ddef" />
            <Circle cx={7} cy={-9} r={4} fill="#d2ddef" />
          </Svg>
        </Animated.View>
      </View>
      <Svg style={fill} width="100%" height="100%" viewBox="0 0 910 224" preserveAspectRatio="none">
        <Path
          opacity={0.48}
          fill="#374463"
          d="M0 127Q69 71 162 130L214 145Q262 126 305 151L365 168H0ZM530 168Q561 139 641 149L747 158Q792 120 845 112L910 95V168Z"
        />
        <Path
          opacity={0.65}
          fill="#233958"
          d="M0 135Q49 115 128 144L218 168H0ZM746 168L809 141Q862 123 910 127V168Z"
        />
        <Path fill="#192e46" d="M0 142H54L106 168H0ZM790 168L817 146L855 141L910 116V168Z" />
        <Path
          fill="#0c2342"
          opacity={0.23}
          d="M0 175Q89 170 170 190T401 194Q512 177 644 185T910 176V224H0Z"
        />
        <Path
          stroke="#c5f3f8"
          strokeWidth={1.5}
          opacity={0.48}
          d="M8 173h96m33 10h83m-45-8h66m21 13h29m116 2h81m38-15h73m-67 20h98m132 10h59m-87-21h134"
        />
      </Svg>
      <Animated.View style={[fill, reflection]}>
        <Svg width="100%" height="100%" viewBox="0 0 910 224" preserveAspectRatio="none">
          <Defs>
            <LinearGradient id="glint" x2="0%" y2="100%">
              <Stop stopColor="#fff9be" />
              <Stop offset="1" stopColor="#ffe99a" stopOpacity={0} />
            </LinearGradient>
          </Defs>
          <Path
            fill="url(#glint)"
            x={455}
            y={168}
            d="M-63 0H65L25 4H51L-13 8H39L58 10H-14L30 16H7L27 22H-5L16 26L19 31L-16 37L-14 29L-2 27L-32 20L0 18L-53 13L-21 10L-64 6L-20 4Z"
          />
        </Svg>
      </Animated.View>
      <Animated.View style={[fill, boat]}>
        <Svg width="100%" height="100%" viewBox="0 0 910 224" preserveAspectRatio="none">
          <Path d="M437 194H473L466 201H443Z" fill="#101e33" />
          <Path d="M440 192L455 163V192Z" fill="#fff2c2" />
          <Path d="M458 173L470 192H458Z" fill="#ff9b6a" />
        </Svg>
      </Animated.View>
      <Animated.View style={[fill, night]}>
        <Svg width="100%" height="100%" viewBox="0 0 910 224" preserveAspectRatio="none">
          <Defs>
            <LinearGradient id="beam">
              <Stop stopColor="#fff2a1" stopOpacity={0} />
              <Stop offset="1" stopColor="#fff7b3" stopOpacity={0.9} />
            </LinearGradient>
          </Defs>
          <Path d="M754 67L522 35V112L754 78Z" fill="url(#beam)" />
        </Svg>
      </Animated.View>
      <Svg style={fill} width="100%" height="100%" viewBox="0 0 910 224" preserveAspectRatio="none">
        <Path fill="#fff0d7" d="M747 85H769L780 165H737Z M776 149H805V168H776Z" />
        <Path
          fill="#e25245"
          d="M745 109L771 94L774 111L743 128ZM741 141L776 123L778 142L739 160ZM768 149L779 138H800L811 149Z"
        />
        <Path fill="#522842" opacity={0.33} d="M758 85H769L780 165H758Z" />
        <Path
          fill="#111e33"
          d="M756 53V46H760V53M740 62H776V66H772V80H777V87H739V80H744V66H740ZM790 155H797V166H790Z"
        />
        <Path fill="#d74c42" d="M743 62Q758 43 773 62Z" />
        <Path fill="#fff6b5" d="M748 67H754V79H748ZM757 67H762V79H757ZM765 67H769V79H765Z" />
        <Path stroke="#14233d" strokeWidth={4} strokeLinecap="round" d="M755 97v7m0 13v7m0 14v7" />
        <Path
          fill="#112236"
          d="M692 181L706 168L721 165L735 157L759 161L778 166L805 160L820 169V181ZM0 171L45 182L88 188L104 201L169 204L246 224H0ZM746 224L805 213L841 188L910 183V224Z"
        />
      </Svg>
    </View>
  );
});
