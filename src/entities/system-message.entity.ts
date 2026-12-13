import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  Index,
} from 'typeorm';
import { MessageCategory, MessageTimeSlot } from '../common/domain.enums';

@Index('IDX_system_messages_slot_active', ['timeSlot', 'isActive'])
@Entity('system_messages')
export class SystemMessage {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'text' })
  content: string;

  @Column({
    type: 'varchar',
    length: 20,
    name: 'time_slot',
    default: MessageTimeSlot.ALL,
  })
  timeSlot: MessageTimeSlot;

  @Column({
    type: 'varchar',
    length: 50,
    default: MessageCategory.INSPIRATION,
  })
  category: MessageCategory;

  @Column({ type: 'boolean', name: 'is_active', default: true })
  isActive: boolean;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt: Date;
}
