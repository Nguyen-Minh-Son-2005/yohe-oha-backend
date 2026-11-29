import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Observable, tap } from 'rxjs';

interface AuthenticatedRequest extends Request {
  user?: {
    id?: string;
  };
}

@Injectable()
export class LoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HTTP');

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const res = context.switchToHttp().getResponse<Response>();
    const startNs = process.hrtime.bigint();
    const method = req.method;
    const rawUrl = req.originalUrl || req.url || '/';
    const path = rawUrl.split('?')[0];
    const userId = req.user?.id ?? null;

    return next.handle().pipe(
      tap({
        next: () => {
          this.logRequest(method, path, res.statusCode, startNs, userId);
        },
        error: (err: { status?: number; getStatus?: () => number }) => {
          const statusCode =
            typeof err?.getStatus === 'function'
              ? err.getStatus()
              : (err?.status ?? 500);
          this.logRequest(method, path, statusCode, startNs, userId);
        },
      }),
    );
  }

  private logRequest(
    method: string,
    path: string,
    statusCode: number,
    startNs: bigint,
    userId: string | null,
  ): void {
    if (process.env.NODE_ENV === 'test') {
      return;
    }

    const durationMs = Number(
      (Number(process.hrtime.bigint() - startNs) / 1_000_000).toFixed(1),
    );
    const slow = durationMs >= 500;
    const payload = JSON.stringify({
      timestamp: new Date().toISOString(),
      method,
      path,
      statusCode,
      durationMs,
      userId,
      slow,
    });

    if (slow || statusCode >= 500) {
      this.logger.warn(payload);
    } else {
      this.logger.log(payload);
    }
  }
}
