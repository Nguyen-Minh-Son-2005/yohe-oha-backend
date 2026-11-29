import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { UserProfile } from '../../entities/user-profile.entity';
import { SystemConfig } from '../../entities/system-config.entity';
import { TaskInitModule } from '../task-init/task-init.module';
import { ProfileService } from './profile.service';
import { ProfileController } from './profile.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([UserProfile, SystemConfig]),
    TaskInitModule,
  ],
  controllers: [ProfileController],
  providers: [ProfileService],
  exports: [ProfileService],
})
export class ProfileModule {}
