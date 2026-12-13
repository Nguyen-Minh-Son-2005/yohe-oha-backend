import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToOne,
  OneToMany,
  JoinColumn,
  Index,
} from 'typeorm';
import { User } from './user.entity';
import { TaskCheckLog } from './task-check-log.entity';
import { TaskCategory, TaskStatus, TaskType } from '../common/domain.enums';

@Entity('daily_tasks')
@Index(['userId', 'taskDate'])
export class DailyTask {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid', name: 'user_id' })
  userId: string;

  @ManyToOne(() => User, (user) => user.dailyTasks, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user: User;

  @Column({ type: 'date', name: 'task_date' })
  taskDate: string; // YYYY-MM-DD

  @Column({ type: 'varchar', length: 150 })
  title: string;

  @Column({ type: 'varchar', length: 50 })
  category: TaskCategory;

  @Column({ type: 'varchar', length: 20, name: 'task_type', default: TaskType.MAIN })
  taskType: TaskType;

  @Column({ type: 'varchar', length: 10, name: 'start_time' })
  startTime: string; // HH:mm

  @Column({ type: 'varchar', length: 10, name: 'end_time' })
  endTime: string; // HH:mm

  @Column({ type: 'int', name: 'duration_minutes', nullable: true })
  durationMinutes?: number; // For mini event countdown

  @Column({ type: 'int', name: 'buffer_minutes', default: 30 })
  bufferMinutes: number;

  @Column({ type: 'int', name: 'base_points', default: 10 })
  basePoints: number;

  @Column({ type: 'varchar', length: 20, default: TaskStatus.UPCOMING })
  status: TaskStatus;

  @Column({ type: 'jsonb', default: {} })
  metadata: Record<string, any>;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt: Date;

  @OneToMany(() => TaskCheckLog, (log) => log.task)
  checkLogs: TaskCheckLog[];
}
