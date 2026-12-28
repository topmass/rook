/* Rook native bridge contract.
 * In a plain browser PWA, every method is a zero-overhead no-op or standard browser passthrough.
 * In the Capacitor native shell (Track 4), this file is replaced with the native implementation
 * backed by RookLink, RookAudio, RookShare, RookDiscovery, and Capacitor plugins.
 */
(() => {
  "use strict";

  const noop = () => {};
  const noopUnsub = () => noop;
  const nativeFetch = window.fetch.bind(window);
  const NativeEventSource = window.EventSource;

  window.RookNative = {
    isNative: false,
    platform: "web", // "android" | "ios" | "web"

    ready: () => Promise.resolve(),
    profileId: () => "default",
    storageKey: (key) => String(key),

    // Original browser primitives preserved for Blob fetches and local asset reads.
    rawFetch: nativeFetch,
    fetch: nativeFetch,
    EventSource: NativeEventSource,

    // Native full-clip media URL resolver (avoids WebView 206 double-seeking on Android).
    mediaUrl: (path) => String(path),

    // Tactile feedback: "press" | "send" | "state" | "theme" | "expand" | "dismiss" | "error"
    haptic: noop,
    keepAwake: noop,

    audio: {
      beginRecording: async () => true,
      endRecording: noop,
      beginSpeaking: async () => true,
      endSpeaking: noop,
      onInterrupted: noopUnsub,
    },

    share: {
      // cb({ id, text, url, files: File[] }) -> caller invokes ack(id) once handled
      onShare: noopUnsub,
      ack: noop,
    },

    hosts: {
      list: async () => [],
      active: async () => null,
      discover: noopUnsub,
      add: async () => null,
      select: async () => null,
      forget: async () => false,
      onChange: noopUnsub,
    },

    background: {
      get: async () => false,
      set: async () => false,
    },

    keyboard: {
      onChange: noopUnsub,
    },
  };
})();
