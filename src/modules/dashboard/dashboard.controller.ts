import {
  Controller,
  Get,
  Post,
  Param,
  Body,
  UseGuards,
  ParseUUIDPipe,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { DashboardService } from './dashboard.service';
import { TaskActionService } from './services/task-action.service';
import { QuantitativeService } from './services/quantitative.service';
import { CheckTaskDto } from './dto/check-task.dto';
import { IncrementQuantitativeDto } from './dto/increment-quantitative.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { GetUser } from '../auth/get-user.decorator';
import { User } from '../../entities/user.entity';

@Controller()
@UseGuards(JwtAuthGuard)
export class DashboardController {
  constructor(
    private readonly dashboardService: DashboardService,
    private readonly taskActionService: TaskActionService,
    private readonly quantitativeService: QuantitativeService,
  ) {}

  @Get('dashboard/today')
  getTodayDashboard(@GetUser() user: User) {
    return this.dashboardService.getTodayDashboard(user.id);
  }

  @Get('dashboard/weekly-plan')
  getWeeklyPlan(@GetUser() user: User) {
    return this.dashboardService.getWeeklyPlan(user.id);
  }

  @Get('dashboard/weekly-stats')
  getWeeklyStats(@GetUser() user: User) {
    return this.dashboardService.getWeeklyStats(user.id);
  }

  @Throttle({
    short: { ttl: 3000, limit: 3 },
    medium: { ttl: 60000, limit: 30 },
  })
  @Post('tasks/:id/check')
  checkTask(
    @GetUser() user: User,
    @Param('id', ParseUUIDPipe) taskId: string,
    @Body() dto: CheckTaskDto,
  ) {
    return this.taskActionService.checkTask(
      user.id,
      taskId,
      dto?.clientTime,
      dto?.clientEventId,
    );
  }

  @Throttle({
    short: { ttl: 3000, limit: 3 },
    medium: { ttl: 60000, limit: 30 },
  })
  @Post('quantitative/:id/increment')
  incrementQuantitative(
    @GetUser() user: User,
    @Param('id', ParseUUIDPipe) taskId: string,
    @Body() dto: IncrementQuantitativeDto,
  ) {
    return this.quantitativeService.incrementQuantitative(
      user.id,
      taskId,
      dto?.amount,
      dto?.clientEventId,
    );
  }

  @Throttle({
    short: { ttl: 3000, limit: 3 },
    medium: { ttl: 60000, limit: 30 },
  })
  @Post('mini-events/:id/complete')
  completeMiniEvent(
    @GetUser() user: User,
    @Param('id', ParseUUIDPipe) taskId: string,
    @Body() dto?: CheckTaskDto,
  ) {
    return this.taskActionService.completeMiniEvent(
      user.id,
      taskId,
      dto?.clientTime,
      dto?.clientEventId,
    );
  }
}
