import { MessageTimeSlot, TaskStatus } from './domain.enums';

export const DEFAULT_TIMEZONE = 'Asia/Ho_Chi_Minh';
export const DEFAULT_DAY_BOUNDARY = '04:30';

export interface ZonedClock {
  dateStr: string; // YYYY-MM-DD
  timeStr: string; // HH:mm
  hours: number;
  minutes: number;
  totalMins: number;
}

export interface TimeWindowEvaluation {
  inExactWindow: boolean;
  inBufferWindow: boolean;
  isTooEarly: boolean;
  isTooLate: boolean;
  status: TaskStatus;
}

export interface ScheduleProfileWindow {
  workStartTime?: string | null;
  workEndTime?: string | null;
  sleepTime?: string | null;
  wakeTime?: string | null;
}

export function toMinutes(timeStr: string): number {
  const [h, m] = timeStr.split(':').map(Number);
  return h * 60 + m;
}

export function normalizeMinutesForDayBoundary(
  timeStr: string,
  dayBoundaryTime: string = DEFAULT_DAY_BOUNDARY,
): number {
  const boundaryMins = toMinutes(dayBoundaryTime);
  const mins = toMinutes(timeStr);
  return mins < boundaryMins ? mins + 1440 : mins;
}

export function addMinutesToTimeStr(
  timeStr: string,
  deltaMinutes: number,
): string {
  const total = (((toMinutes(timeStr) + deltaMinutes) % 1440) + 1440) % 1440;
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}`;
}

/**
 * Convert a UTC Date instant into local wall-clock parts for an IANA timezone.
 */
export function getZonedClock(
  date: Date,
  timeZone: string = DEFAULT_TIMEZONE,
): ZonedClock {
  const resolvedTz = isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIMEZONE;

  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: resolvedTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });

  const parts = formatter.formatToParts(date);
  const getPart = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? '00';

  const year = getPart('year');
  const month = getPart('month');
  const day = getPart('day');
  const hours = parseInt(getPart('hour'), 10) % 24;
  const minutes = parseInt(getPart('minute'), 10);

  return {
    dateStr: `${year}-${month}-${day}`,
    timeStr: `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}`,
    hours,
    minutes,
    totalMins: hours * 60 + minutes,
  };
}

export function isValidTimeZone(timeZone?: string | null): boolean {
  if (!timeZone) return false;
  try {
    Intl.DateTimeFormat(undefined, { timeZone });
    return true;
  } catch {
    return false;
  }
}

/**
 * Add signed days to a calendar YYYY-MM-DD string without local OS timezone bias.
 */
export function shiftDateString(dateStr: string, offsetDays: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d + offsetDays));
  const yy = utc.getUTCFullYear();
  const mm = (utc.getUTCMonth() + 1).toString().padStart(2, '0');
  const dd = utc.getUTCDate().toString().padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/**
 * Resolve the biological "effective date" using a configurable day boundary (default 04:30).
 * Times from 00:00 up to 04:29 belong to the previous calendar date.
 */
export function getEffectiveDate(
  date: Date,
  timeZone: string = DEFAULT_TIMEZONE,
  dayBoundaryTime: string = DEFAULT_DAY_BOUNDARY,
): string {
  const clock = getZonedClock(date, timeZone);
  const boundaryMins = toMinutes(dayBoundaryTime);
  if (clock.totalMins < boundaryMins) {
    return shiftDateString(clock.dateStr, -1);
  }
  return clock.dateStr;
}

/**
 * Evaluate a task's time window relative to the biological day boundary (supports post-midnight tasks).
 */
export function evaluateTimeWindow(
  task: { startTime: string; endTime: string; bufferMinutes?: number },
  currentTimeStr: string,
  dayBoundaryTime: string = DEFAULT_DAY_BOUNDARY,
): TimeWindowEvaluation {
  const boundaryMins = toMinutes(dayBoundaryTime);
  const normalize = (mins: number) => (mins < boundaryMins ? mins + 1440 : mins);

  const startMins = normalize(toMinutes(task.startTime));
  let endMins = normalize(toMinutes(task.endTime));
  if (endMins < startMins) {
    endMins += 1440;
  }

  const currentMins = normalize(toMinutes(currentTimeStr));
  const buffer = task.bufferMinutes ?? 30;

  const inExactWindow = currentMins >= startMins && currentMins <= endMins;
  const inBufferWindow =
    (currentMins >= startMins - buffer && currentMins < startMins) ||
    (currentMins > endMins && currentMins <= endMins + buffer);

  const isTooEarly = currentMins < startMins - buffer;
  const isTooLate = currentMins > endMins + buffer;

  let status: TaskStatus = TaskStatus.UPCOMING;
  if (inExactWindow) {
    status = TaskStatus.ONGOING;
  } else if (isTooLate) {
    status = TaskStatus.MISSED;
  }

  return { inExactWindow, inBufferWindow, isTooEarly, isTooLate, status };
}

/**
 * Resolve contextual message slot and greeting using user's schedule and 04:30 day boundary.
 */
export function resolveScheduleSlot(
  currentTimeStr: string,
  profile?: ScheduleProfileWindow | null,
  dayBoundaryTime: string = DEFAULT_DAY_BOUNDARY,
): { slot: MessageTimeSlot; greeting: string } {
  const boundaryMins = toMinutes(dayBoundaryTime);
  const rawCurrentMins = toMinutes(currentTimeStr);
  const normalize = (mins: number) => (mins < boundaryMins ? mins + 1440 : mins);
  const currentNorm = normalize(rawCurrentMins);

  if (profile) {
    const sleepMins = profile.sleepTime ? toMinutes(profile.sleepTime) : null;
    const wakeMins = profile.wakeTime ? toMinutes(profile.wakeTime) : null;
    const workStartMins = profile.workStartTime
      ? toMinutes(profile.workStartTime)
      : null;
    const workEndMins = profile.workEndTime ? toMinutes(profile.workEndTime) : null;

    // 1. After bedtime and before 04:30 day boundary -> POST_SLEEP
    if (sleepMins !== null) {
      const sleepNorm = normalize(sleepMins);
      if (currentNorm >= sleepNorm) {
        return { slot: MessageTimeSlot.POST_SLEEP, greeting: 'Đã khuya rồi đấy!' };
      }
    }

    // 2. After 04:30 day boundary and before wakeTime -> EARLY_MORNING
    if (wakeMins !== null && wakeMins > boundaryMins) {
      if (rawCurrentMins >= boundaryMins && rawCurrentMins < wakeMins) {
        return { slot: MessageTimeSlot.EARLY_MORNING, greeting: 'Vẫn còn khá sớm đấy!' };
      }
    }

    // 3. Working / study hours
    if (workStartMins !== null && workEndMins !== null) {
      const workStartNorm = normalize(workStartMins);
      let workEndNorm = normalize(workEndMins);
      if (workEndNorm < workStartNorm) {
        workEndNorm += 1440;
      }
      if (currentNorm >= workStartNorm && currentNorm <= workEndNorm) {
        return { slot: MessageTimeSlot.WORKING, greeting: 'Tập trung làm việc nhé!' };
      }
    }
  }

  // 4. Fallback by exact minute-of-day (fixes integer hour < 11.5 bug)
  if (rawCurrentMins >= 300 && rawCurrentMins < 690) {
    return { slot: MessageTimeSlot.MORNING, greeting: 'Chào buổi sáng!' };
  }
  if (rawCurrentMins >= 690 && rawCurrentMins < 1080) {
    return { slot: MessageTimeSlot.AFTERNOON, greeting: 'Chào buổi chiều!' };
  }
  return { slot: MessageTimeSlot.EVENING, greeting: 'Chào buổi tối!' };
}
