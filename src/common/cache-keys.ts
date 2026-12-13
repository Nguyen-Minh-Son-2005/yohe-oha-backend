import type { Cache } from '@nestjs/cache-manager';
import { In, type EntityManager } from 'typeorm';
import { SystemConfig } from '../entities/system-config.entity';
import { DEFAULT_DAY_BOUNDARY, DEFAULT_TIMEZONE } from './time.utils';

export const CACHE_KEYS = {
  TIME_CONFIGS: 'sys:time_configs',
  authUserById: (userId: string) => `auth:user:${userId}`,
  profileByUser: (userId: string) => `profile:entity:${userId}`,
  messagesBySlots: (slots: string[]) => `sys:messages:${slots.join(',')}`,
} as const;

export const CACHE_TTL_MS = {
  TIME_CONFIGS: 10 * 60 * 1000, // 10 minutes
  AUTH_USER: 60 * 1000, // 1 minute
  MESSAGES: 5 * 60 * 1000, // 5 minutes
  PROFILE: 5 * 60 * 1000, // 5 minutes
} as const;

interface CachedBox<T> {
  value: T;
}

export interface TimeConfigs {
  dayBoundaryTime: string;
  defaultTimezone: string;
}

export async function getOrSetCache<T>(
  cacheManager: Cache | undefined,
  key: string,
  ttlMs: number,
  loader: () => Promise<T>,
): Promise<T> {
  if (cacheManager) {
    try {
      const cached = await cacheManager.get<CachedBox<T>>(key);
      if (cached && typeof cached === 'object' && 'value' in cached) {
        return cached.value;
      }
    } catch {
      // Fallback to primary DB when cache store errors
    }
  }

  const fresh = await loader();

  if (cacheManager) {
    try {
      await cacheManager.set(key, { value: fresh }, ttlMs);
    } catch {
      // Non-fatal cache write failure
    }
  }

  return fresh;
}

export async function setCacheValue<T>(
  cacheManager: Cache | undefined,
  key: string,
  value: T,
  ttlMs: number,
): Promise<void> {
  if (!cacheManager) return;
  try {
    await cacheManager.set(key, { value }, ttlMs);
  } catch {
    // Non-fatal cache write failure
  }
}

export async function deleteCacheKey(
  cacheManager: Cache | undefined,
  key: string,
): Promise<void> {
  if (!cacheManager) return;
  try {
    await cacheManager.del(key);
  } catch {
    // Non-fatal cache invalidation failure
  }
}

export async function loadCachedTimeConfigs(
  manager: EntityManager,
  cacheManager?: Cache,
): Promise<TimeConfigs> {
  return getOrSetCache(
    cacheManager,
    CACHE_KEYS.TIME_CONFIGS,
    CACHE_TTL_MS.TIME_CONFIGS,
    async () => {
      const configs = await manager.find(SystemConfig, {
        where: { configKey: In(['day_boundary_time', 'default_timezone']) },
      });
      const map = new Map(configs.map((c) => [c.configKey, c.configValue]));
      return {
        dayBoundaryTime: map.get('day_boundary_time') || DEFAULT_DAY_BOUNDARY,
        defaultTimezone: map.get('default_timezone') || DEFAULT_TIMEZONE,
      };
    },
  );
}
