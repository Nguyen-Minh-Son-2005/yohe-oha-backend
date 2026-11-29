import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddLogAndMessageIndexes1796000000000 implements MigrationInterface {
  name = 'AddLogAndMessageIndexes1796000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_task_check_logs_task_id" ON "task_check_logs" ("task_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_task_check_logs_user_id" ON "task_check_logs" ("user_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_quantitative_logs_quant_task_id" ON "quantitative_logs" ("quantitative_task_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_quantitative_logs_user_id" ON "quantitative_logs" ("user_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_system_messages_slot_active" ON "system_messages" ("time_slot", "is_active")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_system_messages_slot_active"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_quantitative_logs_user_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_quantitative_logs_quant_task_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_task_check_logs_user_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_task_check_logs_task_id"`,
    );
  }
}
