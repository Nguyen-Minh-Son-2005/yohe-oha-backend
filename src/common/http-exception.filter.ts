import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';

export interface StandardizedErrorResponse {
  statusCode: number;
  error: string;
  message: string;
  details?: string[];
  path: string;
  timestamp: string;
}

@Catch()
export class GlobalHttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('ExceptionFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();
    const path = (request.originalUrl || request.url || '/').split('?')[0];

    let statusCode = HttpStatus.INTERNAL_SERVER_ERROR;
    let error = 'Internal Server Error';
    let message = 'Đã xảy ra lỗi hệ thống, vui lòng thử lại sau';
    let details: string[] | undefined;

    if (exception instanceof HttpException) {
      statusCode = exception.getStatus();
      const res = exception.getResponse();

      if (typeof res === 'string') {
        message = res;
        error = exception.name;
      } else if (res && typeof res === 'object') {
        const body = res as Record<string, unknown>;
        if (typeof body.error === 'string') {
          error = body.error;
        } else {
          error = exception.name;
        }

        if (Array.isArray(body.message)) {
          const msgs = body.message.filter(
            (item): item is string => typeof item === 'string',
          );
          if (msgs.length > 0) {
            message = msgs[0];
            if (msgs.length > 1) {
              details = msgs;
            }
          }
        } else if (typeof body.message === 'string') {
          message = body.message;
        } else {
          message = exception.message;
        }
      }

      if (statusCode === (HttpStatus.TOO_MANY_REQUESTS as number)) {
        error = 'Too Many Requests';
        message =
          'Thao tác quá nhiều! Bạn đang gửi yêu cầu quá nhanh, vui lòng đợi vài giây rồi thử lại.';
      }
    } else if (exception instanceof Error) {
      this.logger.error(
        `Unhandled error on ${request.method} ${path}: ${exception.message}`,
        exception.stack,
      );
    }

    const payload: StandardizedErrorResponse = {
      statusCode,
      error,
      message,
      ...(details ? { details } : {}),
      path,
      timestamp: new Date().toISOString(),
    };

    response.status(statusCode).json(payload);
  }
}
