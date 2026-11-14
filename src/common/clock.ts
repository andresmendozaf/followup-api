import { Global, Injectable, Module } from '@nestjs/common';

export const CLOCK = Symbol('CLOCK');

/** Reloj de la API. Se inyecta para que las reglas que dependen del tiempo sean comprobables. */
export interface Clock {
  now(): Date;
}

@Injectable()
export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
}

@Global()
@Module({
  providers: [{ provide: CLOCK, useClass: SystemClock }],
  exports: [CLOCK],
})
export class ClockModule {}
