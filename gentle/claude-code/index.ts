/**
 * claude-code: Gentle Shell (Pi) con la configuración de Claude Code de cada proyecto.
 *
 * Gentle ejecuta las herramientas con Pi, así que nada de lo que Claude Code configura corre ahí por sí solo. Esta
 * extensión lee lo mismo que Claude Code (ajustes de usuario, de proyecto y locales, plugins activos y ~/.claude.json)
 * y lo aplica en cada sesión:
 * - hooks PreToolUse, PostToolUse, UserPromptSubmit, Stop y SessionStart: los mismos scripts con el mismo JSON;
 * - reglas permissions.deny (bloquean) y permissions.ask (preguntan);
 * - ~/.claude/CLAUDE.md con sus @importaciones, .claude/CLAUDE.md, CLAUDE.local.md y la memoria (MEMORY.md);
 * - skills y comandos de ~/.claude, del proyecto y de los plugins activos;
 * - servidores MCP de usuario, locales y los de .mcp.json que Claude Code tiene aprobados.
 * Los hooks Stop reciben en transcript_path las herramientas del turno, en el formato de Claude Code.
 * No traduce Notification, SubagentStop ni SessionEnd, ni los hooks que pintan el estado de Claude Code en iTerm2 y
 * herdr: Gentle tiene los suyos. Pi ya carga los CLAUDE.md y AGENTS.md de la carpeta y sus padres.
 */
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

// si: el filtro `if` (una regla como `Bash(git*commit*)`); asincrono: asyncRewake, corre aparte y, si sale con 2,
// le da al modelo su salida con el rewakeMessage.
type Hook = {
  evento: string;
  matcher: string;
  command: string;
  timeout?: number;
  fallaCerrado: boolean;
  plugin?: string;
  si?: string;
  asincrono: boolean;
  mensaje?: string;
};
type Texto = { ruta: string; texto: string };
export type Config = {
  cwd: string;
  raiz: string;
  hooks: Hook[];
  deny: string[];
  ask: string[];
  skills: string[];
  prompts: string[];
  mcp: Record<string, any>;
  instrucciones: Texto[];
  memoria: Texto | null;
};
export type Resultado = { codigo: number | null; salida: string; error: string };
export type Accion = { tool_name: string; tool_input: any; alias?: string };
// contexto: additionalContext del JSON; plano: la salida sin JSON, que Claude Code da al modelo solo en
// UserPromptSubmit y SessionStart.
type Lectura = { bloquea: boolean; preguntar: boolean; fallo: boolean; motivo: string; contexto: string; plano: string; aviso: string };

const IGNORADOS = [/\/\.config\/iterm2\/cc-status/, /herdr-agent-state/]; // estado de Claude Code en iTerm2 y herdr
const MCP_PROPIOS = new Set(["engram"]); // Gentle trae su propio Engram
const MAX_CONTINUAR = 5; // vueltas seguidas que los hooks Stop pueden pedir
const ORIGEN: Record<string, string> = { startup: "startup", reload: "startup", new: "clear", resume: "resume", fork: "resume" };

const leer = (p: string) => {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return "";
  }
};
const json = (p: string): any => {
  try {
    const d = JSON.parse(readFileSync(p, "utf8"));
    return d && typeof d === "object" ? d : {};
  } catch {
    return {};
  }
};
const unicos = (xs: string[]) => [...new Set(xs)];
/** La carpeta de ~/.claude/projects que Claude Code usa para una ruta. */
export const carpeta = (ruta: string) => ruta.replace(/[^A-Za-z0-9]/g, "-");

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : "";
}

/** Sustituye las líneas `@ruta` por el archivo, como hace Claude Code con los CLAUDE.md. */
export function importar(texto: string, dir: string, home: string, profundidad = 0): string {
  if (profundidad > 4) return texto;
  return texto.replace(/^@(\S+)[ \t]*$/gm, (linea, ruta: string) => {
    const p = ruta.startsWith("~/") ? join(home, ruta.slice(2)) : resolve(dir, ruta);
    const contenido = leer(p);
    return contenido ? importar(contenido, dirname(p), home, profundidad + 1).trimEnd() : linea;
  });
}

export function cargar(cwd: string, home = homedir()): Config {
  const claude = join(home, ".claude");
  const raiz = git(cwd, "rev-parse", "--show-toplevel") || resolve(cwd);
  const capas = unicos([
    join(claude, "settings.json"),
    join(raiz, ".claude", "settings.json"),
    join(raiz, ".claude", "settings.local.json"),
  ]).map(json);
  const global = json(join(home, ".claude.json"));
  const local = global.projects?.[raiz] ?? {};

  const activos: Record<string, unknown> = Object.assign({}, ...capas.map((c) => c.enabledPlugins ?? {}));
  const instalados = json(join(claude, "plugins", "installed_plugins.json")).plugins ?? {};
  const plugins = Object.keys(activos)
    .filter((n) => activos[n] === true)
    .map((n) => {
      const v: any[] = Array.isArray(instalados[n]) ? instalados[n] : [];
      return (v.find((x) => x.projectPath === raiz) ?? v.find((x) => x.scope === "user") ?? v[0])?.installPath;
    })
    .filter((p): p is string => typeof p === "string" && existsSync(p));

  const hooks: Hook[] = [];
  const sumar = (h: any, plugin?: string) => {
    for (const [evento, grupos] of Object.entries(h ?? {})) {
      for (const g of Array.isArray(grupos) ? grupos : []) {
        for (const x of g?.hooks ?? []) {
          if (x?.type !== "command" || !x.command || IGNORADOS.some((r) => r.test(x.command))) continue;
          hooks.push({
            evento,
            matcher: g.matcher ?? "",
            command: x.command,
            timeout: x.timeout,
            fallaCerrado: x.onFailure === "block",
            plugin,
            si: typeof x.if === "string" ? x.if : undefined,
            asincrono: x.asyncRewake === true,
            mensaje: x.rewakeMessage,
          });
        }
      }
    }
  };
  if (!capas.some((c) => c.disableAllHooks === true)) {
    for (const c of capas) sumar(c.hooks);
    for (const p of plugins) sumar(json(join(p, "hooks", "hooks.json")).hooks, p);
  }

  const lista = (clave: string) => [...capas.flatMap((c) => c[clave] ?? []), ...(local[clave] ?? [])];
  const aprobados = new Set(lista("enabledMcpjsonServers"));
  const vetados = new Set(lista("disabledMcpjsonServers"));
  const todos = capas.some((c) => c.enableAllProjectMcpServers === true) || local.enableAllProjectMcpServers === true;
  const delRepo = Object.entries(json(join(raiz, ".mcp.json")).mcpServers ?? {}).filter(
    ([n]) => !vetados.has(n) && (todos || aprobados.has(n)),
  );
  const mcp = Object.fromEntries(
    Object.entries({ ...(global.mcpServers ?? {}), ...Object.fromEntries(delRepo), ...(local.mcpServers ?? {}) }).filter(
      ([n]) => !MCP_PROPIOS.has(n),
    ),
  );

  const existentes = (xs: string[]) => unicos(xs).filter((p) => existsSync(p));
  const skills = existentes([join(claude, "skills"), join(raiz, ".claude", "skills"), ...plugins.map((p) => join(p, "skills"))]);
  const prompts = existentes([join(claude, "commands"), join(raiz, ".claude", "commands"), ...plugins.map((p) => join(p, "commands"))]);

  const instrucciones = unicos([join(claude, "CLAUDE.md"), join(raiz, ".claude", "CLAUDE.md"), join(raiz, "CLAUDE.local.md")])
    .map((ruta) => ({ ruta, texto: importar(leer(ruta), dirname(ruta), home).trim() }))
    .filter((x) => x.texto);
  const principal = dirname(git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir") || join(raiz, ".git"));
  const dir = unicos([raiz, principal])
    .map((r) => join(claude, "projects", carpeta(r), "memory"))
    .find((d) => existsSync(join(d, "MEMORY.md")));
  const memoria = dir ? { ruta: dir, texto: leer(join(dir, "MEMORY.md")).split("\n").slice(0, 200).join("\n").trim() } : null;

  const deny = capas.flatMap((c) => c.permissions?.deny ?? []);
  const ask = capas.flatMap((c) => c.permissions?.ask ?? []);
  return { cwd, raiz, hooks, deny, ask, skills, prompts, mcp, instrucciones, memoria };
}

/** La acción de Pi en el formato de Claude Code; null si Claude Code no tiene esa herramienta. */
export function aClaude(herramienta: string, e: any, cwd: string, home = homedir()): Accion | null {
  const ruta = (p: unknown) => {
    const t = String(p ?? "").replace(/^@/, "").replace(/^~(?=\/|$)/, home);
    return t && !isAbsolute(t) ? resolve(cwd, t) : t;
  };
  switch (herramienta) {
    case "bash":
      return { tool_name: "Bash", tool_input: { command: String(e?.command ?? "") } };
    case "read":
      return { tool_name: "Read", tool_input: { file_path: ruta(e?.path), offset: e?.offset, limit: e?.limit } };
    case "write":
      return { tool_name: "Write", tool_input: { file_path: ruta(e?.path), content: String(e?.content ?? "") } };
    case "grep":
      return { tool_name: "Grep", tool_input: { pattern: e?.pattern, path: ruta(e?.path ?? "."), glob: e?.glob } };
    case "find":
      return { tool_name: "Glob", tool_input: { pattern: e?.pattern, path: ruta(e?.path ?? ".") } };
    case "ls":
      return { tool_name: "LS", tool_input: { path: ruta(e?.path ?? ".") } };
    case "edit": {
      let c = e?.edits;
      if (typeof c === "string") {
        try {
          c = JSON.parse(c);
        } catch {
          c = [];
        }
      }
      if (!Array.isArray(c)) c = e?.oldText === undefined ? [] : [e];
      const edits = c.map((x: any) => ({ old_string: String(x?.oldText ?? ""), new_string: String(x?.newText ?? "") }));
      const file_path = ruta(e?.path);
      if (edits.length === 1) return { tool_name: "Edit", tool_input: { file_path, ...edits[0] } };
      return { tool_name: "MultiEdit", tool_input: { file_path, edits }, alias: "Edit" };
    }
  }
  return herramienta.startsWith("mcp__") ? { tool_name: herramienta, tool_input: e ?? {} } : null;
}

/** El matcher de un hook contra los nombres posibles (herramienta u origen); vacío o * vale para todo. */
export function coincide(matcher: string, nombres: (string | undefined)[]): boolean {
  if (!matcher || matcher === "*") return true;
  const validos = nombres.filter((n): n is string => !!n);
  try {
    const r = new RegExp(`^(?:${matcher})$`);
    return validos.some((n) => r.test(n));
  } catch {
    return validos.includes(matcher);
  }
}

function aRegex(patron: string, rutas: boolean): string {
  let r = "";
  for (let i = 0; i < patron.length; i++) {
    const c = patron[i];
    if (c === "*" && rutas && patron[i + 1] === "*") {
      i++;
      if (patron[i + 1] === "/") {
        i++;
        r += "(?:.*/)?";
      } else r += ".*";
    } else if (c === "*") r += rutas ? "[^/]*" : ".*";
    else if (c === "?" && rutas) r += "[^/]";
    else r += c.replace(/[.+^${}()|[\]\\?]/g, "\\$&");
  }
  return r;
}

/** Los comandos sueltos de una línea de shell, sin asignaciones de variables delante. */
export function subcomandos(cmd: string): string[] {
  return cmd
    .split(/&&|\|\||[;|&\n]/)
    .map((s) => s.trim().replace(/^[({]\s*/, "").replace(/\s*[)}]+$/, "").replace(/^(?:\w+=\S*\s+)+/, ""))
    .filter(Boolean);
}

/** Si una regla de permisos de Claude Code (`Bash(git push --force *)`, `Read(**\/.env)`...) toca la acción. */
export function cumpleRegla(regla: string, a: Accion, raiz: string, home = homedir()): boolean {
  const m = /^([\w-]+)(?:\(([\s\S]*)\))?$/.exec(regla.trim());
  if (!m) return false;
  const [, tipo, spec] = m;
  if (tipo === "Bash") {
    if (a.tool_name !== "Bash") return false;
    if (!spec) return true;
    const base = spec.endsWith(":*") || spec.endsWith(" *") ? spec.slice(0, -2) : null;
    const r = new RegExp(base === null ? `^${aRegex(spec, false)}$` : `^${aRegex(base, false)}(?:\\s[\\s\\S]*)?$`);
    return subcomandos(String(a.tool_input.command ?? "")).some((s) => r.test(s));
  }
  const familia: Record<string, string[]> = {
    Read: ["Read", "Grep", "Glob", "LS"],
    Edit: ["Edit", "MultiEdit", "Write"],
    Write: ["Write", "Edit", "MultiEdit"],
  };
  if (familia[tipo]) {
    if (!familia[tipo].includes(a.tool_name)) return false;
    if (!spec) return true;
    let p = spec;
    if (p.startsWith("//")) p = p.slice(1);
    else if (p.startsWith("~/")) p = home + p.slice(1);
    else if (p.startsWith("/")) p = raiz + p;
    else if (!p.startsWith("**")) p = `${raiz}/${p}`;
    return new RegExp(`^${aRegex(p, true)}$`).test(String(a.tool_input.file_path ?? a.tool_input.path ?? ""));
  }
  return !spec && a.tool_name === tipo; // p. ej. una herramienta MCP entera
}

export function correr(h: Hook, datos: object, cwd: string, raiz: string): Promise<Resultado> {
  return new Promise((listo) => {
    const env = { ...process.env, CLAUDE_PROJECT_DIR: raiz, ...(h.plugin ? { CLAUDE_PLUGIN_ROOT: h.plugin } : {}) };
    const p = spawn("/bin/sh", ["-c", h.command], { cwd, env });
    let salida = "";
    let error = "";
    const segundos = h.timeout ?? (h.asincrono ? 600 : 60);
    const reloj = setTimeout(() => {
      error += `\nsin respuesta en ${segundos} s`;
      p.kill("SIGKILL");
    }, segundos * 1000);
    p.stdout.on("data", (d) => (salida += d));
    p.stderr.on("data", (d) => (error += d));
    p.on("error", (e) => {
      clearTimeout(reloj);
      listo({ codigo: null, salida, error: String(e) });
    });
    p.on("close", (codigo) => {
      clearTimeout(reloj);
      listo({ codigo, salida, error });
    });
    p.stdin.on("error", () => {}); // un hook que no lee la entrada no es un fallo
    p.stdin.end(JSON.stringify(datos));
  });
}

/** Lo que dice un hook, con las reglas de Claude Code: salida 2 bloquea con stderr; 0 puede traer JSON. */
export function interpretar(r: Resultado): Lectura {
  const l: Lectura = { bloquea: false, preguntar: false, fallo: false, motivo: "", contexto: "", plano: "", aviso: "" };
  if (r.codigo === 2) return { ...l, bloquea: true, motivo: r.error.trim() };
  if (r.codigo !== 0) return { ...l, fallo: true, motivo: r.error.trim() || `salida ${r.codigo}` };
  const texto = r.salida.trim();
  const objeto = (s: string) => {
    try {
      const v = JSON.parse(s);
      return v && typeof v === "object" && !Array.isArray(v) ? v : null;
    } catch {
      return null;
    }
  };
  // Como Claude Code: toda la salida es el JSON, o lo es la primera línea que empieza con {.
  const d: any = objeto(texto) ?? texto.split("\n").map((s) => s.trim()).filter((s) => s.startsWith("{")).map(objeto).find(Boolean) ?? null;
  if (d?.async === true) return l; // Claude Code lo suelta en segundo plano y no usa su salida
  if (!d) return { ...l, plano: texto };
  const o = d.hookSpecificOutput ?? {};
  return {
    ...l,
    bloquea: o.permissionDecision === "deny" || d.decision === "block" || d.continue === false,
    preguntar: o.permissionDecision === "ask",
    motivo: String(o.permissionDecisionReason ?? d.reason ?? d.stopReason ?? ""),
    contexto: String(o.additionalContext ?? ""),
    aviso: String(d.systemMessage ?? ""),
  };
}

const nombre = (h: Hook) => h.command.split("/").pop()?.replace(/["']/g, "") ?? h.command;

export default function (pi: any, opciones: { home?: string } = {}) {
  const home = opciones.home ?? homedir();
  let cfg: Config | null = null;
  let sesion = randomUUID();
  let promptId = "";
  let continuaciones = 0;
  let pendiente: string[] = [];
  let registrados: string[] = [];
  let turno: { name: string; input: any }[] = []; // herramientas que corrieron desde el último mensaje de la persona
  let inicio: Promise<void> = Promise.resolve(); // SessionStart corre aparte para no frenar el arranque

  const config = (cwd: string) => (cfg && cfg.cwd === cwd ? cfg : (cfg = cargar(cwd, home)));
  const avisar = (ctx: any, texto: string) => ctx.hasUI && ctx.ui?.notify?.(texto, "info");

  // Claude Code le da a cada hook la transcripción de la sesión; Pi guarda la suya con otro formato. Para Stop se
  // escribe una con las herramientas del turno, que es lo que leen los hooks que deciden por lo que se hizo.
  // Lleva los argumentos de las herramientas (comandos, texto escrito): va a una carpeta propia, solo del usuario.
  let privada = "";
  function transcripcion(): string {
    const lineas = [
      { type: "user", message: { role: "user", content: "" } },
      { type: "assistant", message: { role: "assistant", content: turno.map((t) => ({ type: "tool_use", ...t })) } },
    ];
    try {
      privada ||= mkdtempSync(join(tmpdir(), "claude-code-gentle-")); // mkdtemp la crea con permisos 0700
      const ruta = join(privada, `${sesion}.jsonl`);
      writeFileSync(ruta, lineas.map((l) => JSON.stringify(l)).join("\n") + "\n", { mode: 0o600 });
      return ruta;
    } catch {
      return "";
    }
  }

  async function lanzar(evento: string, ctx: any, extra: object, nombres: (string | undefined)[] | null, a: Accion | null = null) {
    const c = config(ctx.cwd);
    const tokens = ctx.getContextUsage?.()?.tokens;
    const datos = {
      session_id: sesion,
      transcript_path: evento === "Stop" ? transcripcion() : "",
      cwd: ctx.cwd,
      permission_mode: "default",
      hook_event_name: evento,
      prompt_id: promptId,
      model: ctx.model?.id ?? "",
      ...(typeof tokens === "number" ? { context_tokens: tokens } : {}),
      ...extra,
    };
    const hooks = c.hooks.filter(
      (h) =>
        h.evento === evento &&
        (nombres === null || coincide(h.matcher, nombres)) &&
        (!h.si || !a || cumpleRegla(h.si, a, c.raiz, home)),
    );
    for (const h of hooks.filter((x) => x.asincrono)) {
      correr(h, datos, ctx.cwd, c.raiz).then((r) => {
        const texto = (r.error || r.salida).trim();
        if (r.codigo !== 2 || !texto) return;
        const content = `${h.mensaje ?? "Un hook de Claude Code revisó en segundo plano:"}\n\n${texto}`;
        pi.sendMessage?.({ customType: "claude-code", content, display: true }, { triggerTurn: true, deliverAs: "followUp" });
      });
    }
    const sincronos = hooks.filter((x) => !x.asincrono);
    const resultados = await Promise.all(sincronos.map((h) => correr(h, datos, ctx.cwd, c.raiz)));
    return sincronos.map((h, i) => [h, interpretar(resultados[i])] as const);
  }

  pi.on("session_start", async (event: any, ctx: any) => {
    cfg = cargar(ctx.cwd, home);
    if (event?.reason !== "reload") sesion = randomUUID();
    for (const n of registrados) pi.unregisterMcpServer?.(n);
    registrados = [];
    // Los que ya define Pi (Gentle usa ~/.gentle-shell/agent; Pi a secas, ~/.pi/agent) no se registran otra vez.
    const propios = [process.env.PI_CODING_AGENT_DIR, join(home, ".gentle-shell", "agent"), join(home, ".pi", "agent")];
    const definidos = new Set(
      [...propios.filter((d): d is string => !!d), join(cfg.raiz, ".pi")].flatMap((d) => Object.keys(json(join(d, "mcp.json")).mcpServers ?? {})),
    );
    for (const [n, servidor] of Object.entries(cfg.mcp)) {
      if (definidos.has(n) || !pi.registerMcpServer) continue;
      try {
        pi.registerMcpServer(n, servidor);
        registrados.push(n);
      } catch {
        // un nombre que Pi no acepta no debe tumbar la sesión
      }
    }
    const origen = ORIGEN[event?.reason] ?? "startup";
    inicio = lanzar("SessionStart", ctx, { source: origen }, [origen]).then((lecturas) => {
      for (const [, l] of lecturas) {
        if (l.aviso) avisar(ctx, l.aviso);
        if (l.contexto || l.plano) pendiente.push(l.contexto || l.plano);
      }
    });
  });

  pi.on("resources_discover", async (event: any) => {
    const c = config(event.cwd);
    return { skillPaths: c.skills, promptPaths: c.prompts };
  });

  pi.on("input", async (event: any, ctx: any) => {
    if (event.source === "extension") return;
    await inicio;
    continuaciones = 0;
    promptId = randomUUID();
    turno = [];
    for (const [h, l] of await lanzar("UserPromptSubmit", ctx, { prompt: event.text ?? "" }, null)) {
      if (l.aviso) avisar(ctx, l.aviso);
      if (l.bloquea) {
        avisar(ctx, l.motivo || `Prompt bloqueado por ${nombre(h)}`);
        return { action: "handled" };
      }
      if (l.contexto || l.plano) pendiente.push(l.contexto || l.plano);
    }
  });

  pi.on("before_agent_start", async (event: any, ctx: any) => {
    const c = config(ctx.cwd);
    const opciones = event.systemPromptOptions;
    if (opciones?.sections) {
      const cargados = new Set((opciones.contextFiles ?? []).map((f: any) => f.path));
      const propias = c.instrucciones.filter((x) => !cargados.has(x.ruta));
      if (propias.length) opciones.sections.claude_code_instrucciones = propias.map((x) => `# ${x.ruta}\n\n${x.texto}`).join("\n\n");
      if (c.memoria) {
        opciones.sections.claude_code_memoria =
          `Memoria de Claude Code de este proyecto, en ${c.memoria.ruta}. Cada línea es una regla vigente; ` +
          `abre la nota enlazada cuando la tarea toque ese tema.\n\n${c.memoria.texto}`;
      }
    }
    if (event.messageType !== "user" || !pendiente.length) return;
    const content = pendiente.join("\n\n");
    pendiente = [];
    return { message: { customType: "claude-code", content, display: false } };
  });

  pi.on("tool_call", async (event: any, ctx: any) => {
    const c = config(ctx.cwd);
    const a = aClaude(event.toolName, event.input, ctx.cwd, home);
    if (!a) return;
    const negada = c.deny.find((r) => cumpleRegla(r, a, c.raiz, home));
    if (negada) return { block: true, reason: `Claude Code lo prohíbe (permissions.deny: ${negada}).` };
    const herramienta = { tool_name: a.tool_name, tool_input: a.tool_input };
    const lecturas = await lanzar("PreToolUse", ctx, herramienta, [a.tool_name, a.alias], a);
    for (const [h, l] of lecturas) {
      if (l.bloquea) return { block: true, reason: l.motivo || `bloqueado por ${nombre(h)}` };
      if (l.fallo && h.fallaCerrado) return { block: true, reason: `${nombre(h)} falló (${l.motivo}); se bloquea por precaución` };
    }
    const preguntas = [
      ...lecturas.filter(([, l]) => l.preguntar).map(([h, l]) => l.motivo || `${nombre(h)} pide confirmar`),
      ...c.ask.filter((r) => cumpleRegla(r, a, c.raiz, home)).map((r) => `Claude Code pide confirmar (permissions.ask: ${r}).`),
    ];
    if (!preguntas.length) return;
    const ok = ctx.hasUI ? await ctx.ui.confirm("Confirmar acción", preguntas.join("\n")) : false;
    if (!ok) return { block: true, reason: `${preguntas.join(" ")} Sin confirmar.` };
  });

  pi.on("tool_result", async (event: any, ctx: any) => {
    const a = aClaude(event.toolName, event.input, ctx.cwd, home);
    if (a) turno.push({ name: a.tool_name, input: a.tool_input });
    else if (event.toolName === "subagent_run") turno.push({ name: "Agent", input: event.input ?? {} });
    if (event.isError || !a) return;
    const contenido: any[] = Array.isArray(event.content) ? event.content : [];
    const salida = contenido.filter((x) => x?.type === "text").map((x) => x.text).join("\n");
    const extra = { tool_name: a.tool_name, tool_input: a.tool_input, tool_response: { output: salida, stdout: salida, success: true } };
    const lecturas = await lanzar("PostToolUse", ctx, extra, [a.tool_name, a.alias], a);
    const notas: string[] = [];
    for (const [, l] of lecturas) {
      if (l.aviso) avisar(ctx, l.aviso);
      if (l.bloquea && l.motivo) notas.push(l.motivo);
      if (l.contexto) notas.push(l.contexto);
    }
    if (!notas.length) return;
    const nota = { type: "text", text: `\n\n[hooks de Claude Code]\n${unicos(notas).join("\n\n")}` };
    return { content: [...contenido, nota], structuredContent: event.structuredContent };
  });

  pi.on("agent_before_settle", async (event: any, ctx: any) => {
    if (event.outcome && event.outcome !== "completed") return;
    const motivos: string[] = [];
    for (const [, l] of await lanzar("Stop", ctx, { stop_hook_active: continuaciones > 0 }, null)) {
      if (l.aviso) avisar(ctx, l.aviso);
      if (l.bloquea && l.motivo) motivos.push(l.motivo);
      else if (l.contexto) motivos.push(l.contexto); // additionalContext: Claude Code se lo da al modelo y sigue
    }
    if (!motivos.length || continuaciones >= MAX_CONTINUAR) {
      continuaciones = 0;
      return;
    }
    continuaciones++;
    const content = `Un hook Stop de Claude Code pide seguir antes de terminar:\n\n${motivos.join("\n\n")}`;
    return { entries: [...(event.entries ?? []), { type: "custom_message", customType: "claude-code", content, display: true }], continue: true };
  });
}
