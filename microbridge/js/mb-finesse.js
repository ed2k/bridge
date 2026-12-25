/* ESM re-export wrapper for MicroBridgeFinesseCore (keeps worker and ESM code shared). */
import "./mb-finesse-core.js";

const core = globalThis.MicroBridgeFinesseCore;

export const detectTwoWayFinessePatterns = core.detectTwoWayFinessePatterns;
export const buildFinesseCacheKey = core.buildFinesseCacheKey;
export const neutralizeSpecialFinesseInWorld = core.neutralizeSpecialFinesseInWorld;
export const hasNoEightCardMajorFitViolation = core.hasNoEightCardMajorFitViolation;
export const applyEndgameTieBreakers = core.applyEndgameTieBreakers;
