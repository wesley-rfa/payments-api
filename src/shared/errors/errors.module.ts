import { Module } from '@nestjs/common';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import { ProblemValidationPipe } from '../validation/problem-validation.pipe.js';
import { ProblemDetailsFilter } from './problem-details.filter.js';

@Module({
  providers: [
    { provide: APP_FILTER, useClass: ProblemDetailsFilter },
    { provide: APP_PIPE, useClass: ProblemValidationPipe },
  ],
})
export class ErrorsModule {}
