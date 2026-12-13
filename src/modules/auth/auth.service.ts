import {
  Injectable,
  ConflictException,
  UnauthorizedException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { User } from '../../entities/user.entity';
import { UserRole } from '../../common/domain.enums';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';

const DISPOSABLE_EMAIL_DOMAINS = new Set([
  'mailinator.com',
  '10minutemail.com',
  'temp-mail.org',
  'guerrillamail.com',
  'sharklasers.com',
  'throwawaymail.com',
  'yopmail.com',
  'trashmail.com',
]);

@Injectable()
export class AuthService {
  constructor(
    @InjectRepository(User)
    private userRepository: Repository<User>,
    private jwtService: JwtService,
  ) {}

  async register(dto: RegisterDto) {
    const cleanEmail = dto.email.trim().toLowerCase();
    const cleanNickname = dto.nickname.trim();

    // Anti-spam: Blacklist disposable/temp email domains
    const emailParts = cleanEmail.split('@');
    if (
      emailParts.length === 2 &&
      DISPOSABLE_EMAIL_DOMAINS.has(emailParts[1])
    ) {
      throw new BadRequestException(
        'Hệ thống không chấp nhận địa chỉ email tạm thời',
      );
    }

    const existing = await this.userRepository.findOne({
      where: { email: cleanEmail },
    });

    if (existing) {
      throw new ConflictException('Email này đã được sử dụng');
    }

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(dto.password, salt);

    const user = this.userRepository.create({
      email: cleanEmail,
      passwordHash,
      nickname: cleanNickname,
      role: UserRole.USER,
    });

    await this.userRepository.save(user);

    const token = this.generateToken(user);

    return {
      message: 'Đăng ký tài khoản thành công',
      user: this.toAuthUser(user, false),
      accessToken: token,
    };
  }

  async login(dto: LoginDto) {
    const cleanEmail = dto.email.trim().toLowerCase();
    const user = await this.userRepository.findOne({
      where: { email: cleanEmail },
      relations: { profile: true },
    });

    if (!user) {
      throw new UnauthorizedException('Email hoặc mật khẩu không chính xác');
    }

    const isMatch = await bcrypt.compare(dto.password, user.passwordHash);
    if (!isMatch) {
      throw new UnauthorizedException('Email hoặc mật khẩu không chính xác');
    }

    const token = this.generateToken(user);

    return {
      message: 'Đăng nhập thành công',
      user: this.toAuthUser(user, !!user.profile),
      accessToken: token,
    };
  }

  private toAuthUser(user: User, hasProfile: boolean) {
    return {
      id: user.id,
      email: user.email,
      nickname: user.nickname,
      role: user.role,
      hasProfile,
    };
  }

  private generateToken(user: User): string {
    const payload = { sub: user.id, email: user.email, role: user.role };
    return this.jwtService.sign(payload);
  }
}
