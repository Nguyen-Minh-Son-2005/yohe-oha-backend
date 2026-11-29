import { MigrationInterface, QueryRunner } from 'typeorm';

export class Sprint1TimezoneIdempotencyAndConfigs1795900000000
  implements MigrationInterface
{
  name = 'Sprint1TimezoneIdempotencyAndConfigs1795900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. Add user timezone support (defaults to Asia/Ho_Chi_Minh)
    await queryRunner.query(
      `ALTER TABLE "user_profiles" ADD COLUMN IF NOT EXISTS "timezone" character varying(64) NOT NULL DEFAULT 'Asia/Ho_Chi_Minh'`,
    );

    // 2. Add idempotency client_event_id columns & unique constraints on log tables
    await queryRunner.query(
      `ALTER TABLE "task_check_logs" ADD COLUMN IF NOT EXISTS "client_event_id" character varying(64)`,
    );
    await queryRunner.query(
      `ALTER TABLE "task_check_logs" DROP CONSTRAINT IF EXISTS "UQ_task_check_logs_client_event_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "task_check_logs" ADD CONSTRAINT "UQ_task_check_logs_client_event_id" UNIQUE ("client_event_id")`,
    );

    await queryRunner.query(
      `ALTER TABLE "quantitative_logs" ADD COLUMN IF NOT EXISTS "client_event_id" character varying(64)`,
    );
    await queryRunner.query(
      `ALTER TABLE "quantitative_logs" DROP CONSTRAINT IF EXISTS "UQ_quantitative_logs_client_event_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "quantitative_logs" ADD CONSTRAINT "UQ_quantitative_logs_client_event_id" UNIQUE ("client_event_id")`,
    );

    // 3. Upgrade TIMESTAMP columns to TIMESTAMPTZ (preserving UTC instants)
    await queryRunner.query(`
      ALTER TABLE "users"
        ALTER COLUMN "created_at" TYPE TIMESTAMPTZ USING "created_at" AT TIME ZONE 'UTC',
        ALTER COLUMN "updated_at" TYPE TIMESTAMPTZ USING "updated_at" AT TIME ZONE 'UTC';
    `);
    await queryRunner.query(`
      ALTER TABLE "user_profiles"
        ALTER COLUMN "created_at" TYPE TIMESTAMPTZ USING "created_at" AT TIME ZONE 'UTC',
        ALTER COLUMN "updated_at" TYPE TIMESTAMPTZ USING "updated_at" AT TIME ZONE 'UTC';
    `);
    await queryRunner.query(`
      ALTER TABLE "daily_tasks"
        ALTER COLUMN "created_at" TYPE TIMESTAMPTZ USING "created_at" AT TIME ZONE 'UTC',
        ALTER COLUMN "updated_at" TYPE TIMESTAMPTZ USING "updated_at" AT TIME ZONE 'UTC';
    `);
    await queryRunner.query(`
      ALTER TABLE "task_check_logs"
        ALTER COLUMN "checked_at" TYPE TIMESTAMPTZ USING "checked_at" AT TIME ZONE 'UTC',
        ALTER COLUMN "client_time" TYPE TIMESTAMPTZ USING "client_time" AT TIME ZONE 'UTC';
    `);
    await queryRunner.query(`
      ALTER TABLE "quantitative_tasks"
        ALTER COLUMN "created_at" TYPE TIMESTAMPTZ USING "created_at" AT TIME ZONE 'UTC',
        ALTER COLUMN "updated_at" TYPE TIMESTAMPTZ USING "updated_at" AT TIME ZONE 'UTC';
    `);
    await queryRunner.query(`
      ALTER TABLE "quantitative_logs"
        ALTER COLUMN "logged_at" TYPE TIMESTAMPTZ USING "logged_at" AT TIME ZONE 'UTC';
    `);
    await queryRunner.query(`
      ALTER TABLE "daily_progress"
        ALTER COLUMN "created_at" TYPE TIMESTAMPTZ USING "created_at" AT TIME ZONE 'UTC',
        ALTER COLUMN "updated_at" TYPE TIMESTAMPTZ USING "updated_at" AT TIME ZONE 'UTC';
    `);
    await queryRunner.query(`
      ALTER TABLE "system_configs"
        ALTER COLUMN "updated_at" TYPE TIMESTAMPTZ USING "updated_at" AT TIME ZONE 'UTC';
    `);
    await queryRunner.query(`
      ALTER TABLE "system_messages"
        ALTER COLUMN "created_at" TYPE TIMESTAMPTZ USING "created_at" AT TIME ZONE 'UTC';
    `);

    // 4. Seed biological day boundary & default timezone configs
    await queryRunner.query(`
      INSERT INTO "system_configs" ("config_key", "config_value", "description") VALUES
      ('day_boundary_time', '04:30', 'Mốc giờ chuyển ngày sinh học (HH:mm)'),
      ('default_timezone', 'Asia/Ho_Chi_Minh', 'Múi giờ mặc định của hệ thống')
      ON CONFLICT ("config_key") DO NOTHING;
    `);

    // 5. Seed EARLY_MORNING contextual messages (between 04:30 day boundary and wakeTime)
    await queryRunner.query(`
      INSERT INTO "system_messages" ("id", "content", "time_slot", "category", "is_active") VALUES
      (uuid_generate_v4(), 'Bây giờ mới {time}, vẫn còn khá sớm. Nếu chưa đủ giấc, bạn cứ nghỉ thêm chút nữa trước giờ thức dậy nhé!', 'EARLY_MORNING', 'HEALTH_TIP', true),
      (uuid_generate_v4(), 'Chào ngày mới từ sớm ({time})! Hãy uống một ngụm nước ấm và khởi động nhẹ nhàng khi bạn đã sẵn sàng.', 'EARLY_MORNING', 'INSPIRATION', true);
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DELETE FROM "system_messages" WHERE "time_slot" = 'EARLY_MORNING';`,
    );
    await queryRunner.query(
      `DELETE FROM "system_configs" WHERE "config_key" IN ('day_boundary_time', 'default_timezone');`,
    );

    await queryRunner.query(`
      ALTER TABLE "system_messages"
        ALTER COLUMN "created_at" TYPE TIMESTAMP USING "created_at" AT TIME ZONE 'UTC';
    `);
    await queryRunner.query(`
      ALTER TABLE "system_configs"
        ALTER COLUMN "updated_at" TYPE TIMESTAMP USING "updated_at" AT TIME ZONE 'UTC';
    `);
    await queryRunner.query(`
      ALTER TABLE "daily_progress"
        ALTER COLUMN "created_at" TYPE TIMESTAMP USING "created_at" AT TIME ZONE 'UTC',
        ALTER COLUMN "updated_at" TYPE TIMESTAMP USING "updated_at" AT TIME ZONE 'UTC';
    `);
    await queryRunner.query(`
      ALTER TABLE "quantitative_logs"
        ALTER COLUMN "logged_at" TYPE TIMESTAMP USING "logged_at" AT TIME ZONE 'UTC';
    `);
    await queryRunner.query(`
      ALTER TABLE "quantitative_tasks"
        ALTER COLUMN "created_at" TYPE TIMESTAMP USING "created_at" AT TIME ZONE 'UTC',
        ALTER COLUMN "updated_at" TYPE TIMESTAMP USING "updated_at" AT TIME ZONE 'UTC';
    `);
    await queryRunner.query(`
      ALTER TABLE "task_check_logs"
        ALTER COLUMN "checked_at" TYPE TIMESTAMP USING "checked_at" AT TIME ZONE 'UTC',
        ALTER COLUMN "client_time" TYPE TIMESTAMP USING "client_time" AT TIME ZONE 'UTC';
    `);
    await queryRunner.query(`
      ALTER TABLE "daily_tasks"
        ALTER COLUMN "created_at" TYPE TIMESTAMP USING "created_at" AT TIME ZONE 'UTC',
        ALTER COLUMN "updated_at" TYPE TIMESTAMP USING "updated_at" AT TIME ZONE 'UTC';
    `);
    await queryRunner.query(`
      ALTER TABLE "user_profiles"
        ALTER COLUMN "created_at" TYPE TIMESTAMP USING "created_at" AT TIME ZONE 'UTC',
        ALTER COLUMN "updated_at" TYPE TIMESTAMP USING "updated_at" AT TIME ZONE 'UTC';
    `);
    await queryRunner.query(`
      ALTER TABLE "users"
        ALTER COLUMN "created_at" TYPE TIMESTAMP USING "created_at" AT TIME ZONE 'UTC',
        ALTER COLUMN "updated_at" TYPE TIMESTAMP USING "updated_at" AT TIME ZONE 'UTC';
    `);

    await queryRunner.query(
      `ALTER TABLE "quantitative_logs" DROP CONSTRAINT IF EXISTS "UQ_quantitative_logs_client_event_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "quantitative_logs" DROP COLUMN IF EXISTS "client_event_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "task_check_logs" DROP CONSTRAINT IF EXISTS "UQ_task_check_logs_client_event_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "task_check_logs" DROP COLUMN IF EXISTS "client_event_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_profiles" DROP COLUMN IF EXISTS "timezone"`,
    );
  }
}
