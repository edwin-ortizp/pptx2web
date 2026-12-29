#!/usr/bin/env node
// team-beat — hook del arnés de Claude Code (CHG-053): anota la sesión con su PID y latidos.
// También clasifica qué rol trabaja en qué parte de un CHG (sección, consulta, subagente) sin guardar contenido.
// Nunca bloquea ni falla: sale siempre con 0. No guarda prompts ni datos de herramientas.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const BEAT_MS = Math.max(50, +process.env.TEAM_BEAT_MS || 15000);
const SHELLS = /^(sh|bash|zsh|dash|fish|ksh|cmd(\.exe)?|pwsh(\.exe)?|powershell(\.exe)?)$/i;

// Proceso de Claude Code: el primer ancestro que no es un shell (Claude Code puede ser un proceso node).
function harnessPid() {
  let pid = process.ppid;
  for (let n = 0; n < 6 && pid > 1; n++) {
    let ppid, name;
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      name = stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')'));
      ppid = +stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1];
    } catch {
      if (process.platform === 'win32') return null; // No comprobable en Windows: se decide solo por eventos.
      try {
        const [p, ...c] = execFileSync('ps', ['-o', 'ppid=,comm=', '-p', String(pid)], { encoding: 'utf8', timeout: 500 }).trim().split(/\s+/);
        ppid = +p; name = path.basename(c.join(' '));
      } catch { return null; }
    }
    if (!SHELLS.test(name)) return pid;
    pid = ppid;
  }
  return null;
}
function root(start) {
  let c = start;
  for (;;) {
    if (fs.existsSync(path.join(c, 'docs', 'backlog'))) return c;
    const p = path.dirname(c);
    if (p === c) return null;
    c = p;
  }
}
// El cambio en curso: el CHG En desarrollo (misma lectura que la guardia).
function changeInProgress(dir) {
  const base = path.join(dir, 'docs', 'backlog', 'in-progress');
  try {
    for (const name of fs.readdirSync(base)) {
      const file = path.join(base, name, 'CHANGE.md');
      if (fs.existsSync(file) && /^\*\*Estado:\*\*\s*En desarrollo\s*$/m.test(fs.readFileSync(file, 'utf8'))) return (/^CHG-(?:\d{4}-\d{2}-\d{2}-(?:[A-Z0-9]+-)+[0-9a-hjkmnp-tv-z]{2}|\d+)(?=-|$)/.exec(name) || [])[0] || null;
    }
  } catch { /* sin backlog */ }
  return null;
}

// CHG-054: punto ligero al terminar un turno (Stop): HEAD, rama y huellas de lo no confirmado, sin pruebas ni contenidos.
// Solo si algo cambió y como máximo cada TEAM_CHECKPOINT_MS (10 min). Sirve para retomar si el límite de uso corta la sesión.
const CHECKPOINT_MS = Math.max(0, +(process.env.TEAM_CHECKPOINT_MS ?? 600000));
function checkpoint(dir, change) {
  const git = (args, raw) => { const o = execFileSync('git', args, { cwd: dir, encoding: 'utf8', timeout: 700, stdio: ['ignore', 'pipe', 'ignore'] }); return raw ? o : o.trim(); };
  const head = git(['rev-parse', 'HEAD']);
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
  const own = new RegExp(`^docs/backlog/[^/]+/${change}-[^/]+/CHANGE\\.md$`);
  const files = git(['status', '--porcelain', '--untracked-files=all'], true).split('\n').filter(Boolean)
    .map(l => l.slice(3).replace(/^"|"$/g, '').split(' -> ').at(-1))
    .filter(f => !f.startsWith('.agent-team/') && f !== 'docs/TEAM_PLAN.md' && !own.test(f)).slice(0, 200);
  const hash = f => { try { const st = fs.statSync(path.join(dir, f)); if (!st.isFile()) return 'no es archivo'; if (st.size > 5 * 1024 * 1024) return `grande:${st.size}:${Math.round(st.mtimeMs)}`; return createHash('sha256').update(fs.readFileSync(path.join(dir, f))).digest('hex'); } catch { return 'borrado'; } };
  const dirty = files.map(f => ({ path: f, sha256: hash(f) }));
  const folder = path.join(dir, '.agent-team', 'checkpoints');
  const file = path.join(folder, `${change}.json`);
  let previous = null;
  try { previous = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* primero */ }
  const same = previous && previous.git?.head === head && JSON.stringify(previous.git?.dirty) === JSON.stringify(dirty);
  if (same || (previous && Date.now() - Date.parse(previous.at) < CHECKPOINT_MS)) return;
  fs.mkdirSync(folder, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ v: 1, at: new Date().toISOString(), source: 'arnés', by: 'Claude Code', change, git: { branch, head, dirty } }));
  fs.renameSync(tmp, file);
}

// ---------- Eventos de ejecución v2 (CHG-2026-12-14-EVENTOS-EJECUCION-ROLES-07) ----------
// Solo clasifican: tipo, sección, rol y CHG. Nunca guardan tool_input, tool_response, prompts ni contenidos.
const CHG_FOLDER = /^(CHG-(?:\d{4}-\d{2}-\d{2}-(?:[A-Z0-9]+-)+[0-9a-hjkmnp-tv-z]{2}|\d+))(?=-|$)/;
const ROLE_NAME = /^[a-z0-9-]{1,40}$/;
// Misma lógica que sectionHashes en team.mjs (una prueba exige que coincidan).
function sectionHashes(text) {
  const out = {};
  let id = null, role = null, body = [];
  const flush = () => { if (id && !/^[89](\.|$)/.test(id) && !out[id]) out[id] = { role, hash: createHash('sha256').update(body.join('\n').trim()).digest('hex') }; };
  for (const line of String(text).replace(/\r\n?/g, '\n').split('\n')) {
    const h = /^#{2,3}\s+(\d+(?:\.\d+)?)\.?\s/.exec(line);
    if (h) { flush(); id = h[1]; role = (/\(([a-z][a-z0-9-]{0,39})\)\s*$/.exec(line.trim()) || [])[1] || 'team'; body = []; continue; }
    if (/^#{1,2}\s/.test(line)) { flush(); id = null; body = []; continue; }
    if (id) body.push(line.trimEnd());
  }
  flush();
  return out;
}
// CHANGE.md de un CHG dentro del proyecto → { change, rel } o null.
function changeFile(dir, filePath) {
  if (typeof filePath !== 'string' || !filePath) return null;
  const rel = path.relative(dir, path.resolve(dir, filePath)).split(path.sep).join('/');
  const m = /^docs\/backlog\/[^/]+\/([^/]+)\/CHANGE\.md$/.exec(rel);
  const change = m && (CHG_FOLDER.exec(m[1]) || [])[1];
  return change ? { change, rel } : null;
}
function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}
// Secciones que cambiaron respecto de la línea base; sin base, se toma HEAD de git y, si no existe, solo se guarda la base.
function changedSections(dir, { change, rel }) {
  const now = sectionHashes(fs.readFileSync(path.join(dir, rel), 'utf8'));
  const file = path.join(dir, '.agent-team', 'sections', `${change}.json`);
  let base = null;
  try { base = JSON.parse(fs.readFileSync(file, 'utf8')).sections; } catch { /* sin línea base */ }
  if (!base) {
    try { base = sectionHashes(execFileSync('git', ['show', `HEAD:${rel}`], { cwd: dir, encoding: 'utf8', timeout: 700, stdio: ['ignore', 'pipe', 'ignore'] })); } catch { base = null; }
  }
  writeAtomic(file, JSON.stringify({ v: 1, change, at: new Date().toISOString(), sections: now }));
  if (!base) return [];
  return Object.entries(now).filter(([id, s]) => base[id]?.hash !== s.hash).map(([section, s]) => ({ section, role: s.role }));
}

// CHG al que pertenece una consulta o un subagente: el último CHANGE.md editado en la sesión; si no, el En desarrollo.
function sessionFocus(file, dir) {
  try {
    const size = fs.statSync(file).size, start = Math.max(0, size - 65536);
    const fd = fs.openSync(file, 'r'), buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start); fs.closeSync(fd);
    const lines = buf.toString('utf8').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      try { const e = JSON.parse(lines[i]); if (e.type === 'section' && e.change) return e.change; } catch { /* línea cortada */ }
    }
  } catch { /* sesión nueva */ }
  return changeInProgress(dir);
}
// Rol consultado: lectura de skills/<rol>/SKILL.md (repo, .claude/skills o ~/.claude/skills) o skill invocada.
function consultedRole(tool, toolInput) {
  let name = null, via = null;
  if (tool === 'Read' && typeof toolInput?.file_path === 'string') {
    name = (/(?:^|\/)skills\/([^/]+)\/SKILL\.md$/.exec(toolInput.file_path.replace(/\\/g, '/')) || [])[1]; via = 'lectura';
  } else if (tool === 'Skill' && typeof toolInput?.skill === 'string') {
    name = toolInput.skill.split(':').at(-1); via = 'skill';
  }
  return name && ROLE_NAME.test(name) ? { role: name, via } : null;
}
const clean = (v, max) => String(v ?? '').replace(/[^A-Za-z0-9:_.-]/g, '').slice(0, max) || null;

try {
  let input = {};
  try { input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { input = {}; }
  const event = String(input.hook_event_name || '');
  const session = String(input.session_id || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
  const type = { SessionStart: 'start', UserPromptSubmit: 'beat', PostToolUse: 'beat', Stop: 'idle', SessionEnd: 'end' }[event];
  const dir = root(process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd());
  if (type && session && dir) {
    const folder = path.join(dir, '.agent-team', 'sessions');
    fs.mkdirSync(folder, { recursive: true });
    const ignore = path.join(dir, '.agent-team', '.gitignore');
    if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n');
    const file = path.join(folder, `${session}.jsonl`);
    // Un latido cada BEAT_MS como máximo: el resto de eventos sí se anotan siempre.
    const recent = type === 'beat' && fs.existsSync(file) && Date.now() - fs.statSync(file).mtimeMs < BEAT_MS;
    if (!recent) {
      const first = !fs.existsSync(file);
      const record = { v: 1, source: 'arnés', type: first && type === 'beat' ? 'start' : type, session, tool: 'claude-code', change: changeInProgress(dir), pid: harnessPid(), host: os.hostname(), at: new Date().toISOString() };
      fs.appendFileSync(file, JSON.stringify(record) + '\n');
    }
    if (type === 'idle') { const change = changeInProgress(dir); if (change) { try { checkpoint(dir, change); } catch { /* sin git o lento: se omite */ } } }
  }
  // Eventos v2: siempre se anotan (no cuentan para el límite del latido).
  if (session && dir && /^(Pre|Post)ToolUse$/.test(event)) {
    const tool = String(input.tool_name || '');
    const events = [];
    if (event === 'PostToolUse' && /^(Edit|Write|MultiEdit)$/.test(tool)) {
      const target = changeFile(dir, input.tool_input?.file_path);
      if (target) for (const data of changedSections(dir, target)) events.push({ type: 'section', change: target.change, data });
    }
    const file = path.join(dir, '.agent-team', 'sessions', `${session}.jsonl`);
    const role = event === 'PostToolUse' && consultedRole(tool, input.tool_input);
    if (role) events.push({ type: 'role', change: sessionFocus(file, dir), data: role });
    if (/^(Agent|Task)$/.test(tool)) {
      events.push({ type: 'subagent', change: sessionFocus(file, dir), data: { phase: event === 'PreToolUse' ? 'start' : 'end', id: clean(input.tool_use_id, 80), kind: clean(input.tool_input?.subagent_type, 60) } });
    }
    if (events.length) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const ignore = path.join(dir, '.agent-team', '.gitignore');
      if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n');
      const pid = harnessPid(), host = os.hostname(), at = new Date().toISOString();
      fs.appendFileSync(file, events.map(e => JSON.stringify({ v: 2, source: 'arnés', type: e.type, session, tool: 'claude-code', change: e.change, pid, host, at, data: e.data })).join('\n') + '\n');
    }
  }
} catch { /* el arnés nunca se interrumpe por el latido */ }
process.exit(0);
