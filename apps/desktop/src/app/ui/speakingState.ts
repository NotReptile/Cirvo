import type { SpeakingNode } from "../types";
let speakingCtx: AudioContext | null = null;
const speakingNodes = new Map<string, SpeakingNode>();
let speakingTimer: number | null = null;
export const speakingState = {
  get speakingCtx() {
    return speakingCtx;
  },
  set speakingCtx(value: typeof speakingCtx) {
    speakingCtx = value;
  },
  get speakingNodes() {
    return speakingNodes;
  },
  get speakingTimer() {
    return speakingTimer;
  },
  set speakingTimer(value: typeof speakingTimer) {
    speakingTimer = value;
  },
};
