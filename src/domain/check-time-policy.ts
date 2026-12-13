import { getEffectiveDate } from '../common/time.utils';

export const ONLINE_TOLERANCE_SECONDS = 120; // ±2 minutes
export const OFFLINE_X2_GRACE_SECONDS = 15 * 60; // 15 minutes
export const MAX_OFFLINE_SYNC_AGE_SECONDS = 24 * 60 * 60; // 24 hours

export interface CheckTimePolicyInput {
  serverNow: Date;
  clientTimeStr?: string;
  taskDate: string;
  userTimezone: string;
  dayBoundaryTime: string;
}

export interface CheckTimePolicyResult {
  evaluationTime: Date;
  clientTime: Date;
  clockSkewSeconds: number; // positive => clientTime is behind serverNow; negative => clientTime is ahead
  isOfflineSync: boolean;
  isClockSkewed: boolean;
  allowDoublePoints: boolean;
}

/**
 * Resolve which timestamp to evaluate a check-in against while balancing
 * offline-first WorkManager sync and anti-cheat clock-tampering protection.
 */
export function resolveCheckTimePolicy(
  input: CheckTimePolicyInput,
): CheckTimePolicyResult {
  const { serverNow, clientTimeStr, taskDate, userTimezone, dayBoundaryTime } =
    input;

  if (!clientTimeStr) {
    return {
      evaluationTime: serverNow,
      clientTime: serverNow,
      clockSkewSeconds: 0,
      isOfflineSync: false,
      isClockSkewed: false,
      allowDoublePoints: true,
    };
  }

  const parsedClientTime = new Date(clientTimeStr);
  if (Number.isNaN(parsedClientTime.getTime())) {
    return {
      evaluationTime: serverNow,
      clientTime: serverNow,
      clockSkewSeconds: 0,
      isOfflineSync: false,
      isClockSkewed: true,
      allowDoublePoints: false,
    };
  }

  const skewSeconds = Math.round(
    (serverNow.getTime() - parsedClientTime.getTime()) / 1000,
  );

  // 1. Online check within normal clock tolerance (±2 minutes)
  if (Math.abs(skewSeconds) <= ONLINE_TOLERANCE_SECONDS) {
    return {
      evaluationTime: serverNow,
      clientTime: parsedClientTime,
      clockSkewSeconds: skewSeconds,
      isOfflineSync: false,
      isClockSkewed: false,
      allowDoublePoints: true,
    };
  }

  // 2. Future client clock beyond tolerance -> treat as clock skew, use serverNow & disallow x2
  if (skewSeconds < -ONLINE_TOLERANCE_SECONDS) {
    return {
      evaluationTime: serverNow,
      clientTime: parsedClientTime,
      clockSkewSeconds: skewSeconds,
      isOfflineSync: false,
      isClockSkewed: true,
      allowDoublePoints: false,
    };
  }

  // 3. Past clientTime within 24h AND belonging to the same biological taskDate -> valid offline sync
  const clientEffectiveDate = getEffectiveDate(
    parsedClientTime,
    userTimezone,
    dayBoundaryTime,
  );
  if (
    skewSeconds <= MAX_OFFLINE_SYNC_AGE_SECONDS &&
    clientEffectiveDate === taskDate
  ) {
    return {
      evaluationTime: parsedClientTime,
      clientTime: parsedClientTime,
      clockSkewSeconds: skewSeconds,
      isOfflineSync: true,
      isClockSkewed: false,
      // Keep x2 for brief network drops (<=15m); longer offline syncs keep 1x to prevent clock-rollback abuse
      allowDoublePoints: skewSeconds <= OFFLINE_X2_GRACE_SECONDS,
    };
  }

  // 4. Stale (>24h) or cross-day clientTime -> skewed, fall back to serverNow & disallow x2
  return {
    evaluationTime: serverNow,
    clientTime: parsedClientTime,
    clockSkewSeconds: skewSeconds,
    isOfflineSync: false,
    isClockSkewed: true,
    allowDoublePoints: false,
  };
}
