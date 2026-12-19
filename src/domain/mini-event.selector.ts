import {
  TaskCategory,
  TaskStatus,
  TaskType,
} from '../common/domain.enums';
import {
  DEFAULT_DAY_BOUNDARY,
  addMinutesToTimeStr,
  normalizeMinutesForDayBoundary,
} from '../common/time.utils';
import { PlannedTaskSpec } from './schedule.planner';

export type MiniEventSlotContext =
  | 'MORNING'
  | 'WORKING'
  | 'AFTERNOON'
  | 'EVENING'
  | 'WEEKEND'
  | 'ANY';

export type MiniEventTriggerMode = 'IMMEDIATE' | 'SCHEDULED_SLOT';

export interface MiniEventTemplate {
  key: string;
  title: string;
  tip: string;
  category: TaskCategory;
  timeSlot: MiniEventSlotContext;
  basePoints: number;
  durationMinutes: number;
  isActive: boolean;
}

export interface MiniEventSystemConfigValues {
  catalog: MiniEventTemplate[];
  defaultDurationMinutes: number;
  maxDailyMiniEvents: number;
  postCheckChance: number;
}

export const MINI_EVENT_CONFIG_KEYS = {
  CATALOG: 'mini_event_catalog',
  DURATION_MINUTES: 'mini_event_default_duration_min',
  DAILY_MAX: 'mini_event_daily_max',
  POST_CHECK_CHANCE: 'mini_event_post_check_chance',
} as const;

export const DEFAULT_MINI_EVENT_DURATION_MINUTES = 15;
export const DEFAULT_MINI_EVENT_DAILY_MAX = 4;
export const DEFAULT_MINI_EVENT_POST_CHECK_CHANCE = 0.45;

export const DEFAULT_MINI_EVENT_CATALOG: MiniEventTemplate[] = [
  {
    key: 'stretch_shoulders',
    title: 'Vươn vai và xoay khớp 5 nhịp',
    tip: 'Đứng dậy hít thở sâu và kéo giãn cổ vai gáy trong 2 phút.',
    category: TaskCategory.EXERCISE,
    timeSlot: 'ANY',
    basePoints: 10,
    durationMinutes: 15,
    isActive: true,
  },
  {
    key: 'eye_20_20_20',
    title: 'Thư giãn mắt theo quy tắc 20-20-20',
    tip: 'Nhìn xa khoảng 6 mét trong 20 giây để giảm mỏi mắt khi dùng màn hình.',
    category: TaskCategory.REST,
    timeSlot: 'WORKING',
    basePoints: 10,
    durationMinutes: 15,
    isActive: true,
  },
  {
    key: 'morning_sunlight',
    title: 'Đón nắng nhẹ 3 phút bên cửa sổ',
    tip: 'Ánh sáng buổi sáng giúp đồng bộ nhịp sinh học và tăng tỉnh táo tự nhiên.',
    category: TaskCategory.REST,
    timeSlot: 'MORNING',
    basePoints: 10,
    durationMinutes: 15,
    isActive: true,
  },
  {
    key: 'box_breathing',
    title: 'Hít thở hộp 4 nhịp giảm căng thẳng',
    tip: 'Hít vào 4s, giữ 4s, thở ra 4s, giữ 4s lặp lại 4 lần liên tiếp.',
    category: TaskCategory.REST,
    timeSlot: 'WORKING',
    basePoints: 10,
    durationMinutes: 15,
    isActive: true,
  },
  {
    key: 'afternoon_walk',
    title: 'Đi lại nhẹ 3 phút cho máu lưu thông',
    tip: 'Rời khỏi ghế ngồi, đi quanh phòng hoặc vươn người để xua cơn buồn ngủ chiều.',
    category: TaskCategory.EXERCISE,
    timeSlot: 'AFTERNOON',
    basePoints: 10,
    durationMinutes: 15,
    isActive: true,
  },
  {
    key: 'posture_reset',
    title: 'Chỉnh lại tư thế ngồi thẳng lưng',
    tip: 'Thả lỏng vai, đặt hai chân phẳng trên sàn và giữ màn hình ngang tầm mắt.',
    category: TaskCategory.REST,
    timeSlot: 'AFTERNOON',
    basePoints: 10,
    durationMinutes: 15,
    isActive: true,
  },
  {
    key: 'evening_reflection',
    title: 'Ghi nhanh 1 điều tích cực trong ngày',
    tip: 'Tạm dừng 2 phút suy ngẫm lại việc tốt bạn đã hoàn thành hôm nay.',
    category: TaskCategory.REST,
    timeSlot: 'EVENING',
    basePoints: 10,
    durationMinutes: 15,
    isActive: true,
  },
  {
    key: 'evening_calm_music',
    title: 'Nghe 1 bản nhạc nhẹ thả lỏng tâm trí',
    tip: 'Hạ bớt âm lượng và ánh sáng để cơ thể chuyển dần sang nhịp nghỉ ngơi buổi tối.',
    category: TaskCategory.REST,
    timeSlot: 'EVENING',
    basePoints: 10,
    durationMinutes: 15,
    isActive: true,
  },
  {
    key: 'calf_stretch',
    title: 'Giãn cơ bắp chân và cổ tay',
    tip: 'Xoay nhẹ cổ tay, cổ chân 10 vòng mỗi bên để giải tỏa mỏi cơ.',
    category: TaskCategory.EXERCISE,
    timeSlot: 'ANY',
    basePoints: 10,
    durationMinutes: 15,
    isActive: true,
  },
  {
    key: 'weekend_gratitude',
    title: 'Thưởng trà/nước ấm và nghỉ sâu cuối tuần',
    tip: 'Tận hưởng vài phút yên tĩnh, không vội vã để nạp lại năng lượng cho tuần mới.',
    category: TaskCategory.REST,
    timeSlot: 'WEEKEND',
    basePoints: 10,
    durationMinutes: 15,
    isActive: true,
  },
];

const VALID_SLOTS = new Set<MiniEventSlotContext>([
  'MORNING',
  'WORKING',
  'AFTERNOON',
  'EVENING',
  'WEEKEND',
  'ANY',
]);
const VALID_CATEGORIES = new Set<TaskCategory>(Object.values(TaskCategory));

function isValidTemplateCandidate(raw: unknown): raw is Partial<MiniEventTemplate> {
  return typeof raw === 'object' && raw !== null;
}

/**
 * Parse Admin-managed mini_event_catalog JSON from system_configs safely.
 * Falls back to DEFAULT_MINI_EVENT_CATALOG when empty, invalid, or all disabled.
 */
export function resolveMiniEventCatalog(
  rawJson?: string | null,
): MiniEventTemplate[] {
  if (!rawJson || !rawJson.trim()) {
    return DEFAULT_MINI_EVENT_CATALOG;
  }

  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (!Array.isArray(parsed)) {
      return DEFAULT_MINI_EVENT_CATALOG;
    }

    const activeTemplates: MiniEventTemplate[] = [];
    for (const item of parsed) {
      if (!isValidTemplateCandidate(item)) continue;
      if (item.isActive === false) continue;

      const key = typeof item.key === 'string' ? item.key.trim() : '';
      const title = typeof item.title === 'string' ? item.title.trim() : '';
      const tip = typeof item.tip === 'string' ? item.tip.trim() : '';
      if (!key || !title || !tip) continue;

      const category =
        item.category && VALID_CATEGORIES.has(item.category)
          ? item.category
          : TaskCategory.REST;
      const timeSlot =
        item.timeSlot && VALID_SLOTS.has(item.timeSlot) ? item.timeSlot : 'ANY';
      const basePoints =
        typeof item.basePoints === 'number' &&
        Number.isFinite(item.basePoints) &&
        item.basePoints > 0
          ? Math.round(item.basePoints)
          : 10;
      const durationMinutes =
        typeof item.durationMinutes === 'number' &&
        Number.isFinite(item.durationMinutes) &&
        item.durationMinutes >= 5 &&
        item.durationMinutes <= 60
          ? Math.round(item.durationMinutes)
          : DEFAULT_MINI_EVENT_DURATION_MINUTES;

      activeTemplates.push({
        key,
        title,
        tip,
        category,
        timeSlot,
        basePoints,
        durationMinutes,
        isActive: true,
      });
    }

    return activeTemplates.length > 0
      ? activeTemplates
      : DEFAULT_MINI_EVENT_CATALOG;
  } catch {
    return DEFAULT_MINI_EVENT_CATALOG;
  }
}

export function resolveMiniEventConfig(
  configs: Array<{ configKey: string; configValue: string }>,
): MiniEventSystemConfigValues {
  const map = new Map<string, string>();
  for (const row of configs) {
    map.set(row.configKey, row.configValue);
  }

  const parsedDuration = parseInt(
    map.get(MINI_EVENT_CONFIG_KEYS.DURATION_MINUTES) ?? '',
    10,
  );
  const parsedMax = parseInt(map.get(MINI_EVENT_CONFIG_KEYS.DAILY_MAX) ?? '', 10);
  const parsedChance = parseFloat(
    map.get(MINI_EVENT_CONFIG_KEYS.POST_CHECK_CHANCE) ?? '',
  );

  return {
    catalog: resolveMiniEventCatalog(map.get(MINI_EVENT_CONFIG_KEYS.CATALOG)),
    defaultDurationMinutes:
      Number.isFinite(parsedDuration) && parsedDuration >= 5 && parsedDuration <= 60
        ? parsedDuration
        : DEFAULT_MINI_EVENT_DURATION_MINUTES,
    maxDailyMiniEvents:
      Number.isFinite(parsedMax) && parsedMax >= 1 && parsedMax <= 10
        ? parsedMax
        : DEFAULT_MINI_EVENT_DAILY_MAX,
    postCheckChance:
      Number.isFinite(parsedChance) && parsedChance >= 0 && parsedChance <= 1
        ? parsedChance
        : DEFAULT_MINI_EVENT_POST_CHECK_CHANCE,
  };
}

export function hashSeedToRandom(seed: string): () => number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  let state = hash >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

export function resolveMiniEventContext(params: {
  timeStr: string;
  dayBoundaryTime?: string;
  isWeekendSchedule: boolean;
  isWorkDay: boolean;
  workStartTime?: string | null;
  workEndTime?: string | null;
}): MiniEventSlotContext {
  if (params.isWeekendSchedule) return 'WEEKEND';

  const boundary = params.dayBoundaryTime ?? DEFAULT_DAY_BOUNDARY;
  const mins = normalizeMinutesForDayBoundary(params.timeStr, boundary);

  if (params.isWorkDay && params.workStartTime && params.workEndTime) {
    const workStart = normalizeMinutesForDayBoundary(
      params.workStartTime,
      boundary,
    );
    const workEnd = normalizeMinutesForDayBoundary(
      params.workEndTime,
      boundary,
    );
    if (mins >= workStart && mins < workEnd) {
      return 'WORKING';
    }
  }

  if (mins < 11 * 60) return 'MORNING';
  if (mins < 17 * 60 + 30) return 'AFTERNOON';
  return 'EVENING';
}

function pickTemplate(
  catalog: MiniEventTemplate[],
  context: MiniEventSlotContext,
  excludedKeys: Set<string>,
  rand: () => number,
): MiniEventTemplate {
  const unused = catalog.filter((t) => !excludedKeys.has(t.key));
  const pool = unused.length > 0 ? unused : catalog;
  const contextual = pool.filter(
    (t) => t.timeSlot === context || t.timeSlot === 'ANY',
  );
  const candidates = contextual.length > 0 ? contextual : pool;
  const idx = Math.floor(rand() * candidates.length) % candidates.length;
  return candidates[idx];
}

function formatNormMinutes(normMins: number): string {
  const wrapped = ((normMins % 1440) + 1440) % 1440;
  return addMinutesToTimeStr('00:00', wrapped);
}

export interface PlanDailyMiniEventsInput {
  currentTimeStr: string;
  wakeTime?: string | null;
  sleepTime?: string | null;
  workStartTime?: string | null;
  workEndTime?: string | null;
  isWeekendSchedule: boolean;
  isWorkDay: boolean;
  dayBoundaryTime?: string;
  existingMainTasks: Array<{ startTime: string; endTime: string }>;
  catalog?: MiniEventTemplate[];
  defaultDurationMinutes?: number;
  randomSeed?: string;
  randomFn?: () => number;
}

/**
 * Generates:
 * 1. One IMMEDIATE mini event at currentTimeStr (keeps dashboard & E2E baseline active immediately).
 * 2. Up to 2 randomized SCHEDULED_SLOT mini events strictly inside awake hours.
 */
export function planDailyMiniEvents(
  input: PlanDailyMiniEventsInput,
): PlannedTaskSpec[] {
  const boundary = input.dayBoundaryTime ?? DEFAULT_DAY_BOUNDARY;
  const norm = (t: string) => normalizeMinutesForDayBoundary(t, boundary);
  const catalog =
    input.catalog && input.catalog.length > 0
      ? input.catalog
      : DEFAULT_MINI_EVENT_CATALOG;
  const defaultDuration =
    input.defaultDurationMinutes ?? DEFAULT_MINI_EVENT_DURATION_MINUTES;

  const rand =
    input.randomFn ??
    (input.randomSeed
      ? hashSeedToRandom(input.randomSeed)
      : () => Math.random());

  const wakeNorm = norm(input.wakeTime || '06:30');
  let sleepNorm = norm(input.sleepTime || '22:30');
  if (sleepNorm <= wakeNorm + 180) {
    sleepNorm = wakeNorm + 240;
  }
  const currentNorm = norm(input.currentTimeStr);

  const usedKeys = new Set<string>();
  const results: PlannedTaskSpec[] = [];

  // 1. Immediate mini event at currentTimeStr
  const immediateContext = resolveMiniEventContext({
    timeStr: input.currentTimeStr,
    dayBoundaryTime: boundary,
    isWeekendSchedule: input.isWeekendSchedule,
    isWorkDay: input.isWorkDay,
    workStartTime: input.workStartTime,
    workEndTime: input.workEndTime,
  });
  const immediateTemplate = pickTemplate(
    catalog,
    immediateContext,
    usedKeys,
    rand,
  );
  usedKeys.add(immediateTemplate.key);
  const immediateDuration = immediateTemplate.durationMinutes || defaultDuration;

  results.push({
    title: immediateTemplate.title,
    category: immediateTemplate.category,
    taskType: TaskType.MINI_EVENT,
    startTime: input.currentTimeStr,
    endTime: addMinutesToTimeStr(input.currentTimeStr, immediateDuration),
    durationMinutes: immediateDuration,
    bufferMinutes: 0,
    basePoints: immediateTemplate.basePoints,
    metadata: {
      tip: immediateTemplate.tip,
      isRequired: false,
      isWeekendSchedule: input.isWeekendSchedule,
      triggerMode: 'IMMEDIATE' satisfies MiniEventTriggerMode,
      templateKey: immediateTemplate.key,
    },
  });

  // 2. Up to 2 random future SCHEDULED_SLOT mini events strictly outside sleep window
  const earliestSlot = Math.max(wakeNorm + 30, currentNorm + 35);
  const latestSlot = sleepNorm - 30 - defaultDuration;
  if (latestSlot < earliestSlot) {
    return results;
  }

  const mainRanges = input.existingMainTasks.map((t) => [
    norm(t.startTime),
    norm(t.endTime),
  ]);

  const candidateStarts: number[] = [];
  for (let m = earliestSlot; m <= latestSlot; m += 15) {
    const end = m + defaultDuration;
    const overlapsMain = mainRanges.some(([ms, me]) => m < me && ms < end);
    if (!overlapsMain) {
      candidateStarts.push(m);
    }
  }

  if (candidateStarts.length === 0) {
    return results;
  }

  const desiredScheduledCount = latestSlot - earliestSlot >= 210 ? 2 : 1;
  const pickedStarts: number[] = [];

  for (let attempt = 0; attempt < 24 && pickedStarts.length < desiredScheduledCount; attempt++) {
    const pick =
      candidateStarts[
        Math.floor(rand() * candidateStarts.length) % candidateStarts.length
      ];
    const farEnough = pickedStarts.every((existing) => Math.abs(existing - pick) >= 90);
    if (farEnough) {
      pickedStarts.push(pick);
    }
  }

  pickedStarts.sort((a, b) => a - b);

  for (const startNorm of pickedStarts) {
    const slotTimeStr = formatNormMinutes(startNorm);
    const slotContext = resolveMiniEventContext({
      timeStr: slotTimeStr,
      dayBoundaryTime: boundary,
      isWeekendSchedule: input.isWeekendSchedule,
      isWorkDay: input.isWorkDay,
      workStartTime: input.workStartTime,
      workEndTime: input.workEndTime,
    });
    const template = pickTemplate(catalog, slotContext, usedKeys, rand);
    usedKeys.add(template.key);
    const duration = template.durationMinutes || defaultDuration;
    const endTimeStr = addMinutesToTimeStr(slotTimeStr, duration);
    if (startNorm + duration > sleepNorm - 30) {
      continue;
    }

    results.push({
      title: template.title,
      category: template.category,
      taskType: TaskType.MINI_EVENT,
      startTime: slotTimeStr,
      endTime: endTimeStr,
      durationMinutes: duration,
      bufferMinutes: 0,
      basePoints: template.basePoints,
      metadata: {
        tip: template.tip,
        isRequired: false,
        isWeekendSchedule: input.isWeekendSchedule,
        triggerMode: 'SCHEDULED_SLOT' satisfies MiniEventTriggerMode,
        templateKey: template.key,
      },
    });
  }

  return results;
}

export interface PickPostCheckMiniEventInput {
  currentTimeStr: string;
  wakeTime?: string | null;
  sleepTime?: string | null;
  workStartTime?: string | null;
  workEndTime?: string | null;
  isWeekendSchedule: boolean;
  isWorkDay: boolean;
  dayBoundaryTime?: string;
  existingDailyMiniEventCount: number;
  hasActiveMiniEvent: boolean;
  usedTemplateKeys: string[];
  config?: Partial<MiniEventSystemConfigValues>;
  randomValue?: number;
  pickRandomValue?: number;
}

/**
 * Optionally selects a surprise IMMEDIATE mini event right after completing a MAIN task.
 */
export function pickPostCheckBonusMiniEvent(
  input: PickPostCheckMiniEventInput,
): PlannedTaskSpec | null {
  const maxDaily = input.config?.maxDailyMiniEvents ?? DEFAULT_MINI_EVENT_DAILY_MAX;
  const chance = input.config?.postCheckChance ?? DEFAULT_MINI_EVENT_POST_CHECK_CHANCE;
  const catalog =
    input.config?.catalog && input.config.catalog.length > 0
      ? input.config.catalog
      : DEFAULT_MINI_EVENT_CATALOG;
  const defaultDuration =
    input.config?.defaultDurationMinutes ?? DEFAULT_MINI_EVENT_DURATION_MINUTES;

  if (input.hasActiveMiniEvent) return null;
  if (input.existingDailyMiniEventCount >= maxDaily) return null;

  const boundary = input.dayBoundaryTime ?? DEFAULT_DAY_BOUNDARY;
  const norm = (t: string) => normalizeMinutesForDayBoundary(t, boundary);
  const wakeNorm = norm(input.wakeTime || '06:30');
  let sleepNorm = norm(input.sleepTime || '22:30');
  if (sleepNorm <= wakeNorm + 180) {
    sleepNorm = wakeNorm + 240;
  }
  const currentNorm = norm(input.currentTimeStr);

  // Strictly block spawning inside sleep window
  if (currentNorm < wakeNorm || currentNorm > sleepNorm - 30) {
    return null;
  }

  const roll = input.randomValue ?? Math.random();
  if (roll >= chance) {
    return null;
  }

  const context = resolveMiniEventContext({
    timeStr: input.currentTimeStr,
    dayBoundaryTime: boundary,
    isWeekendSchedule: input.isWeekendSchedule,
    isWorkDay: input.isWorkDay,
    workStartTime: input.workStartTime,
    workEndTime: input.workEndTime,
  });

  const excluded = new Set(input.usedTemplateKeys);
  const pickRand = input.pickRandomValue ?? Math.random();
  const template = pickTemplate(catalog, context, excluded, () => pickRand);
  const duration = template.durationMinutes || defaultDuration;

  return {
    title: template.title,
    category: template.category,
    taskType: TaskType.MINI_EVENT,
    startTime: input.currentTimeStr,
    endTime: addMinutesToTimeStr(input.currentTimeStr, duration),
    durationMinutes: duration,
    bufferMinutes: 0,
    basePoints: template.basePoints,
    metadata: {
      tip: template.tip,
      isRequired: false,
      isWeekendSchedule: input.isWeekendSchedule,
      triggerMode: 'IMMEDIATE' satisfies MiniEventTriggerMode,
      templateKey: template.key,
    },
  };
}

export interface ScheduledMiniEventEvaluation {
  status: TaskStatus;
  remainingSeconds: number;
  isBeforeStart: boolean;
  isExpired: boolean;
}

/**
 * Pure time-window evaluation for SCHEDULED_SLOT mini events along the 04:30 biological day axis.
 */
export function evaluateScheduledMiniEventStatus(params: {
  startTime: string;
  endTime: string;
  status: TaskStatus;
  currentTimeStr: string;
  currentSecond?: number;
  dayBoundaryTime?: string;
}): ScheduledMiniEventEvaluation {
  if (params.status === TaskStatus.COMPLETED) {
    return {
      status: TaskStatus.COMPLETED,
      remainingSeconds: 0,
      isBeforeStart: false,
      isExpired: false,
    };
  }

  const boundary = params.dayBoundaryTime ?? DEFAULT_DAY_BOUNDARY;
  const startMins = normalizeMinutesForDayBoundary(params.startTime, boundary);
  let endMins = normalizeMinutesForDayBoundary(params.endTime, boundary);
  if (endMins <= startMins) {
    endMins += 1440;
  }
  const currentMins = normalizeMinutesForDayBoundary(
    params.currentTimeStr,
    boundary,
  );
  const currentSecTotal = currentMins * 60 + (params.currentSecond ?? 0);
  const startSecTotal = startMins * 60;
  const endSecTotal = endMins * 60;

  if (currentSecTotal < startSecTotal) {
    return {
      status: TaskStatus.UPCOMING,
      remainingSeconds: 0,
      isBeforeStart: true,
      isExpired: false,
    };
  }

  if (currentSecTotal >= endSecTotal) {
    return {
      status: TaskStatus.MISSED,
      remainingSeconds: 0,
      isBeforeStart: false,
      isExpired: true,
    };
  }

  return {
    status: TaskStatus.ONGOING,
    remainingSeconds: Math.max(0, endSecTotal - currentSecTotal),
    isBeforeStart: false,
    isExpired: false,
  };
}
