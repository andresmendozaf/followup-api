import { readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import * as ts from 'typescript';

/**
 * Guarda de compatibilidad con las demostraciones del Daemon (EA3-A5).
 *
 * followup-daemon/scripts/lib/demo-utils.mjs (checkApiBuildFresh) decide si dist/ está vigente
 * transpilando cada archivo de src/ por separado y comparándolo con dist/, tras quitar las líneas
 * con __metadata("design:…") y normalizar los `typeof (_a = …)` de los metadatos. Si una firma con
 * varios parámetros decorados reparte ese __metadata en varias líneas, la comparación falla y las
 * demostraciones se niegan a usar una dist/ correcta (EA3-A2). El Daemon no se modifica: esta prueba
 * reproduce su normalización (copiada de demo-utils.mjs; mantenerlas iguales) y compara la emisión
 * completa de tsconfig.build.json (la de `nest build`) con la transpilación aislada.
 */
const ROOT = resolve(__dirname, '..');

const normalize = (code: string) =>
  code
    .replace(/\/\/# sourceMappingURL=.*$/m, '')
    .split(/\r?\n/)
    .filter(
      (line) => !/__metadata\("design:|^\s*var _[a-z](, _[a-z])*;$/.test(line),
    )
    .map((line) =>
      line.replace(
        /typeof \(_[a-z] = typeof (\S+) !== "undefined" && \1\) === "function" \? _[a-z] : Object/g,
        '$1',
      ),
    )
    .join('\n')
    .trim();

describe('compatibilidad de dist/ con la heurística de las demostraciones del Daemon (EA3-A5)', () => {
  it('cada archivo de src/ transpilado por separado coincide con la emisión completa, normalizado como lo hace el Daemon', () => {
    const configPath = join(ROOT, 'tsconfig.build.json');
    const raw = ts.readConfigFile(configPath, (path) => ts.sys.readFile(path));
    const parsed = ts.parseJsonConfigFileContent(raw.config, ts.sys, ROOT);
    const options = { ...parsed.options, incremental: false, noEmit: false };
    delete options.tsBuildInfoFile;
    const program = ts.createProgram(parsed.fileNames, options);
    const emitted = new Map<string, string>();
    program.emit(undefined, (file, text) => {
      if (file.endsWith('.js')) emitted.set(resolve(file), text);
    });
    const differing: string[] = [];
    let compared = 0;
    for (const file of parsed.fileNames) {
      if (file.endsWith('.spec.ts') || file.endsWith('.d.ts')) continue;
      const isolated = ts.transpileModule(readFileSync(file, 'utf8'), {
        compilerOptions: parsed.options,
        fileName: file,
      }).outputText;
      // Misma correspondencia que el Daemon: src/x/y.ts → dist/x/y.js.
      const full = emitted.get(
        resolve(
          options.outDir as string,
          relative(join(ROOT, 'src'), file).replace(/\.ts$/, '.js'),
        ),
      );
      compared += 1;
      if (full === undefined || normalize(isolated) !== normalize(full)) {
        differing.push(relative(ROOT, file));
      }
    }
    expect(compared).toBeGreaterThan(50);
    expect(differing).toEqual([]);
  }, 120_000);
});
