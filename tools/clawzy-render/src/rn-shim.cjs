const noop = function () { return undefined; };
const known = {
  Platform: { OS: 'web', select: (o) => (o.web ?? o.default) },
  PixelRatio: { get: () => 1 }, Dimensions: { get: () => ({ width: 1024, height: 1024, scale: 1 }) },
  StyleSheet: { create: (s) => s, hairlineWidth: 1 }, AppState: { addEventListener: () => ({ remove: noop }), currentState: 'active' },
  AccessibilityInfo: { addEventListener: () => ({ remove: noop }), isReduceMotionEnabled: async () => false },
  useSharedValue: (v) => ({ value: v }), runOnJS: (f) => f, runOnUI: (f) => f, useMemo: (f) => f(), useRef: (v) => ({ current: v }),
  useState: (v) => [v, noop], useCallback: (f) => f, memo: (f) => f, forwardRef: (f) => f, createContext: () => ({ Provider: noop }),
  SensorType: {}, Easing: new Proxy({}, { get: () => (x) => x }),
};
module.exports = new Proxy(known, { get: (t, k) => (k in t ? t[k] : k === '__esModule' ? false : noop) });
