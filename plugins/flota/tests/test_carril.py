"""carril.py: argumentos por nivel de permisos, diálogos de arranque, registro del carril y commit del coordinador."""

from __future__ import annotations

import json

import carril
import pytest
from ayudas_flota import SCRIPTS, correr, git, llamadas, preparar_falsos

CARRIL = SCRIPTS / "carril.py"


@pytest.mark.parametrize(
    ("tipo", "permisos", "esperado"),
    [
        ("claude", "auto", ["--permission-mode", "auto"]),
        ("claude", "abierto", ["--permission-mode", "bypassPermissions"]),
        ("claude", "preguntar", []),
        ("codex", "auto", ["-s", "workspace-write", "-a", "never"]),
        ("codex", "abierto", ["-s", "danger-full-access", "-a", "never"]),
        ("codex", "preguntar", ["-s", "workspace-write", "-a", "on-request"]),
    ],
)
def test_argumentos_por_permisos(tipo, permisos, esperado):
    args = carril.argumentos_agente(tipo, None, None, permisos, None)
    assert args == esperado


def test_argumentos_con_modelo_y_esfuerzo():
    assert carril.argumentos_agente("claude", "claude-opus-5-5", "high", "auto", "u-1") == [
        "--session-id", "u-1", "--model", "claude-opus-5-5", "--effort", "high", "--permission-mode", "auto",
    ]  # fmt: skip
    assert carril.argumentos_agente("codex", "gpt-6-luna", "low", "auto", None)[:4] == [
        "-m", "gpt-6-luna", "-c", "model_reasoning_effort=low",
    ]  # fmt: skip


def test_mensaje_de_codex_auto_pide_no_hacer_commit(tmp_path):
    texto = carril.mensaje_inicio(tmp_path, "api", "codex", "auto", "/b/api.md")
    assert "no hagas commit" in texto
    assert "API-READY" in texto
    assert "no hagas commit" not in carril.mensaje_inicio(tmp_path, "ui", "claude", "auto", "/b/ui.md")


def test_preparar_no_pisa_lo_existente(tmp_path, repo):
    run = tmp_path / "run"
    env = preparar_falsos(tmp_path)
    assert correr(CARRIL, "preparar", "--run", str(run), "--repo", str(repo), env=env).returncode == 0
    for nombre in ("STATE.md", "common.md", "gate/queue.md", "carriles.json"):
        assert (run / nombre).exists(), nombre
    (run / "STATE.md").write_text("mío")
    correr(CARRIL, "preparar", "--run", str(run), "--repo", str(repo), env=env)
    assert (run / "STATE.md").read_text() == "mío"


def test_iniciar_rechaza_nombre_invalido(tmp_path, repo):
    env = preparar_falsos(tmp_path)
    r = correr(CARRIL, "iniciar", "--run", str(tmp_path), "--sesion", "s", "--nombre", "Malo!", "--tipo", "claude",
               "--repo", str(repo), env=env)  # fmt: skip
    assert r.returncode == 2
    assert "nombre inválido" in r.stderr


def test_iniciar_codex_responde_confianza_registra_y_manda_brief(tmp_path, repo):
    estado = {"agentes": {}, "arranque_pantallas": ["Trust this folder?\n> 1. Trust and continue", "> Ask Codex"]}
    env = preparar_falsos(tmp_path, estado)
    run = tmp_path / "run"
    correr(CARRIL, "preparar", "--run", str(run), "--repo", str(repo), env=env)
    brief = run / "briefs" / "api.md"
    brief.write_text("# api\n")
    r = correr(CARRIL, "iniciar", "--run", str(run), "--sesion", "s", "--nombre", "api", "--tipo", "codex",
               "--repo", str(repo), "--modelo", "gpt-6-luna", "--brief", str(brief), env=env)  # fmt: skip
    assert r.returncode == 0, r.stderr
    hechas = llamadas(tmp_path)
    crear = next(x for x in hechas if x[:2] == ["worktree", "create"])
    assert crear[crear.index("--base") + 1] == git(repo, "rev-parse", "HEAD"), "sin remoto: base = HEAD local"
    assert crear[crear.index("--branch") + 1] == "flota/api"
    inicio = next(x for x in hechas if x[:2] == ["agent", "start"])
    assert inicio[inicio.index("--") + 1 :] == ["-m", "gpt-6-luna", "-s", "workspace-write", "-a", "never"]
    assert ["agent", "send-keys", "api", "enter"] in hechas, "acepta el diálogo de confianza de Codex"
    prompt = next(x for x in hechas if x[:2] == ["agent", "prompt"])
    assert str(brief) in prompt[3]
    registro = json.loads((run / "carriles.json").read_text())["api"]
    assert registro["pane"] == "w2:p1"
    assert registro["permisos"] == "auto"
    assert "frescura sin verificar" in registro["nota_base"]
    assert "carril api iniciado" in (run / "STATE.md").read_text()


def test_iniciar_no_responde_hooks_de_codex(tmp_path, repo):
    estado = {"agentes": {}, "arranque_pantallas": ["3 hooks need review before they run"]}
    env = preparar_falsos(tmp_path, estado)
    run = tmp_path / "run"
    correr(CARRIL, "preparar", "--run", str(run), "--repo", str(repo), env=env)
    r = correr(CARRIL, "iniciar", "--run", str(run), "--sesion", "s", "--nombre", "api", "--tipo", "codex",
               "--repo", str(repo), env=env)  # fmt: skip
    assert r.returncode == 3
    assert "hooks" in r.stderr
    assert not [x for x in llamadas(tmp_path) if x[:2] == ["agent", "send-keys"]]


def test_iniciar_rechaza_nombre_vivo(tmp_path, repo):
    env = preparar_falsos(tmp_path, {"agentes": {"api": {"status": "working"}}})
    run = tmp_path / "run"
    correr(CARRIL, "preparar", "--run", str(run), "--repo", str(repo), env=env)
    r = correr(CARRIL, "iniciar", "--run", str(run), "--sesion", "s", "--nombre", "api", "--tipo", "claude",
               "--repo", str(repo), env=env)  # fmt: skip
    assert r.returncode == 1
    assert "ya hay un agente vivo" in r.stderr


def test_teclas_solo_las_permitidas(tmp_path):
    env = preparar_falsos(tmp_path, {"agentes": {"api": {"status": "blocked"}}})
    assert correr(CARRIL, "teclas", "--sesion", "s", "--nombre", "api", "rm -rf", env=env).returncode == 2
    assert correr(CARRIL, "teclas", "--sesion", "s", "--nombre", "api", "down", "enter", env=env).returncode == 0
    assert ["agent", "send-keys", "api", "down"] in llamadas(tmp_path)


def test_commit_del_coordinador(tmp_path, repo):
    env = preparar_falsos(tmp_path)
    run = tmp_path / "run"
    wt = tmp_path / "wt-api"
    git(repo, "worktree", "add", "-q", "-b", "flota/api", str(wt))
    run.mkdir()
    (run / "STATE.md").write_text("# c\n")
    (run / "carriles.json").write_text(json.dumps({"api": {"worktree": str(wt)}}))
    r = correr(CARRIL, "commit", "--run", str(run), "--nombre", "api", "-m", "api: nada", env=env)
    assert r.returncode == 0
    assert "no hay cambios" in r.stdout
    (wt / "a.txt").write_text("a2\n")
    (wt / "b.txt").write_text("b\n")
    r = correr(CARRIL, "commit", "--run", str(run), "--nombre", "api", "-m", "api: agrega b", env=env)
    assert r.returncode == 1, "no mete archivos nuevos sin que el coordinador los revise"
    assert "b.txt" in r.stderr
    r = correr(
        CARRIL, "commit", "--run", str(run), "--nombre", "api", "-m", "api: agrega b", "--incluir-nuevos", env=env
    )
    assert r.returncode == 0, r.stderr
    assert "b.txt" in r.stdout
    assert git(wt, "log", "-1", "--format=%s") == "api: agrega b"
    assert json.loads((run / "carriles.json").read_text())["api"]["head"] == r.stdout.strip().splitlines()[-1]


def test_abierto_exige_decision_humana(tmp_path, repo):
    env = preparar_falsos(tmp_path)
    env.pop("FLOTA_PERMITIR_ABIERTO", None)
    run = tmp_path / "run"
    correr(CARRIL, "preparar", "--run", str(run), "--repo", str(repo), env=env)
    args = ("iniciar", "--run", str(run), "--sesion", "s", "--nombre", "api", "--tipo", "claude", "--repo", str(repo),
            "--permisos", "abierto")  # fmt: skip
    r = correr(CARRIL, *args, env=env)
    assert r.returncode == 2
    assert "FLOTA_PERMITIR_ABIERTO" in r.stderr
    assert not llamadas(tmp_path), "no toca herdr"


def test_nunca_acepta_la_confirmacion_de_bypass(tmp_path, repo):
    estado = {
        "agentes": {},
        "arranque_pantallas": ["WARNING: Bypass Permissions mode\n 1. No, exit\n 2. Yes, I accept"],
    }
    env = {**preparar_falsos(tmp_path, estado), "FLOTA_PERMITIR_ABIERTO": "1"}
    run = tmp_path / "run"
    correr(CARRIL, "preparar", "--run", str(run), "--repo", str(repo), env=env)
    r = correr(CARRIL, "iniciar", "--run", str(run), "--sesion", "s", "--nombre", "api", "--tipo", "claude",
               "--repo", str(repo), "--permisos", "abierto", env=env)  # fmt: skip
    assert r.returncode == 3
    assert "lo confirma la persona" in r.stderr
    assert not [x for x in llamadas(tmp_path) if x[:2] == ["agent", "send-keys"]]


def test_preparar_registra_el_proyecto(tmp_path, repo):
    env = preparar_falsos(tmp_path)
    assert correr(CARRIL, "preparar", "--repo", str(repo), env=env).returncode == 0
    registro = json.loads((tmp_path / "corridas.json").read_text())
    assert registro == {"repo": {"repo": str(repo.resolve()), "run": str(repo.resolve().parent / "repo-flota")}}


def test_espacios_crea_uno_por_proyecto_sin_duplicar(tmp_path, repo):
    env = preparar_falsos(tmp_path)
    correr(CARRIL, "preparar", "--repo", str(repo), env=env)
    assert correr(CARRIL, "espacios", "--sesion", "s", env=env).returncode == 0
    assert correr(CARRIL, "espacios", "--sesion", "s", env=env).returncode == 0
    creados = [x for x in llamadas(tmp_path) if x[:2] == ["workspace", "create"]]
    assert len(creados) == 1
    assert creados[0][creados[0].index("--label") + 1] == "repo"


def test_coordinador_en_una_pestana_del_proyecto(tmp_path, repo):
    env = preparar_falsos(tmp_path)
    r = correr(CARRIL, "coordinador", "--sesion", "s", "--repo", str(repo), env=env)
    assert r.returncode == 0, r.stderr
    hechas = llamadas(tmp_path)
    pestana = next(x for x in hechas if x[:2] == ["tab", "create"])
    assert pestana[pestana.index("--label") + 1] == "coordinador"
    inicio = next(x for x in hechas if x[:2] == ["agent", "start"])
    assert inicio[2] == "coord-repo"
    assert "--plugin-dir" in inicio
    assert (repo.resolve().parent / "repo-flota" / "STATE.md").exists(), "prepara la corrida si no existe"
    r = correr(CARRIL, "coordinador", "--sesion", "s", "--repo", str(repo), env=env)
    assert "ya está corriendo" in r.stdout


def test_modelo_del_coordinador_por_proyecto(tmp_path, repo):
    env = preparar_falsos(tmp_path)
    correr(CARRIL, "preparar", "--repo", str(repo), "--modelo-coordinador", "claude-fable-5-2", env=env)
    correr(CARRIL, "preparar", "--repo", str(repo), env=env)  # volver a preparar no lo pierde
    assert json.loads((tmp_path / "corridas.json").read_text())["repo"]["modelo_coordinador"] == "claude-fable-5-2"
    assert correr(CARRIL, "coordinador", "--sesion", "s", "--repo", str(repo), env=env).returncode == 0
    inicio = next(x for x in llamadas(tmp_path) if x[:2] == ["agent", "start"])
    assert inicio[inicio.index("--model") + 1] == "claude-fable-5-2"
    assert inicio[inicio.index("--effort") + 1] == "high", "el coordinador razona en high por defecto"


def puerto_libre():
    import socket

    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def test_tablero_dentro_de_herdr(tmp_path):
    env = {**preparar_falsos(tmp_path), "FLOTA_PUERTO_TABLERO": str(puerto_libre())}
    r = correr(CARRIL, "tablero", "--sesion", "s", env=env)
    assert r.returncode == 0, r.stderr
    hechas = llamadas(tmp_path)
    pestana = next(x for x in hechas if x[:2] == ["tab", "create"])
    assert pestana[pestana.index("--label") + 1] == "tablero"
    corrida = next(x for x in hechas if x[:2] == ["pane", "run"])
    assert "tablero.py --sesion s --fijo --puerto" in corrida[3]


def test_tablero_no_duplica_si_el_puerto_ya_responde(tmp_path):
    import socket

    with socket.socket() as ocupado:
        ocupado.bind(("127.0.0.1", 0))
        ocupado.listen()
        env = {**preparar_falsos(tmp_path), "FLOTA_PUERTO_TABLERO": str(ocupado.getsockname()[1])}
        r = correr(CARRIL, "tablero", "--sesion", "s", env=env)
    assert r.returncode == 0
    assert "ya corre" in r.stdout
    assert not llamadas(tmp_path)


def test_el_worktree_hereda_la_configuracion_local(tmp_path, repo):
    import carril

    (repo / ".claude").mkdir()
    (repo / ".claude" / "settings.local.json").write_text('{"sandbox": {}}')
    worktree = tmp_path / "wt" / "api"
    worktree.mkdir(parents=True)
    carril.heredar_configuracion_local(str(repo), worktree)
    assert (worktree / ".claude" / "settings.local.json").read_text() == '{"sandbox": {}}'
    (worktree / ".claude" / "settings.local.json").write_text("propio")
    carril.heredar_configuracion_local(str(repo), worktree)
    assert (worktree / ".claude" / "settings.local.json").read_text() == "propio", "no pisa uno que ya exista"


@pytest.mark.parametrize(
    ("espacios", "cierra"),
    [
        ([{"workspace_id": "w5", "label": "viejo"}], True),
        ([{"workspace_id": "w5", "label": "otro"}], False),  # herdr reutilizó el número para otro carril
        ([], False),  # el espacio ya no existe
    ],
)
def test_cerrar_solo_cierra_el_espacio_si_sigue_siendo_del_carril(tmp_path, espacios, cierra):
    env = preparar_falsos(tmp_path, {"agentes": {}, "espacios": espacios})
    run = tmp_path / "run"
    run.mkdir()
    (run / "carriles.json").write_text(json.dumps({"viejo": {"estado": "activo", "workspace": "w5", "worktree": "/x"}}))
    r = correr(CARRIL, "cerrar", "--run", str(run), "--sesion", "s", "--nombre", "viejo", env=env)
    assert r.returncode == 0, r.stderr
    assert (["workspace", "close", "w5"] in llamadas(tmp_path)) is cierra
    assert json.loads((run / "carriles.json").read_text())["viejo"]["estado"] == "cerrado"


def carril_con_worktree(tmp_path, repo):
    (repo / ".gitignore").write_text("salida/\n")
    git(repo, "add", ".gitignore")
    git(repo, "commit", "-q", "-m", "ignorar salida")
    run = tmp_path / "run"
    wt = run / "wt" / "viejo"
    git(repo, "worktree", "add", "-q", "-b", "flota/viejo", str(wt))
    registro = {"viejo": {"estado": "enviado", "worktree": str(wt), "rama": "flota/viejo"}}
    (run / "carriles.json").write_text(json.dumps(registro))
    return run, wt


def test_cerrar_borra_el_worktree_y_guarda_lo_que_solo_estaba_ahi(tmp_path, repo):
    env = preparar_falsos(tmp_path)
    run, wt = carril_con_worktree(tmp_path, repo)
    (wt / "salida").mkdir()
    (wt / "salida" / "final.csv").write_text("solo aquí\n")
    (wt / "salida" / "comun.csv").write_text("igual\n")
    (repo / "salida").mkdir()
    (repo / "salida" / "comun.csv").write_text("igual\n")
    (wt / ".venv").mkdir()
    (wt / ".venv" / "lib.py").write_text("entorno\n")
    r = correr(CARRIL, "cerrar", "--run", str(run), "--sesion", "s", "--nombre", "viejo", env=env)
    assert r.returncode == 0, r.stderr
    assert wt.is_symlink() and wt.resolve() == repo.resolve(), "queda un enlace al repo, no la copia"
    guardado = run / "archivo" / "carriles" / "viejo"
    assert (guardado / "salida" / "final.csv").read_text() == "solo aquí\n"
    assert not (guardado / "salida" / "comun.csv").exists(), "lo que ya está en el checkout no se copia"
    assert not (guardado / ".venv").exists(), "los entornos y cachés no son trabajo"
    assert not git(repo, "branch", "--list", "flota/viejo"), "la rama ya fusionada se borra"
    assert "worktree borrado" in (run / "STATE.md").read_text()


def test_cerrar_no_borra_un_worktree_con_cambios_sin_commit(tmp_path, repo):
    env = preparar_falsos(tmp_path)
    run, wt = carril_con_worktree(tmp_path, repo)
    (wt / "a.txt").write_text("cambio sin commit\n")
    r = correr(CARRIL, "cerrar", "--run", str(run), "--sesion", "s", "--nombre", "viejo", env=env)
    assert r.returncode == 0, r.stderr
    assert (wt / "a.txt").read_text() == "cambio sin commit\n"
    assert "cambios sin commit" in (run / "STATE.md").read_text()
