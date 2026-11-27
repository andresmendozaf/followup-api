import {
  ActiveAnomalies,
  ANOMALY_METRICS,
  AnomalyAction,
  AnomalyEvaluation,
  AnomalyMetric,
  AnomalyRulesConfig,
  evaluateAnomalies,
  isElevated,
  MetricSample,
  normalizeSamples,
  requiredSamples,
} from './anomaly-rules';

// Valores aprobados (DP2 y DP3): CPU y RAM 85, disco 90; abrir con 5 y resolver con 3.
const CONFIG: AnomalyRulesConfig = Object.freeze({
  thresholds: Object.freeze({ cpu: 85, memory: 85, disk: 90 }),
  openAfterSamples: 5,
  resolveAfterSamples: 3,
});

const START = Date.parse('2026-10-31T20:00:00.000Z');
const NORMAL = { cpu: 20, memory: 30, disk: 40 };

type Values = Partial<Record<AnomalyMetric, number>>;

/** Muestra número `index` (una cada 30 s, como el Daemon), con valores normales salvo los indicados. */
function sample(index: number, values: Values = {}): MetricSample {
  const v = { ...NORMAL, ...values };
  return Object.freeze({
    cpuUsagePercent: v.cpu,
    memoryUsagePercent: v.memory,
    diskUsagePercent: v.disk,
    timestamp: new Date(START + index * 30_000).toISOString(),
  });
}

/** Serie de muestras consecutivas a partir de los valores de una métrica. */
function series(
  metric: AnomalyMetric,
  values: readonly number[],
): MetricSample[] {
  return values.map((value, index) => sample(index, { [metric]: value }));
}

const active = (...metrics: AnomalyMetric[]): ActiveAnomalies =>
  new Set(metrics);

function actionOf(
  evaluation: AnomalyEvaluation,
  metric: AnomalyMetric,
): AnomalyAction {
  const decision = evaluation.decisions.find((d) => d.metric === metric);
  if (decision === undefined) throw new Error(`Sin decisión para ${metric}`);
  return decision.action;
}

function actions(
  evaluation: AnomalyEvaluation,
): Record<AnomalyMetric, AnomalyAction> {
  return {
    cpu: actionOf(evaluation, 'cpu'),
    memory: actionOf(evaluation, 'memory'),
    disk: actionOf(evaluation, 'disk'),
  };
}

const E = 95; // elevado para las tres métricas
const N = 10; // normal para las tres métricas

describe('evaluateAnomalies', () => {
  describe('umbrales exactos (comparación ≥)', () => {
    it.each([
      ['cpu', 85],
      ['memory', 85],
      ['disk', 90],
    ] as const)(
      '%s: 5 muestras exactamente en el umbral (%d) abren la anomalía',
      (metric, threshold) => {
        const result = evaluateAnomalies(
          series(metric, Array(5).fill(threshold)),
          active(),
          CONFIG,
        );
        expect(actionOf(result, metric)).toBe('open');
      },
    );

    it.each([
      ['cpu', 84.9],
      ['memory', 84.9],
      ['disk', 89.9],
    ] as const)(
      '%s: 5 muestras inmediatamente por debajo (%d) no abren',
      (metric, value) => {
        const result = evaluateAnomalies(
          series(metric, Array(5).fill(value)),
          active(),
          CONFIG,
        );
        expect(actionOf(result, metric)).toBe('none');
      },
    );

    it.each([
      ['cpu', 85],
      ['memory', 85],
      ['disk', 90],
    ] as const)(
      '%s: una muestra en el umbral (%d) no cuenta como normal para resolver',
      (metric, threshold) => {
        const result = evaluateAnomalies(
          series(metric, [N, N, threshold]),
          active(metric),
          CONFIG,
        );
        expect(actionOf(result, metric)).toBe('keep-active');
      },
    );

    it.each([
      ['cpu', 84.9],
      ['memory', 84.9],
      ['disk', 89.9],
    ] as const)(
      '%s: 3 muestras inmediatamente por debajo (%d) resuelven',
      (metric, value) => {
        const result = evaluateAnomalies(
          series(metric, Array(3).fill(value)),
          active(metric),
          CONFIG,
        );
        expect(actionOf(result, metric)).toBe('resolve');
      },
    );

    it('isElevated: mayor o igual que el umbral', () => {
      expect(isElevated(85, 85)).toBe(true);
      expect(isElevated(84.99, 85)).toBe(false);
      expect(isElevated(100, 100)).toBe(true);
    });

    it('acepta los valores extremos del contrato, 0 y 100', () => {
      const result = evaluateAnomalies(
        series('cpu', Array(5).fill(100)),
        active(),
        CONFIG,
      );
      expect(actionOf(result, 'cpu')).toBe('open');
      const normal = evaluateAnomalies(
        series('cpu', Array(3).fill(0)),
        active('cpu'),
        CONFIG,
      );
      expect(actionOf(normal, 'cpu')).toBe('resolve');
    });
  });

  describe('apertura', () => {
    it.each(ANOMALY_METRICS)(
      '%s: abre con 5 muestras consecutivas elevadas',
      (metric) => {
        const result = evaluateAnomalies(
          series(metric, [E, E, E, E, E]),
          active(),
          CONFIG,
        );
        expect(actionOf(result, metric)).toBe('open');
      },
    );

    it.each(ANOMALY_METRICS)(
      '%s: no abre con 4 muestras elevadas',
      (metric) => {
        const result = evaluateAnomalies(
          series(metric, [E, E, E, E]),
          active(),
          CONFIG,
        );
        expect(actionOf(result, metric)).toBe('none');
      },
    );

    it('no abre con 4 elevadas precedidas por una normal', () => {
      const result = evaluateAnomalies(
        series('cpu', [N, E, E, E, E]),
        active(),
        CONFIG,
      );
      expect(actionOf(result, 'cpu')).toBe('none');
    });

    it('una muestra normal interrumpe la racha: 4 elevadas, 1 normal y 4 elevadas no abren', () => {
      const result = evaluateAnomalies(
        series('cpu', [E, E, E, E, N, E, E, E, E]),
        active(),
        CONFIG,
      );
      expect(actionOf(result, 'cpu')).toBe('none');
    });

    it('una racha anterior de 5 elevadas ya interrumpida no abre', () => {
      const result = evaluateAnomalies(
        series('cpu', [E, E, E, E, E, N]),
        active(),
        CONFIG,
      );
      expect(actionOf(result, 'cpu')).toBe('none');
    });

    it('después de una interrupción, 5 elevadas nuevas sí abren', () => {
      const result = evaluateAnomalies(
        series('cpu', [E, E, N, E, E, E, E, E]),
        active(),
        CONFIG,
      );
      expect(actionOf(result, 'cpu')).toBe('open');
    });

    it('con más de 5 elevadas también abre (la racha es "al menos")', () => {
      const result = evaluateAnomalies(
        series('cpu', Array(9).fill(E)),
        active(),
        CONFIG,
      );
      expect(actionOf(result, 'cpu')).toBe('open');
    });

    it('informa el valor y el timestamp de la muestra más reciente y el umbral aplicado', () => {
      const samples = series('memory', [90, 91, 92, 93, 97.5]);
      const decision = evaluateAnomalies(
        samples,
        active(),
        CONFIG,
      ).decisions.find((d) => d.metric === 'memory');
      expect(decision).toEqual({
        metric: 'memory',
        action: 'open',
        threshold: 85,
        observedValue: 97.5,
        latestTimestamp: samples[4].timestamp,
      });
    });
  });

  describe('resolución', () => {
    it.each(ANOMALY_METRICS)(
      '%s: resuelve con 3 muestras normales consecutivas',
      (metric) => {
        const result = evaluateAnomalies(
          series(metric, [E, E, E, E, E, N, N, N]),
          active(metric),
          CONFIG,
        );
        expect(actionOf(result, metric)).toBe('resolve');
      },
    );

    it.each(ANOMALY_METRICS)(
      '%s: no resuelve con 2 muestras normales',
      (metric) => {
        const result = evaluateAnomalies(
          series(metric, [E, E, E, E, E, N, N]),
          active(metric),
          CONFIG,
        );
        expect(actionOf(result, metric)).toBe('keep-active');
      },
    );

    it('una muestra elevada interrumpe la racha normal: N, N, E, N, N no resuelve', () => {
      const result = evaluateAnomalies(
        series('cpu', [N, N, E, N, N]),
        active('cpu'),
        CONFIG,
      );
      expect(actionOf(result, 'cpu')).toBe('keep-active');
    });

    it('una anomalía activa con muestras elevadas se mantiene (no se vuelve a abrir)', () => {
      const result = evaluateAnomalies(
        series('cpu', Array(7).fill(E)),
        active('cpu'),
        CONFIG,
      );
      expect(actionOf(result, 'cpu')).toBe('keep-active');
    });

    it('sin anomalía activa, muestras normales no producen ninguna acción', () => {
      const result = evaluateAnomalies(
        series('cpu', Array(5).fill(N)),
        active(),
        CONFIG,
      );
      expect(actions(result)).toEqual({
        cpu: 'none',
        memory: 'none',
        disk: 'none',
      });
    });
  });

  describe('varias métricas', () => {
    it('abre varias anomalías simultáneas en el mismo dispositivo', () => {
      const samples = Array.from({ length: 5 }, (_, i) =>
        sample(i, { cpu: 99, memory: 88, disk: 95 }),
      );
      expect(actions(evaluateAnomalies(samples, active(), CONFIG))).toEqual({
        cpu: 'open',
        memory: 'open',
        disk: 'open',
      });
    });

    it('evalúa cada métrica por separado con su propio umbral', () => {
      // 87 está elevado para CPU y RAM (85), pero no para el disco (90).
      const samples = Array.from({ length: 5 }, (_, i) =>
        sample(i, { cpu: 87, memory: 50, disk: 87 }),
      );
      expect(actions(evaluateAnomalies(samples, active(), CONFIG))).toEqual({
        cpu: 'open',
        memory: 'none',
        disk: 'none',
      });
    });

    it('decisiones distintas en la misma evaluación: abrir, mantener y resolver', () => {
      const samples = Array.from({ length: 5 }, (_, i) =>
        sample(i, { cpu: 99, memory: 99, disk: 10 }),
      );
      expect(
        actions(evaluateAnomalies(samples, active('memory', 'disk'), CONFIG)),
      ).toEqual({
        cpu: 'open',
        memory: 'keep-active',
        disk: 'resolve',
      });
    });

    it('devuelve siempre una decisión por métrica, en orden cpu, memory, disk', () => {
      const result = evaluateAnomalies([], active(), CONFIG);
      expect(result.decisions.map((d) => d.metric)).toEqual([
        'cpu',
        'memory',
        'disk',
      ]);
    });
  });

  describe('evidencia insuficiente y ausencia de muestras', () => {
    it('sin muestras: no abre nada y no resuelve las anomalías activas', () => {
      const result = evaluateAnomalies([], active('cpu', 'disk'), CONFIG);
      expect(actions(result)).toEqual({
        cpu: 'keep-active',
        memory: 'none',
        disk: 'keep-active',
      });
      expect(result.distinctSamples).toBe(0);
      for (const decision of result.decisions) {
        expect(decision.observedValue).toBeNull();
        expect(decision.latestTimestamp).toBeNull();
      }
    });

    it('muestras insuficientes para abrir: 3 elevadas', () => {
      const result = evaluateAnomalies(
        series('cpu', [E, E, E]),
        active(),
        CONFIG,
      );
      expect(actionOf(result, 'cpu')).toBe('none');
    });

    it('muestras insuficientes para resolver: una sola normal', () => {
      const result = evaluateAnomalies(
        series('cpu', [N]),
        active('cpu'),
        CONFIG,
      );
      expect(actionOf(result, 'cpu')).toBe('keep-active');
    });

    it('la falta de contacto no es recuperación: la última evidencia elevada mantiene la anomalía', () => {
      // El dispositivo dejó de reportar después de 5 muestras elevadas: no llegan muestras nuevas.
      const result = evaluateAnomalies(
        series('cpu', Array(5).fill(E)),
        active('cpu'),
        CONFIG,
      );
      expect(actionOf(result, 'cpu')).toBe('keep-active');
    });

    it('un periodo sin contacto no corta la racha: cuenta la secuencia de muestras, no el tiempo', () => {
      const samples = [
        sample(0, { cpu: E }),
        sample(1, { cpu: E }),
        sample(2, { cpu: E }),
        // dos horas sin reportes
        sample(240, { cpu: E }),
        sample(241, { cpu: E }),
      ];
      expect(
        actionOf(evaluateAnomalies(samples, active(), CONFIG), 'cpu'),
      ).toBe('open');
    });

    it('métricas ausentes (no admitidas por el contrato v1): se rechazan y nunca resuelven', () => {
      const missing = {
        ...sample(0),
        cpuUsagePercent: undefined,
      } as unknown as MetricSample;
      expect(() => evaluateAnomalies([missing], active('cpu'), CONFIG)).toThrow(
        /La métrica cpu .* no es un número finito/,
      );
      const nan = { ...sample(0), diskUsagePercent: Number.NaN };
      expect(() => evaluateAnomalies([nan], active('disk'), CONFIG)).toThrow(
        RangeError,
      );
    });

    it('rechaza un timestamp inválido', () => {
      const bad = { ...sample(0), timestamp: 'no-es-fecha' };
      expect(() => evaluateAnomalies([bad], active(), CONFIG)).toThrow(
        /timestamp no es una fecha válida/,
      );
    });
  });

  describe('orden temporal y duplicados', () => {
    it('ordena por timestamp: el resultado no depende del orden de entrada', () => {
      const ordered = series('cpu', [N, E, E, E, E, E]);
      const reversed = [...ordered].reverse();
      const shuffled = [
        ordered[3],
        ordered[0],
        ordered[5],
        ordered[1],
        ordered[4],
        ordered[2],
      ];
      const expected = evaluateAnomalies(ordered, active(), CONFIG);
      expect(actionOf(expected, 'cpu')).toBe('open');
      expect(evaluateAnomalies(reversed, active(), CONFIG)).toEqual(expected);
      expect(evaluateAnomalies(shuffled, active(), CONFIG)).toEqual(expected);
    });

    it('la muestra más reciente es la de mayor timestamp, no la última del arreglo', () => {
      // La normal es la más reciente aunque llegue primero en el arreglo: interrumpe la racha.
      const samples = [
        sample(5, { cpu: N }),
        ...series('cpu', [E, E, E, E, E]),
      ];
      const result = evaluateAnomalies(samples, active(), CONFIG);
      expect(actionOf(result, 'cpu')).toBe('none');
      expect(result.decisions[0].latestTimestamp).toBe(sample(5).timestamp);
    });

    it('una muestra duplicada no cuenta como nueva observación: 4 elevadas + 1 repetida no abren', () => {
      const samples = series('cpu', [E, E, E, E]);
      const result = evaluateAnomalies(
        [...samples, samples[3]],
        active(),
        CONFIG,
      );
      expect(actionOf(result, 'cpu')).toBe('none');
      expect(result.distinctSamples).toBe(4);
    });

    it('duplicados para resolver: 2 normales repetidas no resuelven', () => {
      const samples = series('cpu', [E, N, N]).slice(0, 3);
      const result = evaluateAnomalies(
        [samples[0], samples[1], samples[2], samples[2], samples[1]],
        active('cpu'),
        CONFIG,
      );
      expect(actionOf(result, 'cpu')).toBe('keep-active');
    });

    it('reconoce como duplicado el mismo instante escrito con otra precisión', () => {
      const a = sample(0, { cpu: E });
      const b = { ...a, timestamp: a.timestamp.replace('.000Z', 'Z') };
      expect(normalizeSamples([a, b])).toHaveLength(1);
    });

    it('rechaza dos muestras del mismo instante con métricas distintas (la API las rechaza con 409)', () => {
      const a = sample(0, { cpu: 50 });
      const b = sample(0, { cpu: 51 });
      expect(() => evaluateAnomalies([a, b], active(), CONFIG)).toThrow(
        /mismo timestamp|métricas distintas/,
      );
    });

    it('normaliza latestTimestamp a ISO con 3 decimales', () => {
      const samples = series('cpu', [E, E, E, E, E]).map((s) => ({
        ...s,
        timestamp: s.timestamp.replace('.000Z', 'Z'),
      }));
      const decision = evaluateAnomalies(samples, active(), CONFIG)
        .decisions[0];
      expect(decision.latestTimestamp).toBe(sample(4).timestamp);
    });
  });

  describe('determinismo y ventana', () => {
    it('requiredSamples es la racha más larga (5 con la configuración aprobada)', () => {
      expect(requiredSamples(CONFIG)).toBe(5);
      expect(
        requiredSamples({
          ...CONFIG,
          openAfterSamples: 2,
          resolveAfterSamples: 7,
        }),
      ).toBe(7);
    });

    it('las muestras más antiguas que la ventana no cambian el resultado', () => {
      const recent = series('cpu', [N, E, E, E, E, E]).slice(1);
      const older = Array.from({ length: 20 }, (_, i) =>
        sample(i - 20, { cpu: i % 2 ? E : N }),
      );
      for (const set of [active(), active('cpu')]) {
        expect(evaluateAnomalies([...older, ...recent], set, CONFIG)).toEqual({
          ...evaluateAnomalies(recent, set, CONFIG),
          distinctSamples: 25,
        });
      }
    });

    it('es determinista y no modifica la entrada', () => {
      const samples = series('cpu', [E, E, N, E, E]);
      const copy = structuredClone(samples);
      const first = evaluateAnomalies(samples, active('memory'), CONFIG);
      const second = evaluateAnomalies(samples, active('memory'), CONFIG);
      expect(second).toEqual(first);
      expect(samples).toEqual(copy);
    });

    it('respeta una configuración distinta (abrir con 1, resolver con 1)', () => {
      const quick = { ...CONFIG, openAfterSamples: 1, resolveAfterSamples: 1 };
      expect(
        actionOf(
          evaluateAnomalies(series('cpu', [N, E]), active(), quick),
          'cpu',
        ),
      ).toBe('open');
      expect(
        actionOf(
          evaluateAnomalies(series('cpu', [E, N]), active('cpu'), quick),
          'cpu',
        ),
      ).toBe('resolve');
    });

    it.each([
      [{ ...CONFIG, openAfterSamples: 0 }, /openAfterSamples/],
      [{ ...CONFIG, resolveAfterSamples: 2.5 }, /resolveAfterSamples/],
      [
        { ...CONFIG, thresholds: { ...CONFIG.thresholds, cpu: 101 } },
        /umbral de cpu/,
      ],
      [
        { ...CONFIG, thresholds: { ...CONFIG.thresholds, disk: Number.NaN } },
        /umbral de disk/,
      ],
    ])('rechaza una configuración inválida (%#)', (config, message) => {
      expect(() => evaluateAnomalies([], active(), config)).toThrow(message);
    });
  });

  describe('compatibilidad con el contrato SystemMetrics', () => {
    it('acepta directamente `resources` de un reporte guardado (StoredMetrics)', () => {
      const resources = {
        cpuUsagePercent: 25.4,
        memoryUsagePercent: 89.3,
        diskUsagePercent: 9.5,
        timestamp: '2026-10-31T20:42:24.735Z',
      };
      const result = evaluateAnomalies([resources], active(), CONFIG);
      expect(result.decisions[1]).toMatchObject({
        metric: 'memory',
        observedValue: 89.3,
        latestTimestamp: '2026-10-31T20:42:24.735Z',
        action: 'none',
      });
    });
  });
});
