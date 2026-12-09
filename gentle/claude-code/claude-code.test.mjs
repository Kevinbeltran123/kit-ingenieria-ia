// Pruebas de la extensión claude-code: `node --test gentle/`. Arman un ~/.claude y un repositorio de prueba con
// hooks de Python, así que no dependen de la configuración de quien las corre.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import extension, { aClaude, cargar, carpeta, cumpleRegla, interpretar, subcomandos } from "./index.ts";

const BASE = realpathSync(mkdtempSync(join(tmpdir(), "claude-code-")));
const HOME = join(BASE, "home");
const REPO = join(BASE, "repo");
const PLUGIN = join(BASE, "plugins", "guardas");
const APAGADO = join(BASE, "plugins", "apagado");
const escribir = (ruta, texto) => {
  mkdirSync(dirname(ruta), { recursive: true });
  writeFileSync(ruta, typeof texto === "string" ? texto : JSON.stringify(texto, null, 2));
};
const py = (cuerpo) => `import json, sys\nd = json.load(sys.stdin)\n${cuerpo}\n`;
const hook = (comando, extra = {}) => ({ hooks: [{ type: "command", command: comando, ...extra }] });

escribir(join(HOME, ".claude", "settings.json"), {
  permissions: { deny: ["Bash(git push --force *)", "Read(**/.env)"], ask: ["Bash(gcloud *)"] },
  enabledPlugins: { "guardas@kit": true, "apagado@kit": false },
  hooks: {
    PreToolUse: [
      { matcher: "Bash", ...hook(`python3 ${join(HOME, "usuario.py")}`) },
      { matcher: "Bash", ...hook(`python3 ${join(HOME, "falla.py")}`, { onFailure: "block" }) },
    ],
    Stop: [hook("/x/.config/iterm2/cc-status")],
  },
});
escribir(join(HOME, "usuario.py"), py('if "prueba.db" in d["tool_input"]["command"]:\n    print("BLOCKED: no borres la base", file=sys.stderr); sys.exit(2)'));
escribir(join(HOME, "falla.py"), py('if "falla" in d["tool_input"]["command"]:\n    raise SystemExit(1)'));
escribir(join(HOME, ".claude", "CLAUDE.md"), "@REGLAS.md\n\nTexto del usuario.\n");
escribir(join(HOME, ".claude", "REGLAS.md"), "Regla importada.\n");
escribir(join(HOME, ".claude", "plugins", "installed_plugins.json"), {
  plugins: { "guardas@kit": [{ scope: "user", installPath: PLUGIN }], "apagado@kit": [{ scope: "user", installPath: APAGADO }] },
});

const raiz = "${CLAUDE_PLUGIN_ROOT}/hooks";
escribir(join(PLUGIN, "hooks", "hooks.json"), {
  hooks: {
    PreToolUse: [{ matcher: "Write|Edit|MultiEdit", ...hook(`python3 "${raiz}/noqa.py"`) }],
    PostToolUse: [
      { matcher: "Write|Edit|MultiEdit", ...hook(`python3 "${raiz}/despues.py"`) },
      { matcher: "Bash", ...hook(`python3 "${raiz}/commit.py"`, { if: "Bash(git*commit*)", asyncRewake: true, rewakeMessage: "Revisión del commit:" }) },
    ],
    UserPromptSubmit: [hook(`python3 "${raiz}/prompt.py"`)],
    SessionStart: [{ matcher: "startup", ...hook(`python3 "${raiz}/inicio.py"`) }],
    Stop: [hook(`python3 "${raiz}/parar.py"`)],
  },
});
escribir(join(PLUGIN, "hooks", "noqa.py"), py(
  'e = d["tool_input"]\ntexto = e.get("content", "") + e.get("new_string", "") + "".join(x["new_string"] for x in e.get("edits", []))\n' +
  'if "# noqa" in texto:\n    print(json.dumps({"hookSpecificOutput": {"permissionDecision": "deny", "permissionDecisionReason": "sin noqa"}}))',
));
escribir(join(PLUGIN, "hooks", "despues.py"), py('print(json.dumps({"hookSpecificOutput": {"additionalContext": "ruff revisó " + d["tool_input"]["file_path"]}}))'));
escribir(join(PLUGIN, "hooks", "commit.py"), py('print("falta revisar " + d["tool_input"]["command"], file=sys.stderr); sys.exit(2)'));
escribir(join(PLUGIN, "hooks", "prompt.py"), py('if "prohibido" in d["prompt"]:\n    print("no se acepta", file=sys.stderr); sys.exit(2)\nprint("contexto del prompt")'));
escribir(join(PLUGIN, "hooks", "inicio.py"), py('print(json.dumps({"hookSpecificOutput": {"additionalContext": "inicio " + d["source"]}}))'));
escribir(join(PLUGIN, "hooks", "parar.py"), py('if not d.get("stop_hook_active"):\n    print("faltan pruebas", file=sys.stderr); sys.exit(2)'));
escribir(join(PLUGIN, "skills", "mi-skill", "SKILL.md"), "---\nname: mi-skill\ndescription: prueba\n---\n");
escribir(join(PLUGIN, "commands", "mi-comando.md"), "Haz $ARGUMENTS\n");
escribir(join(APAGADO, "hooks", "hooks.json"), { hooks: { PreToolUse: [hook("exit 2")] } });

execFileSync("git", ["init", "-q", REPO]);
escribir(join(REPO, ".mcp.json"), { mcpServers: { aprobado: { command: "a" }, pendiente: { command: "b" } } });
escribir(join(HOME, ".claude.json"), {
  mcpServers: { docs: { type: "http", url: "https://docs.example/mcp" }, engram: { command: "engram" } },
  projects: { [REPO]: { mcpServers: { "solo-aqui": { command: "c" } }, enabledMcpjsonServers: ["aprobado"] } },
});
escribir(join(HOME, ".claude", "projects", carpeta(REPO), "memory", "MEMORY.md"), "- [Regla](regla.md) — una regla del proyecto\n");

function sesion({ ui = false, confirmar = false } = {}) {
  const on = {};
  const mcp = [];
  const mensajes = [];
  const pi = { on: (e, f) => (on[e] = f), registerMcpServer: (n) => mcp.push(n), unregisterMcpServer: () => {}, sendMessage: (m, o) => mensajes.push({ ...m, ...o }) };
  extension(pi, { home: HOME });
  const ctx = { cwd: REPO, hasUI: ui, ui: { confirm: async () => confirmar, notify: () => {} }, model: { id: "m" }, getContextUsage: () => ({ tokens: 10 }) };
  return { on, mcp, mensajes, ctx, accion: (toolName, input) => on.tool_call({ toolName, input }, ctx) };
}

test("lee la configuración de Claude Code del proyecto", () => {
  const c = cargar(REPO, HOME);
  assert.equal(c.raiz, REPO);
  assert.equal(c.hooks.length, 8, "usuario + plugin activo; sin el plugin apagado ni el estado de iTerm2");
  assert.ok(c.hooks.every((h) => !h.command.includes("cc-status") && h.command !== "exit 2"));
  assert.deepEqual(c.skills, [join(PLUGIN, "skills")]);
  assert.deepEqual(c.prompts, [join(PLUGIN, "commands")]);
  assert.deepEqual(Object.keys(c.mcp).sort(), ["aprobado", "docs", "solo-aqui"]);
  assert.match(c.instrucciones[0].texto, /Regla importada\.\n\nTexto del usuario\./);
  assert.match(c.memoria.texto, /una regla del proyecto/);
});

test("traduce las herramientas de Pi a las de Claude Code", () => {
  assert.deepEqual(aClaude("bash", { command: "ls" }, REPO, HOME), { tool_name: "Bash", tool_input: { command: "ls" } });
  assert.deepEqual(aClaude("edit", { path: "a.py", edits: [{ oldText: "x", newText: "y" }] }, REPO, HOME), {
    tool_name: "Edit",
    tool_input: { file_path: join(REPO, "a.py"), old_string: "x", new_string: "y" },
  });
  const varios = aClaude("edit", { path: "~/a.py", edits: '[{"oldText":"x","newText":"y"},{"oldText":"z","newText":"w"}]' }, REPO, HOME);
  assert.equal(varios.tool_name, "MultiEdit");
  assert.equal(varios.tool_input.file_path, join(HOME, "a.py"));
  assert.equal(aClaude("find", { pattern: "*.py" }, REPO, HOME).tool_name, "Glob");
  assert.equal(aClaude("mcp__notion__buscar", { q: 1 }, REPO, HOME).tool_name, "mcp__notion__buscar");
  assert.equal(aClaude("subagent", {}, REPO, HOME), null);
});

test("las reglas de permisos se leen como en Claude Code", () => {
  const bash = (command) => ({ tool_name: "Bash", tool_input: { command } });
  const leer = (file_path) => ({ tool_name: "Read", tool_input: { file_path } });
  assert.deepEqual(subcomandos("A=1 git push -f && (ls | wc -l)"), ["git push -f", "ls", "wc -l"]);
  assert.ok(cumpleRegla("Bash(git push --force *)", bash("cd x && git push --force origin main"), REPO, HOME));
  assert.ok(cumpleRegla("Bash(git push --force *)", bash("git push --force"), REPO, HOME));
  assert.ok(!cumpleRegla("Bash(git push --force *)", bash("echo 'git push --force'"), REPO, HOME));
  assert.ok(cumpleRegla("Bash(npm run:*)", bash("npm run build"), REPO, HOME));
  assert.ok(cumpleRegla("Read(**/.env)", leer(join(REPO, "a", ".env")), REPO, HOME));
  assert.ok(!cumpleRegla("Read(**/.env)", leer(join(REPO, "a", ".env.ejemplo")), REPO, HOME));
  assert.ok(cumpleRegla("Read(~/.ssh/**)", leer(join(HOME, ".ssh", "id_ed25519")), REPO, HOME));
  assert.ok(cumpleRegla("Edit(/src/**)", { tool_name: "Write", tool_input: { file_path: join(REPO, "src", "a.py") } }, REPO, HOME));
});

test("la salida de un hook se lee como en Claude Code", () => {
  const leer = (codigo, salida, error = "") => interpretar({ codigo, salida, error });
  assert.equal(leer(2, "", "no\n").motivo, "no");
  assert.equal(leer(2, "", "").bloquea, true);
  assert.equal(leer(1, "", "roto").fallo, true);
  assert.equal(leer(0, "texto suelto\n").plano, "texto suelto");
  const negado = leer(0, '{"hookSpecificOutput":{"permissionDecision":"deny","permissionDecisionReason":"r"}}');
  assert.deepEqual([negado.bloquea, negado.motivo], [true, "r"]);
  assert.equal(leer(0, '{"decision":"block","reason":"sigue"}').motivo, "sigue");
  assert.equal(leer(0, '{"async": true}\n{"metrics": {"x": 1}}').plano, "", "async: Claude Code no usa su salida");
  assert.equal(leer(0, 'aviso\n{"systemMessage": "hola"}').aviso, "hola");
});

test("antes de cada herramienta: reglas deny y ask, hooks del usuario y de los plugins", async () => {
  const s = sesion();
  assert.equal(await s.accion("bash", { command: "ls" }), undefined);
  assert.match((await s.accion("bash", { command: "git push --force origin" })).reason, /permissions\.deny/);
  assert.match((await s.accion("read", { path: ".env" })).reason, /permissions\.deny/);
  assert.match((await s.accion("bash", { command: "rm prueba.db" })).reason, /no borres la base/);
  assert.match((await s.accion("write", { path: "a.py", content: "x = 1  # noqa\n" })).reason, /sin noqa/);
  assert.match((await s.accion("bash", { command: "echo falla" })).reason, /falló/, "onFailure: block falla cerrado");
  assert.match((await s.accion("bash", { command: "gcloud storage ls" })).reason, /Sin confirmar/);
  assert.equal(await sesion({ ui: true, confirmar: true }).accion("bash", { command: "gcloud storage ls" }), undefined);
});

test("al iniciar, al escribir y después de cada herramienta, el contexto de los hooks llega al modelo", async () => {
  const { on, mcp, ctx } = sesion();
  await on.session_start({ reason: "startup" }, ctx);
  assert.deepEqual(mcp.sort(), ["aprobado", "docs", "solo-aqui"]);
  assert.deepEqual(await on.resources_discover({ cwd: REPO }), { skillPaths: [join(PLUGIN, "skills")], promptPaths: [join(PLUGIN, "commands")] });

  assert.deepEqual(await on.input({ text: "esto está prohibido", source: "interactive" }, ctx), { action: "handled" });
  assert.equal(await on.input({ text: "hola", source: "interactive" }, ctx), undefined);
  const opciones = { sections: {}, contextFiles: [] };
  const r = await on.before_agent_start({ messageType: "user", systemPromptOptions: opciones }, ctx);
  assert.equal(r.message.content, "inicio startup\n\ncontexto del prompt");
  assert.match(opciones.sections.claude_code_instrucciones, /Regla importada/);
  assert.match(opciones.sections.claude_code_memoria, /una regla del proyecto/);

  const despues = await on.tool_result({ toolName: "write", input: { path: "a.py", content: "x" }, content: [{ type: "text", text: "ok" }] }, ctx);
  assert.equal(despues.content.length, 2);
  assert.match(despues.content[1].text, /ruff revisó .*a\.py/);
  assert.equal(await on.tool_result({ toolName: "bash", input: { command: "ls" }, content: [] }, ctx), undefined);
});

test("un hook con if corre solo cuando la regla coincide; con asyncRewake no frena y despierta al modelo", async () => {
  const { on, mensajes, ctx } = sesion();
  const resultado = (command) => on.tool_result({ toolName: "bash", input: { command }, content: [{ type: "text", text: "ok" }] }, ctx);
  assert.equal(await resultado("git status"), undefined);
  assert.equal(await resultado("git commit -m prueba"), undefined, "no espera al hook asíncrono");
  for (let i = 0; i < 100 && !mensajes.length; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(mensajes.length, 1, "git status no lo dispara; git commit sí");
  assert.match(mensajes[0].content, /^Revisión del commit:\n\nfalta revisar git commit -m prueba$/);
  assert.equal(mensajes[0].triggerTurn, true);
});

test("un hook Stop que bloquea hace seguir al agente una vez, y con stop_hook_active ya no", async () => {
  const { on, ctx } = sesion();
  const primera = await on.agent_before_settle({ outcome: "completed", entries: [] }, ctx);
  assert.equal(primera.continue, true);
  assert.match(primera.entries[0].content, /faltan pruebas/);
  assert.equal(await on.agent_before_settle({ outcome: "completed", entries: [] }, ctx), undefined);
  assert.equal(await on.agent_before_settle({ outcome: "aborted", entries: [] }, ctx), undefined, "con Esc no corre");
});

test("un hook Stop recibe las herramientas del turno y su additionalContext hace seguir al agente", async () => {
  const guion = join(BASE, "recordar.py");
  escribir(
    guion,
    py(
      'usos = [b for l in open(d["transcript_path"]) for b in (json.loads(l).get("message", {}).get("content") or []) if isinstance(b, dict)]\n' +
        'if not d.get("stop_hook_active") and any(b["name"] in ("Edit", "Agent") for b in usos) and not any("/wiki/" in json.dumps(b["input"]) for b in usos):\n' +
        '    print(json.dumps({"hookSpecificOutput": {"hookEventName": "Stop", "additionalContext": "falta la boveda"}}))',
    ),
  );
  const otro = join(BASE, "repo-recordar");
  execFileSync("git", ["init", "-q", otro]);
  escribir(join(otro, ".claude", "settings.local.json"), { hooks: { Stop: [hook(`python3 ${guion}`)] } });
  const on = {};
  extension({ on: (e, f) => (on[e] = f) }, { home: join(BASE, "home-vacio") }); // sin los hooks Stop de las otras pruebas
  const ctx = { cwd: otro, hasUI: false, model: { id: "m" } };
  const parar = () => on.agent_before_settle({ outcome: "completed", entries: [] }, ctx);
  await on.input?.({ text: "hola" }, ctx);
  assert.equal(await parar(), undefined, "sin trabajo en el turno no recuerda");
  await on.tool_result({ toolName: "subagent_run", input: { agent: "gentle-ai-worker" }, content: [] }, ctx);
  const primera = await parar();
  assert.equal(primera.continue, true);
  assert.match(primera.entries[0].content, /falta la boveda/);
  assert.equal(await parar(), undefined, "con stop_hook_active ya no insiste");
  await on.tool_result({ toolName: "edit", input: { path: "wiki/pagina.md", oldText: "a", newText: "b" }, content: [] }, ctx);
  assert.equal(await parar(), undefined, "si el turno tocó wiki/, no recuerda");
});
