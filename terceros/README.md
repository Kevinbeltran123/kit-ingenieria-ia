# Terceros

- El marketplace del kit no trae plugins de terceros: se quitaron el 2026-12-07 porque ningún proyecto los activaba.
- El único que usa el kit es `pr-review-toolkit`: lo instala `plantillas/github/workflows/claude-review.yml` desde el
  commit fijado por `sha` de 40 caracteres, el mismo que está auditado en `AUDITORIA.md` (una prueba de `bin/tests`
  lo exige).
- `AUDITORIA.md`: qué ejecuta, hallazgos y veredicto. Conserva también la auditoría de los que se quitaron.

## Actualizar pr-review-toolkit a un commit nuevo
1. Ver qué cambió entre el SHA fijado y el nuevo, solo en la carpeta del plugin:
   ```bash
   git clone --filter=blob:none <url> /tmp/x && cd /tmp/x
   git diff <SHA_VIEJO> <SHA_NUEVO> --stat -- <path>
   git diff <SHA_VIEJO> <SHA_NUEVO> -- <path>/hooks <path>/.mcp.json <path>/bin <path>/**/*.py <path>/**/*.sh
   ```
2. Repetir la checklist de `AUDITORIA.md` sobre lo que cambió (hooks, MCP, scripts, red, `~/.aws`, `~/.claude`, instalaciones).
3. Cambiar el `sha` (y `ref` si aplica) en `plantillas/github/workflows/claude-review.yml`.
4. Anotar en `AUDITORIA.md` la fecha, el SHA nuevo y el veredicto.
5. `python3 -m pytest bin/tests -q` desde la raíz del kit.

Nunca subir un SHA sin mirar el diff: el objetivo de fijarlo es que nada cambie sin revisión.
