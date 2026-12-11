import type { SamplePoint } from '../../storage/telemetry-store';
import {
  type CompletenessInput,
  computeCompleteness,
  MAX_COMPLETENESS_GAPS,
} from './completeness-rules';

// Base de las pruebas: un rango de 5 minutos (10 posiciones de 30 s), como el ejemplo 9.5 de la orden.
const T = Date.parse('2026-11-29T10:00:00.000Z');
const S = 1000;
const iso = (ms: number) => new Date(ms).toISOString();
const at = (seconds: number) => iso(T + seconds * S);
const point = (seconds: number, intervalMs = 30_000): SamplePoint => ({
  timestamp: at(seconds),
  intervalMs,
});
const points = (seconds: number[], intervalMs = 30_000) =>
  seconds.map((s) => point(s, intervalMs));
const every30 = (from: number, to: number) => {
  const out: number[] = [];
  for (let s = from; s < to; s += 30) out.push(s);
  return out;
};

const RANGE = { from: at(0), to: at(300) };
const LATER = new Date(T + 3_600 * S);

function run(overrides: Partial<CompletenessInput> = {}) {
  return computeCompleteness({
    range: RANGE,
    now: LATER,
    anchor: point(-30),
    samples: points(every30(0, 300)),
    ...overrides,
  });
}

describe('computeCompleteness (EA3-A4)', () => {
  describe('escenarios de referencia', () => {
    it('ESC-01: 10 posiciones esperadas y 10 cubiertas → 100 %', () => {
      expect(run()).toEqual({
        evaluated: RANGE,
        evaluation: 'full',
        availableSamples: 10,
        expectedSamples: 10,
        coveredSamples: 10,
        additionalSamples: 0,
        missingSamples: 0,
        completenessPct: 100,
        declaredIntervalsMs: [30_000],
        estimated: false,
        limitations: [],
        gaps: [],
        gapCount: 0,
        gapsTruncated: false,
      });
    });

    it('ESC-02: 10 posiciones esperadas y 8 cubiertas → 80 %, con los dos períodos sin reportes', () => {
      const result = run({
        samples: points(every30(0, 300).filter((s) => s !== 90 && s !== 180)),
      });
      expect(result).toMatchObject({
        evaluation: 'full',
        availableSamples: 8,
        expectedSamples: 10,
        coveredSamples: 8,
        missingSamples: 2,
        completenessPct: 80,
        gapCount: 2,
      });
      // Del más reciente al más antiguo.
      expect(result.gaps).toEqual([
        {
          from: at(150),
          to: at(210),
          durationMs: 60_000,
          missingSamples: 1,
          intervalMs: 30_000,
          endedByReport: true,
          intervalChanged: false,
        },
        {
          from: at(60),
          to: at(120),
          durationMs: 60_000,
          missingSamples: 1,
          intervalMs: 30_000,
          endedByReport: true,
          intervalChanged: false,
        },
      ]);
    });

    it('ESC-03: período evaluable sin reportes (hay una muestra anterior) → 0 %', () => {
      const result = run({ samples: [] });
      expect(result).toMatchObject({
        evaluated: RANGE,
        evaluation: 'full',
        availableSamples: 0,
        expectedSamples: 10,
        coveredSamples: 0,
        missingSamples: 10,
        completenessPct: 0,
        gapCount: 1,
      });
      expect(result.gaps[0]).toEqual({
        from: at(0),
        to: at(300),
        durationMs: 300_000,
        missingSamples: 10,
        intervalMs: 30_000,
        endedByReport: false,
        intervalChanged: false,
      });
    });

    it('ESC-04: período eliminado por la retención (sin muestras antes ni dentro) → indeterminado, no 0 %', () => {
      expect(run({ anchor: null, samples: [] })).toEqual({
        evaluated: null,
        evaluation: 'indeterminate',
        availableSamples: 0,
        expectedSamples: null,
        coveredSamples: null,
        additionalSamples: null,
        missingSamples: null,
        completenessPct: null,
        declaredIntervalsMs: [],
        estimated: false,
        limitations: ['no-history-for-range'],
        gaps: [],
        gapCount: 0,
        gapsTruncated: false,
      });
    });

    it('ESC-05: retención parcial → resultado acotado a la ventana evaluable, sin contar lo anterior como faltante', () => {
      const result = run({ anchor: null, samples: points(every30(120, 300)) });
      expect(result).toMatchObject({
        evaluated: { from: at(120), to: at(300) },
        evaluation: 'partial',
        availableSamples: 6,
        expectedSamples: 6,
        missingSamples: 0,
        completenessPct: 100,
        limitations: ['history-starts-within-range'],
      });
    });

    it('ESC-06: reportes adicionales → no inflan el porcentaje ni ocultan faltantes', () => {
      const result = run({
        samples: points([0, 10, 30, 60, 100, 120, 210, 240, 270]),
      });
      // 100 queda a 40 s de 60: cubre la posición de 90 (round(40/30) = 1); 10 es adicional.
      expect(result).toMatchObject({
        availableSamples: 9,
        coveredSamples: 8,
        additionalSamples: 1,
        missingSamples: 2,
        expectedSamples: 10,
        completenessPct: 80,
      });
      expect(result.coveredSamples! + result.additionalSamples!).toBe(
        result.availableSamples,
      );
    });

    it('ESC-07: cambio de intervalo dentro de un tramo → estimación explícita y conservadora (el mayor)', () => {
      // 30 s hasta 120; luego 60 s desde 180. El tramo 120 → 180 cambia de intervalo: con 60 s no
      // falta nada (con 30 s faltaría 1); se informa como estimado.
      const samples = [
        ...points([0, 30, 60, 90, 120]),
        ...points([180, 240], 60_000),
      ];
      const result = run({ samples });
      expect(result).toMatchObject({
        expectedSamples: 7,
        coveredSamples: 7,
        missingSamples: 0,
        completenessPct: 100,
        declaredIntervalsMs: [30_000, 60_000],
        estimated: true,
        limitations: ['interval-changed'],
      });
    });

    it('ESC-07 (inverso): de 60 s a 30 s, con faltantes medidos con el intervalo de cada tramo', () => {
      const result = run({
        anchor: point(-60, 60_000),
        samples: [...points([0, 120], 60_000), ...points([150, 180, 270])],
      });
      // 0 → 120 con 60 s: falta 60. 120 → 150 cambia (usa 60): round(30/60) = 1, cubre.
      // 180 → 270 con 30 s: faltan 210 y 240.
      expect(result).toMatchObject({
        coveredSamples: 5,
        missingSamples: 3,
        expectedSamples: 8,
        completenessPct: 62.5,
        estimated: true,
      });
      expect(result.gaps.map((g) => g.intervalChanged)).toEqual([false, false]);
    });

    it('ESC-08: reportes concentrados y un período vacío → la cobertura no se confunde con la cantidad', () => {
      const burst = [0, 3, 6, 9, 12, 15, 18, 21, 24, 27];
      const result = run({ samples: points(burst) });
      // 10 muestras disponibles, pero solo cubren 1 posición; faltan 57…267 (8 posiciones).
      expect(result).toMatchObject({
        availableSamples: 10,
        coveredSamples: 1,
        additionalSamples: 9,
        missingSamples: 8,
        expectedSamples: 9,
        completenessPct: 11.11,
      });
    });

    it('ESC-09: período anterior al registro conocido → no se clasifica como perdido', () => {
      // El rango termina antes de la primera muestra conservada: no hay ancla ni muestras.
      const result = run({ anchor: null, samples: [] });
      expect(result.evaluation).toBe('indeterminate');
      expect(result.missingSamples).toBeNull();
      // Con la primera muestra dentro del rango, lo anterior a ella no cuenta como faltante.
      const partial = run({ anchor: null, samples: points([270]) });
      expect(partial).toMatchObject({
        evaluated: { from: at(270), to: at(300) },
        expectedSamples: 1,
        missingSamples: 0,
      });
    });

    it('ESC-10: rango sin muestras esperadas → sin división por cero', () => {
      const result = run({
        range: { from: at(0), to: at(10) },
        anchor: point(-5),
        samples: [],
      });
      expect(result).toMatchObject({
        evaluated: { from: at(0), to: at(10) },
        evaluation: 'indeterminate',
        expectedSamples: 0,
        missingSamples: 0,
        completenessPct: null,
        limitations: ['no-expected-samples'],
      });
    });

    it('ESC-11: historial en memoria → limitación explícita; en PostgreSQL no se agrega', () => {
      expect(run({ historyScope: 'process' }).limitations).toEqual([
        'history-since-process-start',
      ]);
      expect(run({ historyScope: 'persistent' }).limitations).toEqual([]);
      // No cambia ningún cálculo.
      const { limitations: _a, ...memory } = run({ historyScope: 'process' });
      const { limitations: _b, ...durable } = run({
        historyScope: 'persistent',
      });
      expect(memory).toEqual(durable);
    });
  });

  describe('ausencias al inicio, en medio y al final', () => {
    it('al inicio: el tramo desde el ancla cuenta solo las posiciones dentro del rango', () => {
      const result = run({ samples: points(every30(60, 300)) });
      expect(result).toMatchObject({ missingSamples: 2, completenessPct: 80 });
      expect(result.gaps).toEqual([
        expect.objectContaining({
          from: at(0),
          to: at(60),
          missingSamples: 2,
          endedByReport: true,
        }),
      ]);
    });

    it('al final: el tramo abierto hasta el fin de la ventana evaluada', () => {
      const result = run({ samples: points(every30(0, 240)) });
      expect(result).toMatchObject({ missingSamples: 2, completenessPct: 80 });
      expect(result.gaps).toEqual([
        expect.objectContaining({
          from: at(210),
          to: at(300),
          missingSamples: 2,
          endedByReport: false,
        }),
      ]);
    });

    it('un ancla muy antigua (un año) no desborda: cuenta solo dentro del rango', () => {
      const yearMs = 365 * 24 * 3_600 * S;
      const result = computeCompleteness({
        range: { from: at(0), to: at(60) },
        now: LATER,
        anchor: { timestamp: iso(T - yearMs), intervalMs: 1000 },
        samples: [{ timestamp: at(10), intervalMs: 1000 }],
      });
      // Faltan 0…9 s (10 posiciones); la muestra de 10 s cubre la suya; faltan 11…59 s (49).
      expect(result).toMatchObject({
        coveredSamples: 1,
        missingSamples: 59,
        expectedSamples: 60,
      });
    });
  });

  describe('tolerancia de medio intervalo', () => {
    it.each([
      [44, 0],
      [45, 1],
      [74, 1],
      [75, 2],
    ])(
      'una muestra a %i s de la anterior (intervalo 30 s) deja %i faltantes en el tramo',
      (gapSeconds, missing) => {
        const result = computeCompleteness({
          range: { from: at(0), to: at(gapSeconds + 1) },
          now: LATER,
          anchor: null,
          samples: points([0, gapSeconds]),
        });
        expect(result.missingSamples).toBe(missing);
      },
    );

    it('una muestra antes de medio intervalo es adicional; a medio intervalo ya cubre', () => {
      const early = run({ samples: points([0, 14]), range: RANGE });
      expect(early.additionalSamples).toBe(1);
      const half = computeCompleteness({
        range: { from: at(0), to: at(16) },
        now: LATER,
        anchor: null,
        samples: points([0, 15]),
      });
      expect(half).toMatchObject({ coveredSamples: 2, additionalSamples: 0 });
    });

    it('el tramo final no cuenta una posición que todavía puede llegar (menos de medio intervalo de margen)', () => {
      const result = computeCompleteness({
        range: { from: at(0), to: at(44) },
        now: LATER,
        anchor: null,
        samples: points([0]),
      });
      expect(result.missingSamples).toBe(0);
      const later = computeCompleteness({
        range: { from: at(0), to: at(45) },
        now: LATER,
        anchor: null,
        samples: points([0]),
      });
      expect(later.missingSamples).toBe(1);
    });
  });

  describe('fin de la ventana y el futuro', () => {
    it('to posterior al reloj de la API: se evalúa hasta ahora (parcial)', () => {
      const result = run({
        now: new Date(T + 150 * S),
        samples: points(every30(0, 150)),
      });
      expect(result).toMatchObject({
        evaluated: { from: at(0), to: at(150) },
        evaluation: 'partial',
        expectedSamples: 5,
        completenessPct: 100,
        limitations: ['range-extends-into-future'],
      });
    });

    it('un rango completamente futuro no es evaluable', () => {
      const result = run({ now: new Date(T - S), samples: [] });
      expect(result).toMatchObject({
        evaluated: null,
        evaluation: 'indeterminate',
        expectedSamples: null,
        completenessPct: null,
        limitations: ['range-extends-into-future'],
      });
    });

    it('una muestra adelantada respecto del reloj de la API extiende el fin hasta justo después de ella', () => {
      const result = run({
        now: new Date(T + 100 * S),
        samples: points([0, 30, 60, 90, 120]),
      });
      expect(result.evaluated).toEqual({
        from: at(0),
        to: iso(T + 120 * S + 1),
      });
      expect(result).toMatchObject({ coveredSamples: 5, missingSamples: 0 });
    });
  });

  describe('precisión, redondeo y límites de la respuesta', () => {
    it.each([
      [1, 3, 33.33],
      [2, 3, 66.67],
      [57, 100, 57],
    ])('%i de %i cubiertas → %d %%', (coveredCount, expected, pct) => {
      // Una muestra cada 30 s; se omiten las primeras (expected − covered) posiciones.
      const skip = expected - coveredCount;
      const result = computeCompleteness({
        range: { from: at(0), to: at(expected * 30) },
        now: LATER,
        anchor: point(-30),
        samples: points(every30(skip * 30, expected * 30)),
      });
      expect(result).toMatchObject({
        expectedSamples: expected,
        coveredSamples: coveredCount,
        completenessPct: pct,
      });
    });

    it(`trunca los períodos sin reportes a los más recientes y lo informa`, () => {
      const result = computeCompleteness({
        range: { from: at(0), to: at(300) },
        now: LATER,
        anchor: point(-30),
        samples: points([0, 60, 120, 180, 240]),
        maxGaps: 2,
      });
      expect(result.gapCount).toBe(5);
      expect(result.gapsTruncated).toBe(true);
      expect(result.gaps.map((g) => g.from)).toEqual([at(240), at(180)]);
      expect(result.missingSamples).toBe(5);
    });

    it('el máximo predeterminado de períodos devueltos es 100', () => {
      expect(MAX_COMPLETENESS_GAPS).toBe(100);
    });

    it('propiedades: 0 ≤ % ≤ 100, sin negativos, expected = covered + missing y covered + additional = available', () => {
      let seed = 20261130;
      const random = () => {
        seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
        return seed / 2_147_483_648;
      };
      for (let round = 0; round < 300; round += 1) {
        const seconds: number[] = [];
        let t = Math.floor(random() * 60);
        while (t < 600) {
          seconds.push(t);
          t += 1 + Math.floor(random() * 120);
        }
        const interval = [10_000, 30_000, 60_000][Math.floor(random() * 3)];
        const samples = seconds.map((s) => ({
          timestamp: at(s),
          intervalMs: random() < 0.1 ? 60_000 : interval,
        }));
        const result = computeCompleteness({
          range: { from: at(0), to: at(600) },
          now: new Date(T + Math.floor(random() * 700) * S),
          anchor: random() < 0.5 ? point(-20, interval) : null,
          samples,
        });
        if (result.expectedSamples === null) continue;
        expect(result.missingSamples).toBeGreaterThanOrEqual(0);
        expect(result.expectedSamples).toBe(
          result.coveredSamples! + result.missingSamples!,
        );
        expect(result.coveredSamples! + result.additionalSamples!).toBe(
          result.availableSamples,
        );
        if (result.completenessPct !== null) {
          expect(result.completenessPct).toBeGreaterThanOrEqual(0);
          expect(result.completenessPct).toBeLessThanOrEqual(100);
        }
        const gapMissing = result.gaps.reduce(
          (n, g) => n + g.missingSamples,
          0,
        );
        expect(gapMissing).toBe(result.missingSamples);
      }
    });
  });

  describe('desfase acumulativo (EA3-A5): límite documentado de la metodología, sin cambiarla', () => {
    // El Daemon declara 30 s, pero su período real es algo mayor (la recolección se suma). Con un
    // período real 1 % mayor (30,3 s), un silencio de N períodos reales deja N − 1 muestras perdidas;
    // la regla round(g / I) las cuenta bien mientras N·1 % < ½ intervalo, y luego agrega una
    // espuria cada 100 períodos (error relativo ≈ 1 %, nunca un cambio de orden de magnitud).
    const REAL = 30_300;
    it.each([
      [49, 48, 0],
      [50, 50, 1],
      [150, 151, 2],
      [2880, 2908, 29],
    ])(
      'silencio de %i períodos reales: %i faltantes, de ellos %i espurios',
      (periods, missing, spurious) => {
        const result = computeCompleteness({
          range: { from: at(0), to: iso(T + periods * REAL + 1) },
          now: new Date(T + periods * REAL + 3_600_000),
          anchor: null,
          samples: [
            { timestamp: at(0), intervalMs: 30_000 },
            { timestamp: iso(T + periods * REAL), intervalMs: 30_000 },
          ],
        });
        expect(result.missingSamples).toBe(missing);
        expect(result.missingSamples! - (periods - 1)).toBe(spurious);
      },
    );
  });
});
