import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module';
import { ValidationPipe } from '@nestjs/common';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const configService = app.get(ConfigService);

  const rawCorsOrigins = configService.get<string>('CORS_ORIGINS', '').trim();
  const allowedOrigins = rawCorsOrigins
    ? rawCorsOrigins
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean)
    : [];
  const isProd = configService.get<string>('NODE_ENV') === 'production';

  app.enableCors({
    origin: allowedOrigins.length > 0 ? allowedOrigins : !isProd,
    credentials: true,
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: false,
    }),
  );
  app.setGlobalPrefix('api/v1');
  await app.listen(configService.get<string>('PORT') ?? 3000);
}
void bootstrap();
