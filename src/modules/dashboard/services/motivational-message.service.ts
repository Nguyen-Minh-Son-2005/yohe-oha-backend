import { Inject, Injectable, Optional } from '@nestjs/common';
import { CACHE_MANAGER, type Cache } from '@nestjs/cache-manager';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SystemMessage } from '../../../entities/system-message.entity';
import { UserProfile } from '../../../entities/user-profile.entity';
import {
  CACHE_KEYS,
  CACHE_TTL_MS,
  getOrSetCache,
} from '../../../common/cache-keys';
import { MessageTimeSlot } from '../../../common/domain.enums';
import { resolveScheduleSlot, ZonedClock } from '../../../common/time.utils';
import { ContextualMessageDto } from '../dto/dashboard-response.dto';

@Injectable()
export class MotivationalMessageService {
  constructor(
    @InjectRepository(SystemMessage)
    private readonly messageRepository: Repository<SystemMessage>,
    @Optional()
    @Inject(CACHE_MANAGER)
    private readonly cacheManager?: Cache,
  ) {}

  async getRandomMessage(
    clock: ZonedClock,
    profile: UserProfile | null,
    dayBoundaryTime: string,
  ): Promise<ContextualMessageDto> {
    const { slot, greeting } = resolveScheduleSlot(
      clock.timeStr,
      profile,
      dayBoundaryTime,
    );

    const lookupSlots =
      slot === MessageTimeSlot.EARLY_MORNING
        ? [
            MessageTimeSlot.EARLY_MORNING,
            MessageTimeSlot.MORNING,
            MessageTimeSlot.ALL,
          ]
        : [slot, MessageTimeSlot.ALL];

    const messages = await getOrSetCache(
      this.cacheManager,
      CACHE_KEYS.messagesBySlots(lookupSlots),
      CACHE_TTL_MS.MESSAGES,
      () =>
        this.messageRepository.find({
          where: lookupSlots.map((timeSlot) => ({ timeSlot, isActive: true })),
        }),
    );

    if (messages.length === 0) {
      return {
        greeting,
        content: `Bây giờ đã là ${clock.timeStr}, chúc bạn luôn duy trì lối sống lành mạnh!`,
        timeSlot: slot,
      };
    }

    const random = messages[Math.floor(Math.random() * messages.length)];
    const formattedContent = random.content.replace(
      /\{time\}|\{currentTime\}/g,
      clock.timeStr,
    );

    return {
      greeting,
      content: formattedContent,
      category: random.category,
      timeSlot: slot,
    };
  }
}
