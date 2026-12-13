import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  ManyToOne,
  JoinColumn,
  Index,
} from 'typeorm';
import { DailyTask } from './daily-task.entity';
import { User } from './user.entity';
import { TaskCheckType } from '../common/domain.enums';

@Entity('task_check_logs')
export class TaskCheckLog {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index('IDX_task_check_logs_task_id')
  @Column({ type: 'uuid', name: 'task_id' })
  taskId: string;

  @ManyToOne(() => DailyTask, (task) => task.checkLogs, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'task_id' })
  task: DailyTask;

  @Index('IDX_task_check_logs_user_id')
  @Column({ type: 'uuid', name: 'user_id' })
  userId: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user: User;

  @CreateDateColumn({ type: 'timestamptz', name: 'checked_at' })
  checkedAt: Date;

  @Column({ type: 'timestamptz', name: 'client_time' })
  clientTime: Date;

  @Column({ type: 'int', name: 'points_awarded' })
  pointsAwarded: number;

  @Column({ type: 'varchar', length: 30, name: 'check_type' })
  checkType: TaskCheckType;

  @Column({ type: 'varchar', length: 64, name: 'client_event_id', nullable: true, unique: true })
  clientEventId?: string | null;
}
