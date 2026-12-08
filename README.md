# Kit de ingeniería con IA

Marketplace propio de Claude Code para desarrollar con buenas prácticas: backend Python, GitHub + AWS,
ingesta de datos, optimización y visión por computador (detección de enfermedades en palma).
Se instala **por repo**, nunca global.

## Qué trae

### Plugins propios
| Plugin | Qué hace | Perfil |
|---|---|---|
| `calidad-python` | Hooks: solo tú silencias reglas o saltas pruebas (`# noqa`, `# type: ignore`, `skip`…); ruff al editar; tipos, import-linter y pytest antes de terminar; aviso de macOS. Skill `verify` | base |
| `barreras` | Bloquea apply/deploy/destroy, SQL destructivo en producción, edición de `.env`/lockfiles/migraciones aplicadas, lectura de secretos | base |
| `python-ingenieria` | Arquitectura hexagonal pragmática, deuda técnica, documentación, rendimiento, calidad de pruebas (mutmut), cadena de suministro | base |
| `ml-vision` | División sin fuga (con verificador), receta de entrenamiento, carga segura, licencias, fichas, despliegue en AWS; hooks de evaluador bloqueado y licencias | ml |
| `flota` | Coordinador de varios trabajadores Claude y Codex en carriles de herdr: briefs, entregas READY, puerta por tandas, tablero interactivo y avisos en cmux | opcional |
| `afinar` | `/afinar <pedido>` lo convierte en meta, comprobación ejecutable, límites, contexto, entrega, tamaño (con la política de modelos del proyecto) y riesgos; revisa pedidos y analiza fallos. Hook que avisa cuando un pedido de trabajo no dice cómo se comprueba | base |

### Terceros
El marketplace no trae plugins de terceros. El único que usa el kit es `pr-review-toolkit`: lo instala la plantilla
`claude-review.yml`, fijado por SHA y auditado en `terceros/AUDITORIA.md`.

### Gentle Shell (`gentle/claude-code`)
Extensión de Pi que le da a Gentle Shell la configuración de Claude Code de cada proyecto: los hooks (de los ajustes y
de los plugins activos), las reglas `permissions.deny` y `ask`, `~/.claude/CLAUDE.md` con sus `@importaciones`, la
memoria del proyecto, las skills, los comandos y los servidores MCP. Se activa en `~/.gentle-shell/agent/settings.json`
con `"extensions": ["~/.claude/plugins/marketplaces/kit-ingenieria-ia/gentle/claude-code"]`. No replica el sandbox de
Claude Code ni los subagentes de los plugins.

### Plantillas para repos (`plantillas/`)
`pyproject` (ruff, ty, import-linter, deptry, complexipy, `exclude-newer`), pre-commit (prek), `.claude/settings.json`
(marketplace, plugins, reglas deny, sandbox, sin atribución a Claude), `CLAUDE.md`, CI, revisión con Claude, Dependabot, Dockerfile.

## Usarlo en un repo
```sh
python3 ~/Desarrollo/kit-ingenieria-ia/bin/adoptar.py /ruta/al/repo --perfil base --dry-run   # ver qué haría
python3 ~/Desarrollo/kit-ingenieria-ia/bin/adoptar.py /ruta/al/repo --perfil base             # aplicar (nunca sobrescribe)
```
Luego, en el repo: abrir Claude Code, aceptar la confianza de la carpeta e instalar los plugins con
`claude plugin install <plugin>@kit-ingenieria-ia --scope project`.

Para probar un plugin sin instalarlo: `claude --plugin-dir ~/Desarrollo/kit-ingenieria-ia/plugins/<plugin>`.

### Si el repo ya tiene código
Las reglas aplican a todo el código, también al viejo. Para no arreglarlo todo de una vez ni tapar error por error,
cada herramienta guarda su propia línea base y solo falla lo nuevo. La crea la persona, una sola vez: a Claude se
lo impide `no_silenciar` (para hacerlo con Claude, arranca esa sesión con `CALIDAD_PYTHON_PERMITIR_SILENCIAR=1`).

1. **Formato y arreglos seguros**, en un commit aparte: `uv run ruff check . --fix` y `uv run ruff format .`. Pon
   el SHA de ese commit en `.git-blame-ignore-revs` (GitHub lo respeta en blame; en local:
   `git config blame.ignoreRevsFile .git-blame-ignore-revs`). Sin esto, el hook de edición reformatea cada archivo
   entero la primera vez que Claude lo toca, y el cambio real se pierde en el diff.
2. **ruff**: `uv run ruff check . --add-noqa="línea base"`. Cuando el código se arregla, RUF100 marca el `noqa` que
   sobra y el `--fix` del hook de edición lo quita: la línea base solo baja.
3. **ty**: `baseline = "ty-baseline.json"` en `[tool.ty]` y `uv run ty check --update-baseline`. Un error viejo que
   se mueve de línea sigue cubierto; uno nuevo falla, también en el hook de Stop. Está en preview: si al subir ty no
   lee el archivo, se regenera con el mismo comando.
4. **complexipy**: `uv run complexipy . --snapshot-create` (guarda `complexipy-snapshot.json`).
5. **import-linter**: los imports que hoy rompen un contrato van en su `ignore_imports`. Una entrada que deja de
   existir da error, así que la lista solo baja.
6. **vulture y deptry**: `uv run vulture --make-whitelist > vulture_whitelist.py` (y agrégalo a `paths`), y
   `per_rule_ignores` en `[tool.deptry]`.

Comprobado con ruff 0.17.3, ty 0.0.95 y complexipy 8.3.0: lo viejo pasa y lo nuevo falla.

## Entregas y versiones
Los plugins propios no llevan `version`: Claude Code usa el commit como versión, así que ningún cambio se queda
sin llegar por olvidar subirla. Las entregas para el equipo son tags (`v0.2.0`, `v0.3.0`…) y cada repo fija la suya:
```sh
python3 bin/adoptar.py /ruta/al/repo --marketplace-github Kevinbeltran123/kit-ingenieria-ia --ref v0.3.0
```
Para pasar un repo a una entrega nueva, se vuelve a correr con el tag nuevo (cambia la fuente en
`.claude/settings.json`) y después `claude plugin marketplace update kit-ingenieria-ia`. Sin `--ref`, el repo
sigue la cabeza de `main`. Sin adoptar.py, el marketplace en una entrega se agrega con
`claude plugin marketplace add Kevinbeltran123/kit-ingenieria-ia#v0.3.0` (comprobado: el plugin instalado queda
con el commit del tag como versión).

## Carpetas
- `investigacion/` — 8 informes con evidencia y fuentes + `00-resumen.md`
- `plugins/` — plugins propios, cada uno con README y pruebas
- `terceros/` — auditoría de `pr-review-toolkit` y cómo actualizar su SHA
- `plantillas/`, `bin/adoptar.py` — configuración base para repos
- `gentle/` — la extensión que aplica la configuración de Claude Code en Gentle Shell
- `CONVENCIONES.md` — reglas para agregar skills, hooks y plugins
- `ESTADO.md` — dónde quedamos

## Verificar el kit
El CI (`.github/workflows/ci.yml`) lo hace en cada push: las pruebas de cada plugin con Python 3.9 y 3.12,
`claude plugin validate`, la prueba de humo de las plantillas, ruff sobre el código del kit, las pruebas de la
extensión de Gentle y zizmor. En local:
```sh
claude plugin validate .
for t in plugins/*/tests bin/tests; do python3 -m pytest "$t" -q; done
uvx ruff@0.17.3 check . && uvx ruff@0.17.3 format --check .   # el kit se aplica sus reglas (pyproject.toml)
node --test gentle/              # extensión de Gentle Shell (Node 23.6 o más: corre el TypeScript sin compilar)
python3 bin/humo_plantillas.py   # repo nuevo con las plantillas, los pasos de su CI y su imagen Docker (necesita red y Docker;
                                 # --sin-docker para saltar la imagen a propósito: sin Docker y sin la opción, sale con 1)
```
Los commits de solo formato van en `.git-blame-ignore-revs`; en local, `git config blame.ignoreRevsFile .git-blame-ignore-revs`.

## Licencia
MIT (ver `LICENSE`). Lo que viene de otros conserva su licencia: las 7 preguntas de benchmark de
`rendimiento-python` vienen de pstack (MIT, © Lauren Tan, ver `plugins/python-ingenieria/LICENSE-pstack`) y las
fuentes IBM Plex Mono de `flota` son OFL 1.1 (ver su `OFL.txt`). `pr-review-toolkit` no está copiado aquí: lo
instala la plantilla de revisión desde su repo, con su licencia.
