import { Inject, Injectable, Optional, UnauthorizedException } from '@nestjs/common';
import { CACHE_MANAGER, type Cache } from '@nestjs/cache-manager';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from '../../entities/user.entity';
import {
  CACHE_KEYS,
  CACHE_TTL_MS,
  getOrSetCache,
} from '../../common/cache-keys';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    configService: ConfigService,
    @InjectRepository(User)
    private userRepository: Repository<User>,
    @Optional()
    @Inject(CACHE_MANAGER)
    private readonly cacheManager?: Cache,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: configService.getOrThrow<string>('JWT_SECRET'),
    });
  }

  async validate(payload: { sub: string; email: string }) {
    const user = await getOrSetCache(
      this.cacheManager,
      CACHE_KEYS.authUserById(payload.sub),
      CACHE_TTL_MS.AUTH_USER,
      () =>
        this.userRepository.findOne({
          where: { id: payload.sub },
          select: { id: true, email: true, nickname: true, role: true },
        }),
    );

    if (!user) {
      throw new UnauthorizedException(
        'Người dùng không tồn tại hoặc phiên đăng nhập không hợp lệ',
      );
    }

    return user;
  }
}
