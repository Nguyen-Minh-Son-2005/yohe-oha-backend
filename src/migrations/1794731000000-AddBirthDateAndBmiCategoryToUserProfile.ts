import { MigrationInterface, QueryRunner } from "typeorm";

export class AddBirthDateAndBmiCategoryToUserProfile1794731000000 implements MigrationInterface {
    name = 'AddBirthDateAndBmiCategoryToUserProfile1794731000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "user_profiles" ADD COLUMN IF NOT EXISTS "birth_date" date`);
        await queryRunner.query(`ALTER TABLE "user_profiles" ADD COLUMN IF NOT EXISTS "bmi_category" character varying(50)`);
        await queryRunner.query(`ALTER TABLE "user_profiles" ADD COLUMN IF NOT EXISTS "target_calories" integer`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "user_profiles" DROP COLUMN IF EXISTS "target_calories"`);
        await queryRunner.query(`ALTER TABLE "user_profiles" DROP COLUMN IF EXISTS "bmi_category"`);
        await queryRunner.query(`ALTER TABLE "user_profiles" DROP COLUMN IF EXISTS "birth_date"`);
    }
}
