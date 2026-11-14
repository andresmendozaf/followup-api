import { Clock } from '../../src/common/clock';

/** Reloj controlado por la prueba: solo avanza cuando se le indica. */
export class FakeClock implements Clock {
  #now: Date;

  constructor(initial: string | Date) {
    this.#now = new Date(initial);
  }

  now(): Date {
    return new Date(this.#now);
  }

  set(value: string | Date): void {
    this.#now = new Date(value);
  }

  advance(ms: number): void {
    this.#now = new Date(this.#now.getTime() + ms);
  }
}
